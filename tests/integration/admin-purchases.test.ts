import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { eq } from "drizzle-orm";
import { billingPayments, planGrants, promoCodes, users, workspaceSubscriptions, workspaces } from "@/db/schema";
import { ApiError } from "@/lib/errors";
import {
  ADMIN_PAGE_SIZE,
  getOverview,
  getPurchaseSummary,
  listGivenPlans,
  listPurchases,
  type AdminPurchaseRow,
} from "@/services/admin-monitor";
import AdminPlansPage from "@/app/admin/plans/page";
import { GivenPlansTable, PurchasesTable } from "@/components/admin/purchases-table";
import { bootstrapUser, setWorkspacePlan, workspaceIdOf } from "./helpers/seed";
import { setSession, signInAs, uid } from "./helpers/session";
import { getTestDb } from "./helpers/test-db";

/**
 * Plans → Purchased and Given away (`listPurchases`, `getPurchaseSummary`,
 * `listGivenPlans` in `services/admin-monitor.ts`): who bought which plan and
 * where it stands, and the plans given away that count now — by status, plan
 * and date, with counts, and never an amount. Every subscription and payment
 * here carries an amount, a currency, a customer id and an invoice link that
 * must never come back.
 */

const db = () => getTestDb();
const BOSS = { id: "", email: "boss@example.com" };
const EVE = { id: "", email: "eve@example.com" };
const DAY = 86_400_000;
const T0 = Date.now();
const at = (days: number) => new Date(T0 + days * DAY);

// The money a subscription and its payments carry — none of it may come back.
const AMOUNT = 424_242_424;
const TAX = 31_313_131;
// A partial refund: the payment still went through.
const REFUNDED = 187_123_457;
const CURRENCY = "EUR";
const INVOICE_URL = "https://pay.example.test/invoices/secret-invoice";
const MONEY_KEY = /amount|currency|price|total|refund/i;

async function codeOf(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (err) {
    return err instanceof ApiError ? err.code : String(err);
  }
}

let n = 0;
/** A subscription row as the webhook would leave it, with the money fields filled in. */
async function sub(
  workspaceId: string,
  buyer: string | null,
  status: string,
  over: Partial<typeof workspaceSubscriptions.$inferInsert> = {},
): Promise<string> {
  n += 1;
  const [row] = await db()
    .insert(workspaceSubscriptions)
    .values({
      workspaceId,
      buyerUserId: buyer,
      customerId: `cus_secret_${n}`,
      subscriptionId: `sub_test_${n}`,
      productId: "prod_plus_monthly",
      plan: "plus",
      period: "monthly",
      currency: CURRENCY,
      status,
      recurringAmountMinor: AMOUNT,
      nextBillingDate: at(20),
      activatedAt: status === "pending" ? null : at(-40),
      createdAt: at(-60 + n),
      ...over,
    })
    .returning({ id: workspaceSubscriptions.id, subscriptionId: workspaceSubscriptions.subscriptionId });
  return row!.subscriptionId;
}

async function payment(
  workspaceId: string,
  subscriptionId: string,
  status: string,
  over: Partial<typeof billingPayments.$inferInsert> = {},
): Promise<void> {
  n += 1;
  await db()
    .insert(billingPayments)
    .values({
      paymentId: `pay_test_${n}`,
      workspaceId,
      kind: "plan",
      subscriptionId,
      status,
      totalAmountMinor: AMOUNT,
      taxMinor: TAX,
      currency: CURRENCY,
      invoiceUrl: INVOICE_URL,
      refundedMinor: REFUNDED,
      refunds: { ref_1: REFUNDED },
      paidAt: at(-30),
      ...over,
    });
}

async function owner(alias: string): Promise<string> {
  await bootstrapUser(alias);
  return workspaceIdOf(alias);
}

type Seeded = Record<
  "ana" | "anaVoid" | "bob" | "cat" | "dan" | "eli" | "fay" | "ghost" | "orphan" | "jay" | "kim" | "fayVoid",
  string
