import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

vi.mock("@/services/ops-alerts", () => ({ notifyContactMessage: vi.fn() }));
vi.mock("@/lib/r2", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/r2")>();
  return {
    ...actual,
    isR2Configured: vi.fn(() => true),
    deleteObject: vi.fn(async () => {}),
    deleteObjects: vi.fn(async () => {}),
  };
});

import { like } from "drizzle-orm";
import { adminAuditLog, contactMessages, feedback, opsAlertLog } from "@/db/schema";
import { adminDeleteContactMessage, adminSetContactStatus } from "@/actions/contact";
import { GET as getContact, POST as postContact } from "@/app/api/contact/route";
import {
  DELETE as cronDelete,
  GET as cronGet,
  POST as cronPost,
} from "@/app/api/internal/cron/message-retention/route";
import { CONTACT_HONEYPOT_FIELD } from "@/lib/contact";
import { FORM_TOKEN_TTL_MS, formTokenId, hashSender, senderKey, utcDay } from "@/lib/contact-guard";
import { CRON_TOKEN_HEADER, issueCronToken, revokeCronToken } from "@/lib/cron-token";
import { ApiError } from "@/lib/errors";
import { deleteObjects } from "@/lib/r2";
import { siteConfig } from "@/lib/site";
import {
  CONTACT_GLOBAL_PER_HOUR,
  CONTACT_PER_DAY,
  CONTACT_PER_HOUR,
  CONTACT_SPAM_PER_HOUR,
  deleteContactMessage,
  getContactMessage,
  issueContactFormToken,
  listContactMessages,
  purgeOldContactMessages,
  setContactStatus,
  submitContactMessage,
  type ContactSubmitContext,
} from "@/services/contact";
import { FEEDBACK_RETENTION_DAYS, purgeOldFeedback } from "@/services/feedback";
import { notifyContactMessage } from "@/services/ops-alerts";
import { deleteAccount } from "@/services/settings";
import { bootstrapUser, registerUser } from "./helpers/seed";
import { signInAs, uid } from "./helpers/session";
import { getTestDb } from "./helpers/test-db";

/**
 * The contact form and the admin's contact inbox: what's stored (cleaned), the
 * spam guards (honeypot filing as spam, a signed single-use form token and its
 * 3-second floor, per-sender caps on a keyed daily hash with IPv6 by /48, the
 * site-wide ceiling), the account link when signed in,
 * the Telegram summary, the admin gate (a 404 for anyone else), the inbox's
 * list/status/delete, the daily retention sweep (contact + feedback with its
 * screenshots) and account deletion unlinking the sender.
 */

const db = () => getTestDb();
const SECRET = "integration-contact-secret-0123456789";
const BOSS = { id: "", email: "boss@example.com" };
const NOW = new Date("2026-11-29T12:00:00.000Z");
const IP = "203.0.113.9";
const DAY = 86_400_000;

async function codeOf(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (err) {
    return err instanceof ApiError ? err.code : String(err);
  }
}

async function form(over: Record<string, unknown> = {}, at: Date = NOW) {
  return {
    name: "  Asha   Rao ",
    email: "Asha.Rao@Example.com",
    company: "Acme Ltd",
    reason: "enterprise",
    subject: "Team billing\nfor 40 people",
    message: "  We'd like one invoice for every workspace in our company.\r\nThanks!  ",
    [CONTACT_HONEYPOT_FIELD]: "",
    formToken: await issueContactFormToken(at.getTime() - 10_000),
    ...over,
  };
}

function submit(input: unknown, ctx: Partial<ContactSubmitContext> = {}) {
  return submitContactMessage(input, { ip: IP, userId: null, now: NOW, ...ctx });
}

async function rows() {
  return db().select().from(contactMessages);
}

async function seed(n: number, over: Partial<typeof contactMessages.$inferInsert> = {}) {
  if (n === 0) return;
  await db()
    .insert(contactMessages)
    .values(
      Array.from({ length: n }, (_, i) => ({
        name: `Sender ${i}`,
        email: `sender${i}@example.com`,
        subject: `Subject ${i}`,
        message: `Message number ${i}, long enough to count.`,
        ...over,
      })),
    );
}

