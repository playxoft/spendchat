import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  adminAuditLog,
  billingRequestLog,
  planGrants,
  promoCodes,
  workspaceMembers,
  workspaceSubscriptions,
  workspaces,
} from "@/db/schema";
import * as dodo from "@/lib/dodo";
import { isAdminEmail, parseAdminEmails, requireAdminPage, viewerIsAdmin } from "@/lib/admin";
import { CRON_TOKEN_HEADER, issueCronToken, revokeCronToken } from "@/lib/cron-token";
import { getWorkspaceEntitlements } from "@/lib/entitlements";
import { ApiError } from "@/lib/errors";
import { normalizePromoCode, promoCodeHash } from "@/lib/promo-codes";
import { TRIAL_DAYS } from "@/lib/pricing";
import {
  adminCreateDiscount,
  adminCreatePromoCode,
  adminDeleteDiscount,
  adminDisablePromoCode,
  adminGrantPlan,
  adminRevokeGrant,
} from "@/actions/admin";
import { redeemPromoCode as redeemAction } from "@/actions/billing";
import * as admin from "@/services/admin";
import * as billing from "@/services/billing";
import { CODE_ATTEMPTS_PER_HOUR } from "@/services/billing";
import { redeemPromoCode } from "@/services/promo-codes";
import { settleEndedGrants } from "@/services/workspace-plan";
import { POST as cronPost, GET as cronGet } from "@/app/api/internal/cron/plan-grants/route";
import {
  PRODUCTS,
  configureBilling,
  deliver,
  latestSession,
  paymentData,
  subscriptionData,
  unconfigureBilling,
  workspaceRow,
} from "./helpers/billing";
import { bootstrapUser, registerUser, setWorkspacePlan, workspaceIdOf } from "./helpers/seed";
import { setSession, signInAs, uid } from "./helpers/session";
import { getTestDb } from "./helpers/test-db";

vi.mock("@/lib/dodo", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/dodo")>();
  let n = 0;
  return {
    ...actual,
    createCheckoutSession: vi.fn(async () => {
      n += 1;
      return { sessionId: `cks_pg_${n}`, checkoutUrl: `https://test.checkout.dodopayments.com/session/cks_pg_${n}` };
    }),
    changePlan: vi.fn(async () => {}),
    cancelScheduledPlanChange: vi.fn(async () => {}),
    updateSubscription: vi.fn(async () => {}),
    createPortalSession: vi.fn(async () => "https://portal"),
    getSubscription: vi.fn(),
    getPayment: vi.fn(async () => {
      throw new Error("offline");
    }),
    createDiscount: vi.fn(),
    listDiscounts: vi.fn(),
    getDiscount: vi.fn(),
    deleteDiscount: vi.fn(async () => {}),
  };
});

/**
 * Plans given away — by a site admin (`/admin`) or a promo code — and how
 * they sit beside billing: the workspace's plan is the higher of what it pays
 * for and what it was given, the webhook can't undo a grant, a grant doesn't
 * cost the first paid plan its trial (B1), and an ended grant is settled by
 * the daily sweep. Also the admin gate, promo-code rules, provider discount
 * codes and the audit trail.
 */

const db = () => getTestDb();
const BOSS = { id: "", email: "boss@example.com" };

async function ownWorkspace(alias = "own"): Promise<string> {
  signInAs(alias);
  await bootstrapUser(alias);
  return workspaceIdOf(alias);
}

/** Open a plan checkout for W and activate it through the webhook, as the provider would. */
async function activePlan(W: string, plan: "plus" | "pro" = "plus", sub = `sub_${W.slice(-8)}`): Promise<string> {
  await billing.startCheckout(uid("own"), W, { item: "plan", plan, period: "yearly", currency: "INR" }, { country: "IN" });
  const session = await latestSession(W);
  await deliver("payment.succeeded", paymentData({ subscription_id: sub, checkout_session_id: session.sessionId, total_amount: 0 }));
  const res = await deliver(
    "subscription.active",
    subscriptionData({ subscription_id: sub, product_id: PRODUCTS[`${plan}_yearly`], trial_period_days: 21 }),
  );
  expect(res.status).toBe(200);
  return sub;
}