> & {
  ws: Record<string, string>;
  orphanWorkspace: string;
};

/**
 * Twelve subscriptions, one of each kind: active, void (a duplicate the
 * provider still has active), trialing, cancelling, past due (bought by a
 * banned account, with a disputed payment), on hold, ended, a live one whose
 * buyer deleted their account, an ended one whose workspace is gone too, an
 * unpaid checkout, a paused one, and a void one cancelled at the provider
 * (paid after its buyer's account was deleted). Plus two plans given away that
 * count, and two that don't.
 */
async function seed(): Promise<Seeded> {
  const ws: Record<string, string> = {};
  for (const alias of ["ana", "bob", "cat", "dan", "eli", "fay", "gus", "hal", "jay", "kim"]) ws[alias] = await owner(alias);
  const orphanWorkspace = "0195f3a2-0000-7000-8000-0000000000aa";

  const ana = await sub(ws.ana!, uid("ana"), "active");
  await payment(ws.ana!, ana, "succeeded");
  await payment(ws.ana!, ana, "succeeded");
  await payment(ws.ana!, ana, "failed");
  // Succeeded, but took nothing (a trial's start) or was refunded in full: not charges that went through.
  await payment(ws.ana!, ana, "succeeded", { totalAmountMinor: 0, taxMinor: 0, refundedMinor: 0, refunds: {} });
  await payment(ws.ana!, ana, "succeeded", { refundedMinor: AMOUNT, refunds: { ref_2: AMOUNT } });
  await setWorkspacePlan(ws.ana!, "plus");
  // A second checkout that paid too: void, kept for the record, never entitled.
  const anaVoid = await sub(ws.ana!, uid("ana"), "active", {
    plan: "pro",
    supersededAt: at(-1),
    voidReason: "duplicate",
  });

  const bob = await sub(ws.bob!, uid("bob"), "active", {
    plan: "pro",
    period: "yearly",
    trialDays: 21,
    trialEndsAt: at(10),
    activatedAt: at(-11),
  });
  await setWorkspacePlan(ws.bob!, "pro");

  const cat = await sub(ws.cat!, uid("cat"), "active", {
    cancelAtPeriodEnd: true,
    nextBillingDate: at(5),
    scheduledPlan: "plus",
    scheduledPeriod: "monthly",
    scheduledAt: at(5),
  });
  await setWorkspacePlan(ws.cat!, "pro");

  await db().update(users).set({ bannedAt: at(-1) }).where(eq(users.id, uid("dan")));
  const dan = await sub(ws.dan!, uid("dan"), "past_due", { plan: "pro", paymentFailedAt: at(-2) });
  await payment(ws.dan!, dan, "succeeded", { disputedAt: at(-1), disputeStatus: "dispute_opened" });
  await setWorkspacePlan(ws.dan!, "pro");

  const eli = await sub(ws.eli!, uid("eli"), "on_hold", { paymentFailedAt: at(-9) });
  await db()
    .update(workspaces)
    .set({ plan: "plus", billingHold: "payment_failed", billingHoldFrom: at(-2) })
    .where(eq(workspaces.id, ws.eli!));

  const fay = await sub(ws.fay!, uid("fay"), "cancelled", { endedAt: at(-3) });

  // Hal's workspace still pays, but the account that bought it is gone.
  const ghost = await sub(ws.hal!, null, "active", { period: "yearly" });
  await setWorkspacePlan(ws.hal!, "plus");
  // Gone with its workspace too.
  const orphan = await sub(orphanWorkspace, null, "expired", { endedAt: at(-50) });
  // Live at the provider, but not paying: an unpaid checkout and a paused one.
  const jay = await sub(ws.jay!, uid("jay"), "pending");
  const kim = await sub(ws.kim!, uid("kim"), "paused", { plan: "pro" });
  // Paid after the buyer's account was deleted: void, and cancelled at the provider since.
  const fayVoid = await sub(ws.fay!, null, "cancelled", {
    supersededAt: at(-2),
    voidReason: "buyer_gone",
    cancelWanted: "now",
    endedAt: at(-2),
  });

  // Given away: an admin grant on Cat's workspace (she pays for Plus too),
  // and a redeemed code on Gus's. An ended and a revoked one don't count.
  await db()
    .insert(planGrants)
    .values({
      workspaceId: ws.cat!,
      plan: "pro",
      source: "admin",
      grantedByUserId: BOSS.id,
      note: "beta tester",
      endsAt: at(30),
      createdAt: at(-5),
    });
  const [code] = await db()
    .insert(promoCodes)
    .values({ codeHash: "hash-1", codeHint: "AB…CD", plan: "plus", maxRedemptions: 5, createdByUserId: BOSS.id })
    .returning({ id: promoCodes.id });
  await db()
    .insert(planGrants)
    .values({
      workspaceId: ws.gus!,
      plan: "plus",
      source: "code",
      promoCodeId: code!.id,
      redeemedByUserId: uid("gus"),
      createdAt: at(-2),
    });
  await setWorkspacePlan(ws.gus!, "plus");
  await db()
    .insert(planGrants)
    .values([
      { workspaceId: ws.fay!, plan: "pro", source: "admin", grantedByUserId: BOSS.id, endsAt: at(-1) },
      { workspaceId: ws.eli!, plan: "pro", source: "admin", grantedByUserId: BOSS.id, revokedAt: at(-1) },
    ]);

  return { ana, anaVoid, bob, cat, dan, eli, fay, ghost, orphan, jay, kim, fayVoid, ws, orphanWorkspace };
}