const hashOf = (ip: string, at: Date | number) => hashSender(SECRET, senderKey(ip), utcDay(at));

beforeEach(async () => {
  vi.stubEnv("CONTACT_FORM_SECRET", SECRET);
  vi.stubEnv("ADMIN_EMAILS", "Boss@Example.com");
  // `contact_messages` has no FK, so the shared reset doesn't reach it.
  await db().delete(contactMessages);
  await registerUser("boss");
  BOSS.id = uid("boss");
});

afterEach(async () => {
  await db().delete(contactMessages);
  vi.unstubAllEnvs();
});

describe("submitContactMessage", () => {
  it("stores the cleaned message with a keyed sender hash, and sends the summary", async () => {
    const res = await submit(await form());
    expect(res.status).toBe("stored");
    const [row] = await rows();
    expect(row).toMatchObject({
      name: "Asha Rao",
      email: "Asha.Rao@Example.com",
      company: "Acme Ltd",
      reason: "enterprise",
      subject: "Team billing for 40 people",
      message: "We'd like one invoice for every workspace in our company.\nThanks!",
      status: "new",
      userId: null,
      ipHash: await hashOf(IP, NOW),
    });
    expect(row!.ipHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row!.ipHash).not.toContain("203.0.113");
    expect(notifyContactMessage).toHaveBeenCalledTimes(1);
    // The raw email goes in; `notifyContactMessage` masks it itself.
    expect(notifyContactMessage).toHaveBeenCalledWith({
      id: row!.id,
      reason: "enterprise",
      subject: "Team billing for 40 people",
      email: "Asha.Rao@Example.com",
      signedIn: false,
    });
  });

  it("links the account when the sender is signed in", async () => {
    await registerUser("alice");
    await submit(await form(), { userId: uid("alice") });
    expect((await rows())[0]!.userId).toBe(uid("alice"));
    expect(vi.mocked(notifyContactMessage).mock.calls[0]![0]).toMatchObject({ signedIn: true });
  });

  it("validates every field; nothing is stored or sent for a bad one", async () => {
    for (const bad of [
      { name: "  " },
      { email: "asha" },
      { email: undefined },
      { subject: "hi" },
      { subject: "s".repeat(161) },
      { message: "Too short" },
      { message: "m".repeat(5001) },
      { company: "c".repeat(161) },
      { reason: "lunch" },
    ]) {
      expect(await codeOf(submit(await form(bad)))).toBe("validation_error");
    }
    expect(await codeOf(submit("not an object"))).toBe("form_expired");
    expect(await rows()).toHaveLength(0);
    expect(notifyContactMessage).not.toHaveBeenCalled();
  });

  it("files a filled honeypot with a good token as spam — stored, never alerted", async () => {
    const res = await submit(await form({ [CONTACT_HONEYPOT_FIELD]: "https://spam.example" }));
    expect(res).toMatchObject({ status: "spam" });
    expect(await submit(await form({ [CONTACT_HONEYPOT_FIELD]: 1 }))).toMatchObject({ status: "spam" });
    // Whitespace is what an autofill blip leaves; that's still a person.
    expect(await submit(await form({ [CONTACT_HONEYPOT_FIELD]: "  " }))).toMatchObject({ status: "stored" });
    expect((await rows()).map((r) => r.status).sort()).toEqual(["new", "spam", "spam"]);
    // The spam is in the inbox under "spam", with what was sent, so a false positive can be found.
    const spam = await listContactMessages(BOSS, { status: "spam" });
    expect(spam.rows.map((r) => r.name)).toEqual(["Asha Rao", "Asha Rao"]);
    expect(notifyContactMessage).toHaveBeenCalledTimes(1);
    // The old honeypot name is just an unknown key now.
    expect(await submit(await form({ website: "https://spam.example" }))).toMatchObject({ status: "stored" });
  });

  it("drops a filled honeypot, without a word, when the rest isn't a message a person sent", async () => {
    const trap = { [CONTACT_HONEYPOT_FIELD]: "x" };
    expect(await submit(await form({ ...trap, formToken: undefined }))).toEqual({ status: "dropped", reason: "honeypot" });
    expect(await submit(await form({ ...trap, formToken: "v2.forged" }))).toEqual({ status: "dropped", reason: "honeypot" });
    expect(await submit(await form({ ...trap, email: "nope" }))).toEqual({ status: "dropped", reason: "honeypot" });
    expect(await submit(await form({ ...trap, formToken: await issueContactFormToken(NOW.getTime() - 1000) }))).toEqual({
      status: "dropped",
      reason: "too_fast",
    });
    expect(await rows()).toHaveLength(0);
  });

  it("keeps spam out of the site-wide ceiling, under a ceiling of its own", async () => {
    // A full hour of spam doesn't stop a real message…
    await seed(CONTACT_SPAM_PER_HOUR, { ipHash: "bots", status: "spam", createdAt: new Date(NOW.getTime() - 10 * 60_000) });
    expect(await submit(await form())).toMatchObject({ status: "stored" });
    // …and past its ceiling more spam is dropped, not stored.
    expect(await submit(await form({ [CONTACT_HONEYPOT_FIELD]: "x" }), { ip: "198.51.100.30" })).toEqual({
      status: "dropped",
      reason: "honeypot",
    });
    expect((await rows()).filter((r) => r.status === "spam")).toHaveLength(CONTACT_SPAM_PER_HOUR);
  });

  it("takes each form token once: a second send of it is form_expired, a fresh token goes", async () => {
    const once = await form();
    expect(await submit(once)).toMatchObject({ status: "stored" });
    expect(await codeOf(submit(once))).toBe("form_expired");
    // Not even from another address, or as spam.
    expect(await codeOf(submit(once, { ip: "198.51.100.40" }))).toBe("form_expired");
    expect(await submit({ ...once, [CONTACT_HONEYPOT_FIELD]: "x" })).toEqual({ status: "dropped", reason: "honeypot" });
    expect(await submit(await form())).toMatchObject({ status: "stored" });
    expect(await rows()).toHaveLength(2);
    expect(notifyContactMessage).toHaveBeenCalledTimes(2);
    // Two posts of one token at once: exactly one is stored.
    const raced = await form();
    const results = await Promise.allSettled([submit(raced, { ip: "198.51.100.41" }), submit(raced, { ip: "198.51.100.42" })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await rows()).toHaveLength(3);
  });

  it("leaves a token unspent when the message is refused, so a retry can use it", async () => {
    await seed(CONTACT_PER_HOUR, { ipHash: await hashOf(IP, NOW) });
    const blocked = await form();
    expect(await codeOf(submit(blocked))).toBe("rate_limited");
    expect(await codeOf(submit(await form({ email: "nope" })))).toBe("validation_error");
    expect(await submit(blocked, { ip: "198.51.100.50" })).toMatchObject({ status: "stored" });
  });

  it("drops a form sent within 3 s of its token, and refuses a missing, forged or two-hour-old one", async () => {
    const fresh = await issueContactFormToken(NOW.getTime() - 1000);
    expect(await submit(await form({ formToken: fresh }))).toEqual({ status: "dropped", reason: "too_fast" });

    expect(await codeOf(submit(await form({ formToken: undefined })))).toBe("form_expired");
    const real = await issueContactFormToken(NOW.getTime() - 10_000);
    expect(await codeOf(submit(await form({ formToken: `${real.slice(0, -2)}xx` })))).toBe("form_expired");
    const old = await issueContactFormToken(NOW.getTime() - FORM_TOKEN_TTL_MS - 1);
    expect(await codeOf(submit(await form({ formToken: old })))).toBe("form_expired");
    // A token signed with another secret (the key was rotated) is refused too.
    vi.stubEnv("CONTACT_FORM_SECRET", "a-different-secret-0123456789");
    expect(await codeOf(submit(await form({ formToken: real })))).toBe("form_expired");
    expect(await rows()).toHaveLength(0);
  });

  it(`takes ${CONTACT_PER_HOUR} an hour per sender; another sender isn't affected; an IPv6 sender is its /48`, async () => {
    for (let i = 0; i < CONTACT_PER_HOUR; i++) await submit(await form());
    const refused = submit(await form());
    await expect(refused).rejects.toMatchObject({ status: 429, code: "rate_limited" });
    expect(await submit(await form(), { ip: "198.51.100.20" })).toMatchObject({ status: "stored" });

    // Rotating through /64s inside one /48 is still one sender.
    for (let i = 0; i < CONTACT_PER_HOUR; i++) await submit(await form(), { ip: `2001:db8:1:${i + 1}::1` });
    expect(await codeOf(submit(await form(), { ip: "2001:db8:1:ffff:ffff:ffff:ffff:ffff" }))).toBe("rate_limited");
    expect(await submit(await form(), { ip: "2001:db8:2::1" })).toMatchObject({ status: "stored" });
    expect(await rows()).toHaveLength(2 * CONTACT_PER_HOUR + 2);
    expect(notifyContactMessage).toHaveBeenCalledTimes(2 * CONTACT_PER_HOUR + 2);
  });

  it("counts the hour across midnight UTC, when the daily hash changes", async () => {
    const justAfter = new Date("2026-11-30T00:05:00.000Z");
    await seed(CONTACT_PER_HOUR, {
      ipHash: await hashOf(IP, new Date("2026-11-29T23:58:00.000Z")),
      createdAt: new Date("2026-11-29T23:58:00.000Z"),
    });
    expect(await codeOf(submit(await form({}, justAfter), { now: justAfter }))).toBe("rate_limited");

    // An hour later the same messages no longer count.
    const later = new Date("2026-11-30T01:05:00.000Z");
    expect(await submit(await form({}, later), { now: later })).toMatchObject({ status: "stored" });
  });

  it(`takes ${CONTACT_PER_DAY} a UTC day per sender, however they're spread`, async () => {
    await seed(CONTACT_PER_DAY - 1, { ipHash: await hashOf(IP, NOW), createdAt: new Date(NOW.getTime() - 3 * 3_600_000) });
    expect(await submit(await form())).toMatchObject({ status: "stored" });
    expect(await codeOf(submit(await form()))).toBe("rate_limited");
    // Yesterday's are another day.
    const tomorrow = new Date(NOW.getTime() + DAY);
    expect(await submit(await form({}, tomorrow), { now: tomorrow })).toMatchObject({ status: "stored" });
  });

  it(`stops at ${CONTACT_GLOBAL_PER_HOUR} an hour from everyone together`, async () => {
    await seed(CONTACT_GLOBAL_PER_HOUR, { ipHash: "someone-else", createdAt: new Date(NOW.getTime() - 30 * 60_000) });
    const err = await submit(await form()).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 429, code: "rate_limited" });
    expect((err as Error).message).toContain(siteConfig.supportEmail);
  });
});

