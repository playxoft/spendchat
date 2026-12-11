import { ADMIN_VIEW_PARAM, adminViewHref, formatAdminView, parseAdminView, type AdminView } from "@/lib/admin-view";
import type { Acquisition } from "@/lib/attribution";
import { isFailingStatus, isLiveStatus } from "@/lib/billing-rules";
import type { PersonalPlan } from "@/lib/plans";

/**
 * The pure halves of the site admin's monitoring reads
 * (`services/admin-monitor.ts`): what a search box matches, which audit
 * details are safe to show, where a workspace's plan comes from. Kept apart so
 * the rules can be tested without a database.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Long enough for any real address; anything longer can't match one. */
const QUERY_MAX = 320;

/** The shortest part of an email or a name a search takes — one letter would match half the table. */
export const ADMIN_TERM_MIN = 2;

/** The deepest page a list serves — past it, offsets only cost the database. */
export const ADMIN_MAX_PAGE = 10_000;

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

/** `local@domain.tld`: one "@", something before it, and a dot with something after it in the domain. */
const WHOLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@.]+$/;

/** `Name <addr>` (or `"Name" <addr>`, or just `<addr>`) — how a mail client shows a sender. */
const NAMED_ADDRESS_RE = /^[^<>]*<([^<>]*)>$/;
/** Quotes a pasted address may come wrapped in. */
const QUOTES: Record<string, string> = { '"': '"', "'": "'", "“": "”", "‘": "’", "`": "`" };

/**
 * Search text as an admin pastes it, unwrapped: `Ana <ana@example.com>` →
 * the address in the brackets; surrounding quotes or angle brackets and a
 * `mailto:` taken off; trailing `.`, `,` or `;` (the end of the sentence it
 * was copied from) dropped. Repeated until nothing changes, so
 * `"<ana@example.com>",` comes out as the bare address.
 */
export function normalizeAdminQuery(q: string | null | undefined): string {
  let value = (q ?? "").trim();
  // Each round takes at least one character off, or stops; the cap only bounds a pathological paste.
  for (let round = 0; round < 16; round++) {
    const before = value;
    const named = NAMED_ADDRESS_RE.exec(value);
    if (named) value = named[1]!;
    value = value.replace(/[.,;]+$/, "");
    const close = QUOTES[value[0] ?? ""];
    if (close && value.length >= 2 && value.endsWith(close)) value = value.slice(1, -1);
    value = value.replace(/^mailto:/i, "").trim();
    if (value === before) break;
  }
  return value;
}

/**
 * What a search box matches, after `normalizeAdminQuery`:
 * - an id (exact);
 * - a whole email address (`a@b.c`), matched exactly on `lower(email)`;
 * - otherwise **part of an email or a name**, at least `ADMIN_TERM_MIN`
 *   characters, matched case-insensitively anywhere in either (`likePattern`).
 * Anything shorter or longer than that matches nothing. Text with an "@" in
 * it — a whole address or part of one — never sits in a URL
 * (`isAddressSearch`): the server resolves it first (`resolveAdminSearch`).
 */
export type AdminQuery =
  | { kind: "all" }
  | { kind: "id"; id: string }
  | { kind: "email"; email: string }
  | { kind: "term"; term: string }
  | { kind: "none" };

export function parseAdminQuery(q: string | null | undefined): AdminQuery {
  const value = normalizeAdminQuery(q);
  if (!value) return { kind: "all" };
  if (value.length > QUERY_MAX) return { kind: "none" };
  if (isUuid(value)) return { kind: "id", id: value.toLowerCase() };
  if (WHOLE_EMAIL_RE.test(value)) return { kind: "email", email: value.toLowerCase() };
  if (value.length < ADMIN_TERM_MIN) return { kind: "none" };
  return { kind: "term", term: value };
}

/**
 * Search text with an "@" anywhere in it — all or part of an address, however
 * it's wrapped. It goes through the server (`resolveAdminSearch`) and never
 * into a URL: a near-whole address (`ana@example`, `ana@example.com.`) is as
 * personal as a whole one.
 */
export function isAddressSearch(q: string | null | undefined): boolean {
  return (q ?? "").includes("@");
}

/**
 * What may stand in a URL for an address search that matched several
 * accounts: the part before the first "@" (`ana` for `ana@exam`), else the
 * part after the last one (`example.com` for `@example.com`). Neither has an
 * "@", so neither is an address. Null when neither is `ADMIN_TERM_MIN` long.
 */