const ids = (rows: AdminPurchaseRow[]) => rows.map((r) => r.subscriptionId);

/** Every key of `value`, nested objects and arrays included. */
function keysOf(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) for (const v of value) keysOf(v, out);
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      keysOf(v, out);
    }
  }
  return out;
}

beforeEach(async () => {
  process.env.ADMIN_EMAILS = "Boss@Example.com";
  await bootstrapUser("boss");
  BOSS.id = uid("boss");
  EVE.id = uid("eve");
  n = 0;
});

afterAll(() => {
  delete process.env.ADMIN_EMAILS;
});

describe("the admin gate", () => {
  it("every Plans read is a 404 to anyone who isn't a site admin", async () => {
    await bootstrapUser("eve");
    for (const who of [EVE, { id: BOSS.id, email: null }]) {
      expect(await codeOf(listPurchases(who, {}))).toBe("not_found");
      expect(await codeOf(getPurchaseSummary(who))).toBe("not_found");
      expect(await codeOf(listGivenPlans(who, {}))).toBe("not_found");
    }
  });
});

describe("purchases", () => {
  it("lists paying subscriptions by default, newest first, each with its buyer, workspace, state and counts", async () => {
    const s = await seed();
    const page = await listPurchases(BOSS, {});
    expect(page.total).toBe(6);
    expect(ids(page.rows)).toEqual([s.ghost, s.eli, s.dan, s.cat, s.bob, s.ana]);
    const row = Object.fromEntries(page.rows.map((r) => [r.subscriptionId, r]));

    expect(row[s.ana]).toMatchObject({
      workspaceId: s.ws.ana,
      workspaceExists: true,
      workspacePlan: "plus",
      billingHold: null,
      grantedPlan: "free",
      buyer: { id: uid("ana"), email: "ana@example.com", name: "ana", bannedAt: null },
      plan: "plus",
      period: "monthly",
      status: "active",
      state: "active",
      inTrial: false,
      cancelAtPeriodEnd: false,
      startedAt: at(-40).toISOString(),
      nextBillingDate: at(20).toISOString(),
      scheduled: null,
      // Two went through; the failed attempt, the $0 one and the one refunded in full don't count.
      payments: 2,
      disputed: false,
      disputeStatus: null,
    });
    expect(row[s.bob]).toMatchObject({ state: "trialing", inTrial: true, trialDays: 21, trialEndsAt: at(10).toISOString(), period: "yearly" });
    expect(row[s.cat]).toMatchObject({
      state: "cancelling",
      cancelAtPeriodEnd: true,
      // She pays for Plus and was given Pro: the workspace gets the higher.
      workspacePlan: "pro",
      grantedPlan: "pro",
      scheduled: { plan: "plus", period: "monthly", at: at(5).toISOString() },
    });
    expect(row[s.dan]).toMatchObject({
      state: "failing",
      status: "past_due",
      paymentFailedAt: at(-2).toISOString(),
      payments: 1,
      disputed: true,
      disputeStatus: "dispute_opened",
    });
    expect(row[s.dan]!.buyer!.bannedAt).toBe(at(-1).toISOString());
    expect(row[s.eli]).toMatchObject({ state: "on_hold", billingHold: "payment_failed", paymentFailedAt: at(-9).toISOString() });
    // The buyer deleted their account; the workspace still has the plan.
    expect(row[s.ghost]).toMatchObject({ buyer: null, workspaceExists: true, workspacePlan: "plus", state: "active" });
  });

  it("a void row and a gone workspace show as what they are", async () => {
    const s = await seed();
    const { rows, total } = await listPurchases(BOSS, { status: "ended" });
    expect(total).toBe(4);
    expect(ids(rows)).toEqual([s.fayVoid, s.orphan, s.fay, s.anaVoid]);
    const row = Object.fromEntries(rows.map((r) => [r.subscriptionId, r]));
    // Void whatever its status says: a duplicate never entitles anything —
    // and this one the provider still has active (our cancellation is owed).
    expect(row[s.anaVoid]).toMatchObject({
      status: "active",
      state: "void",
      voidReason: "duplicate",
      voidStillLive: true,
      voidedAt: at(-1).toISOString(),
      inTrial: false,
      plan: "pro",
    });
    expect(row[s.fayVoid]).toMatchObject({ state: "void", status: "cancelled", voidReason: "buyer_gone", voidStillLive: false, buyer: null });
    expect(row[s.fay]).toMatchObject({ state: "ended", status: "cancelled", endedAt: at(-3).toISOString(), voidStillLive: false });
    expect(row[s.orphan]).toMatchObject({
      state: "ended",
      buyer: null,
      workspaceId: s.orphanWorkspace,
      workspaceExists: false,
      workspacePlan: null,
      billingHold: null,
    });
  });

  it("a voided unpaid checkout isn't flagged as still billing — it never charged anything", async () => {
    const s = await seed();
    // A checkout a newer one replaced (`stale_pending`): void while the provider
    // still says pending — nothing to refund, so no warning.
    const stale = await sub(s.ws.jay!, uid("jay"), "pending", {
      supersededAt: at(-1),
      voidReason: "stale_pending",
    });
    const { rows } = await listPurchases(BOSS, { status: "ended" });
    const row = rows.find((r) => r.subscriptionId === stale);
    expect(row).toMatchObject({ state: "void", status: "pending", voidReason: "stale_pending", voidStillLive: false });
  });

  it("filters by status group and plan; an unknown filter falls back to paying", async () => {
    const s = await seed();
    const list = async (input: Parameters<typeof listPurchases>[1]) => {
      const page = await listPurchases(BOSS, input);
      expect(page.total).toBe(page.rows.length);
      return ids(page.rows);
    };
    expect(await list({ status: "trialing" })).toEqual([s.bob]);
    expect(await list({ status: "cancelling" })).toEqual([s.cat]);
    expect(await list({ status: "failing" })).toEqual([s.eli, s.dan]);
    // Live at the provider but not paying — never under paying, nor in the Plus/Pro counts.
    expect(await list({ status: "pending" })).toEqual([s.kim, s.jay]);
    expect(await list({ status: "all" })).toHaveLength(12);
    expect(await list({ plan: "pro" })).toEqual([s.dan, s.bob]);
    expect(await list({ plan: "plus" })).toEqual([s.ghost, s.eli, s.cat, s.ana]);
    expect(await list({ status: "ended", plan: "pro" })).toEqual([s.anaVoid]);
    expect(await list({ status: "drop table" as never, plan: "free" as never })).toEqual(await list({}));
  });

  it("pages 50 at a time with the total", async () => {
    for (let i = 0; i < ADMIN_PAGE_SIZE + 3; i++) {
      // Workspaces that are long gone: one live subscription each.
      await sub(`0195f3a2-0000-7000-8000-${String(i).padStart(12, "0")}`, null, "active");
    }
    const first = await listPurchases(BOSS, {});
    const second = await listPurchases(BOSS, { page: 2 });
    const past = await listPurchases(BOSS, { page: 3 });
    expect(first).toMatchObject({ total: ADMIN_PAGE_SIZE + 3, page: 1, pageSize: ADMIN_PAGE_SIZE });
    expect(first.rows).toHaveLength(ADMIN_PAGE_SIZE);
    expect(second.rows).toHaveLength(3);
    expect(past).toMatchObject({ rows: [], total: ADMIN_PAGE_SIZE + 3, page: 3 });
    expect(new Set([...ids(first.rows), ...ids(second.rows)]).size).toBe(ADMIN_PAGE_SIZE + 3);
    expect((await listPurchases(BOSS, { page: -4 })).page).toBe(1);
  });

  it("the summary counts paying subscriptions by plan and by trouble, the ones not paying, and the plans given away now", async () => {
    await seed();
    expect(await getPurchaseSummary(BOSS)).toEqual({
      plus: 4,
      pro: 2,
      trialing: 1,
      cancelling: 1,
      failing: 2,
      onHold: 1,
      pending: 2,
      given: 2,
    });
  });

  it("each count is the total of the view it opens — the overview's tiles included", async () => {
    const s = await seed();
    // A second plan given to the same workspace: Given away lists grants, so both count.
    await db().insert(planGrants).values({ workspaceId: s.ws.gus!, plan: "pro", source: "admin", grantedByUserId: BOSS.id });
    const summary = await getPurchaseSummary(BOSS);
    const total = async (status: Parameters<typeof listPurchases>[1]["status"], plan?: "plus" | "pro") =>
      (await listPurchases(BOSS, { status, plan })).total;
    expect(summary.plus).toBe(await total(undefined, "plus"));
    expect(summary.pro).toBe(await total(undefined, "pro"));
    for (const status of ["trialing", "cancelling", "failing", "pending"] as const) {
      expect(summary[status], status).toBe(await total(status));
    }
    expect(summary.given).toBe(3);
    expect(summary.given).toBe((await listGivenPlans(BOSS, {})).total);

    const { workspaces: w } = await getOverview(BOSS);
    expect(w.subscribed).toBe(summary.plus + summary.pro);
    expect(w.subscribed).toBe(await total(undefined));
    expect(w.granted).toBe(summary.given);
  });
});