describe("/api/contact", () => {
  const headers = { "sec-fetch-site": "same-origin", "content-type": "application/json", "x-forwarded-for": "198.51.100.7" };
  function post(body: unknown, extra: Record<string, string> = {}) {
    return postContact(
      new Request("http://localhost/api/contact", {
        method: "POST",
        headers: { ...headers, ...extra },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }) as NextRequest,
    );
  }
  /** A form whose token was handed out 10 s ago by the real clock (the route has no `now`). */
  const live = async (over: Record<string, unknown> = {}) => form(over, new Date());

  it("hands out a form token, never cached", async () => {
    const res = await getContact();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(((await res.json()) as { token: string }).token).toMatch(/^v2\.\d+\./);
  });

  it("stores a message and answers { ok: true }; signed out means no account", async () => {
    const res = await post(await live());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const [row] = await rows();
    expect(row).toMatchObject({ userId: null, ipHash: await hashOf("198.51.100.7", new Date()) });
  });

  it("links the signed-in sender's account", async () => {
    signInAs("alice");
    const res = await post(await live());
    expect(res.status).toBe(200);
    expect((await rows())[0]!.userId).toBe(uid("alice"));
    expect(vi.mocked(notifyContactMessage).mock.calls[0]![0]).toMatchObject({ signedIn: true });
  });

  it("answers a honeypot or a too-fast form exactly like a stored one; only the honeypot's is kept, as spam", async () => {
    const trap = await post(await live({ [CONTACT_HONEYPOT_FIELD]: "http://spam.example" }));
    expect(trap.status).toBe(200);
    expect(await trap.json()).toEqual({ ok: true });
    const fast = await post(await live({ formToken: await issueContactFormToken() }));
    expect(await fast.json()).toEqual({ ok: true });
    expect((await rows()).map((r) => r.status)).toEqual(["spam"]);
    expect(notifyContactMessage).not.toHaveBeenCalled();
  });

  it("answers a reused token form_expired, which the page answers with a fresh token", async () => {
    const body = await live();
    expect((await post(body)).status).toBe(200);
    const again = await post(body);
    expect(again.status).toBe(400);
    expect(await again.json()).toMatchObject({ code: "form_expired" });
    expect(await rows()).toHaveLength(1);
  });

  it("reads at most the cap of a chunked body that declares no length", async () => {
    const chunk = new TextEncoder().encode("x".repeat(16 * 1024));
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled > 64) controller.close(); // a megabyte, if it read it all
        else controller.enqueue(chunk);
      },
    });
    const res = await postContact(
      new Request("http://localhost/api/contact", {
        method: "POST",
        headers,
        body: stream,
        duplex: "half",
      } as RequestInit) as NextRequest,
    );
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ code: "payload_too_large" });
    expect(pulled).toBeLessThan(10);
  });

  it("refuses cross-site, unreadable, oversized, invalid and tokenless posts with { error, code }", async () => {
    expect((await post(await live(), { "sec-fetch-site": "cross-site" })).status).toBe(403);

    const garbled = await post("{not json");
    expect(garbled.status).toBe(400);
    expect(await garbled.json()).toMatchObject({ code: "bad_request" });

    expect((await post(await live({ message: "m".repeat(70_000) }))).status).toBe(413);

    const invalid = await post(await live({ email: "nope" }));
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({
      code: "validation_error",
      error: expect.any(String),
      fields: { email: expect.stringMatching(/valid email/) },
    });

    const tokenless = await post(await live({ formToken: undefined }));
    expect(tokenless.status).toBe(400);
    expect(await tokenless.json()).toMatchObject({ code: "form_expired" });
    expect(await rows()).toHaveLength(0);
  });

  it("answers 429 past the per-sender cap", async () => {
    await seed(CONTACT_PER_HOUR, { ipHash: await hashOf("198.51.100.7", new Date()) });
    const res = await post(await live());
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ code: "rate_limited", error: expect.any(String) });
  });
});