async function codeOf(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (err) {
    return err instanceof ApiError ? err.code : String(err);
  }
}

async function makeCode(over: Record<string, unknown> = {}): Promise<string> {
  const res = await admin.createPromoCode(BOSS, { plan: "plus", durationDays: 90, maxRedemptions: 10, ...over });
  return res.code;
}

beforeEach(async () => {
  process.env.ADMIN_EMAILS = "Boss@Example.com, someone@else.org";
  await registerUser("boss");
  BOSS.id = uid("boss");
});

afterEach(() => {
  setSession(null);
});

afterAll(() => {
  delete process.env.ADMIN_EMAILS;
  unconfigureBilling();
});

describe("site admins", () => {
  it("are the ADMIN_EMAILS list, case-insensitive; unset is nobody", () => {
    expect([...parseAdminEmails(" a@x.com,B@y.com  c@z.com junk ")]).toEqual(["a@x.com", "b@y.com", "c@z.com"]);
    expect(isAdminEmail("BOSS@example.com")).toBe(true);
    expect(isAdminEmail("own@example.com")).toBe(false);
    expect(isAdminEmail(null)).toBe(false);
    expect(isAdminEmail("boss@example.com", "")).toBe(false);
  });

  it("see the admin page; to everyone else it's a 404", async () => {
    signInAs("boss");
    expect((await requireAdminPage()).email).toBe("boss@example.com");
    expect(await viewerIsAdmin()).toBe(true);

    signInAs("own");
    await expect(requireAdminPage()).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
    expect(await viewerIsAdmin()).toBe(false);
    setSession(null);
    await expect(requireAdminPage()).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
  });

  it("are the only ones the admin services and actions answer — 404 for anyone else", async () => {
    const W = await ownWorkspace();
    const notAdmin = { id: uid("own"), email: "own@example.com" };
    for (const call of [
      admin.searchAccounts(notAdmin, "own@example.com"),
      admin.listWorkspaceGrants(notAdmin, W),
      admin.grantPlan(notAdmin, { workspaceId: W, plan: "pro", durationDays: null }),
      admin.revokeGrant(notAdmin, W),
      admin.createPromoCode(notAdmin, { plan: "pro", durationDays: null, maxRedemptions: 1 }),
      admin.listPromoCodes(notAdmin),
      admin.disablePromoCode(notAdmin, W),
      admin.listDiscounts(notAdmin),
      admin.createDiscount(notAdmin, {}),
      admin.deleteDiscount(notAdmin, "dsc_1"),
      admin.listActivity(notAdmin),
    ]) {
      expect(await codeOf(call)).toBe("not_found");
    }
    const res = await adminGrantPlan({ workspaceId: W, plan: "pro", durationDays: null });
    expect(res).toMatchObject({ ok: false, code: "not_found" });
    expect((await workspaceRow(W)).plan).toBe("free");
  });
});

