import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/dodo", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/dodo")>();
  return { ...actual, createDiscount: vi.fn(), getDiscount: vi.fn(), deleteDiscount: vi.fn(async () => {}) };
});

// Storage is a map in memory: what was uploaded is what reads back.
const stored = new Map<string, Uint8Array>();
vi.mock("@/lib/r2", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/r2")>();
  return {
    ...actual,
    isR2Configured: vi.fn(() => true),
    uploadObject: vi.fn(async (key: string, body: ArrayBuffer) => {
      stored.set(key, new Uint8Array(body));
    }),
    readObject: vi.fn(async (key: string) => stored.get(key) ?? null),
    deleteObject: vi.fn(async (key: string) => {
      stored.delete(key);
    }),
    deleteObjects: vi.fn(async (keys: readonly (string | null | undefined)[]) => {
      for (const k of keys) if (k) stored.delete(k);
    }),
    deleteObjectsUnderPrefix: vi.fn(async (prefix: string) => {
      let n = 0;
      for (const k of [...stored.keys()]) if (k.startsWith(prefix)) n += Number(stored.delete(k));
      return n;
    }),
  };
});

import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { adminAuditLog, studentApplications, studentVerifications, users } from "@/db/schema";
import { GET as photoRoute } from "@/app/admin/students/photo/[id]/route";
import { POST as applyRoute } from "@/app/api/student/apply/route";
import { POST as confirmRoute } from "@/app/api/student/confirm/route";
import * as dodo from "@/lib/dodo";
import { sendEmail } from "@/lib/email";
import { ApiError } from "@/lib/errors";
import { deleteObjects, uploadObject } from "@/lib/r2";
import { deleteAccount } from "@/services/settings";
import {
  approveStudentApplication,
  changeStudentCodePeriod,
  collectStudentPhotoKeys,
  confirmStudentApplication,
  getStudentLinkState,
  getStudentStatus,
  listStudentApplications,
  readStudentPhoto,
  rejectStudentApplication,
  retryWaitingStudentCodes,
  submitStudentApplication,
  sweepStudentApplications,
  withdrawStudentApplication,
  type StudentPhoto,
} from "@/services/student-applications";
import { countWaiting } from "@/services/attention-counts";
import { PRODUCTS, configureBilling, unconfigureBilling } from "./helpers/billing";
import { bootstrapUser, registerUser } from "./helpers/seed";
import { setSession, signInAs, uid } from "./helpers/session";
import { getTestDb } from "./helpers/test-db";

/**
 * The student discount form (2026-12-29): apply → confirm the email by its
 * link → a recognised college email is approved on its own, anything else
 * waits with an encrypted ID photo for a site admin. Once per person, photos
 * never outlive the decision (or 7 days), and nothing answers "did this
 * address have the discount" before the address is confirmed.
 */

const db = () => getTestDb();
const BOSS = { id: "", email: "boss@example.com" };
const DAY = 86_400_000;

/** A JPEG as far as the sniffer is concerned. */
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 2, 3, 4, 5]);
const photo = (): StudentPhoto => ({ bytes: JPEG.slice(), contentType: "image/jpeg" });

function discount(id: string, code: string, period: "monthly" | "quarterly" | "yearly" = "monthly") {
  return {
    discount_id: id,
    code,
    type: "percentage",
    amount: 4000,
    times_used: 0,
    usage_limit: 1,
    restricted_to: [PRODUCTS[`plus_${period}`], PRODUCTS[`pro_${period}`]],
    subscription_cycles: 12,
    metadata: { app: "spendchat" },
    created_at: "2026-12-29T00:00:00Z",
  };
}

const form = (over: Record<string, unknown> = {}) => ({
  email: "asha@iitb.ac.in",
  name: "Asha Rao",
  institution: "IIT Bombay",
  period: "monthly",
  adult: true,
  ...over,
});

async function codeOf(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (err) {
    return err instanceof ApiError ? err.code : String(err);
  }
}

