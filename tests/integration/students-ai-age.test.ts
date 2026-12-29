import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/dodo", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/dodo")>();
  return {
    ...actual,
    createDiscount: vi.fn(),
    listDiscounts: vi.fn(async () => []),
    getDiscount: vi.fn(),
    deleteDiscount: vi.fn(async () => {}),
  };
});

import { renderToStaticMarkup } from "react-dom/server";
import { eq } from "drizzle-orm";
import { adminAuditLog, studentVerifications, users } from "@/db/schema";
import { askAi } from "@/actions/ai-chat";
import { POST as answerAgeRoute } from "@/app/api/v1/me/age/route";
import { GET as meRoute } from "@/app/api/v1/me/route";
import StudentPage, { metadata } from "@/app/(marketing)/student/page";
import * as dodo from "@/lib/dodo";
import { setAgeGroup } from "@/lib/ai-age";
import { chargeAiChat, chargeAiParse } from "@/lib/ai-quota";
import { ApiError } from "@/lib/errors";
import { STUDENT_RECORD_YEARS } from "@/lib/students";
import * as admin from "@/services/admin";
import { deleteAccount } from "@/services/settings";
import { findStudentRecord, listStudentRecords, purgeStudentRecords } from "@/services/students";
import { PRODUCTS, configureBilling } from "./helpers/billing";
import { bootstrapUser, registerUser, workspaceIdOf } from "./helpers/seed";
import { setSession, signInAs, uid } from "./helpers/session";
import { getTestDb } from "./helpers/test-db";
import { apiReq, jsonBody } from "./api/helpers";

/**
 * Two rules from 2026-12-29: the AI features are for adults only (Google's
 * Gemini terms bar under-18s — `lib/ai-age.ts`), and the student discount is
 * once per person, ever, kept in `student_verifications` (`services/students.ts`),
 * plus the /student page that explains it.
 */

const db = () => getTestDb();
const BOSS = { id: "", email: "boss@example.com" };

async function codeOf(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (err) {
    return err instanceof ApiError ? err.code : String(err);
  }
}

async function unanswered(alias: string): Promise<string> {
  signInAs(alias);
  await bootstrapUser(alias);
  await db().update(users).set({ ageGroup: null, ageGroupAt: null }).where(eq(users.id, uid(alias)));
  return workspaceIdOf(alias);
}

beforeEach(async () => {
  process.env.ADMIN_EMAILS = "boss@example.com";
  await registerUser("boss");
  BOSS.id = uid("boss");
});

afterEach(() => setSession(null));

describe("AI features are for adults only", () => {
  it("asks first, refuses under-18s before anything is charged, and lets adults through", async () => {
    const W = await unanswered("kid");
    expect(await codeOf(chargeAiParse(uid("kid"), W))).toBe("ai_age_required");
    expect(await askAi({ question: "How much did I spend?" })).toMatchObject({ ok: false, code: "ai_age_required" });

    await setAgeGroup(uid("kid"), { adult: false });
    expect(await codeOf(chargeAiChat(uid("kid"), W))).toBe("ai_age_restricted");
    // Sample answers (no model in tests) are never charged, so Ask checks too.
    expect(await askAi({ question: "How much did I spend?" })).toMatchObject({ ok: false, code: "ai_age_restricted" });

    await setAgeGroup(uid("kid"), { adult: true });
    expect((await chargeAiParse(uid("kid"), W)).units).toBe(1);
    expect(await askAi({ question: "How much did I spend?" })).toMatchObject({ ok: true });
    const [row] = await db().select({ ageGroup: users.ageGroup, at: users.ageGroupAt }).from(users).where(eq(users.id, uid("kid")));
    expect(row).toMatchObject({ ageGroup: "adult" });
    expect(row!.at).toBeInstanceOf(Date);
  });

  it("is answered through the API and read back on /me", async () => {
    await unanswered("teen");
    let me = await (await meRoute(apiReq("/api/v1/me"))).json();
    expect(me.data.user.ageGroup).toBeNull();

    const bad = await answerAgeRoute(apiReq("/api/v1/me/age", { method: "POST", body: jsonBody({ adult: "yes" }) }));
    expect(bad.status).toBe(422);

    const ok = await answerAgeRoute(apiReq("/api/v1/me/age", { method: "POST", body: jsonBody({ adult: false }) }));
    expect(ok.status).toBe(200);
    expect((await ok.json()).data).toEqual({ ageGroup: "minor" });
    me = await (await meRoute(apiReq("/api/v1/me"))).json();
    expect(me.data.user.ageGroup).toBe("minor");
  });
});