describe("the admin's contact inbox", () => {
  it("is a 404 to anyone who isn't a site admin — reads, changes and the actions", async () => {
    await submit(await form());
    const [row] = await rows();
    const someone = { id: uid("alice"), email: "alice@example.com" };
    expect(await codeOf(listContactMessages(someone, {}))).toBe("not_found");
    expect(await codeOf(getContactMessage(someone, row!.id))).toBe("not_found");
    expect(await codeOf(setContactStatus(someone, row!.id, "spam"))).toBe("not_found");
    expect(await codeOf(deleteContactMessage(someone, row!.id))).toBe("not_found");

    signInAs("alice");
    expect(await adminSetContactStatus(row!.id, "spam")).toMatchObject({ ok: false, code: "not_found" });
    expect(await adminDeleteContactMessage(row!.id)).toMatchObject({ ok: false, code: "not_found" });
    expect((await rows())[0]!.status).toBe("new");
  });

  it("lists newest first with the real sender, a 200-character preview, counts per status, 50 a page", async () => {
    await seed(1, { reason: "billing", status: "replied", createdAt: new Date(NOW.getTime() - 120_000) });
    await seed(1, { reason: "press", message: `${"p".repeat(300)}`, createdAt: new Date(NOW.getTime() - 60_000) });
    await submit(await form());

    const res = await listContactMessages(BOSS, { status: "all" });
    expect(res).toMatchObject({ total: 3, page: 1, pageSize: 50, counts: { new: 2, replied: 1, closed: 0, spam: 0 } });
    expect(res.rows.map((r) => r.reason)).toEqual(["enterprise", "press", "billing"]);
    expect(res.rows[0]).toMatchObject({ name: "Asha Rao", email: "Asha.Rao@Example.com", company: "Acme Ltd" });
    expect(res.rows[1]!.preview).toHaveLength(200);
    expect(res.rows[0]).not.toHaveProperty("ipHash");

    expect((await listContactMessages(BOSS, {})).total).toBe(3);
    expect((await listContactMessages(BOSS, { status: "new" })).total).toBe(2);
    expect((await listContactMessages(BOSS, { reason: "billing" })).rows.map((r) => r.status)).toEqual(["replied"]);
    expect((await listContactMessages(BOSS, { status: "new", reason: "billing" })).total).toBe(0);
    expect(await codeOf(listContactMessages(BOSS, { reason: "lunch" as never }))).toBe("validation_error");

    await seed(50, { status: "spam" });
    const p1 = await listContactMessages(BOSS, { status: "spam" });
    const p2 = await listContactMessages(BOSS, { status: "spam", page: 2 });
    expect(p1.rows).toHaveLength(50);
    expect(p2.rows).toHaveLength(0);
    expect(p1.counts.spam).toBe(50);
  });

  it("opens one message in full; null for an unknown or malformed id", async () => {
    await submit(await form());
    const [row] = await rows();
    const m = await getContactMessage(BOSS, row!.id);
    expect(m).toMatchObject({ id: row!.id, message: row!.message, subject: row!.subject, userId: null });
    expect(m).not.toHaveProperty("ipHash");
    expect(await getContactMessage(BOSS, "0195f3a2-0000-7000-8000-000000000000")).toBeNull();
    expect(await getContactMessage(BOSS, "not-an-id")).toBeNull();
  });

  it("sets each status; 404 for an unknown id, a validation error for an unknown status", async () => {
    await submit(await form());
    const [row] = await rows();
    for (const s of ["replied", "closed", "spam"] as const) {
      await setContactStatus(BOSS, row!.id, s);
      expect((await rows())[0]!.status).toBe(s);
    }
    signInAs("boss");
    expect(await adminSetContactStatus(row!.id, "new")).toEqual({ ok: true });
    expect((await rows())[0]!.status).toBe("new");

    expect(await codeOf(setContactStatus(BOSS, "0195f3a2-0000-7000-8000-000000000000", "spam"))).toBe("not_found");
    expect(await codeOf(setContactStatus(BOSS, "nope", "spam"))).toBe("not_found");
    expect(await codeOf(setContactStatus(BOSS, row!.id, "archived" as never))).toBe("validation_error");
  });

  it("deletes for good, audited by id and topic only — never the name or the address", async () => {
    await registerUser("alice");
    await submit(await form(), { userId: uid("alice") });
    const [row] = await rows();

    signInAs("boss");
    expect(await adminDeleteContactMessage(row!.id)).toEqual({ ok: true });
    expect(await rows()).toHaveLength(0);
    const [log] = await db().select().from(adminAuditLog);
    expect(log).toMatchObject({
      adminUserId: BOSS.id,
      action: "delete_contact_message",
      targetUserId: uid("alice"),
      details: { contactMessageId: row!.id, reason: "enterprise", status: "new" },
    });
    expect(JSON.stringify(log)).not.toMatch(/asha/i);

    expect(await codeOf(deleteContactMessage(BOSS, row!.id))).toBe("not_found");
    expect(await codeOf(deleteContactMessage(BOSS, "nope"))).toBe("not_found");
  });
});