/** The confirmation link's token from the last email sent to `to`. */
function tokenSentTo(to: string): string {
  const calls = vi.mocked(sendEmail).mock.calls.filter(([m]) => m.to === to);
  const text = calls.at(-1)?.[0].text ?? "";
  const m = /\/student\/confirm\/(scs_[A-Za-z0-9_-]{43})/.exec(text);
  if (!m) throw new Error(`No confirmation link sent to ${to}`);
  return m[1]!;
}

async function appOf(alias: string) {
  const [row] = await db()
    .select()
    .from(studentApplications)
    .where(eq(studentApplications.userId, uid(alias)))
    .orderBy(studentApplications.createdAt);
  return row!;
}

beforeEach(async () => {
  stored.clear();
  process.env.ADMIN_EMAILS = "boss@example.com";
  await registerUser("boss");
  BOSS.id = uid("boss");
  configureBilling();
  vi.mocked(sendEmail).mockClear();
  vi.mocked(dodo.createDiscount).mockReset();
  vi.mocked(dodo.deleteDiscount).mockClear();
  vi.mocked(uploadObject).mockClear();
  vi.mocked(deleteObjects).mockClear();
});

afterEach(() => setSession(null));

describe("a recognised college email", () => {
  it("is approved on its own once its link is clicked, and the code is shown, kept and emailed", async () => {
    await registerUser("asha");
    vi.mocked(dodo.createDiscount).mockResolvedValueOnce(discount("dsc_asha", "STUASHA1"));

    const sent = await submitStudentApplication(uid("asha"), form(), null);
    expect(sent.application).toMatchObject({ status: "awaiting_email", proof: "college_email", email: "asha@iitb.ac.in" });
    expect(uploadObject).not.toHaveBeenCalled(); // no photo needed, none kept

    const token = tokenSentTo("asha@iitb.ac.in");
    // The page and the email say which account is asking (masked), never what the applicant typed.
    expect(await getStudentLinkState(token)).toMatchObject({ status: "ok", email: "asha@iitb.ac.in", account: "a•••@e•••.com" });
    const confirmMail = vi.mocked(sendEmail).mock.calls.find(([m]) => m.to === "asha@iitb.ac.in")![0];
    expect(confirmMail.text).toContain("a•••@e•••.com");
    expect(confirmMail.text).not.toMatch(/IIT Bombay|Asha Rao/);
    // Opening the page confirms nothing.
    expect((await appOf("asha")).status).toBe("awaiting_email");

    const result = await confirmStudentApplication(token);
    expect(result).toMatchObject({ outcome: "approved", code: "STUASHA1", billed: "billed monthly" });

    // The provider code: 40%, a year of monthly bills, Plus + Pro monthly, one use, an end date.
    const [, request] = vi.mocked(dodo.createDiscount).mock.calls[0]!;
    expect(request).toMatchObject({ amount: 4000, subscription_cycles: 12, usage_limit: 1, name: "Student", preserve_on_plan_change: true });
    expect(new Set(request.restricted_to)).toEqual(new Set([PRODUCTS.plus_monthly, PRODUCTS.pro_monthly]));
    expect(request.expires_at).toBeTruthy();

    const [record] = await db().select().from(studentVerifications).where(eq(studentVerifications.userId, uid("asha")));
    expect(record).toMatchObject({ email: "asha@iitb.ac.in", accountEmail: "asha@example.com", proof: "college_email", verifiedBy: null, discountId: "dsc_asha" });

    const status = await getStudentStatus(uid("asha"));
    expect(status.application).toMatchObject({ status: "approved", code: "STUASHA1" });
    expect(status.verifiedAt).toBeTruthy();
    expect(vi.mocked(sendEmail).mock.calls.some(([m]) => m.to === "asha@example.com" && m.text?.includes("STUASHA1"))).toBe(true);

    // Single use: the link is spent.
    expect(await confirmStudentApplication(token)).toEqual({ outcome: "invalid" });
    expect(await getStudentLinkState(token)).toEqual({ status: "invalid" });
    // And it's once per person.
    expect(await codeOf(submitStudentApplication(uid("asha"), form({ email: "asha2@iitb.ac.in" }), null))).toBe(
      "student_already_verified",
    );
  });

  it("lets an unused code switch to another billing period, and refuses once it's used", async () => {
    await registerUser("vic");
    vi.mocked(dodo.createDiscount).mockResolvedValueOnce(discount("dsc_vic_m", "STUVICM1"));
    await submitStudentApplication(uid("vic"), form({ email: "vic@mit.edu" }), null);
    await confirmStudentApplication(tokenSentTo("vic@mit.edu"));

    vi.mocked(dodo.getDiscount).mockResolvedValueOnce(discount("dsc_vic_m", "STUVICM1"));
    vi.mocked(dodo.createDiscount).mockResolvedValueOnce(discount("dsc_vic_y", "STUVICY1", "yearly"));
    const after = await changeStudentCodePeriod(uid("vic"), { period: "yearly" });
    expect(after.application).toMatchObject({ status: "approved", period: "yearly", code: "STUVICY1" });
    const [, request] = vi.mocked(dodo.createDiscount).mock.calls.at(-1)!;
    expect(request).toMatchObject({ subscription_cycles: 1, preserve_on_plan_change: true });
    expect(new Set(request.restricted_to)).toEqual(new Set([PRODUCTS.plus_yearly, PRODUCTS.pro_yearly]));
    expect(vi.mocked(dodo.deleteDiscount)).toHaveBeenCalledWith(expect.anything(), "dsc_vic_m");
    const [record] = await db().select().from(studentVerifications).where(eq(studentVerifications.userId, uid("vic")));
    expect(record!.discountId).toBe("dsc_vic_y");
    expect(vi.mocked(sendEmail).mock.calls.some(([m]) => m.to === "vic@example.com" && m.text?.includes("STUVICY1"))).toBe(true);

    expect(await codeOf(changeStudentCodePeriod(uid("vic"), { period: "yearly" }))).toBe("bad_request");
    vi.mocked(dodo.getDiscount).mockResolvedValueOnce({ ...discount("dsc_vic_y", "STUVICY1", "yearly"), times_used: 1 });
    expect(await codeOf(changeStudentCodePeriod(uid("vic"), { period: "monthly" }))).toBe("conflict");
  });

  it("waits for an admin when the code can't be made on its own", async () => {
    await registerUser("bina");
    unconfigureBilling();
    await submitStudentApplication(uid("bina"), form({ email: "bina@mit.edu" }), null);
    expect(await confirmStudentApplication(tokenSentTo("bina@mit.edu"))).toMatchObject({ outcome: "review" });
    expect((await appOf("bina")).status).toBe("in_review");
    expect((await countWaiting()).students).toBe(1);

    configureBilling();
    vi.mocked(dodo.createDiscount).mockResolvedValueOnce(discount("dsc_bina", "STUBINA1"));
    await approveStudentApplication(BOSS, (await appOf("bina")).id);
    expect((await appOf("bina")).status).toBe("approved");
    expect((await countWaiting()).students).toBe(0);
  });
});