describe("admin grants", () => {
  it("give a workspace a plan with no card — limits, audit and all — and revoking takes it back", async () => {
    const W = await ownWorkspace();
    signInAs("boss");
    const res = await adminGrantPlan({ workspaceId: W, plan: "pro", durationDays: 30, note: "beta tester" });
    expect(res).toMatchObject({ ok: true, plan: "pro" });
    expect(res.ok && res.endsAt).toBeTruthy();
    expect((await workspaceRow(W)).plan).toBe("pro");
    expect((await getWorkspaceEntitlements(W)).plan).toBe("pro");
    const [g] = await db().select().from(planGrants).where(eq(planGrants.workspaceId, W));
    expect(g).toMatchObject({ plan: "pro", source: "admin", grantedByUserId: uid("boss"), note: "beta tester", revokedAt: null });

    const revoked = await adminRevokeGrant(g!.id);
    expect(revoked).toMatchObject({ ok: true, plan: "free" });
    expect((await workspaceRow(W)).plan).toBe("free");
    // Revoking again changes nothing and records nothing.
    await admin.revokeGrant(BOSS, g!.id);
    const actions = (await db().select().from(adminAuditLog)).map((r) => r.action).sort();
    expect(actions).toEqual(["grant_plan", "revoke_grant"]);
    expect(await codeOf(admin.revokeGrant(BOSS, "018f0000-0000-7000-8000-000000000000"))).toBe("not_found");
  });

  it("a missing or malformed body is a validation error, not a crash", async () => {
    signInAs("boss");
    for (const input of [null, undefined, "x", 42, {}, { workspaceId: 7, plan: "pro" }, { workspaceId: "not-a-uuid", plan: "pro" }]) {
      const res = await adminGrantPlan(input as never);
      expect(res, JSON.stringify(input)).toMatchObject({ ok: false, code: "validation_error" });
    }
  });

  it("a second admin grant replaces the first; a missing workspace is a 404", async () => {
    const W = await ownWorkspace();
    await admin.grantPlan(BOSS, { workspaceId: W, plan: "pro", durationDays: null });
    await admin.grantPlan(BOSS, { workspaceId: W, plan: "plus", durationDays: 10 });
    const rows = await db().select().from(planGrants).where(eq(planGrants.workspaceId, W));
    expect(rows.filter((r) => !r.revokedAt).map((r) => r.plan)).toEqual(["plus"]);
    expect((await workspaceRow(W)).plan).toBe("plus");
    expect(
      await codeOf(admin.grantPlan(BOSS, { workspaceId: "018f0000-0000-7000-8000-000000000000", plan: "pro", durationDays: 1 })),
    ).toBe("not_found");
  });

  it("sit beside a paid plan: the higher wins, and the subscription ending leaves the grant's plan", async () => {
    configureBilling();
    const W = await ownWorkspace();
    const sub = await activePlan(W, "plus");
    expect((await workspaceRow(W)).plan).toBe("plus");

    await admin.grantPlan(BOSS, { workspaceId: W, plan: "pro", durationDays: null });
    expect((await workspaceRow(W)).plan).toBe("pro");

    // The webhook settles the workspace — and keeps the grant.
    await deliver("subscription.cancelled", subscriptionData({ subscription_id: sub, status: "cancelled" }));
    expect((await workspaceRow(W)).plan).toBe("pro");

    const [g] = await db().select().from(planGrants).where(eq(planGrants.workspaceId, W));
    await admin.revokeGrant(BOSS, g!.id);
    expect((await workspaceRow(W)).plan).toBe("free");
  });

  it("aren't orphans: the webhook's safety net settles an unbacked plan to the grant, not to Free", async () => {
    configureBilling();
    const W = await ownWorkspace();
    await admin.grantPlan(BOSS, { workspaceId: W, plan: "plus", durationDays: null });
    // A paid plan nothing backs (its rows were lost) on top of the grant.
    await setWorkspacePlan(W, "pro");
    const res = await deliver("subscription.active", subscriptionData({ subscription_id: "sub_ghost", workspaceId: W }));
    expect(res.status).toBe(503);
    expect((await workspaceRow(W)).plan).toBe("plus");
    // And a workspace already on its grant's plan is left alone.
    await deliver("subscription.active", subscriptionData({ subscription_id: "sub_ghost2", workspaceId: W }));
    expect((await workspaceRow(W)).plan).toBe("plus");
  });

  it("B1: a given plan doesn't cost the workspace its first paid plan's trial", async () => {
    configureBilling();
    const W = await ownWorkspace();
    await admin.grantPlan(BOSS, { workspaceId: W, plan: "plus", durationDays: 30 });
    const order = await billing.buildCheckoutOrder(uid("own"), W, { item: "plan", plan: "pro", period: "yearly", currency: "INR" }, { country: "IN" });
    expect(order.line).toMatchObject({ kind: "plan", trialDays: TRIAL_DAYS });
    // The checkout page asks the same question the same way, so it shows the trial that's charged.
    const basis = await billing.trialBasisFor(W, (await workspaceRow(W)).plan);
    expect(basis).toBe("free");
    expect(await billing.trialDaysForPurchase(uid("own"), W, basis)).toBe(TRIAL_DAYS);
    await billing.startCheckout(uid("own"), W, { item: "plan", plan: "pro", period: "yearly", currency: "INR" }, { country: "IN" });
    expect((await latestSession(W)).trialDays).toBe(TRIAL_DAYS);

    // A plan that isn't explained by a grant is judged as before (no trial on top of it).
    const W2 = await ownWorkspace("two");
    await setWorkspacePlan(W2, "plus");
    signInAs("two");
    expect(await billing.trialBasisFor(W2, "plus")).toBe("plus");
    const order2 = await billing.buildCheckoutOrder(uid("two"), W2, { item: "plan", plan: "pro", period: "yearly", currency: "INR" }, { country: "IN" });
    expect(order2.line).toMatchObject({ trialDays: 0 });
  });

  it("don't keep the return page waiting when they sit above the subscription", async () => {
    configureBilling();
    const W = await ownWorkspace();
    const sub = await activePlan(W, "plus");
    await admin.grantPlan(BOSS, { workspaceId: W, plan: "pro", durationDays: null });
    expect((await workspaceRow(W)).plan).toBe("pro");

    // The checkout's return page: the Plus subscription is live, the workspace is on Pro.
    expect(await billing.checkoutReturnStatus(uid("own"), W)).toMatchObject({ state: "done", item: "plan", plan: "pro" });

    // A downgrade to monthly, scheduled and then landed at renewal: done once the subscription is on it.
    const change = await billing.changePlan(uid("own"), W, { plan: "plus", period: "monthly" });
    expect(change.kind).toBe("downgrade");
    const target = { plan: "plus", period: "monthly" };
    expect(await billing.checkoutReturnStatus(uid("own"), W, target)).toEqual({ state: "waiting", item: "plan" });
    await deliver("subscription.plan_changed", subscriptionData({ subscription_id: sub, product_id: PRODUCTS.plus_monthly }));
    expect(await billing.checkoutReturnStatus(uid("own"), W, target)).toMatchObject({ state: "done", item: "plan", plan: "pro" });
    expect((await workspaceRow(W)).plan).toBe("pro");
  });

  it("end on their own: the daily sweep settles grants that ran out (and only once)", async () => {
    const W = await ownWorkspace();
    await admin.grantPlan(BOSS, { workspaceId: W, plan: "pro", durationDays: 30 });
    expect(await settleEndedGrants()).toEqual({ checked: 0, changed: 0, failed: 0 });
    await db()
      .update(planGrants)
      .set({ endsAt: new Date(Date.now() - 60_000) })
      .where(eq(planGrants.workspaceId, W));
    expect(await settleEndedGrants()).toEqual({ checked: 1, changed: 1, failed: 0 });
    expect((await workspaceRow(W)).plan).toBe("free");
    expect(await settleEndedGrants()).toEqual({ checked: 1, changed: 0, failed: 0 });
  });

  it("the sweep's cron route is a 404 without a run's token, and runs with one", async () => {
    expect((await cronPost(new Request("https://spendchat.app/api/internal/cron/plan-grants", { method: "POST" }))).status).toBe(404);
    expect(cronGet().status).toBe(404);
    const token = issueCronToken();
    try {
      const res = await cronPost(
        new Request("https://spendchat.app/api/internal/cron/plan-grants", {
          method: "POST",
          headers: { [CRON_TOKEN_HEADER]: token },
        }),
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ ok: true, checked: 0 });
    } finally {
      revokeCronToken(token);
    }
  });

  it("show on Settings → Billing, best grant first", async () => {
    const W = await ownWorkspace();
    await admin.grantPlan(BOSS, { workspaceId: W, plan: "plus", durationDays: null });
    const code = await makeCode({ plan: "pro", durationDays: 30 });
    // Plus is below Pro, so the Pro code is still worth redeeming.
    await redeemPromoCode(uid("own"), W, { code });
    const overview = await billing.getBillingOverview(uid("own"));
    expect(overview.workspaces[0]!.grant).toMatchObject({ plan: "pro", source: "code" });
    expect(billing.bestGrant([
      { plan: "plus", endsAt: "2027-01-01T00:00:00.000Z", source: "code" },
      { plan: "plus", endsAt: null, source: "admin" },
      { plan: "plus", endsAt: "2028-01-01T00:00:00.000Z", source: "code" },
    ])).toMatchObject({ endsAt: null });
    expect(billing.bestGrant([])).toBeNull();
  });
});

