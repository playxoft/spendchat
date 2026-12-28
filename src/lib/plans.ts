/**
 * The personal plan catalogue — every number a plan promises, in one typed
 * place. Pure and client-safe: the server enforces these (`entitlements.ts`),
 * and the UI reads the same values to show limits and upgrade hints, so the two
 * can never disagree. Prices live next door in `pricing.ts`.
 *
 * Plans belong to a **workspace**, not a person: every workspace has its own
 * plan, and AI actions, storage, members and top-ups all belong to it. A person
 * in two workspaces counts as a member of each.
 */

export const PERSONAL_PLANS = ["free", "plus", "pro"] as const;
export type PersonalPlan = (typeof PERSONAL_PLANS)[number];

export function isPersonalPlan(value: unknown): value is PersonalPlan {
  return typeof value === "string" && (PERSONAL_PLANS as readonly string[]).includes(value);
}

export const PLAN_NAMES: Record<PersonalPlan, string> = {
  free: "Free",
  plus: "Plus",
  pro: "Pro",
};

/** Ordering for "at least this plan" checks and upgrade prompts. */
const PLAN_RANK: Record<PersonalPlan, number> = { free: 0, plus: 1, pro: 2 };

export function planAtLeast(plan: PersonalPlan, min: PersonalPlan): boolean {
  return PLAN_RANK[plan] >= PLAN_RANK[min];
}

export function isPaidPlan(plan: PersonalPlan): plan is Exclude<PersonalPlan, "free"> {
  return plan !== "free";
}

const GB = 1024 * 1024 * 1024;

export type PlanLimits = {
  /** People with access to the workspace, the owner included. */
  members: number;
  spaces: number;
  profilesPerSpace: number;
  /** For the whole workspace; resets each calendar month (UTC). */
  aiActionsPerMonth: number;
  /**
   * Longest note the tracker's AI mode turns into drafts, in characters. The
   * composer counts against it ("120 / 1,000") and the parse action and
   * `/api/v1/ai/parse` refuse a longer one. A note with a dictated clip in it
   * isn't held to this: it may run to `VOICE_NOTE_MAX_CHARS` on every plan, so a
   * full two-minute transcript (`MAX_TRANSCRIPT_CHARS`) always fits with room to fix.
   */
  aiNoteChars: number;
  /** Longest question one SpendChat AI message may ask, in characters. */
  aiQuestionChars: number;
  /** Vault files + transaction attachments, for the whole workspace. */
  storageBytes: number;
  /**
   * `max` is the hard ceiling. `displayUnlimited` shows "Unlimited" in the UI
   * instead of the number — Pro's 200 is a safety cap, and reaching it says
   * "Contact us" rather than "Upgrade".
   */
  budgets: { max: number; displayUnlimited: boolean };
  /** The seeded defaults (`DEFAULT_CATEGORIES`) count towards this. */
  categories: number;
  tags: number;
  /** Files and folders go to the 30-day trash (transactions always do). */
  fileTrash: boolean;
  /** Per-profile No access / Read / Read + write inside a space. */
  profileLevelAccess: boolean;
  /** Pay-as-you-go AI top-ups (`TOPUP`). */
  topUps: boolean;
  /**
   * The analytics page's "Insights & trends": month-end projection and
   * insights, cash flow and savings rate on the trend, category trends, the
   * spending calendar, recurring payments, unusual spends and the payee / tag /
   * profile breakdowns. Free keeps the overview, the category donut, budgets
   * and the trend over the chosen range.
   */
  advancedAnalytics: boolean;
};

export const PLAN_LIMITS: Record<PersonalPlan, PlanLimits> = {
  free: {
    members: 3,
    spaces: 2,
    profilesPerSpace: 3,
    aiActionsPerMonth: 30,
    aiNoteChars: 1000,
    aiQuestionChars: 500,
    storageBytes: 1 * GB,
    budgets: { max: 5, displayUnlimited: false },
    categories: 20,
    tags: 5,
    fileTrash: false,
    profileLevelAccess: false,
    topUps: false,
    advancedAnalytics: false,
  },
  plus: {
    members: 5,
    spaces: 6,
    profilesPerSpace: 5,
    aiActionsPerMonth: 300,
    aiNoteChars: 2000,
    aiQuestionChars: 1000,
    storageBytes: 5 * GB,
    budgets: { max: 20, displayUnlimited: false },
    categories: 30,
    tags: 10,
    fileTrash: true,
    profileLevelAccess: true,
    topUps: true,
    advancedAnalytics: true,
  },
  pro: {
    members: 10,
    spaces: 15,
    profilesPerSpace: 10,
    aiActionsPerMonth: 1000,
    aiNoteChars: 3000,
    aiQuestionChars: 2000,
    storageBytes: 20 * GB,
    budgets: { max: 200, displayUnlimited: true },
    categories: 50,
    tags: 20,
    fileTrash: true,
    profileLevelAccess: true,
    topUps: true,
    advancedAnalytics: true,
  },
};