describe("plans given away", () => {
  it("lists the grants that count now — source, who gave or redeemed it, and what the workspace also pays for", async () => {
    const s = await seed();
    const page = await listGivenPlans(BOSS, {});
    expect(page.total).toBe(2);
    expect(page.rows.map((g) => g.workspaceId)).toEqual([s.ws.gus, s.ws.cat]);
    const [gus, cat] = page.rows;
    expect(gus).toMatchObject({
      plan: "plus",
      source: "code",
      active: true,
      endsAt: null,
      workspacePlan: "plus",
      paidPlan: "free",
      owner: { id: uid("gus"), email: "gus@example.com" },
      grantedBy: null,
      redeemedBy: { id: uid("gus"), email: "gus@example.com", name: "gus", bannedAt: null },
    });
    expect(cat).toMatchObject({
      plan: "pro",
      source: "admin",
      note: "beta tester",
      endsAt: at(30).toISOString(),
      workspacePlan: "pro",
      paidPlan: "plus",
      grantedBy: { id: BOSS.id, email: "boss@example.com" },
      redeemedBy: null,
    });
    expect((await listGivenPlans(BOSS, { plan: "pro" })).rows.map((g) => g.workspaceId)).toEqual([s.ws.cat]);
    expect((await listGivenPlans(BOSS, { plan: "plus" })).rows.map((g) => g.workspaceId)).toEqual([s.ws.gus]);
  });
});