describe("promo codes", () => {
  it("are looked up by hash, shown again to site admins, and redeemed by a workspace admin for a plan with no card", async () => {
    signInAs("boss");
    const made = await adminCreatePromoCode({ plan: "plus", durationDays: 90, maxRedemptions: 5, note: "launch" });
    expect(made.ok).toBe(true);
    const code = made.ok ? made.code : "";
    const [row] = await db().select().from(promoCodes);
    expect(row!.codeHash).toBe(await promoCodeHash(normalizePromoCode(code)!));
    // Not in the clear anywhere in the row: the sealed copy is ciphertext.
    expect(JSON.stringify(row)).not.toContain(code.replace(/-/g, ""));
    expect(row!.codeSealed).toMatch(/^v1\./);
    // …but the admin list shows the code as it was made.
    expect((await admin.listPromoCodes(BOSS))[0]).toMatchObject({ code, plan: "plus", redemptions: 0, state: "active", note: "launch" });

    const W = await ownWorkspace();
    const res = await redeemAction(W, { code: code.toLowerCase() });
    expect(res).toMatchObject({ ok: true, workspaceId: W, plan: "plus" });
    expect((await workspaceRow(W)).plan).toBe("plus");
    expect((await admin.listPromoCodes(BOSS))[0]!.redemptions).toBe(1);
  });

  it("are once per workspace and once per person; other people can use them up to the cap", async () => {
    const code = await makeCode({ maxRedemptions: 2 });
    const W = await ownWorkspace();
    await redeemPromoCode(uid("own"), W, { code });
    expect(await codeOf(redeemPromoCode(uid("own"), W, { code }))).toBe("promo_code_used");

    // The same person, another workspace of theirs: still used.
    await setWorkspacePlan(W, "pro");
    const [other] = await db()
      .insert(workspaces)
      .values({ name: "Second", ownerId: uid("own"), organizationId: (await workspaceRow(W)).organizationId })
      .returning();
    await db().insert(workspaceMembers).values({ workspaceId: other!.id, userId: uid("own"), role: "admin" });
    expect(await codeOf(redeemPromoCode(uid("own"), other!.id, { code }))).toBe("promo_code_used");

    const M = await ownWorkspace("mate");
    await redeemPromoCode(uid("mate"), M, { code });
    const T = await ownWorkspace("third");
    expect(await codeOf(redeemPromoCode(uid("third"), T, { code }))).toBe("promo_code_invalid");
  });

  it("are refused when disabled, past their last day, or not a code at all — the same answer each time", async () => {
    const W = await ownWorkspace();
    const disabled = await makeCode();
    const [row] = await db().select({ id: promoCodes.id }).from(promoCodes);
    signInAs("boss");
    expect(await adminDisablePromoCode(row!.id)).toEqual({ ok: true });
    await admin.disablePromoCode(BOSS, row!.id); // twice is fine
    expect(await codeOf(admin.disablePromoCode(BOSS, "018f0000-0000-7000-8000-000000000000"))).toBe("not_found");
    expect(await codeOf(redeemPromoCode(uid("own"), W, { code: disabled }))).toBe("promo_code_invalid");

    const old = await makeCode({ lastDay: "2020-01-01" });
    expect(await codeOf(redeemPromoCode(uid("own"), W, { code: old }))).toBe("promo_code_invalid");
    expect(await codeOf(redeemPromoCode(uid("own"), W, { code: "!!" }))).toBe("promo_code_invalid");
    expect(await codeOf(redeemPromoCode(uid("own"), W, { code: "NOSUCHCODE" }))).toBe("promo_code_invalid");
    expect(await codeOf(redeemPromoCode(uid("own"), W, { code: "x".repeat(65) }))).toBe("validation_error");
    expect((await workspaceRow(W)).plan).toBe("free");
  });

  it("aren't for a workspace that pays, or is already on the plan, or for someone who isn't its admin", async () => {
    configureBilling();
    const code = await makeCode({ plan: "plus" });
    const W = await ownWorkspace();
    await registerUser("mate");
    await db().insert(workspaceMembers).values({ workspaceId: W, userId: uid("mate"), role: "editor" });
    expect(await codeOf(redeemPromoCode(uid("mate"), W, { code }))).toBe("forbidden");

    await admin.grantPlan(BOSS, { workspaceId: W, plan: "pro", durationDays: null });
    expect(await codeOf(redeemPromoCode(uid("own"), W, { code }))).toBe("promo_code_not_needed");
    // Decided before the code is looked up: a made-up code gets the same answer.
    expect(await codeOf(redeemPromoCode(uid("own"), W, { code: "NOSUCHCODE" }))).toBe("promo_code_not_needed");

    const P = await ownWorkspace("payer");
    signInAs("payer");
    await billing.startCheckout(uid("payer"), P, { item: "plan", plan: "plus", period: "yearly", currency: "INR" }, { country: "IN" });
    const session = await latestSession(P);
    await deliver("payment.succeeded", paymentData({ subscription_id: "sub_payer", checkout_session_id: session.sessionId }));
    await deliver("subscription.active", subscriptionData({ subscription_id: "sub_payer", product_id: PRODUCTS.plus_yearly }));
    const pro = await makeCode({ plan: "pro" });
    expect(await codeOf(redeemPromoCode(uid("payer"), P, { code: pro }))).toBe("promo_code_not_needed");
    expect(await codeOf(redeemPromoCode(uid("payer"), P, { code: "NOSUCHCODE" }))).toBe("promo_code_not_needed");
  });

  it("aren't refused by a grant that ended before the sweep, or by a checkout nobody finished", async () => {
    // A grant that ran out a minute ago, its plan not yet settled by the daily sweep.
    const W = await ownWorkspace();
    await admin.grantPlan(BOSS, { workspaceId: W, plan: "plus", durationDays: 30 });
    await db()
      .update(planGrants)
      .set({ endsAt: new Date(Date.now() - 60_000) })
      .where(eq(planGrants.workspaceId, W));
    expect((await workspaceRow(W)).plan).toBe("plus");
    const code = await makeCode({ plan: "plus", maxRedemptions: 5 });
    expect(await redeemPromoCode(uid("own"), W, { code })).toMatchObject({ plan: "plus" });
    expect((await workspaceRow(W)).plan).toBe("plus");

    // A `pending` subscription holds the place for a day, then doesn't (as at checkout).
    const P = await ownWorkspace("pend");
    await db().insert(workspaceSubscriptions).values({
      workspaceId: P,
      buyerUserId: uid("pend"),
      customerId: "cus_pend",
      subscriptionId: "sub_pend",
      productId: PRODUCTS.plus_yearly,
      plan: "plus",
      period: "yearly",
      currency: "INR",
      status: "pending",
    });
    expect(await codeOf(redeemPromoCode(uid("pend"), P, { code }))).toBe("promo_code_not_needed");
    await db()
      .update(workspaceSubscriptions)
      .set({ createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) })
      .where(eq(workspaceSubscriptions.subscriptionId, "sub_pend"));
    expect(await redeemPromoCode(uid("pend"), P, { code })).toMatchObject({ workspaceId: P, plan: "plus" });
    expect((await workspaceRow(P)).plan).toBe("plus");
  });

  it("custom codes ignore case and hyphens, must be unique, and must look like a code", async () => {
    signInAs("boss");
    const made = await adminCreatePromoCode({ code: "friends-26", plan: "pro", durationDays: null, maxRedemptions: 1 });
    expect(made).toMatchObject({ ok: true, code: "FRIENDS-26" });
    expect(await codeOf(admin.createPromoCode(BOSS, { code: "FRIENDS26", plan: "plus", durationDays: 1, maxRedemptions: 1 }))).toBe("conflict");
    expect(await codeOf(admin.createPromoCode(BOSS, { code: "a!", plan: "plus", durationDays: 1, maxRedemptions: 1 }))).toBe("bad_request");
    const W = await ownWorkspace();
    await redeemPromoCode(uid("own"), W, { code: "Friends 26" });
    expect((await workspaceRow(W)).plan).toBe("pro");
    expect((await db().select().from(planGrants))[0]!.endsAt).toBeNull();
  });

  it("C8: tries are capped per person per hour, right or wrong — and don't use up their billing actions", async () => {
    const W = await ownWorkspace();
    for (let i = 0; i < CODE_ATTEMPTS_PER_HOUR; i++) {
      expect(await codeOf(redeemPromoCode(uid("own"), W, { code: `WRONG${i}` }))).toBe("promo_code_invalid");
    }
    expect(await codeOf(redeemPromoCode(uid("own"), W, { code: "WRONGAGAIN" }))).toBe("rate_limited");
    const logged = await db().select().from(billingRequestLog).where(eq(billingRequestLog.userId, uid("own")));
    expect(logged).toHaveLength(CODE_ATTEMPTS_PER_HOUR);
    await expect(billing.reserveBillingCall(uid("own"), "startCheckout")).resolves.toBeUndefined();
  });
});

