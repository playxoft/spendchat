import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { contactMessages, opsAlertLog, users } from "@/db/schema";
import { settleDeferred } from "@/lib/defer";
import { logger } from "@/lib/logger";
import * as billing from "@/services/billing";
import { submitFeedback } from "@/services/feedback";
import {
  CONTACT_ALERTS_PER_HOUR,
  ISSUE_WINDOW_SECONDS,
  LOCAL_HOLD_MS,
  claimOpsAlert,
  notifyContactMessage,
  opsIssueKey,
  resetOpsAlertHolds,
} from "@/services/ops-alerts";
import { confirmOnboardingCurrency } from "@/services/settings";
import { PRODUCTS, configureBilling, deliver, latestSession, paymentData, subscriptionData, unconfigureBilling } from "./helpers/billing";
import { bootstrapUser, registerUser, workspaceIdOf } from "./helpers/seed";
import { signInAs, uid } from "./helpers/session";
import { getTestDb } from "./helpers/test-db";

vi.mock("@/lib/dodo", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/dodo")>();
  let n = 0;
  return {
    ...actual,
    createCheckoutSession: vi.fn(async () => {
      n += 1;
      return { sessionId: `cks_ops_${n}`, checkoutUrl: `https://test.checkout.dodopayments.com/session/cks_ops_${n}` };
    }),
    updateSubscription: vi.fn(async () => {}),
    getPayment: vi.fn(async () => {
      throw new Error("offline");
    }),
  };
});

/**
 * Ops alerts end to end, with Telegram's API mocked: the cross-isolate
 * de-duplication in `ops_alert_log`, the logger feeding errors and listed
 * issues in (never the alert path's own failures), and the wire-ins — a
 * signup at onboarding, feedback, and the billing webhook's trial and payment —
 * each once, and none carrying a name, a full email or typed text.
 */

const db = () => getTestDb();
let fetchMock: ReturnType<typeof vi.fn>;

const sent = (): string[] =>
  fetchMock.mock.calls.map(([, init]) => (JSON.parse((init as RequestInit).body as string) as { text: string }).text);

async function rowOf(key: string) {
  const [row] = await db().select().from(opsAlertLog).where(eq(opsAlertLog.key, key));
  return row;
}

/** Let the logger's lazy import land, then run what it deferred. */
async function settleUntil(check: () => void | Promise<void>): Promise<void> {
  await vi.waitFor(async () => {
    await settleDeferred();
    await check();
  });
}

beforeEach(async () => {
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "1:test-token");
  vi.stubEnv("TELEGRAM_ALERTS_CHAT_ID", "-100200");
  vi.stubEnv("APP_ORIGIN", "https://spendchat.app");
  vi.stubEnv("APP_ENV", "");
  await db().delete(opsAlertLog);
  // `contact_messages` has no FK, so the shared reset doesn't reach it.
  await db().delete(contactMessages);
  resetOpsAlertHolds();
});

afterEach(async () => {
  await settleDeferred();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("de-duplication (ops_alert_log)", () => {
  it("claims one send per key per window, counts the rest, and reports them with the next send", async () => {
    const key = "error:test.boom";
    expect(await claimOpsAlert(key)).toEqual({ send: true, suppressed: 0 });
    expect(await claimOpsAlert(key)).toEqual({ send: false });
    // Three more this isolate held back, plus this one.
    expect(await claimOpsAlert(key, 3)).toEqual({ send: false });
    expect((await rowOf(key))!.suppressed).toBe(5);
    // Another key has its own window.
    expect(await claimOpsAlert("error:other")).toEqual({ send: true, suppressed: 0 });

    await db()
      .update(opsAlertLog)
      .set({ lastSentAt: new Date(Date.now() - (ISSUE_WINDOW_SECONDS + 1) * 1000) })
      .where(eq(opsAlertLog.key, key));
    expect(await claimOpsAlert(key, 2)).toEqual({ send: true, suppressed: 7 });
    expect((await rowOf(key))!.suppressed).toBe(0);
  });

  it("lets exactly one of several racing claims send", async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => claimOpsAlert("error:race")));
    expect(results.filter((r) => r.send)).toHaveLength(1);
    expect((await rowOf("error:race"))!.suppressed).toBe(4);
  });
});