describe("privacy", () => {
  it("no row carries money — no amount, currency, price, total or refund, no customer id, no invoice link", async () => {
    await seed();
    const results = [
      (await listPurchases(BOSS, { status: "all" })).rows,
      (await listGivenPlans(BOSS, {})).rows,
      await getPurchaseSummary(BOSS),
    ];
    for (const [i, result] of results.entries()) {
      const keys = keysOf(result);
      expect(keys.length, `result ${i}`).toBeGreaterThan(0);
      for (const key of keys) expect(key, `result ${i} has a money key`).not.toMatch(MONEY_KEY);
      const text = JSON.stringify(result);
      for (const word of [String(AMOUNT), String(TAX), String(REFUNDED), CURRENCY, INVOICE_URL, "cus_", "prod_", "AB…CD"]) {
        expect(text, `result ${i} leaks ${word}`).not.toContain(word);
      }
    }
  });
});

describe("the page", () => {
  it("renders each view, and a search still lands on Give a plan", async () => {
    await seed();
    signInAs("boss");
    const visit = async (sp: Record<string, string>) => {
      try {
        await AdminPlansPage({ searchParams: Promise.resolve(sp) });
        return "rendered";
      } catch (err) {
        return (err as { url?: string; digest?: string }).url ?? (err as { digest?: string }).digest ?? String(err);
      }
    };
    for (const sp of [{}, { status: "failing", plan: "pro" }, { tab: "given" }, { tab: "give" }, { tab: "nope", page: "9" }]) {
      expect(await visit(sp), JSON.stringify(sp)).toBe("rendered");
    }
    // A search lands on Give a plan, and says so in the URL — with the account it found in the side panel.
    expect(await visit({ q: "nobody@example.com" })).toBe("/admin/plans?nomatch=1&tab=give");
    expect(await visit({ q: "ana@example.com" })).toBe(`/admin/plans?q=${uid("ana")}&tab=give&view=user:${uid("ana")}`);
    signInAs("eve");
    await bootstrapUser("eve");
    expect(await visit({})).toBe("NEXT_HTTP_ERROR_FALLBACK;404");
    setSession(null);
  });
});