export function addressFragment(text: string): string | null {
  const at = text.indexOf("@");
  if (at < 0) return null;
  const local = text.slice(0, at).trim();
  if (local.length >= ADMIN_TERM_MIN) return local;
  const domain = text.slice(text.lastIndexOf("@") + 1).trim();
  return domain.length >= ADMIN_TERM_MIN ? domain : null;
}

/**
 * `term` as an `ILIKE` pattern that matches it anywhere, literally: `\`, `%`
 * and `_` are escaped (Postgres's default LIKE escape is the backslash), so
 * `50%` or `a_b` find exactly that text, never "anything".
 */
export function likePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** The console pages with a search box — the only places a search may land. */
export const ADMIN_SEARCH_PATHS = ["/admin/users", "/admin/workspaces", "/admin/plans"] as const;
export type AdminSearchPath = (typeof ADMIN_SEARCH_PATHS)[number];

/**
 * Where a search leads: an id (the one searched for, or the one account an
 * address search found), part of an email or a name (with no "@" in it), no
 * search at all, or no match. An address, whole or part, never becomes part of
 * a URL — so it isn't in the browser's history, a bookmark, a shared link or a
 * request log.
 */
export type AdminSearchTarget =
  | { kind: "all" }
  | { kind: "id"; id: string }
  | { kind: "term"; term: string }
  | { kind: "nomatch" };

/** A filter/sort param a search may carry along: a short plain word, or nothing. */
const KEEP_VALUE = /^[A-Za-z]{1,24}$/;

/**
 * The page URL a resolved search redirects to: `?q=<id>` for an id,
 * `?q=<part>` for part of an email or a name, `?nomatch=1` for no match,
 * none of them for an empty search — plus whichever of
 * the page's other params (`keep`: filter, sort, plan, tab) are plain words.
 * Paging restarts. `view` — the account or workspace an id search found
 * (`adminSearchView`) — opens it in the side panel (`?view=user:<id>`); only
 * for an id target, so it's never anything but an id.
 */
export function adminSearchHref(
  path: AdminSearchPath,
  target: AdminSearchTarget,
  keep: Record<string, string | null | undefined> = {},
  view: AdminView | null = null,
): string {
  const qs = new URLSearchParams();
  if (target.kind === "id") qs.set("q", target.id);
  // A term with an "@" is never written, whoever built the target — it lands as no match.
  else if (target.kind === "term" && !isAddressSearch(target.term)) qs.set("q", target.term);
  else if (target.kind !== "all") qs.set("nomatch", "1");
  for (const [k, v] of Object.entries(keep)) {
    if (k === "q" || k === "nomatch" || k === "page" || k === ADMIN_VIEW_PARAM) continue;
    if (typeof v === "string" && KEEP_VALUE.test(v)) qs.set(k, v);
  }
  // Re-parsed, so whatever built `view`, only `<kind>:<uuid>` is ever written.
  const panel = target.kind === "id" && view ? parseAdminView(formatAdminView(view)) : null;
  return adminViewHref(path, qs, panel);
}

/** A 1-based page number from untrusted input. */
export function clampPage(page: unknown): number {
  const n = Math.floor(Number(page));
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(n, ADMIN_MAX_PAGE);
}

/** `value` if it's one of `allowed`, else `fallback` — for sort/filter params. */
export function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

const CHANNEL_MAX = 40;

/**
 * The first-touch channel of an account, by the growth report's rule
 * (`scripts/growth-report.mjs`): the first of utm_source, `?ref=`, the referrer
 * host; "direct" when a visit was recorded with none of them; null when no
 * visit was recorded at all. Capped, so a crafted tag can't fill a table cell.
 */
export function acquisitionChannel(a: Acquisition | null | undefined): string | null {
  if (!a || typeof a !== "object") return null;
  const pick = [a.source, a.ref, a.referrer].find((v): v is string => typeof v === "string" && v.trim() !== "");
  if (pick) return pick.trim().slice(0, CHANNEL_MAX);
  return a.capturedAt ? "direct" : null;
}

/**
 * Where a workspace's plan comes from (`settleWorkspacePlan` sets it to the
 * higher of the two): the live subscription when that's what gives it the
 * plan, else an active grant; "manual" for a paid plan with neither behind it
 * (set by hand with `pnpm plan:set:dev`, so it's never mistaken for a sale).
 */
export type PlanSource = "free" | "subscription" | "grant" | "manual";

export function planSourceOf(plan: PersonalPlan, paid: PersonalPlan, granted: PersonalPlan): PlanSource {
  if (plan === "free") return "free";
  if (paid === plan) return "subscription";
  if (granted === plan) return "grant";
  return "manual";
}