describe("finding accounts and the activity log", () => {
  it("finds an account by email, name, account id or workspace id, with its workspaces, plans and grants", async () => {
    const W = await ownWorkspace();
    await admin.grantPlan(BOSS, { workspaceId: W, plan: "pro", durationDays: 7, note: "support" });
    const byEmail = await admin.searchAccounts(BOSS, "own@example.com");
    expect(byEmail).toHaveLength(1);
    // Site admins see the real email and name — never a workspace's name.
    expect(byEmail[0]).toMatchObject({ id: uid("own"), email: "own@example.com", name: "own" });
    expect(byEmail[0]!.workspaces[0]).not.toHaveProperty("name");
    const [wsRow] = await db().select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, W));
    expect(JSON.stringify(byEmail)).not.toContain(wsRow!.name);
    expect(byEmail[0]!.workspaces[0]).toMatchObject({
      id: W,
      plan: "pro",
      role: "owner",
      ownerId: uid("own"),
      ownerEmail: "own@example.com",
      ownerName: "own",
      subscription: null,
    });
    expect(byEmail[0]!.workspaces[0]!.grants[0]).toMatchObject({ plan: "pro", source: "admin", note: "support", active: true });

    // Case doesn't matter; part of an address or a name finds them too — `%` is literal.
    expect((await admin.searchAccounts(BOSS, "  OWN@Example.com "))[0]!.id).toBe(uid("own"));
    expect((await admin.searchAccounts(BOSS, "own@")).map((a) => a.id)).toEqual([uid("own")]);
    expect((await admin.searchAccounts(BOSS, "OWN")).map((a) => a.id)).toEqual([uid("own")]);
    expect(await admin.searchAccounts(BOSS, "%@%")).toEqual([]);
    expect((await admin.searchAccounts(BOSS, "example.com")).map((a) => a.id)).toContain(uid("own"));

    expect((await admin.searchAccounts(BOSS, W))[0]!.id).toBe(uid("own"));
    expect((await admin.searchAccounts(BOSS, uid("own")))[0]!.id).toBe(uid("own"));
    expect(await admin.searchAccounts(BOSS, "x")).toEqual([]);
    expect(await admin.searchAccounts(BOSS, "nobody-here@example.com")).toEqual([]);

    // A member sees the workspace with their own role and its owner.
    await registerUser("mate");
    await db().insert(workspaceMembers).values({ workspaceId: W, userId: uid("mate"), role: "viewer" });
    const mate = await admin.searchAccounts(BOSS, "mate@example.com");
    expect(mate[0]!.workspaces[0]).toMatchObject({
      id: W,
      role: "viewer",
      ownerId: uid("own"),
      ownerEmail: "own@example.com",
      ownerName: "own",
    });

    // One workspace's grants, for its admin page.
    const grants = await admin.listWorkspaceGrants(BOSS, W);
    expect(grants[0]).toMatchObject({ plan: "pro", source: "admin", active: true });

    const activity = await admin.listActivity(BOSS);
    expect(activity[0]).toMatchObject({
      action: "grant_plan",
      adminEmail: "boss@example.com",
      workspaceId: W,
      targetUserId: uid("own"),
      details: { plan: "pro", durationDays: 7 },
    });
    expect(activity[0]).not.toHaveProperty("workspaceName");
    // The grant's note stays out of the activity log's details.
    expect(JSON.stringify(activity)).not.toContain("support");
  });

  it("an account in no workspace is listed with none", async () => {
    await registerUser("loner");
    expect((await admin.searchAccounts(BOSS, "loner@example.com"))[0]!.workspaces).toEqual([]);
  });
});