/** The cheapest plan that unlocks a boolean feature — what an upgrade hint names. */
export function lowestPlanWith(
  feature: "fileTrash" | "profileLevelAccess" | "topUps" | "advancedAnalytics",
): PersonalPlan {
  return PERSONAL_PLANS.find((p) => PLAN_LIMITS[p][feature]) ?? "pro";
}

/** A one-time AI top-up: paid plans only, used after the monthly allowance. */
export const TOPUP = { actions: 500, validityMonths: 12 } as const;

/**
 * Voice entry (hold M) is on every plan. One clip is capped at two minutes and
 * costs one AI action per *started* minute (transcribe + parse together), so a
 * 61-second clip is two — the monthly allowance is what differs by plan.
 */
export const VOICE = { maxClipMs: 120_000, msPerAction: 60_000 } as const;

/** AI actions a voice clip of `durationMs` costs: one per started minute, at least one. */
export function voiceActionsFor(durationMs: number): number {
  const clamped = Math.min(Math.max(durationMs, 0), VOICE.maxClipMs);
  return Math.max(1, Math.ceil(clamped / VOICE.msPerAction));
}

export const TRASH_DAYS = 30;

/** People in one split group, the creator included — the same on every plan. */
export const SPLIT_GROUP_MAX_PEOPLE = 50;

// ── Invoices ───────────────────────────────────────────────────────────────

export type InvoiceTier = "free" | "addon";

export const INVOICE_LIMITS: Record<
  InvoiceTier,
  {
    /**
     * Invoices + quotes created per calendar month, per workspace. Past the
     * add-on's, the next step is a Business plan (coming soon).
     */
    perMonth: number;
    clients: number | null;
    templates: number;
    footer: boolean;
    email: boolean;
    reminders: boolean;
    recurring: boolean;
    gstFields: boolean;
    sellerDetails: number;
  }
> = {
  free: {
    perMonth: 20,
    clients: 20,
    templates: 5,
    footer: true,
    email: false,
    reminders: false,
    recurring: false,
    gstFields: false,
    sellerDetails: 3,
  },
  addon: {
    perMonth: 200,
    clients: null,
    templates: 10,
    footer: false,
    email: true,
    reminders: true,
    recurring: true,
    gstFields: true,
    sellerDetails: 10,
  },
};

/**
 * The invoice add-on, per workspace, in rupee minor units (paise) — the same
 * on Free, Plus and Pro: plans don't change invoicing, the add-on does.
 */
export const INVOICE_ADDON_PRICE = { monthly: 19900, yearly: 99900 } as const;

// ── Rate limits ────────────────────────────────────────────────────────────

/**
 * What a request counts against: adding or editing entries, viewing and
 * searching, or a call to a paid AI model. Enforced per person at the two
 * request seams (`lib/rate-limit`) — see AGENTS.md § Rate limits.
 */
/**
 * MCP — AI apps (Claude, ChatGPT, Codex, Cursor…) reaching SpendChat through
 * a connection URL (`lib/mcp/*`, Settings → AI connections). On every plan,
 * the same tools; what differs is how many tool calls one person may make a
 * day (UTC), on top of the per-minute/hour `RATE_LIMITS` every request already
 * counts against. Judged by the person's best plan across their workspaces —
 * one connection can reach several. The connected app does the thinking, so a
 * call costs us a request and a few queries, never model tokens; the cap is
 * what keeps an agent stuck in a loop from running all day.
 */
export const MCP_DAILY_CALLS: Record<PersonalPlan, number> = { free: 500, plus: 2000, pro: 5000 };

/** Live (not revoked) connections one person may hold — the same on every plan. */
export const MCP_CONNECTIONS_MAX = 10;

/** How long a tool call stays in the connection's activity log. */
export const MCP_ACTIVITY_RETENTION_DAYS = 365;

export const RATE_BUCKETS = ["create", "read", "ai"] as const;
export type RateBucket = (typeof RATE_BUCKETS)[number];

export type RateLimitNumbers = { perMinute: number; per5Minutes: number; perHour: number };

/**
 * Requests per person per window: 1 minute / 5 minutes / 1 hour. A bulk add
 * counts once. Every paid number must stay at least Free's: the limiter checks
 * Free's numbers first and only looks the plan up when a request is over them
 * (`tests/unit/plans.test.ts` guards it).
 */
export const RATE_LIMITS: Record<PersonalPlan, Record<RateBucket, RateLimitNumbers>> = {
  free: {
    create: { perMinute: 20, per5Minutes: 60, perHour: 300 },
    read: { perMinute: 120, per5Minutes: 400, perHour: 2000 },
    ai: { perMinute: 3, per5Minutes: 6, perHour: 10 },
  },
  plus: {
    create: { perMinute: 30, per5Minutes: 100, perHour: 500 },
    read: { perMinute: 180, per5Minutes: 600, perHour: 3000 },
    ai: { perMinute: 5, per5Minutes: 15, perHour: 30 },
  },
  pro: {
    create: { perMinute: 40, per5Minutes: 150, perHour: 800 },
    read: { perMinute: 240, per5Minutes: 900, perHour: 5000 },
    ai: { perMinute: 6, per5Minutes: 20, perHour: 60 },
  },
};