/**
 * Plans → Purchased's status filter. Each is a predicate on the subscription
 * row (`purchaseFilterSql` in `services/admin-monitor.ts`), so one row can
 * match two — a trial that won't renew is both trialing and cancelling.
 * `paying` (the default) is a live status that gives the plan (`entitlesPlan`)
 * and not void — what the overview's "Subscribed" counts; trialing,
 * cancelling and failing are parts of it. `pending` is the other live
 * statuses — not paid yet, or paused — and not void; `ended` is everything
 * else, void included. `paying` + `pending` + `ended` = `all`.
 */
export const PURCHASE_FILTERS = ["paying", "trialing", "cancelling", "failing", "pending", "ended", "all"] as const;
export type PurchaseFilter = (typeof PURCHASE_FILTERS)[number];

/**
 * A subscription's one-word state on Plans → Purchased, the most pressing
 * first: void (superseded — it never entitles anything), ended (no longer a
 * live status), then the live ones — pending (not paid yet), paused, on hold
 * (every retry failed, B3), failing (`past_due`, the provider is retrying),
 * cancelling (ends at the period's end), trialing (`inTrialNow`), active.
 * The list shows a trial or a cancellation the state doesn't name beside it.
 */
export type PurchaseState =
  | "void"
  | "ended"
  | "pending"
  | "paused"
  | "on_hold"
  | "failing"
  | "cancelling"
  | "trialing"
  | "active";

export function purchaseState(sub: {
  status: string;
  /** `superseded_at` is set. */
  superseded: boolean;
  cancelAtPeriodEnd: boolean;
  /** `inTrialNow` (`services/billing.ts`). */
  inTrial: boolean;
}): PurchaseState {
  if (sub.superseded) return "void";
  if (!isLiveStatus(sub.status)) return "ended";
  if (sub.status === "pending") return "pending";
  if (sub.status === "paused") return "paused";
  if (sub.status === "on_hold") return "on_hold";
  if (isFailingStatus(sub.status)) return "failing";
  if (sub.cancelAtPeriodEnd) return "cancelling";
  if (sub.inTrial) return "trialing";
  return "active";
}

/** The last `n` UTC days ending on `now`'s, oldest first, as `YYYY-MM-DD`. */
export function lastUtcDays(now: Date, n: number): string[] {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Array.from({ length: n }, (_, i) => new Date(today - (n - 1 - i) * 86_400_000).toISOString().slice(0, 10));
}

type Scalar = string | number | boolean | null;

/**
 * Keys an audit row's `details` never shows: anything that could name a
 * person, carry a code in clear (or part of one — a promo code's `hint`), or
 * an amount. Ids (`…Id`) are fine — they're what the page links by.
 */
const PERSONAL_KEY = /e-?mail|codes?$|hint|name|note|token|secret|amount|price|total|message|title|description|phone|address/i;
const ID_KEY = /Ids?$/;
const VALUE_MAX = 200;

function keyAllowed(key: string): boolean {
  return ID_KEY.test(key) || !PERSONAL_KEY.test(key);
}

function safeScalar(value: unknown): Scalar | undefined {
  if (value === null) return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string") {
    // An "@" could be an address, wherever it sits.
    if (value.includes("@") || value.length > VALUE_MAX) return undefined;
    return value;
  }
  return undefined;
}

function safeValue(value: unknown): Scalar | undefined {
  if (Array.isArray(value)) {
    const parts = value.map(safeScalar);
    if (parts.some((p) => p === undefined || p === null)) return undefined;
    const joined = parts.join(", ");
    return joined.length > VALUE_MAX ? undefined : joined;
  }
  return safeScalar(value);
}

/**
 * The part of an audit row's `details` the monitoring pages show: scalar
 * values under non-personal keys (plan, endsAt, durationDays, a ban's reason,
 * …). A plain object one level down (`planChange: { from, to }`) is flattened
 * to `planChange.from`; anything deeper, any value with an "@", and any long
 * string is dropped.
 */
export function publicAuditDetails(details: unknown): Record<string, Scalar> {
  const out: Record<string, Scalar> = {};
  if (!details || typeof details !== "object" || Array.isArray(details)) return out;
  for (const [key, value] of Object.entries(details as Record<string, unknown>)) {
    if (!keyAllowed(key)) continue;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const [sub, inner] of Object.entries(value as Record<string, unknown>)) {
        if (!keyAllowed(sub)) continue;
        const v = safeScalar(inner);
        if (v !== undefined) out[`${key}.${sub}`] = v;
      }
      continue;
    }
    const v = safeValue(value);
    if (v !== undefined) out[key] = v;
  }
  return out;
}