describe("the logger feeds errors and issues in", () => {
  const boom = () =>
    logger.error("Action createTransaction failed: connection reset", {
      event: "action.error",
      action: "createTransaction",
      workspaceId: "0195f3a2-2222-7000-8000-000000000002",
    });

  it("sends a logger.error once per window, holding a storm in the isolate", async () => {
    for (let i = 0; i < 5; i++) boom();
    await settleUntil(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [text] = sent();
    expect(text).toContain("<b>[dev] 🚨 Error</b>");
    expect(text).toContain("What: Action createTransaction failed: connection reset");
    expect(text).toContain("Event: action.error");
    expect(text).toContain("Where: action createTransaction");
    expect(text).toContain("Open: https://spendchat.app/admin/workspaces/0195f3a2-2222-7000-8000-000000000002");
    // The four repeats never reached the database.
    expect((await rowOf("error:action.error:createTransaction"))!.suppressed).toBe(0);

    // A minute on, the next one takes the held four along — still inside the window, so counted, not sent.
    const t0 = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(t0 + LOCAL_HOLD_MS + 1);
    boom();
    await settleUntil(async () => expect((await rowOf("error:action.error:createTransaction"))!.suppressed).toBe(5));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Past the window: sent again, with the count.
    await db()
      .update(opsAlertLog)
      .set({ lastSentAt: new Date(t0 - (ISSUE_WINDOW_SECONDS + 1) * 1000) })
      .where(eq(opsAlertLog.key, "error:action.error:createTransaction"));
    vi.spyOn(Date, "now").mockReturnValue(t0 + 2 * LOCAL_HOLD_MS + 2);
    boom();
    await settleUntil(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(sent()[1]).toContain("Suppressed: 5 more since the last alert");
  });

  it("escalates listed warns (and alert: true) as issues; other warns and alert: false stay out", async () => {
    logger.warn("Billing webhook subscription.active can't be applied yet — asked the provider to retry: no row", {
      event: "billing.webhook_retry",
    });
    logger.warn("Something odd but expected", { event: "test.quiet" });
    logger.warn("A one-off worth a look", { event: "test.flagged", alert: true });
    logger.error("A handled error nobody needs paging for", { event: "test.muted", alert: false });
    await settleUntil(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 20));
    await settleDeferred();
    const texts = sent();
    expect(texts).toHaveLength(2);
    expect(texts.every((t) => t.includes("⚠️ Issue"))).toBe(true);
    expect(texts.some((t) => t.includes("Event: billing.webhook_retry"))).toBe(true);
    expect(texts.some((t) => t.includes("Event: test.flagged"))).toBe(true);
  });

  it("never alerts about its own failures", async () => {
    // Telegram is down, and something inside the alert task logs an error too.
    fetchMock.mockImplementation(async () => {
      logger.error("A failure inside the alert path", { event: "test.nested" });
      return new Response(JSON.stringify({ ok: false, description: "Internal" }), { status: 500 });
    });
    logger.error("The first failure", { event: "test.first" });
    await settleUntil(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 20));
    await settleDeferred();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await db().select().from(opsAlertLog)).map((r) => r.key)).toEqual(["error:test.first"]);
  });

  it("keys every API 500 and unhandled route error by its route, so one route can't hide another", async () => {
    const token = "q3Zx9_LkP0vT7mWb2NcY8rJdH4sFa6Ge1UoIiKl5Q-E";
    const id = "0195f3a2-2222-7000-8000-000000000002";
    expect(opsIssueKey({ severity: "error", event: "api.error", path: "/api/v1/files/[id]" })).toBe(
      "error:api.error:/api/v1/files/[id]",
    );
    expect(opsIssueKey({ severity: "error", event: "request.error", method: "get", path: `/share/${token}?x=1` })).toBe(
      "error:request.error:GET /share/<token>",
    );
    // A real path's ids don't split one route into many keys.
    expect(opsIssueKey({ severity: "error", event: "request.error", method: "GET", path: `/app/files/${id}` })).toBe(
      "error:request.error:GET /app/files/:id",
    );
    // Other events keep their plain key; an action still wins.
    expect(opsIssueKey({ severity: "error", event: "db.failed", path: "/x" })).toBe("error:db.failed");
    expect(opsIssueKey({ severity: "error", event: "request.error", action: "createTransaction", path: "/x" })).toBe(
      "error:request.error:createTransaction",
    );

    logger.error("API request failed in /api/v1/files/[id]: boom", { event: "api.error", path: "/api/v1/files/[id]" });
    logger.error("API request failed in /api/v1/budgets: boom", { event: "api.error", path: "/api/v1/budgets" });
    await settleUntil(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(sent().some((t) => t.includes("Where: /api/v1/files/[id]"))).toBe(true);
    expect(sent().some((t) => t.includes("Where: /api/v1/budgets"))).toBe(true);
  });

  it("does nothing at all without Telegram configured", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
    boom();
    await new Promise((r) => setTimeout(r, 20));
    await settleDeferred();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await db().select().from(opsAlertLog)).toHaveLength(0);
  });
});

