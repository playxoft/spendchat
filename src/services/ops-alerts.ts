import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { and, count, eq, gte, ne, sql } from "drizzle-orm";
import { headers } from "next/headers";
import { getDb } from "@/db";
import {
  accountAppeals,
  accountNotices,
  aiTopups,
  billingCheckoutSessions,
  billingPayments,
  contactMessages,
  feedback,
  studentApplications,
  users,
  workspaceSubscriptions,
} from "@/db/schema";
import { afterResponse } from "@/lib/defer";
import { deviceLabel } from "@/lib/device-label";
import { requestCountry } from "@/lib/geo.server";
import { getLogContext } from "@/lib/log-context";
import { describeError, logger } from "@/lib/logger";
import {
  appealAlert,
  contactAlert,
  contactBurstAlert,
  feedbackAlert,
  issueAlert,
  logsLink,
  paymentAlert,
  routeKey,
  signupAlert,
  studentApplicationAlert,
  trialAlert,
  type AlertEnvironment,
  type PaidItem,
} from "@/lib/ops-alert-messages";
import { siteConfig } from "@/lib/site";
import { sendTelegramMessage, telegramConfigured } from "@/lib/telegram";
import { APP_VERSION } from "@/lib/version";
import { countSignupsToday, countWaiting, type WaitingCounts } from "@/services/attention-counts";

/**
 * Ops alerts to the team's private Telegram chat — new signups, payments,
 * trials, feedback, contact messages, appeals, and errors/issues worth acting on.
 *
 * Every `notify*` returns at once: it schedules its work after the response
 * (`afterResponse`), reads what it needs itself, and swallows every failure —
 * an alert is a side effect of something that already happened. With
 * Telegram unconfigured (`lib/telegram.ts`) each is a no-op that reads nothing.
 *
 * Content rule (the owner's decision, 2026-11-29; see AGENTS.md and
 * `lib/ops-alert-messages.ts`): ids, masked email (`maskEmail`), country
 * (never city), device type, plan, amount, referrer host, first page, and a
 * link to `/admin/...` — never a name, a full email, a screenshot, or text a
 * person typed beyond a contact message's subject. So this file selects only
 * those columns: a name or a message body is never even read.
 *
 * Errors and issues (`notifyOpsIssue`, fed by the logger) are de-duplicated
 * twice: per isolate (`LOCAL_HOLD_MS` — a storm doesn't reach the database on
 * every log line) and across isolates through `ops_alert_log`, one message per
 * key per `ISSUE_WINDOW_SECONDS`, with the count held back reported on the next.
 * Contact messages go through the same table once they're many: past
 * `CONTACT_ALERTS_PER_HOUR` in an hour, one summary an hour.
 */

export type ContactAlertInput = {
  id: string;
  reason: string;
  subject: string;
  /** Raw sender email — masked inside before it goes anywhere. */
  email: string;
  signedIn: boolean;
};

/** One Telegram message per error key per 15 minutes, across every isolate. */
export const ISSUE_WINDOW_SECONDS = 15 * 60;
/** Contact messages alerted one by one in any hour; past it, a summary (`CONTACT_BURST_KEY`) at most hourly. */
export const CONTACT_ALERTS_PER_HOUR = 10;
const CONTACT_BURST_KEY = "contact:burst";
const CONTACT_BURST_WINDOW_SECONDS = 60 * 60;
/** An isolate checks the database for a key at most once a minute; hits in between are counted locally. */
export const LOCAL_HOLD_MS = 60_000;
const LOCAL_MAX_KEYS = 500;

// ── Plumbing ───────────────────────────────────────────────────────────────

/** Set while an alert task runs: anything it logs must not alert again. */
const inAlert = new AsyncLocalStorage<true>();

function environment(): AlertEnvironment {
  // Same closed set as `/version` (`lib/version.ts`): anything else is a local run.
  const env: string | undefined = process.env.APP_ENV;
  return env === "production" || env === "beta" ? env : "development";
}