describe("discount codes at the provider (card required)", () => {
  const ours = {
    discount_id: "dsc_ours",
    code: "LAUNCH100",
    type: "percentage",
    amount: 10000,
    times_used: 2,
    restricted_to: [PRODUCTS.plus_monthly],
    metadata: { app: "spendchat" },
    created_at: "2026-11-01T00:00:00Z",
  };
  const theirs = { discount_id: "dsc_theirs", code: "OTHER", type: "percentage", amount: 500, restricted_to: [], metadata: {} };

  it("are unavailable without billing configured", async () => {
    unconfigureBilling();
    expect(await codeOf(admin.listDiscounts(BOSS))).toBe("billing_unavailable");
  });

  it("are made restricted to our plan products and marked as ours", async () => {
    configureBilling();
    vi.mocked(dodo.createDiscount).mockResolvedValueOnce(ours);
    signInAs("boss");
    const res = await adminCreateDiscount({
      code: "launch100",
      percent: 100,
      cycles: 3,
      plans: ["plus", "pro"],
      periods: ["monthly"],
      usageLimit: null,
      lastDay: null,
    });
    expect(res).toMatchObject({ ok: true, discount: { id: "dsc_ours", percent: 100, skus: ["plus_monthly"] } });
    const body = vi.mocked(dodo.createDiscount).mock.calls[0]![1];
    expect(body).toMatchObject({
      code: "LAUNCH100",
      amount: 10000,
      restricted_to: [PRODUCTS.plus_monthly, PRODUCTS.pro_monthly],
      subscription_cycles: 3,
      metadata: { app: "spendchat", created_by: uid("boss") },
    });
    expect((await db().select().from(adminAuditLog))[0]).toMatchObject({ action: "create_discount" });

    vi.mocked(dodo.createDiscount).mockResolvedValueOnce({ nonsense: true });
    expect(
      await codeOf(admin.createDiscount(BOSS, { percent: 10, cycles: null, plans: ["pro"], periods: ["yearly"], usageLimit: 5, lastDay: "2027-01-31" })),
    ).toBe("conflict");
  });

  it("list only ours, across pages", async () => {
    configureBilling();
    vi.mocked(dodo.listDiscounts)
      .mockResolvedValueOnce(Array.from({ length: 100 }, () => theirs))
      .mockResolvedValueOnce([ours, { ...ours, discount_id: "dsc_broken", code: undefined }]);
    const list = await admin.listDiscounts(BOSS);
    expect(list.map((d) => d.id)).toEqual(["dsc_ours"]);
  });

  it("delete only ours — another brand's is a 404", async () => {
    configureBilling();
    vi.mocked(dodo.getDiscount).mockResolvedValueOnce(theirs);
    expect(await codeOf(admin.deleteDiscount(BOSS, "dsc_theirs"))).toBe("not_found");
    expect(dodo.deleteDiscount).not.toHaveBeenCalled();
    expect(await codeOf(admin.deleteDiscount(BOSS, "bad id!"))).toBe("validation_error");

    vi.mocked(dodo.getDiscount).mockResolvedValueOnce(ours);
    signInAs("boss");
    expect(await adminDeleteDiscount("dsc_ours")).toMatchObject({ ok: true });
    expect(dodo.deleteDiscount).toHaveBeenCalledWith(expect.anything(), "dsc_ours");
    // The audit row names the discount by id only — never its code in clear.
    const [row] = await db().select().from(adminAuditLog).where(eq(adminAuditLog.action, "delete_discount"));
    expect(row!.details).toEqual({ discountId: "dsc_ours" });
    expect(JSON.stringify(await admin.listActivity(BOSS))).not.toContain("LAUNCH100");
  });

  it("the activity list shows audit details through the shared privacy filter", async () => {
    await db().insert(adminAuditLog).values({
      adminUserId: uid("boss"),
      action: "create_promo_code",
      details: { promoCodeId: "p1", hint: "AB12", plan: "plus", code: "SECRET1", amountMinor: 999, note: "x@y.z" },
    });
    const [entry] = await admin.listActivity(BOSS);
    expect(entry!.details).toEqual({ promoCodeId: "p1", plan: "plus" });
  });
});