describe("wire-ins", () => {
  it("a new account's onboarding sends one signup alert — country, channel, masked email, nothing else", async () => {
    signInAs("newbie");
    await bootstrapUser("newbie");
    await db()
      .update(users)
      .set({
        name: "Rahul Sharma",
        acquisition: {
          referrer: "news.ycombinator.com",
          landing: "/features/ai-expense-tracker",
          heardFrom: "other",
          heardFromOther: "my friend in Chennai",
        },
      })
      .where(eq(users.id, uid("newbie")));

    await confirmOnboardingCurrency(uid("newbie"), { country: "IN", currency: "INR" });
    await confirmOnboardingCurrency(uid("newbie"), { country: "IN", currency: "INR" });
    await settleDeferred();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [text] = sent();
    expect(text).toContain("<b>[dev] 🎉 New Signup</b>");
    expect(text).toContain("User: n•••@e•••.com");
    expect(text).toContain("Heard about us: Other");
    expect(text).toContain(`User ID: ${uid("newbie")}`);
    expect(text).toContain("Location: India");
    expect(text).toContain("Referrer: news.ycombinator.com");
    expect(text).toContain("First page: /features/ai-expense-tracker");
    expect(text).toMatch(/Today: \d+ signups? \(UTC\)/);
    expect(text).toContain(`Open: https://spendchat.app/admin/users/${uid("newbie")}`);
    for (const secret of ["newbie@example.com", "Rahul", "Sharma", "Chennai", "friend"]) expect(text).not.toContain(secret);
  });

  it("feedback sends one alert — never its message or the sender's name or address", async () => {
    await registerUser("priya");
    await db().update(users).set({ name: "Priya Raman" }).where(eq(users.id, uid("priya")));
    const { id } = await submitFeedback(
      uid("priya"),
      null,
      { kind: "bug", message: "My salary note shows the wrong total", pagePath: "/app/files?token=abc", client: "Chrome 131 · macOS · 1440×900" },
      null,
    );
    await settleDeferred();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [text] = sent();
    expect(text).toContain("<b>[dev] 💬 New Feedback · Bug</b>");
    expect(text).toContain("Page: /app/files");
    expect(text).toContain("Screenshot: no");
    expect(text).toContain("Client: Chrome 131 · macOS · 1440×900");
    expect(text).toContain("From: p•••@e•••.com");
    expect(text).toContain("Waiting: 1 new feedback");
    expect(text).toContain(`Open: https://spendchat.app/admin/feedback?id=${id}`);
    for (const secret of ["priya@example.com", "Priya Raman", "salary", "token=abc"]) expect(text).not.toContain(secret);
  });

  describe("contact messages", () => {
    const seedMessages = (n: number, status: "new" | "spam" = "new") =>
      n === 0
        ? Promise.resolve()
        : db()
            .insert(contactMessages)
            .values(
              Array.from({ length: n }, (_, i) => ({
                name: "Sender",
                email: `s${i}@example.com`,
                subject: `Subject ${i}`,
                message: "Long enough to be a message.",
                status,
                createdAt: new Date(Date.now() - 5 * 60_000),
              })),
            );
    const alert = (id: string) =>
      notifyContactMessage({ id, reason: "support", subject: "Help please", email: "kim@corp.io", signedIn: false });

    it(`alerts the first ${CONTACT_ALERTS_PER_HOUR} of an hour one by one, then one summary an hour`, async () => {
      // Spam-filed messages never count toward the budget.
      await seedMessages(25, "spam");
      await seedMessages(CONTACT_ALERTS_PER_HOUR);
      alert("c-10");
      await settleDeferred();
      expect(sent()).toHaveLength(1);
      expect(sent()[0]).toContain("📨 New Contact");
      // The Contact tab's badge: every message still new, spam not counted.
      expect(sent()[0]).toContain(`Waiting: ${CONTACT_ALERTS_PER_HOUR} unanswered`);

      for (const id of ["c-11", "c-12", "c-13"]) {
        await seedMessages(1);
        alert(id);
        await settleDeferred();
      }
      expect(sent()).toHaveLength(2);
      expect(sent()[1]).toContain("📨 Many Contact Messages");
      expect(sent()[1]).toContain(`Last hour: ${CONTACT_ALERTS_PER_HOUR + 1} messages`);
      expect(sent()[1]).toContain("Open: https://spendchat.app/admin/contact");
      expect(sent()[1]).not.toContain("Help please");
      expect((await rowOf("contact:burst"))!.suppressed).toBe(2);

      // An hour on, the next one is a summary again, with what it stood in for.
      await db()
        .update(opsAlertLog)
        .set({ lastSentAt: new Date(Date.now() - 61 * 60_000) })
        .where(eq(opsAlertLog.key, "contact:burst"));
      await seedMessages(1);
      alert("c-14");
      await settleDeferred();
      expect(sent()).toHaveLength(3);
      expect(sent()[2]).toContain("Not alerted: 2 more since the last summary");
    });
  });

  describe("billing webhook", () => {
    beforeEach(() => configureBilling());
    afterAll(() => unconfigureBilling());

    it("alerts a started trial once, and a payment once — not its $0 mandate, a repeat, or a reprocess", async () => {
      signInAs("own");
      await bootstrapUser("own");
      const W = await workspaceIdOf("own");
      await billing.startCheckout(uid("own"), W, { item: "plan", plan: "plus", period: "yearly", currency: "INR" }, { country: "IN" });
      const session = await latestSession(W);
      // The trial's $0 mandate payment, then the subscription going active with its trial.
      await deliver("payment.succeeded", paymentData({ subscription_id: "sub_ops", checkout_session_id: session.sessionId, total_amount: 0 }));
      expect((await deliver("subscription.active", subscriptionData({ subscription_id: "sub_ops", product_id: PRODUCTS.plus_yearly }))).status).toBe(200);
      // A later state of the same subscription isn't a new trial.
      await deliver("subscription.updated", subscriptionData({ subscription_id: "sub_ops", product_id: PRODUCTS.plus_yearly }));
      await settleDeferred();

      expect(sent()).toHaveLength(1);
      const trial = sent()[0]!;
      expect(trial).toContain("🧪 Trial Started");
      expect(trial).toContain("Plan: Plus · yearly");
      expect(trial).toContain("(21 days)");
      expect(trial).toContain("Customer: o•••@e•••.com");
      expect(trial).toContain("Subscription ID: sub_ops");
      expect(trial).toContain(`Open: https://spendchat.app/admin/workspaces/${W}`);

      // The first real charge; then the same delivery again, and the same payment under a new event id.
      const charge = paymentData({ payment_id: "pay_ops", subscription_id: "sub_ops", total_amount: 129900 });
      expect((await deliver("payment.succeeded", charge, { id: "evt_pay_ops" })).status).toBe(200);
      expect((await deliver("payment.succeeded", charge, { id: "evt_pay_ops" })).status).toBe(200);
      expect((await deliver("payment.succeeded", charge, { id: "evt_pay_ops_again" })).status).toBe(200);
      await settleDeferred();

      expect(sent()).toHaveLength(2);
      const paid = sent()[1]!;
      expect(paid).toContain("💰 Payment Received");
      expect(paid).toContain("Amount: ₹1,299.00");
      expect(paid).toContain("Plan: Plus · yearly");
      expect(paid).toContain("Customer: o•••@e•••.com");
      expect(paid).toContain(`User ID: ${uid("own")}`);
      expect(paid).toContain("Payment ID: pay_ops");
      for (const text of sent()) expect(text).not.toContain("own@example.com");
    });

    it("sends nothing for an event it asks the provider to retry", async () => {
      signInAs("own");
      await bootstrapUser("own");
      // No checkout or subscription of ours matches: a 503, nothing applied — and only the ⚠️ issue.
      expect((await deliver("payment.succeeded", paymentData({ payment_id: "pay_stranger", total_amount: 5000 }))).status).toBe(503);
      await settleUntil(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      expect(sent()[0]).toContain("⚠️ Issue");
      expect(sent()[0]).toContain("Event: billing.webhook_retry");
      expect(sent().some((t) => t.includes("Payment Received"))).toBe(false);
    });
  });
});