describe("a student ID photo", () => {
  it("is required when the email isn't a college one, stored encrypted, and checked by an admin", async () => {
    await registerUser("chen");
    expect(await codeOf(submitStudentApplication(uid("chen"), form({ email: "chen@gmail.com" }), null))).toBe(
      "student_photo_required",
    );

    await submitStudentApplication(uid("chen"), form({ email: "chen@gmail.com", name: "Chen Li", institution: "Small College" }), photo());
    const [key, body, type] = vi.mocked(uploadObject).mock.calls[0]!;
    expect(key).toMatch(/^student-ids\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]{36}$/);
    expect(type).toBe("application/octet-stream");
    expect(Array.from(new Uint8Array(body).slice(0, 4))).not.toEqual([0xff, 0xd8, 0xff, 0xe0]); // not the JPEG

    expect(await confirmStudentApplication(tokenSentTo("chen@gmail.com"))).toMatchObject({ outcome: "review", workingDays: 3 });
    const app = await appOf("chen");
    expect(app).toMatchObject({ status: "in_review", proof: "student_id", photoType: "image/jpeg" });

    // Only site admins can list it or open the photo; they get the original bytes back.
    const list = await listStudentApplications(BOSS, { filter: "in_review", page: 1 });
    expect(list.rows.map((r) => r.id)).toEqual([app.id]);
    expect(list.rows[0]).toMatchObject({ name: "Chen Li", institution: "Small College", hasPhoto: true, userEmail: "chen@example.com" });
    const opened = await readStudentPhoto(BOSS, app.id);
    expect(Array.from(opened!.bytes)).toEqual(Array.from(JPEG));
    expect(await codeOf(readStudentPhoto({ id: uid("chen"), email: "chen@example.com" }, app.id))).toBe("not_found");

    vi.mocked(dodo.createDiscount).mockResolvedValueOnce(discount("dsc_chen", "STUCHEN1"));
    await approveStudentApplication(BOSS, app.id);
    const after = await appOf("chen");
    expect(after).toMatchObject({ status: "approved", photoKey: null, decidedBy: BOSS.id });
    expect(stored.has(app.photoKey!)).toBe(false);
    const [record] = await db().select().from(studentVerifications).where(eq(studentVerifications.userId, uid("chen")));
    expect(record).toMatchObject({ proof: "student_id", verifiedBy: BOSS.id });
    const audit = await db().select().from(adminAuditLog).where(eq(adminAuditLog.action, "student.approve"));
    expect(audit).toHaveLength(1);
    // Ids only: no address, name or college in the log.
    expect(JSON.stringify(audit[0]!.details)).not.toMatch(/@|Chen Li|Small College/);
  });

  it("can be turned down with a reason and a note; the photo goes and they can apply again", async () => {
    await registerUser("dev");
    await submitStudentApplication(uid("dev"), form({ email: "dev@outlook.com" }), photo());
    await confirmStudentApplication(tokenSentTo("dev@outlook.com"));
    const app = await appOf("dev");

    expect(await codeOf(rejectStudentApplication({ id: uid("dev"), email: "dev@example.com" }, app.id, { reason: "unreadable" }))).toBe(
      "not_found",
    );
    expect(await codeOf(rejectStudentApplication(BOSS, app.id, { reason: "already_used" }))).toBe("validation_error");
    await rejectStudentApplication(BOSS, app.id, { reason: "not_current", note: "The card's date has passed." });

    expect(await appOf("dev")).toMatchObject({ status: "rejected", rejectReason: "not_current", photoKey: null });
    expect(stored.size).toBe(0);
    const mail = vi.mocked(sendEmail).mock.calls.find(([m]) => m.to === "dev@example.com")?.[0];
    expect(mail?.text).toContain("The card's date has passed.");
    expect(mail?.text).toContain("/app/student");
    // A decided application can't be decided again.
    expect(await codeOf(approveStudentApplication(BOSS, app.id))).toBe("conflict");

    const status = await getStudentStatus(uid("dev"));
    expect(status.application).toMatchObject({ status: "rejected", rejectReason: "not_current", rejectNote: "The card's date has passed." });
    await submitStudentApplication(uid("dev"), form({ email: "dev@iitb.ac.in" }), null);
  });
});

