import { banGroundLabel } from "@/lib/account-notices";
import type { Acquisition } from "@/lib/attribution";
import { HEARD_FROM_OPTIONS } from "@/lib/attribution";
import { safeClientSummary, safePagePath } from "@/lib/feedback-client";
import { withoutQueryParams } from "@/lib/logger";
import { formatMoney } from "@/lib/money";
import { PLAN_NAMES, isPersonalPlan } from "@/lib/plans";
import { maskEmail } from "@/lib/privacy-mask";

/**
 * The text of every ops alert (`services/ops-alerts.ts` → `lib/telegram.ts`).
 * Pure: plain values in, Telegram HTML out — no DB, no env.
 *
 * **Content rule (the owner's decision, not negotiable).** Telegram is a third
 * party with no data-processing agreement, so a message carries only what
 * lets us act without identifying anyone: ids, a masked email (`maskEmail`,
 * applied here — callers hand over the raw address), a country (never a
 * city), a device type, a plan, an amount, a referrer *host*, a first page
 * path, and links into `/admin`. Never a name, a full email, a screenshot, or
 * anything a person typed — the one exception is a contact message's subject.
 * The builders take no name or free-text field at all, so one can't slip in;
 * keep it that way when adding a field.
 *
 * Every interpolated value is HTML-escaped and has its whitespace collapsed
 * (so a value can't forge a line of its own, like a fake "Open:" link) and is
 * cut to a sane length; only the bold header is markup we wrote.
 */

export type AlertEnvironment = "production" | "beta" | "development";

type Base = {
  environment: AlertEnvironment;
  /** Absolute origin for the admin links, no trailing slash. */
  origin: string;
};

// ── Helpers ────────────────────────────────────────────────────────────────

/** Escape for Telegram's HTML parse mode (`&`, `<`, `>` and `"` are all it needs). */
export function escapeTelegramHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** One line, escaped, at most `max` characters (before escaping). */
function clean(value: string, max = 200): string {
  const flat = value.replace(/[\p{Cc}\p{Cs}\u2028\u2029]/gu, " ").replace(/\s+/g, " ").trim();
  const cut = flat.length > max ? `${Array.from(flat).slice(0, max - 1).join("")}…` : flat;
  return escapeTelegramHtml(cut);
}

function header(environment: AlertEnvironment, title: string): string {
  const tag = environment === "beta" ? "[beta] " : environment === "development" ? "[dev] " : "";
  return `<b>${escapeTelegramHtml(`${tag}${title}`)}</b>`;
}

type Line = [label: string, value: string | null | undefined, max?: number];

function render(environment: AlertEnvironment, title: string, lines: Line[]): string {
  const body = lines
    .filter(([, value]) => value !== null && value !== undefined && value !== "")
    .map(([label, value, max]) => `${escapeTelegramHtml(label)}: ${clean(value as string, max)}`);
  return [header(environment, title), "", ...body].join("\n");
}

function link(origin: string, path: string): string {
  return `${origin.replace(/\/$/, "")}${path}`;
}

const enc = encodeURIComponent;

function yesNo(value: boolean): string {
  return value ? "yes" : "no";
}

/**
 * The running count an alert carries — the same number as the admin console's
 * tab badge (`services/attention-counts.ts`), e.g. "3 new feedback". Null (the
 * count couldn't be read) drops the line rather than guessing.
 */
function tally(n: number | null | undefined, noun: string): string | null {
  if (n === null || n === undefined || !Number.isFinite(n) || n < 0) return null;
  return `${n} ${noun}`;
}

/** "IN" → "India"; an unknown or missing code → "unknown". */
export function countryName(code: string | null | undefined): string {
  const c = code?.trim().toUpperCase();
  if (!c || !/^[A-Z]{2}$/.test(c)) return "unknown";
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(c) ?? c;
  } catch {
    return c;
  }
}

/** "pro", "monthly" → "Pro · monthly". */
export function planLabel(plan: string | null | undefined, period?: string | null): string {
  const name = plan && isPersonalPlan(plan) ? PLAN_NAMES[plan] : (plan ?? "unknown plan");
  return period ? `${name} · ${period}` : name;
}

/**
 * The "how did you hear about us" answer as a label: a fixed choice, "skipped",
 * or "not asked yet". The free text behind "Other" is something the person
 * typed — never shown, only "Other".
 */
export function heardFromLabel(acquisition: Acquisition | null | undefined): string {
  const answer = acquisition?.heardFrom;
  if (!answer) return "not asked yet";
  if (answer === "skipped") return "skipped";
  return HEARD_FROM_OPTIONS.find((o) => o.value === answer)?.label ?? "Other";
}

const DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/**
 * The log viewer link for one request: `BETTERSTACK_LOGS_URL` with the request
 * id as its query. A URL with a `{requestId}` placeholder gets it there; one
 * that ends in `=` (`…&q=`) gets it appended; any other gets `q=<id>` added.
 */
export function logsLink(baseUrl: string | null | undefined, requestId: string | null | undefined): string | null {
  const base = baseUrl?.trim();
  if (!base || !/^https:\/\/\S+$/.test(base)) return null;
  if (!requestId) return base;
  const id = enc(requestId);
  if (base.includes("{requestId}")) return base.replace("{requestId}", id);
  if (/[?&][^=&?]+=$/.test(base)) return `${base}${id}`;
  return `${base}${base.includes("?") ? "&" : "?"}q=${id}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A long opaque run of letters *and* digits — a share or invite token in a
 * path, a signature — is a credential, not an id: it becomes `<token>`. A
 * uuid is an id and stays; a long camelCase action name has no digits and
 * stays too.
 */
export function scrubTokens(text: string): string {
  return text.replace(/[A-Za-z0-9_-]{24,}/g, (m) => (UUID.test(m) || !/\d/.test(m) || !/[A-Za-z]/.test(m) ? m : "<token>"));
}

/**
 * A log `message` made fit for the chat. Messages are already user-data-free
 * by the logging rules; this is the belt to those braces: a Drizzle query
 * error's `params:` tail (bound values — could be anyone's note or amount) is
 * cut off, anything shaped like an email address is masked, and token-like
 * runs (`scrubTokens`) are dropped.
 */
export function alertSafeMessage(message: string): string {
  const cut = withoutQueryParams(message);
  // Walk the text's word-like runs once (linear — no backtracking between two
  // unbounded classes) and mask any run that holds a "@" with something on
  // both sides of it.
  const masked = cut.replace(/[^\s<>()[\]"',;:]+/g, (run) =>
    /[^@]@[^@]/.test(run) ? maskEmail(run) : run,
  );
  return scrubTokens(masked);
}

/** Where it happened, without a query string or a token in the path. */
function safeWhere(where: string | null): string {
  if (!where) return "—";
  return scrubTokens(where.split(/[?#]/)[0] ?? where);
}

/**
 * A request path made into a stable name for its route: no query string, a
 * token (`scrubTokens`) as `<token>`, and an id — a uuid or a run of digits —
 * as `:id`, so `/api/v1/files/0195…` and `/api/v1/files/0196…` are one route.
 * A route pattern (`/api/v1/files/[id]`) comes through unchanged.
 */
export function routeKey(path: string): string {
  const bare = path.split(/[?#]/)[0] ?? path;
  return scrubTokens(bare)
    .split("/")
    .map((seg) =>
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg) || /^\d+$/.test(seg) ? ":id" : seg,
    )
    .join("/");
}

// ── New signup ─────────────────────────────────────────────────────────────

export type SignupAlertInput = Base & {
  userId: string;
  email: string | null;
  emailVerified: boolean;
  /** `users.acquisition` — only the channel fields and the fixed "heard from" choice are read. */
  acquisition: Acquisition | null;
  /** From `deviceLabel`, or null when the request didn't say. */
  device: string | null;
  /** ISO country code (the one they confirmed at onboarding). */
  country: string | null;
  /** Accounts created today (UTC), this one included; null drops the line. */
  today?: number | null;
};

export function signupAlert(i: SignupAlertInput): string {
  const a = i.acquisition;
  const tags = [a?.source, a?.medium, a?.campaign].filter((v): v is string => Boolean(v));
  return render(i.environment, "🎉 New Signup", [
    ["User", maskEmail(i.email)],
    ["Heard about us", heardFromLabel(a)],
    ["User ID", i.userId],
    ["Email verified", yesNo(i.emailVerified)],
    ["Device", i.device ?? "unknown"],
    ["Location", countryName(i.country)],
    ["Referrer", a?.referrer ?? "direct"],
    ["Campaign", tags.length > 0 ? tags.join(" / ") : null],
    ["Ref", a?.ref ?? null],
    ["First page", a?.landing ?? "—"],
    ["Today", tally(i.today, i.today === 1 ? "signup (UTC)" : "signups (UTC)")],
    ["Open", link(i.origin, `/admin/users/${enc(i.userId)}`), 400],
  ]);
}

// ── Payment received ───────────────────────────────────────────────────────

export type PaidItem =
  | { kind: "plan"; plan: string | null; period: string | null }
  | { kind: "topup"; actions: number | null };

export type PaymentAlertInput = Base & {
  amountMinor: number;
  currency: string;
  item: PaidItem;
  buyerEmail: string | null;
  buyerUserId: string | null;
  workspaceId: string;
  paymentId: string;
};

function paidItemLabel(item: PaidItem): string {
  if (item.kind === "plan") return planLabel(item.plan, item.period);
  return item.actions === null ? "AI top-up · not granted" : `AI top-up · ${item.actions} actions`;
}

function amountLabel(minor: number, currency: string): string {
  try {
    return formatMoney(minor, currency, "en-US");
  } catch {
    return `${minor} ${currency} (minor units)`;
  }
}

export function paymentAlert(i: PaymentAlertInput): string {
  return render(i.environment, "💰 Payment Received", [
    ["Amount", amountLabel(i.amountMinor, i.currency)],
    [i.item.kind === "plan" ? "Plan" : "Item", paidItemLabel(i.item)],
    ["Customer", maskEmail(i.buyerEmail)],
    ["User ID", i.buyerUserId ?? "—"],
    ["Workspace", i.workspaceId],
    ["Payment ID", i.paymentId],
    ["Open", link(i.origin, `/admin/workspaces/${enc(i.workspaceId)}`), 400],
  ]);
}

// ── Trial started ──────────────────────────────────────────────────────────

export type TrialAlertInput = Base & {
  plan: string;
  period: string;
  trialDays: number;
  trialEndsAt: Date | null;
  buyerEmail: string | null;
  buyerUserId: string | null;
  workspaceId: string;
  subscriptionId: string;
};

export function trialAlert(i: TrialAlertInput): string {
  const ends = i.trialEndsAt && !Number.isNaN(i.trialEndsAt.getTime()) ? DATE.format(i.trialEndsAt) : "unknown";
  return render(i.environment, "🧪 Trial Started", [
    ["Plan", planLabel(i.plan, i.period)],
    ["Trial ends", i.trialDays > 0 ? `${ends} (${i.trialDays} days)` : ends],
    ["Customer", maskEmail(i.buyerEmail)],
    ["User ID", i.buyerUserId ?? "—"],
    ["Workspace", i.workspaceId],
    ["Subscription ID", i.subscriptionId],
    ["Open", link(i.origin, `/admin/workspaces/${enc(i.workspaceId)}`), 400],
  ]);
}

// ── New feedback ───────────────────────────────────────────────────────────

const FEEDBACK_KIND_LABELS: Record<string, string> = { bug: "Bug", idea: "Idea", other: "Other" };

export type FeedbackAlertInput = Base & {
  id: string;
  kind: string;
  /** The stored page path — shown only if it's a plain path (`safePagePath`). */
  pagePath: string | null;
  screenshot: boolean;
  /** The stored client summary — shown only in its one shape (`safeClientSummary`). */
  client: string | null;
  appVersion: string | null;
  senderEmail: string | null;
  senderUserId: string;
  /** Feedback still `new`, this one included — the Feedback tab's badge. */
  waiting?: number | null;
};

/**
 * The message itself is never an input: it's what the person typed. The page
 * and client come from the browser, so they're re-checked here (the service
 * already did, but a row from before it did may not have been) and shown only
 * in the shapes we write — anything else is "—".
 */
export function feedbackAlert(i: FeedbackAlertInput): string {
  const page = safePagePath(i.pagePath);
  return render(i.environment, `💬 New Feedback · ${FEEDBACK_KIND_LABELS[i.kind] ?? "Other"}`, [
    ["Page", page ? scrubTokens(page) : "—", 300],
    ["Screenshot", yesNo(i.screenshot)],
    ["Client", safeClientSummary(i.client) ?? "—"],
    ["App version", i.appVersion ?? "—"],
    ["From", maskEmail(i.senderEmail)],
    ["User ID", i.senderUserId],
    ["Waiting", tally(i.waiting, "new feedback")],
    ["Open", link(i.origin, `/admin/feedback?id=${enc(i.id)}`), 400],
  ]);
}

// ── New student discount application ───────────────────────────────────────

export type StudentApplicationAlertInput = Base & {
  id: string;
  proof: "college_email" | "student_id";
  period: string;
  /** The applicant's account email — masked here, never shown whole. */
  accountEmail: string | null;
  userId: string;
  /** Applications still `in_review`, this one included — the Students tab's badge. */
  waiting?: number | null;
};

/**
 * A confirmed student discount application that needs a person: an ID photo
 * to check (or a college email whose code couldn't be made on its own). Never
 * the name, college, the address they confirmed or the photo.
 */
export function studentApplicationAlert(i: StudentApplicationAlertInput): string {
  return render(i.environment, "🎓 Student discount · check needed", [
    ["Proof", i.proof === "student_id" ? "Student ID photo" : "College email (code not made yet)"],
    ["Billing", i.period],
    ["From", maskEmail(i.accountEmail)],
    ["User ID", i.userId],
    ["Waiting", tally(i.waiting, "waiting")],
    ["Open", link(i.origin, `/admin/students?id=${enc(i.id)}`), 400],
  ]);
}

// ── New contact message ────────────────────────────────────────────────────

const CONTACT_REASON_LABELS: Record<string, string> = {
  general: "General",
  support: "Support",
  billing: "Billing",
  enterprise: "Enterprise",
  partnership: "Partnership",
  contract: "Contract",
  privacy: "Privacy",
  security: "Security",
  press: "Press",
  feedback: "Feedback",
  other: "Other",
};

export type ContactAlertMessageInput = Base & {
  id: string;
  reason: string;
  /** The one typed value an alert may carry (the owner's exception). */
  subject: string;
  senderEmail: string;
  signedIn: boolean;
  /** Contact messages still `new`, this one included — the Contact tab's badge. */
  waiting?: number | null;
};

/** The name, company and message body are never inputs. */
export function contactAlert(i: ContactAlertMessageInput): string {
  return render(i.environment, "📨 New Contact", [
    ["Reason", CONTACT_REASON_LABELS[i.reason] ?? i.reason],
    ["Subject", i.subject || "—", 160],
    ["From", maskEmail(i.senderEmail)],
    ["Signed in", yesNo(i.signedIn)],
    ["Waiting", tally(i.waiting, "unanswered")],
    ["Open", link(i.origin, `/admin/contact/${enc(i.id)}`), 400],
  ]);
}

export type ContactBurstAlertInput = Base & {
  /** Contact messages (spam-filed ones not counted) in the last hour. */
  lastHour: number;
  /** Messages since the previous summary that got no alert of their own. */
  suppressed: number;
  /** Contact messages still `new` — the Contact tab's badge. */
  waiting?: number | null;
};

/**
 * Past the hourly alert budget (`CONTACT_ALERTS_PER_HOUR` in
 * `services/ops-alerts.ts`), one summary an hour instead of a message each —
 * a count and the inbox link, nothing anyone typed.
 */
export function contactBurstAlert(i: ContactBurstAlertInput): string {
  return render(i.environment, "📨 Many Contact Messages", [
    ["Last hour", `${i.lastHour} messages`],
    ["Not alerted", i.suppressed > 0 ? `${i.suppressed} more since the last summary` : null],
    ["Waiting", tally(i.waiting, "unanswered")],
    ["Open", link(i.origin, "/admin/contact"), 400],
  ]);
}

// ── New appeal ─────────────────────────────────────────────────────────────

export type AppealAlertInput = Base & {
  id: string;
  /** The ground of the suspension it answers (a `BAN_GROUNDS` key). */
  ground: string | null;
  senderEmail: string | null;
  userId: string;
  /** Appeals still `open`, this one included — the Appeals tab's badge. */
  waiting?: number | null;
};

/** The appeal's text is never an input: it's what the person typed. */
export function appealAlert(i: AppealAlertInput): string {
  return render(i.environment, "⚖️ New Appeal", [
    ["Ground", banGroundLabel(i.ground) ?? "unknown"],
    ["From", maskEmail(i.senderEmail)],
    ["User ID", i.userId],
    ["Waiting", tally(i.waiting, i.waiting === 1 ? "open appeal" : "open appeals")],
    ["Open", link(i.origin, `/admin/appeals/${enc(i.id)}`), 400],
  ]);
}

// ── Errors and issues ──────────────────────────────────────────────────────

export type IssueAlertInput = Base & {
  /** `error` → 🚨 Error (a `logger.error`); `issue` → ⚠️ Issue (a warn that needs acting on). */
  severity: "error" | "issue";
  appVersion: string;
  /** The log `message` (prose, user-data-free by the logging rules). */
  message: string;
  event: string | null;
  /** "action createTransaction", "task budget check", "GET /app" … */
  where: string | null;
  requestId: string | null;
  /** How many more of the same were held back since the last alert. */
  suppressed: number;
  logsUrl: string | null;
  /** An admin page for the account involved, when there is one. */
  adminPath: string | null;
};

export function issueAlert(i: IssueAlertInput): string {
  const title = i.severity === "error" ? "🚨 Error" : "⚠️ Issue";
  return render(i.environment, title, [
    ["Environment", i.environment],
    ["App version", i.appVersion],
    ["What", alertSafeMessage(i.message), 600],
    ["Event", i.event ?? "—"],
    ["Where", safeWhere(i.where)],
    ["Request ID", i.requestId ?? "—"],
    ["Suppressed", i.suppressed > 0 ? `${i.suppressed} more since the last alert` : null],
    ["Logs", i.logsUrl, 600],
    ["Open", i.adminPath ? link(i.origin, i.adminPath) : null, 400],
  ]);
}