/** `APP_ORIGIN` on a deployed Worker (so beta links to beta), else the site's URL. */
function origin(): string {
  const configured = process.env.APP_ORIGIN?.trim().replace(/\/$/, "");
  if (configured && /^https?:\/\/[^/\s]+$/.test(configured)) return configured;
  return siteConfig.url;
}

function base() {
  return { environment: environment(), origin: origin() };
}

/**
 * The waiting count an alert carries (the admin tab's badge). A failed read
 * leaves the line out — the alert itself matters more than its tally.
 */
async function waitingOf(tab: keyof WaitingCounts): Promise<number | null> {
  try {
    return (await countWaiting())[tab];
  } catch {
    return null;
  }
}

function schedule(name: string, task: () => Promise<void>): void {
  afterResponse(name, () =>
    inAlert.run(true, async () => {
      try {
        await task();
      } catch (err) {
        logger.warn(`The ${name} wasn't sent: ${describeError(err)}`, { event: "ops_alert.failed", task: name });
      }
    }),
  );
}

async function emailOf(userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const [row] = await getDb().select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
  return row?.email ?? null;
}

/** The request's device label — read while the request is still live. */
async function requestDevice(): Promise<string | null> {
  const clientPlatform = getLogContext().platform;
  try {
    const h = await headers();
    return deviceLabel({
      userAgent: h.get("user-agent"),
      mobileHint: h.get("sec-ch-ua-mobile"),
      platformHint: h.get("sec-ch-ua-platform"),
      clientPlatform,
    });
  } catch {
    return deviceLabel({ clientPlatform });
  }
}

// ── New signup ─────────────────────────────────────────────────────────────

/**
 * A new account finished its one required onboarding step — called by
 * `sendWelcomeEmailOnce` when *its* claim won, so exactly once per account.
 * `country` is the one they confirmed; without one (the mobile API's
 * bootstrap), the request's edge country.
 */
export function notifySignup(userId: string, opts: { country?: string | null } = {}): void {
  if (!telegramConfigured()) return;
  // Request data is read now, while the request is live; the rest after it.
  const device = requestDevice();
  const country = opts.country ? Promise.resolve(opts.country) : requestCountry().catch(() => null);
  schedule("signup alert", async () => {
    const [user] = await getDb()
      .select({ email: users.email, acquisition: users.acquisition })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!user) return;
    await sendTelegramMessage(
      signupAlert({
        ...base(),
        userId,
        email: user.email,
        // Every session path refuses an unverified email (`hasVerifiedEmail`),
        // so an account that reached onboarding has a verified one.
        emailVerified: true,
        acquisition: user.acquisition,
        device: await device,
        country: await country,
        today: await countSignupsToday().catch(() => null),
      }),
    );
  });
}

// ── Billing ────────────────────────────────────────────────────────────────

/**
 * A payment of ours succeeded — called by the billing webhook after the
 * event's transaction committed, once per payment (its first `succeeded`).
 */
export function notifyPaymentReceived(paymentId: string): void {
  if (!telegramConfigured()) return;
  schedule("payment alert", async () => {
    const db = getDb();
    const [p] = await db
      .select({
        amountMinor: billingPayments.totalAmountMinor,
        currency: billingPayments.currency,
        workspaceId: billingPayments.workspaceId,
        buyerUserId: billingPayments.buyerUserId,
        kind: billingPayments.kind,
        subscriptionId: billingPayments.subscriptionId,
        checkoutSessionId: billingPayments.checkoutSessionId,
      })
      .from(billingPayments)
      .where(eq(billingPayments.paymentId, paymentId))
      .limit(1);
    if (!p) return;
    let item: PaidItem;
    if (p.kind === "topup") {
      const [topUp] = await db
        .select({ actions: aiTopups.actions })
        .from(aiTopups)
        .where(eq(aiTopups.paymentId, paymentId))
        .limit(1);
      item = { kind: "topup", actions: topUp?.actions ?? null };
    } else {
      const [sub] = p.subscriptionId
        ? await db
            .select({ plan: workspaceSubscriptions.plan, period: workspaceSubscriptions.period })
            .from(workspaceSubscriptions)
            .where(eq(workspaceSubscriptions.subscriptionId, p.subscriptionId))
            .limit(1)
        : [];
      const [session] =
        !sub && p.checkoutSessionId
          ? await db
              .select({ plan: billingCheckoutSessions.plan, period: billingCheckoutSessions.period })
              .from(billingCheckoutSessions)
              .where(eq(billingCheckoutSessions.sessionId, p.checkoutSessionId))
              .limit(1)
          : [];
      const known = sub ?? session;
      item = { kind: "plan", plan: known?.plan ?? null, period: known?.period ?? null };
    }
    await sendTelegramMessage(
      paymentAlert({
        ...base(),
        amountMinor: p.amountMinor,
        currency: p.currency,
        item,
        buyerEmail: await emailOf(p.buyerUserId),
        buyerUserId: p.buyerUserId,
        workspaceId: p.workspaceId,
        paymentId,
      }),
    );
  });
}