describe("rules around applying", () => {
  it("tells an address it already had the discount only after it's confirmed", async () => {
    await registerUser("eli");
    await registerUser("fay");
    vi.mocked(dodo.createDiscount).mockResolvedValueOnce(discount("dsc_eli", "STUELI01"));
    await submitStudentApplication(uid("eli"), form({ email: "eli@iitb.ac.in" }), null);
    await confirmStudentApplication(tokenSentTo("eli@iitb.ac.in"));

    // Another account claiming the same address: accepted as usual (no answer to "had it?")…
    const sent = await submitStudentApplication(uid("fay"), form({ email: "eli@iitb.ac.in" }), null);
    expect(sent.application?.status).toBe("awaiting_email");
    // …and turned down once its inbox proves it's the same person.
    expect(await confirmStudentApplication(tokenSentTo("eli@iitb.ac.in"))).toMatchObject({
      outcome: "rejected",
      reason: "already_used",
    });
    expect(vi.mocked(dodo.createDiscount)).toHaveBeenCalledTimes(1);
  });

  it("replaces one waiting for its link, blocks a new one while being checked (until withdrawn), and caps the emails generously", async () => {
    await registerUser("gus");
    await submitStudentApplication(uid("gus"), form({ email: "gus@gmail.com" }), photo());
    const first = await appOf("gus");
    await submitStudentApplication(uid("gus"), form({ email: "gus@yahoo.com" }), photo());
    const rows = await db().select().from(studentApplications).where(eq(studentApplications.userId, uid("gus")));
    expect(rows.find((r) => r.id === first.id)).toMatchObject({ status: "withdrawn", photoKey: null, tokenHash: null });
    expect(stored.has(first.photoKey!)).toBe(false);
    expect(stored.size).toBe(1);

    await confirmStudentApplication(tokenSentTo("gus@yahoo.com"));
    expect(await codeOf(submitStudentApplication(uid("gus"), form({ email: "gus@mit.edu" }), null))).toBe(
      "student_application_open",
    );
    // Found their college email after all: withdraw, and the instant path is open.
    const withdrawn = await withdrawStudentApplication(uid("gus"));
    expect(withdrawn.application).toMatchObject({ status: "withdrawn" });
    expect(stored.size).toBe(0);
    await submitStudentApplication(uid("gus"), form({ email: "gus@mit.edu" }), null);

    // Five applications a day per person.
    await registerUser("hal");
    for (const n of [1, 2, 3, 4, 5]) await submitStudentApplication(uid("hal"), form({ email: `hal${n}@mit.edu` }), null);
    expect(await codeOf(submitStudentApplication(uid("hal"), form({ email: "hal6@mit.edu" }), null))).toBe("rate_limited");

    // Three emails a day to one address from one person (a filtered first email gets resends).
    await registerUser("jo");
    for (let i = 0; i < 3; i++) await submitStudentApplication(uid("jo"), form({ email: "jo@mit.edu" }), null);
    expect(await codeOf(submitStudentApplication(uid("jo"), form({ email: "jo@mit.edu" }), null))).toBe("rate_limited");

    // One inbox, from several accounts: never a refusal (that would say someone
    // else used it); past five a day the email is just held back.
    for (const a of ["i1", "i2", "i3", "i4", "i5", "i6"]) {
      await registerUser(a);
      await submitStudentApplication(uid(a), form({ email: "same@mit.edu" }), null);
    }
    expect(vi.mocked(sendEmail).mock.calls.filter(([m]) => m.to === "same@mit.edu")).toHaveLength(5);
    expect(await appOf("i6")).toMatchObject({ status: "awaiting_email" });
  });

  it("refuses under-18s, throwaway inboxes and a missing tick", async () => {
    await registerUser("lee");
    await db().update(users).set({ ageGroup: "minor" }).where(eq(users.id, uid("lee")));
    expect(await codeOf(submitStudentApplication(uid("lee"), form(), null))).toBe("student_age_restricted");

    await registerUser("max");
    expect(await codeOf(submitStudentApplication(uid("max"), form({ email: "x@mailinator.com" }), photo()))).toBe("bad_request");
    expect(await codeOf(submitStudentApplication(uid("max"), form({ adult: false }), null))).toBe("validation_error");
    expect(await codeOf(submitStudentApplication(uid("max"), form({ period: "weekly" }), null))).toBe("validation_error");
  });
});