describe("the tables", () => {
  it("render each row's labels, and none of the money the rows came from", async () => {
    await seed();
    const purchases = (await listPurchases(BOSS, { status: "all" })).rows;
    const given = (await listGivenPlans(BOSS, {})).rows;
    expect(purchases).toHaveLength(12);
    expect(given).toHaveLength(2);
    const html = renderToStaticMarkup(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(PurchasesTable, { rows: purchases }),
        React.createElement(GivenPlansTable, { rows: given }),
      ),
    );

    // A void row says why; one the provider still has live says that out loud, not only in a tooltip.
    expect(html).toContain("Duplicate");
    expect(html).toMatch(/>Still active at provider</);
    expect(html).toContain("Paid after its buyer");
    expect(html).toContain("Pending payment");
    expect(html).toContain("Paused");
    expect(html).toContain("Paid charges");
    expect(html).toContain("Promo code");
    expect(html).toContain("beta tester");
    // A buyer and a workspace open in the side panel on this page — never a page of their own.
    expect(html).toContain("view=user:");
    expect(html).toContain("view=workspace:");
    expect(html).not.toMatch(/href="\/admin\/(users|workspaces)\//);

    const money = [
      String(AMOUNT),
      AMOUNT.toLocaleString("en-US"),
      (AMOUNT / 100).toLocaleString("en-US"),
      String(TAX),
      TAX.toLocaleString("en-US"),
      String(REFUNDED),
      REFUNDED.toLocaleString("en-US"),
      CURRENCY,
      "€",
      INVOICE_URL,
      "secret-invoice",
      "cus_",
      "prod_",
      "AB…CD",
    ];
    for (const word of money) expect(html, `the tables show ${word}`).not.toContain(word);
  });
});