describe("the student discount record", () => {
  const studentCode = {
    discount_id: "dsc_student",
    code: "STUDENT40",
    type: "percentage",
    amount: 4000,
    times_used: 0,
    usage_limit: 1,
    restricted_to: [PRODUCTS.plus_yearly, PRODUCTS.pro_yearly],
    subscription_cycles: 1,
    metadata: { app: "spendchat" },
    created_at: "2027-01-02T00:00:00Z",
  };
  const form = (student: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
    percent: 40,
    cycles: 1,
    plans: ["plus", "pro"],
    periods: ["yearly"],
    usageLimit: 1,
    lastDay: null,
    name: "Student",
    student,
    ...over,
  });

  it("records the student with the code, and refuses a second code for either address", async () => {
    configureBilling();
    await bootstrapUser("ana");
    vi.mocked(dodo.createDiscount).mockReset().mockResolvedValueOnce(studentCode);

    await admin.createDiscount(
      BOSS,
      form({ email: " Ana@College.EDU ", accountEmail: "ana@example.com", proof: "college_email" }),
    );
    // A student's code moves with them between Plus and Pro.
    expect(vi.mocked(dodo.createDiscount).mock.calls[0]![1]).toMatchObject({ preserve_on_plan_change: true });
    const record = await findStudentRecord(["ana@college.edu"]);
    expect(record).toMatchObject({
      email: "ana@college.edu",
      accountEmail: "ana@example.com",
      userId: uid("ana"),
      proof: "college_email",
      percent: 40,
      discountId: "dsc_student",
      verifiedBy: uid("boss"),
    });
    // The audit log traces it by id — never by address.
    const [audit] = await db().select().from(adminAuditLog).where(eq(adminAuditLog.action, "create_discount"));
    expect(audit!.details).toMatchObject({ student: true, proof: "college_email", studentRecordId: record!.id });
    expect(JSON.stringify(audit!.details)).not.toContain("@");

    // Once per person: the account email as the proof address, or the proof
    // address in a new account, are both refused before the provider is asked.
    expect(await codeOf(admin.createDiscount(BOSS, form({ email: "ana@example.com", proof: "student_id" })))).toBe("conflict");
    expect(
      await codeOf(admin.createDiscount(BOSS, form({ email: "new@mail.com", accountEmail: "ANA@college.edu", proof: "student_id" }))),
    ).toBe("conflict");
    expect(vi.mocked(dodo.createDiscount)).toHaveBeenCalledTimes(1);

    // A student's code is single-use.
    expect(
      await codeOf(admin.createDiscount(BOSS, form({ email: "ben@college.edu", proof: "college_email" }, { usageLimit: 5 }))),
    ).toBe("bad_request");

    expect((await listStudentRecords(BOSS)).map((r) => r.email)).toEqual(["ana@college.edu"]);
    expect(await codeOf(listStudentRecords({ id: uid("ana"), email: "ana@example.com" }))).toBe("not_found");
  });

  it("outlives the account, and is swept after the keeping period", async () => {
    configureBilling();
    await bootstrapUser("cam");
    vi.mocked(dodo.createDiscount).mockReset().mockResolvedValueOnce({ ...studentCode, discount_id: "dsc_cam" });
    await admin.createDiscount(BOSS, form({ email: "cam@example.com", proof: "student_id" }));

    await deleteAccount(uid("cam"), "DELETE");
    const kept = await findStudentRecord(["cam@example.com"]);
    expect(kept).toMatchObject({ email: "cam@example.com", userId: null });

    const old = new Date();
    old.setUTCFullYear(old.getUTCFullYear() - STUDENT_RECORD_YEARS - 1);
    await db().insert(studentVerifications).values({ email: "old@college.edu", proof: "college_email", percent: 60, createdAt: old });
    expect(await purgeStudentRecords()).toBe(1);
    expect(await findStudentRecord(["old@college.edu"])).toBeNull();
    expect(await findStudentRecord(["cam@example.com"])).not.toBeNull();
  });
});

describe("the /student page", () => {
  it("is indexable at /student and explains the offer, the rules and the prices", async () => {
    expect(metadata.alternates?.canonical).toBe("/student");
    expect(String(metadata.title)).toBe("Student Discount: 40% Off Plus and Pro for a Year");

    const page = renderToStaticMarkup(await StudentPage());
    expect(page.match(/<h1/g)).toHaveLength(1);
    expect(page).toContain("Student discount: 40% off SpendChat for a year");
    // One flat rate: no dated 60% offer anywhere on the page.
    expect(page).not.toContain("60%");
    expect(page).not.toContain("2027");
    expect(page).toContain("FAQPage");
    expect(page).toContain("Who can get it");
    expect(page).toContain("How to get your code");
    expect(page).toContain("The rules in short");
    expect(page).toMatch(/<ul[^>]*list-disc/);
    expect(page).toContain("18 or older");
    // Students apply with the form (through sign-in), never by email.
    expect(page).toContain('href="/sign-in?next=%2Fapp%2Fstudent"');
    expect(page).not.toContain("mailto:");
    expect(page).toContain("JetBrains");
    // Prices in the visitor's currency (USD without a country in tests).
    expect(page).toContain("Prices in USD");
  });
});