describe("keeping nothing longer than promised", () => {
  it("deletes unconfirmed applications, expires photos nobody checked, keeps college emails waiting, and clears leftovers", async () => {
    const now = Date.now();
    await registerUser("ned");
    await registerUser("oli");
    await registerUser("pat");
    await registerUser("ros");
    // A link sent 3 days ago, never clicked.
    await submitStudentApplication(uid("ned"), form({ email: "ned@gmail.com" }), photo(), new Date(now - 3 * DAY));
    // A photo confirmed 6½ days ago and never checked.
    await submitStudentApplication(uid("oli"), form({ email: "oli@gmail.com" }), photo(), new Date(now - 6.5 * DAY));
    await confirmStudentApplication(tokenSentTo("oli@gmail.com"), new Date(now - 6.5 * DAY + 60_000));
    // An application that ended 100 days ago.
    await submitStudentApplication(uid("pat"), form({ email: "pat@gmail.com" }), photo(), new Date(now - 101 * DAY));
    await db()
      .update(studentApplications)
      .set({ status: "rejected", confirmedAt: new Date(now - 101 * DAY), photoKey: null, updatedAt: new Date(now - 100 * DAY) })
      .where(eq(studentApplications.userId, uid("pat")));
    // A college email confirmed 8 days ago whose code couldn't be made: it waits, it never expires.
    unconfigureBilling();
    await submitStudentApplication(uid("ros"), form({ email: "ros@mit.edu" }), null, new Date(now - 8 * DAY));
    await confirmStudentApplication(tokenSentTo("ros@mit.edu"), new Date(now - 8 * DAY + 60_000));
    configureBilling();
    // A photo a failed delete left behind, 8 days ago.
    const day8 = new Date(now - 8 * DAY).toISOString().slice(0, 10);
    stored.set(`student-ids/${day8}/left-behind`, new Uint8Array([1]));

    const swept = await sweepStudentApplications(new Date(now));
    expect(swept).toEqual({ expired: 1, photos: 3, deleted: 2 });
    // Never confirmed: gone, row and photo — what the Privacy Policy promises.
    expect(await db().select().from(studentApplications).where(eq(studentApplications.userId, uid("ned")))).toEqual([]);
    expect(await appOf("oli")).toMatchObject({ status: "expired", photoKey: null });
    expect(await db().select().from(studentApplications).where(eq(studentApplications.userId, uid("pat")))).toEqual([]);
    expect(await appOf("ros")).toMatchObject({ status: "in_review", proof: "college_email" });
    expect(stored.has(`student-ids/${day8}/left-behind`)).toBe(false);
    expect(stored.size).toBe(1); // pat's photo: its key was cleared by the direct update above, and it's older than the backstop looks

    const status = await getStudentStatus(uid("oli"));
    expect(status.application).toMatchObject({ status: "expired", confirmed: true });
  });

  it("retries a confirmed college email's code every day until it's made", async () => {
    await registerUser("una");
    unconfigureBilling();
    await submitStudentApplication(uid("una"), form({ email: "una@mit.edu" }), null);
    await confirmStudentApplication(tokenSentTo("una@mit.edu"));
    expect(await retryWaitingStudentCodes()).toEqual({ tried: 1, approved: 0 });

    configureBilling();
    vi.mocked(dodo.createDiscount).mockResolvedValueOnce(discount("dsc_una", "STUUNA01"));
    expect(await retryWaitingStudentCodes()).toEqual({ tried: 1, approved: 1 });
    expect(await appOf("una")).toMatchObject({ status: "approved", decidedBy: null });
    expect(vi.mocked(sendEmail).mock.calls.some(([m]) => m.to === "una@example.com" && m.text?.includes("STUUNA01"))).toBe(true);
  });

  it("closes a waiting college email that can never get a code (the address already had it) instead of retrying forever", async () => {
    await registerUser("una");
    await registerUser("wes");
    unconfigureBilling();
    await submitStudentApplication(uid("una"), form({ email: "una@mit.edu" }), null);
    await confirmStudentApplication(tokenSentTo("una@mit.edu"));
    await submitStudentApplication(uid("wes"), form({ email: "una@mit.edu" }), null);
    await confirmStudentApplication(tokenSentTo("una@mit.edu"));
    expect(await retryWaitingStudentCodes()).toEqual({ tried: 2, approved: 0 });

    configureBilling();
    vi.mocked(dodo.createDiscount).mockResolvedValueOnce(discount("dsc_una", "STUUNA01"));
    expect(await retryWaitingStudentCodes()).toEqual({ tried: 2, approved: 1 });
    const statuses = [await appOf("una"), await appOf("wes")].map((a) => `${a.status}:${a.rejectReason ?? ""}`).sort();
    expect(statuses).toEqual(["approved:", "rejected:already_used"]);
    expect(await retryWaitingStudentCodes()).toEqual({ tried: 0, approved: 0 });
  });

  it("deletes a waiting photo with the account", async () => {
    signInAs("quin");
    await bootstrapUser("quin");
    await submitStudentApplication(uid("quin"), form({ email: "quin@gmail.com" }), photo());
    const [key] = await collectStudentPhotoKeys(uid("quin"));
    expect(key).toMatch(/^student-ids\//);
    await deleteAccount(uid("quin"), "DELETE");
    expect(vi.mocked(deleteObjects).mock.calls.some(([keys]) => keys.includes(key!))).toBe(true);
    expect(await db().select().from(studentApplications).where(eq(studentApplications.userId, uid("quin")))).toEqual([]);
  });
});

describe("the routes", () => {
  function multipart(fields: Record<string, string>, file?: Uint8Array, site = "same-origin"): NextRequest {
    const body = new FormData();
    for (const [k, v] of Object.entries(fields)) body.set(k, v);
    if (file) body.set("photo", new File([file.slice()], "id.jpg", { type: "image/jpeg" }));
    return new NextRequest("http://localhost/api/student/apply", {
      method: "POST",
      body,
      headers: { "sec-fetch-site": site },
    });
  }

  it("apply: signed in only, multipart, and answers with the new status", async () => {
    await registerUser("ray");
    setSession(null);
    expect((await applyRoute(multipart({ email: "ray@gmail.com" }))).status).toBe(401);

    signInAs("ray");
    const missing = await applyRoute(
      multipart({ email: "ray@gmail.com", name: "Ray K", institution: "Some College", period: "yearly", adult: "true" }),
    );
    expect(missing.status).toBe(400);
    expect((await missing.json()).code).toBe("student_photo_required");

    const ok = await applyRoute(
      multipart({ email: "ray@gmail.com", name: "Ray K", institution: "Some College", period: "yearly", adult: "true" }, JPEG),
    );
    expect(ok.status).toBe(200);
    expect((await ok.json()).status.application).toMatchObject({ status: "awaiting_email", period: "yearly", proof: "student_id" });

    expect((await applyRoute(multipart({ email: "ray@gmail.com" }, undefined, "cross-site"))).status).toBe(403);
  });

  it("confirm: public, by token, POST only; the photo route is for admins only", async () => {
    await registerUser("sam");
    await submitStudentApplication(uid("sam"), form({ email: "sam@gmail.com" }), photo());
    const token = tokenSentTo("sam@gmail.com");
    setSession(null);
    const res = await confirmRoute(
      new NextRequest("http://localhost/api/student/confirm", {
        method: "POST",
        body: JSON.stringify({ token }),
        headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      }),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).result).toMatchObject({ outcome: "review" });

    const app = await appOf("sam");
    const params = { params: Promise.resolve({ id: app.id }) };
    signInAs("sam");
    expect((await photoRoute(new Request("http://localhost/x"), params)).status).toBe(404);
    signInAs("boss");
    const img = await photoRoute(new Request("http://localhost/x"), params);
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe("image/jpeg");
    expect(img.headers.get("cache-control")).toContain("no-store");
    expect(Array.from(new Uint8Array(await img.arrayBuffer()))).toEqual(Array.from(JPEG));
  });
});

describe("audit and once-per-person bookkeeping", () => {
  it("records a rejection without addresses", async () => {
    await registerUser("tia");
    await submitStudentApplication(uid("tia"), form({ email: "tia@gmail.com" }), photo());
    await confirmStudentApplication(tokenSentTo("tia@gmail.com"));
    await rejectStudentApplication(BOSS, (await appOf("tia")).id, { reason: "unreadable" });
    const [row] = await db()
      .select()
      .from(adminAuditLog)
      .where(and(eq(adminAuditLog.action, "student.reject"), eq(adminAuditLog.targetUserId, uid("tia"))));
    expect(row?.details).toMatchObject({ reason: "unreadable" });
    expect(JSON.stringify(row?.details)).not.toContain("@");
  });
});
