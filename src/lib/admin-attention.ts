/**
 * The admin console's tab badges — pure rules, shared by the nav (client) and
 * the counting service (server).
 *
 * Two kinds of count:
 * - **Waiting** (Feedback, Contact, Appeals, Students): items still in their
 *   first state — feedback `new`, a contact message `new` (spam is filed apart),
 *   an appeal `open`, a student application `in_review`. They clear when someone handles the item, not when the tab is seen,
 *   and they're the same numbers the Telegram alerts carry.
 * - **New since you looked** (Users, Workspaces, Plans): rows created after
 *   this browser last opened the tab. The stamps live in the browser
 *   (`localStorage`, `ADMIN_SEEN_KEY`) and travel to the count as arguments —
 *   not a cookie, because setting a cookie from a server action re-renders the
 *   whole page, and the nav asks every minute. A tab never opened here starts
 *   at "now": a new browser shows nothing until something arrives.
 */

export const SEEN_TABS = ["users", "workspaces", "plans"] as const;
export type SeenTab = (typeof SEEN_TABS)[number];
/** Epoch milliseconds this browser last opened each tab. */
export type SeenStamps = Partial<Record<SeenTab, number>>;

export const WAITING_TABS = ["feedback", "contact", "appeals", "students"] as const;
export type WaitingTab = (typeof WAITING_TABS)[number];

export type AdminTabKey = SeenTab | WaitingTab;
export type AdminTabCounts = Record<AdminTabKey, number>;

export const EMPTY_TAB_COUNTS: AdminTabCounts = {
  users: 0,
  workspaces: 0,
  plans: 0,
  feedback: 0,
  contact: 0,
  appeals: 0,
  students: 0,
};

export const ADMIN_SEEN_KEY = "sc_admin_seen";

/** A stamp older than this is treated as this far back: the count stays a cheap, bounded scan. */
export const SEEN_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

/** The tab an admin path belongs to (`/admin/users/…` → users), or null for tabs without a badge. */
export function adminTabOf(pathname: string): AdminTabKey | null {
  const m = /^\/admin\/([a-z]+)(?:[/?#]|$)/.exec(pathname);
  const seg = m?.[1];
  if (!seg) return null;
  return (SEEN_TABS as readonly string[]).includes(seg) || (WAITING_TABS as readonly string[]).includes(seg)
    ? (seg as AdminTabKey)
    : null;
}

export function isSeenTab(tab: AdminTabKey | null): tab is SeenTab {
  return tab !== null && (SEEN_TABS as readonly string[]).includes(tab);
}

/**
 * Read the stored stamps, dropping anything that isn't a finite number for a
 * known tab — it's browser storage, so it's input.
 */
export function parseSeenStamps(raw: string | null | undefined): SeenStamps {
  if (!raw) return {};
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!value || typeof value !== "object") return {};
  const out: SeenStamps = {};
  for (const tab of SEEN_TABS) {
    const v = (value as Record<string, unknown>)[tab];
    if (typeof v === "number" && Number.isFinite(v) && v > 0) out[tab] = v;
  }
  return out;
}

/**
 * The stamps after a visit: the visited tab (if it has one) is seen `now`, and
 * every tab never seen in this browser starts at `now` too.
 */
export function stampVisit(stamps: SeenStamps, visited: AdminTabKey | null, now: number): SeenStamps {
  const next: SeenStamps = { ...stamps };
  for (const tab of SEEN_TABS) if (next[tab] === undefined) next[tab] = now;
  if (isSeenTab(visited)) next[visited] = now;
  return next;
}

/**
 * The instant to count from, as the server takes it: never in the future (a
 * skewed clock would hide arrivals) and never further back than
 * `SEEN_MAX_AGE_MS`. A missing stamp is `now` — nothing is new yet.
 */
export function countFrom(stamp: number | undefined, now: number): Date {
  if (stamp === undefined || !Number.isFinite(stamp)) return new Date(now);
  return new Date(Math.min(now, Math.max(stamp, now - SEEN_MAX_AGE_MS)));
}

/** What a badge shows: nothing at 0, "99+" past 99. */
export function badgeText(n: number): string | null {
  if (!Number.isFinite(n) || n <= 0) return null;
  return n > 99 ? "99+" : String(Math.floor(n));
}

/** The badge's spoken form, appended to the tab's name. */
export function badgeLabel(tab: AdminTabKey, n: number): string | null {
  if (badgeText(n) === null) return null;
  const waiting = (WAITING_TABS as readonly string[]).includes(tab);
  return waiting ? `${n} waiting` : `${n} new`;
}