/**
 * A subscription's trial started (the checkout granted it; a voided one never
 * gets here) — called by the billing webhook after its transaction committed,
 * once per subscription (its first entitled state).
 */
export function notifyTrialStarted(subscriptionId: string): void {
  if (!telegramConfigured()) return;
  schedule("trial alert", async () => {
    const [sub] = await getDb()
      .select({
        plan: workspaceSubscriptions.plan,
        period: workspaceSubscriptions.period,
        trialDays: workspaceSubscriptions.trialDays,
        trialEndsAt: workspaceSubscriptions.trialEndsAt,
        workspaceId: workspaceSubscriptions.workspaceId,
        buyerUserId: workspaceSubscriptions.buyerUserId,
      })
      .from(workspaceSubscriptions)
      .where(eq(workspaceSubscriptions.subscriptionId, subscriptionId))
      .limit(1);
    if (!sub) return;
    await sendTelegramMessage(
      trialAlert({
        ...base(),
        ...sub,
        buyerEmail: await emailOf(sub.buyerUserId),
        subscriptionId,
      }),
    );
  });
}

// ── Feedback and contact ───────────────────────────────────────────────────

/** New feedback — everything about it but the message and the screenshot. */
export function notifyFeedback(feedbackId: string): void {
  if (!telegramConfigured()) return;
  schedule("feedback alert", async () => {
    const [row] = await getDb()
      .select({
        kind: feedback.kind,
        pagePath: feedback.pagePath,
        client: feedback.client,
        appVersion: feedback.appVersion,
        hasScreenshot: sql<boolean>`${feedback.screenshotKey} is not null`,
        userId: feedback.userId,
        email: users.email,
      })
      .from(feedback)
      .innerJoin(users, eq(users.id, feedback.userId))
      .where(eq(feedback.id, feedbackId))
      .limit(1);
    if (!row) return;
    await sendTelegramMessage(
      feedbackAlert({
        ...base(),
        id: feedbackId,
        kind: row.kind,
        pagePath: row.pagePath,
        screenshot: Boolean(row.hasScreenshot),
        client: row.client,
        appVersion: row.appVersion,
        senderEmail: row.email,
        senderUserId: row.userId,
        waiting: await waitingOf("feedback"),
      }),
    );
  });
}

/**
 * A confirmed student discount application that needs a site admin (an ID
 * photo, or a college email whose code couldn't be made): proof, period,
 * masked account email, link — never the name, college, address or photo.
 */
export function notifyStudentApplication(applicationId: string): void {
  if (!telegramConfigured()) return;
  schedule("student application alert", async () => {
    const [row] = await getDb()
      .select({
        proof: studentApplications.proof,
        period: studentApplications.period,
        userId: studentApplications.userId,
        email: users.email,
      })
      .from(studentApplications)
      .innerJoin(users, eq(users.id, studentApplications.userId))
      .where(eq(studentApplications.id, applicationId))
      .limit(1);
    if (!row) return;
    await sendTelegramMessage(
      studentApplicationAlert({
        ...base(),
        id: applicationId,
        proof: row.proof,
        period: row.period,
        accountEmail: row.email,
        userId: row.userId,
        waiting: await waitingOf("students"),
      }),
    );
  });
}