describe("retention", () => {
  it("forgets spent form-token ids once their tokens have expired", async () => {
    const used = await form();
    await submit(used);
    const spent = () => db().select().from(opsAlertLog).where(like(opsAlertLog.key, "contact-form:%"));
    expect((await spent()).map((r) => r.key)).toEqual([`contact-form:${formTokenId(used.formToken)}`]);
    // Still needed while the token could be sent again…
    await purgeOldContactMessages(new Date(NOW.getTime() + FORM_TOKEN_TTL_MS - 60_000));
    expect(await spent()).toHaveLength(1);
    // …and gone once it couldn't. Alert keys are never touched.
    await db().insert(opsAlertLog).values({ key: "error:test.kept", lastSentAt: new Date(NOW.getTime() - 30 * DAY) });
    await purgeOldContactMessages(new Date(NOW.getTime() + FORM_TOKEN_TTL_MS + 2 * 60_000));
    expect(await spent()).toHaveLength(0);
    expect((await db().select().from(opsAlertLog)).map((r) => r.key)).toEqual(["error:test.kept"]);
  });

  it("deletes contact messages after 730 days and clears sender hashes after 2", async () => {
    const ago = (days: number) => new Date(NOW.getTime() - days * DAY);
    await seed(1, { subject: "ancient", ipHash: "h1", createdAt: ago(731) });
    await seed(1, { subject: "old", ipHash: "h2", createdAt: ago(729) });
    await seed(1, { subject: "last week", ipHash: "h3", createdAt: ago(3) });
    await seed(1, { subject: "today", ipHash: "h4", createdAt: ago(0.1) });

    expect(await purgeOldContactMessages(NOW)).toEqual({ deleted: 1, hashesCleared: 2 });
    const left = Object.fromEntries((await rows()).map((r) => [r.subject, r.ipHash]));
    expect(left).toEqual({ old: null, "last week": null, today: "h4" });
    expect(await purgeOldContactMessages(NOW)).toEqual({ deleted: 0, hashesCleared: 0 });
  });

  it(`deletes feedback after ${FEEDBACK_RETENTION_DAYS} days, with its screenshots`, async () => {
    await registerUser("alice");
    const at = (days: number) => new Date(NOW.getTime() - days * DAY);
    await db().insert(feedback).values([
      { userId: uid("alice"), message: "old with shot", screenshotKey: "feedback/a/old.png", createdAt: at(800) },
      { userId: uid("alice"), message: "old without", createdAt: at(731) },
      { userId: uid("alice"), message: "recent", screenshotKey: "feedback/a/new.png", createdAt: at(10) },
    ]);
    expect(await purgeOldFeedback(NOW)).toEqual({ deleted: 2, screenshots: 1 });
    expect(deleteObjects).toHaveBeenCalledWith(["feedback/a/old.png"]);
    expect((await db().select().from(feedback)).map((f) => f.message)).toEqual(["recent"]);
  });

  it("runs from a cron route that's a 404 without a run's token", async () => {
    const url = "https://spendchat.app/api/internal/cron/message-retention";
    expect((await cronPost(new Request(url, { method: "POST" }))).status).toBe(404);
    expect(cronGet().status).toBe(404);
    expect(cronDelete().status).toBe(404);
    const token = issueCronToken();
    try {
      const res = await cronPost(new Request(url, { method: "POST", headers: { [CRON_TOKEN_HEADER]: token } }));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        ok: true,
        contact: { deleted: 0, hashesCleared: 0 },
        feedback: { deleted: 0, screenshots: 0 },
        mcp: { activity: 0, sessions: 0, uploadTickets: 0, dailyUsage: 0, connections: 0 },
        students: 0,
        studentApplications: { expired: 0, photos: 0, deleted: 0 },
        studentCodes: { tried: 0, approved: 0 },
      });
    } finally {
      revokeCronToken(token);
    }
  });
});

describe("account deletion", () => {
  it("keeps the person's contact messages but unlinks them from the account", async () => {
    await bootstrapUser("alice");
    await registerUser("bob");
    await submit(await form(), { userId: uid("alice") });
    await submit(await form(), { userId: uid("bob"), ip: "198.51.100.30" });

    await deleteAccount(uid("alice"), "DELETE");
    const byName = (await rows()).map((r) => r.userId).sort();
    expect(byName).toEqual([null, uid("bob")].sort());
  });
});