/**
 * A new contact-form message: reason, subject, masked sender, link — never the
 * name, company or body. The first `CONTACT_ALERTS_PER_HOUR` messages of any
 * hour (spam-filed ones not counted) are alerted one by one; past that, a
 * flood — a bot past the form's guards, or a launch day — becomes one summary
 * an hour (claimed through `ops_alert_log` like an error key), with the count
 * of what it stood in for.
 */
export function notifyContactMessage(input: ContactAlertInput): void {
  if (!telegramConfigured()) return;
  const { id, reason, subject, email, signedIn } = input;
  schedule("contact alert", async () => {
    const hourAgo = new Date(Date.now() - CONTACT_BURST_WINDOW_SECONDS * 1000);
    const [recent] = await getDb()
      .select({ n: count() })
      .from(contactMessages)
      .where(and(gte(contactMessages.createdAt, hourAgo), ne(contactMessages.status, "spam")));
    const lastHour = recent?.n ?? 0;
    if (lastHour <= CONTACT_ALERTS_PER_HOUR) {
      await sendTelegramMessage(
        contactAlert({ ...base(), id, reason, subject, senderEmail: email, signedIn, waiting: await waitingOf("contact") }),
      );
      return;
    }
    const claim = await claimOpsAlert(CONTACT_BURST_KEY, 0, CONTACT_BURST_WINDOW_SECONDS);
    if (!claim.send) return;
    await sendTelegramMessage(
      contactBurstAlert({ ...base(), lastHour, suppressed: claim.suppressed, waiting: await waitingOf("contact") }),
    );
  });
}

// ── Appeals ────────────────────────────────────────────────────────────────

/** A new appeal against a suspension: its ground, the masked sender, a link — never what they wrote. */
export function notifyAppealReceived(appealId: string): void {
  if (!telegramConfigured()) return;
  schedule("appeal alert", async () => {
    const [row] = await getDb()
      .select({ userId: accountAppeals.userId, email: users.email, ground: accountNotices.ground })
      .from(accountAppeals)
      .innerJoin(users, eq(users.id, accountAppeals.userId))
      .leftJoin(accountNotices, eq(accountNotices.id, accountAppeals.noticeId))
      .where(eq(accountAppeals.id, appealId))
      .limit(1);
    if (!row) return;
    await sendTelegramMessage(
      appealAlert({
        ...base(),
        id: appealId,
        ground: row.ground,
        senderEmail: row.email,
        userId: row.userId,
        waiting: await waitingOf("appeals"),
      }),
    );
  });
}

// ── Errors and issues ──────────────────────────────────────────────────────

export type OpsIssueInput = {
  /** `error` = a `logger.error`; `issue` = a warn someone should act on. */
  severity: "error" | "issue";
  /** The log's `event` slug — the de-duplication key. */
  event: string | null;
  /** The log's prose `message`. */
  message: string;
  /** Where it happened, from the log's meta: a server action, a deferred task, a route. */
  action?: string | null;
  task?: string | null;
  method?: string | null;
  path?: string | null;
  requestId?: string | null;
  userId?: string | null;
  workspaceId?: string | null;
};

/**
 * Events logged by a catch-all — every API 500 (`api.error`, `handleApiError`)
 * and every unhandled route error (`request.error`, `onRequestError`). One key
 * for all of them would let the first failing route hide every other for the
 * window, so their key carries the route.
 */
const CATCH_ALL_EVENTS = new Set(["api.error", "request.error"]);

/**
 * `error:<event>` (or `issue:<event>`), narrowed by the action or task — and,
 * for the catch-all events, by the method and route (`routeKey`: no query, no
 * token, ids as `:id`).
 */
export function opsIssueKey(
  input: Pick<OpsIssueInput, "severity" | "event" | "action" | "task" | "method" | "path">,
): string {
  let scope = input.action ?? input.task ?? null;
  if (!scope && input.path && input.event && CATCH_ALL_EVENTS.has(input.event)) {
    scope = `${input.method ? `${input.method.toUpperCase()} ` : ""}${routeKey(input.path)}`;
  }
  const key = `${input.severity}:${input.event ?? "unnamed"}${scope ? `:${scope}` : ""}`;
  return key.slice(0, 200);
}

function whereOf(input: OpsIssueInput): string | null {
  if (input.action) return `action ${input.action}`;
  if (input.task) return `task ${input.task}`;
  if (input.path) return input.method ? `${input.method} ${routeKey(input.path)}` : routeKey(input.path);
  return null;
}

/** Per isolate: when a key may next go to the database, and how many hits were held since. */
const localHolds = new Map<string, { until: number; held: number }>();

/**
 * The in-isolate pre-filter. Null = held (counted here, nothing else to do);
 * a number = check the database now, carrying that many held hits along.
 */
function passLocalFilter(key: string, now = Date.now()): number | null {
  const entry = localHolds.get(key);
  if (entry && now < entry.until) {
    entry.held += 1;
    return null;
  }
  if (!entry && localHolds.size >= LOCAL_MAX_KEYS) localHolds.clear();
  localHolds.set(key, { until: now + LOCAL_HOLD_MS, held: 0 });
  return entry?.held ?? 0;
}

/** Tests only: forget the in-isolate holds. */
export function resetOpsAlertHolds(): void {
  localHolds.clear();
}

/**
 * Claim the right to send for `key`, across every isolate: one atomic
 * `INSERT … ON CONFLICT DO UPDATE … WHERE last_sent_at < now() - window`
 * — a new key, or one whose window has passed, comes back (with what was
 * suppressed before it, via Postgres 18's `RETURNING old.*`); any other is
 * counted into `suppressed` for the next send. `heldLocally` is what this
 * isolate's pre-filter swallowed since it last asked; `windowSeconds` is
 * `ISSUE_WINDOW_SECONDS` unless the caller's alert has its own.
 */
export async function claimOpsAlert(
  key: string,
  heldLocally = 0,
  windowSeconds = ISSUE_WINDOW_SECONDS,
): Promise<{ send: true; suppressed: number } | { send: false }> {
  const db = getDb();
  const claimed = await db.execute<{ previously_suppressed: number | null }>(sql`
    insert into ops_alert_log (key, last_sent_at, suppressed)
    values (${key}, now(), 0)
    on conflict (key) do update set last_sent_at = now(), suppressed = 0
      where ops_alert_log.last_sent_at < now() - make_interval(secs => ${windowSeconds})
    returning old.suppressed as previously_suppressed`);
  const row = claimed.rows[0];
  if (row) return { send: true, suppressed: Number(row.previously_suppressed ?? 0) + heldLocally };
  await db.execute(sql`
    update ops_alert_log set suppressed = suppressed + ${heldLocally + 1}
    where key = ${key}`);
  return { send: false };
}

/**
 * An error (every `logger.error`) or an issue (a warn the logger was told to
 * escalate) — one message per key per window. Never for the alert path's own
 * failures (`ops_alert.*`, or anything logged while an alert task runs).
 */
export function notifyOpsIssue(input: OpsIssueInput): void {
  if (!telegramConfigured()) return;
  if (inAlert.getStore()) return;
  if (input.event?.startsWith("ops_alert.")) return;
  const key = opsIssueKey(input);
  const heldLocally = passLocalFilter(key);
  if (heldLocally === null) return;
  schedule("ops issue alert", async () => {
    const claim = await claimOpsAlert(key, heldLocally);
    if (!claim.send) return;
    const adminPath = input.workspaceId
      ? `/admin/workspaces/${encodeURIComponent(input.workspaceId)}`
      : input.userId
        ? `/admin/users/${encodeURIComponent(input.userId)}`
        : null;
    await sendTelegramMessage(
      issueAlert({
        ...base(),
        severity: input.severity,
        appVersion: APP_VERSION,
        message: input.message,
        event: input.event,
        where: whereOf(input),
        requestId: input.requestId ?? null,
        suppressed: claim.suppressed,
        logsUrl: logsLink(process.env.BETTERSTACK_LOGS_URL, input.requestId),
        adminPath,
      }),
    );
  });
}
