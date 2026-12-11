import "server-only";
import { and, asc, count, desc, eq, gt, gte, ilike, inArray, isNotNull, isNull, lt, ne, not, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { alias, unionAll } from "drizzle-orm/pg-core";
import { getDb } from "@/db";
import {
  adminAuditLog,
  aiUsageLog,
  billingPayments,
  billingTrialLedger,
  budgets,
  categories,
  feedback,
  files,
  invoiceSellers,
  invoices,
  planGrants,
  profiles,
  spaces,
  splitGroups,
  splitMembers,
  tags,
  transactionAttachments,
  transactions,
  users,
  workspaceInvites,
  workspaceMembers,
  workspaceSubscriptions,
  workspaces,
  type BillingHold,
} from "@/db/schema";
import { assertAdmin, isAdminEmail } from "@/lib/admin";
import {
  PURCHASE_FILTERS,
  acquisitionChannel,
  addressFragment,
  clampPage,
  isAddressSearch,
  isUuid,
  lastUtcDays,
  likePattern,
  oneOf,
  parseAdminQuery,
  planSourceOf,
  purchaseState,
  type AdminSearchTarget,
  type PlanSource,
  type PurchaseFilter,
  type PurchaseState,
  publicAuditDetails,
} from "@/lib/admin-monitor-rules";
import type { AdminView } from "@/lib/admin-view";
import {
  LIVE_STATUSES,
  TRIALS_PER_PERSON,
  entitlesPlan,
  isFailingStatus,
  TRIAL_WINDOW_DAYS,
  grantedPlan,
  higherPlan,
  workspacePlanFor,
} from "@/lib/billing-rules";
import { isDisposableEmail } from "@/lib/disposable-email";
import { disposableEmailSql, emailKeySql } from "@/lib/email-key-sql";
import { monthStartUtc } from "@/lib/entitlements";
import { PERSONAL_PLANS, PLAN_LIMITS, isPersonalPlan, type PersonalPlan } from "@/lib/plans";
import { PAID_PERSONAL_PLANS, type PaidPersonalPlan, type Period } from "@/lib/pricing";
import { notTrashed } from "@/lib/trash-scope";
import { activeBillingHold } from "@/lib/workspaces";
import { toAdminGrant, type AdminGrant } from "@/services/admin";
import { inTrialNow, trialLedgerKey } from "@/services/billing";

/**
 * The site admin's monitoring reads (`/admin`, `/admin/users`, `/admin/workspaces`,
 * `/admin/plans`): how many people use SpendChat, how much, on which plans, who
 * bought one, and whether an account looks like a duplicate or a throwaway —
 * never anything about their money or what they record. Every function takes
 * the signed-in user and calls `assertAdmin` itself (404 `not_found` for
 * anyone else).
 *
 * PRIVACY CONTRACT (the owner's decision, 2026-12-01; the repo is public —
 * keep it when you add a field):
 * - People are shown to site admins by id, **real email address and name**
 *   (`users.email`, `users.name`) — the owner runs the service and has to
 *   judge whether an account is genuine, fake, or a duplicate used to farm
 *   free trials. Nothing else about a person: no avatar.
 * - Money is never selected or shown: no `amount_minor`, balance, budget
 *   amount, invoice total, price, payment or refund amount. Counts and dates
 *   only. The one place an amount column is touched at all is a `where`
 *   condition: Purchased's payment count takes only payments that took money
 *   and weren't refunded in full (`total_amount_minor > 0 and refunded_minor <
 *   total_amount_minor`) — the count comes back, never either column.
 * - Purchases (Plans → Purchased, `listPurchases`) are what a subscription
 *   *is*: its buyer, workspace (by id), plan, billing period, the provider's
 *   status word and our reading of it, its dates (started, trial end, next
 *   renewal, a downgrade waiting for it, failing since, ended, voided and why),
 *   the provider's subscription id (for a lookup in its dashboard), how many
 *   of its payments went through (that count, above) and whether one was
 *   disputed (and the dispute's status). Never its currency, recurring amount,
 *   a payment's total, tax or refunds, an invoice link, or the provider's
 *   customer id.
 * - Nothing a person records is read: no notes, merchants, titles, file names,
 *   chat text, split names — and no workspace / space / profile / category
 *   name either (they're typed too; a default workspace is called
 *   "<name>'s Workspace"). Workspaces are shown by id.
 * - Abuse signals are derived, not stored: the inbox key (`emailKeySql`, the
 *   SQL twin of `emailKey`), a throwaway-domain check (`lib/disposable-email.ts`)
 *   and the trial ledger's count by `trialLedgerKey`.
 * - Search takes an id, a whole email (matched on `lower(email)`), or part of
 *   an email or a name (≥ 2 characters, `ILIKE` with `%`/`_` escaped). Any
 *   text with an "@" — a whole address or part of one — is resolved on the
 *   server first (`resolveAdminSearch`), so it never sits in a console URL; a
 *   part without an "@" may. The side panel an item opens in is named by id
 *   alone (`?view=user:<id>`, `lib/admin-view.ts`).
 * - This is the console only. Telegram ops alerts stay masked (`maskEmail`,
 *   `lib/ops-alert-messages.ts` — a third party carries them), and logs keep
 *   raw emails out of their messages.
 */

type Admin = { id: string; email: string | null };

/**
 * What a search box's text leads to (`adminSearchHref` builds the URL), after
 * `normalizeAdminQuery` unwraps it: an id stays that id; part of an email or a
 * name with no "@" stays as typed; anything too short or too long matches
 * nothing. Text with an "@" — a whole address or part of one — is searched
 * here, so it never reaches a URL: a whole address that is an account's
 * becomes that account's id; otherwise the same partial match the lists run
 * (`personMatches`) decides — one account → its id, none → no match, several →
 * the part before the "@" (or after it, for `@example.com`) as the search,
 * which has no "@" (`addressFragment`). Every search page takes a user id in
 * `?q=` with the meaning the email had (Users: the account; Workspaces and
 * Plans: the workspaces they own / belong to).
 */
export async function resolveAdminSearch(admin: Admin, q: string | null | undefined): Promise<AdminSearchTarget> {
  assertAdmin(admin);
  const query = parseAdminQuery(q);
  if (query.kind === "all") return { kind: "all" };
  if (query.kind === "id") return { kind: "id", id: query.id };
  if (query.kind === "none") return { kind: "nomatch" };
  if (query.kind === "term" && !isAddressSearch(query.term)) return { kind: "term", term: query.term };
  const db = getDb();
  if (query.kind === "email") {
    const [row] = await db
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(${users.email}) = ${query.email}`)
      .limit(1);
    if (row) return { kind: "id", id: row.id };
  }
  const text = query.kind === "email" ? query.email : query.term;
  const found = await db.select({ id: users.id }).from(users).where(personMatches(text)).limit(2);
  if (found.length === 0) return { kind: "nomatch" };
  if (found.length === 1) return { kind: "id", id: found[0]!.id };
  const fragment = addressFragment(text);
  return fragment ? { kind: "term", term: fragment } : { kind: "nomatch" };
}

/**
 * The side panel a search that found an id opens (`adminSearchHref`'s `view`):
 * the account with that id, else the workspace — an address that resolved to
 * one account is always the account. Null for any other search, or an id that's
 * neither.
 */
export async function adminSearchView(admin: Admin, target: AdminSearchTarget): Promise<AdminView | null> {
  assertAdmin(admin);
  if (target.kind !== "id" || !isUuid(target.id)) return null;
  const id = target.id.toLowerCase();
  const db = getDb();
  const [[person], [ws]] = await Promise.all([
    db.select({ id: users.id }).from(users).where(eq(users.id, id)).limit(1),
    db.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, id)).limit(1),
  ]);
  if (person) return { kind: "user", id };
  if (ws) return { kind: "workspace", id };
  return null;
}

export const ADMIN_PAGE_SIZE = 50;

export type AdminPage<T> = { rows: T[]; total: number; page: number; pageSize: number };

export type AdminOverview = {
  users: {
    total: number;
    new24h: number;
    new7d: number;
    new30d: number;
    /** `last_seen_at` within the window. */
    active7d: number;
    active30d: number;
    banned: number;
    /** Finished the one required onboarding step (`welcomed_at` set). */
    onboarded: number;
  };
  workspaces: {
    total: number;
    byPlan: Record<PersonalPlan, number>;
    /**
     * Provider subscriptions paying for a plan now (`payingSubscription`: a
     * live status that gives the plan — not pending or paused — and not void).
     * The same predicate and the same rows as Plans → Purchased's default view
     * (and its Plus + Pro tiles); one per workspace by the live unique index,
     * a workspace deleted but still billed to its period's end included.
     */
    subscribed: number;
    /** Active admin/promo `plan_grants` rows — what Plans → Given away lists (a workspace may hold two). */
    granted: number;
    /** A billing hold in force — view-only now (`billing_hold_from` passed), not a grace still running. */
    onHold: number;
  };
  usage: {
    /** Live (untrashed) transactions, all workspaces. */
    transactions: number;
    transactions7d: number;
    /** From the monthly allowances this UTC month (`units - topup_units`), all workspaces. */
    aiActionsThisMonth: number;
    /** Sum of stored bytes (files + attachments + invoices), as the quota counts it. */
    storageBytes: number;
    files: number;
    splitGroups: number;
    invoices: number;
  };
  feedback: { new: number; total: number };
  /** Last 30 UTC days, oldest first, every day present (zeros included). */
  signupsByDay: { day: string; signups: number; activated: number }[];
};

export type AdminUserSort = "joined" | "lastSeen" | "transactions";
export type AdminUserFilter = "all" | "active" | "new" | "banned" | "duplicates" | "disposable";
export type ListUsersInput = {
  /** A user id, a whole email, or part of an email or a name. Empty = everyone. */
  q?: string;
  /** 1-based. */
  page?: number;
  sort?: AdminUserSort;
  filter?: AdminUserFilter;
};

export type AdminUserRow = {
  id: string;
  email: string | null;
  name: string | null;
  /** Other accounts whose email reaches the same inbox (`emailKey`: case, `+tag`, Gmail dots). */
  sameInboxCount: number;
  /** The email is at a well-known throwaway domain (`isDisposableEmail`). */
  disposable: boolean;
  /** In `ADMIN_EMAILS` — can't be banned. */
  isSiteAdmin: boolean;
  joinedAt: string;
  lastSeenAt: string | null;
  /** First-touch channel from `users.acquisition` (`src/lib/attribution.ts`), e.g. "google", "direct". */
  channel: string | null;
  onboarded: boolean;
  workspacesOwned: number;
  /** Memberships, owned ones included. */
  workspaces: number;
  /** Best plan among the workspaces they own (`free` if none). */
  bestPlan: PersonalPlan;
  /** Live transactions they entered (`transactions.user_id`, attribution). */
  transactions: number;
  lastTransactionAt: string | null;
  /** AI actions they took from monthly allowances this UTC month (`units - topup_units`), across workspaces. */
  aiActionsThisMonth: number;
  /** Live files they uploaded and the bytes those take. */
  files: number;
  storageBytes: number;
  feedback: number;
  bannedAt: string | null;
  purchasesBlocked: boolean;
};

export type AdminUserWorkspace = {
  id: string;
  role: "viewer" | "editor" | "admin";
  isOwner: boolean;
  plan: PersonalPlan;
  members: number;
  transactions: number;
  createdAt: string;
};

export type AdminAuditEntry = {
  id: string;
  action: string;
  /** The acting admin's email. */
  adminEmail: string | null;
  workspaceId: string | null;
  targetUserId: string | null;
  /** Only the non-personal keys of `details` (plan, endsAt, reason for a ban, …). */
  details: Record<string, string | number | boolean | null>;
  createdAt: string;
};

/** Another account on the same inbox, for the user page's "Same inbox" list. */
export type AdminSameInboxAccount = {
  id: string;
  email: string | null;
  name: string | null;
  joinedAt: string;
  bannedAt: string | null;
};

export type AdminUserDetail = AdminUserRow & {
  banReason: string | null;
  termsVersion: string | null;
  newsEmails: boolean;
  /**
   * Every AI action they took in the last `AI_HISTORY_DAYS` (60) days, top-ups
   * included — not all-time: `ai_usage_log` is pruned after ≥ 62 days.
   */
  aiActionsTotal: number;
  splitGroups: number;
  invoices: number;
  /** The other accounts on this inbox, oldest first (≤ 50). */
  sameInbox: AdminSameInboxAccount[];
  /**
   * Free trials this inbox started in the last `TRIAL_WINDOW_DAYS` — the
   * trial ledger by `trialLedgerKey` (it outlives deleted accounts), plus
   * trials on subscriptions this account bought — against the B1 cap.
   */
  trials: { used: number; allowed: number };
  workspaceList: AdminUserWorkspace[];
  /** Admin actions that targeted this person, newest first (≤ 50). */
  audit: AdminAuditEntry[];
};

export type AdminWorkspaceSort = "created" | "transactions" | "ai" | "storage";
export type ListWorkspacesInput = {
  /** A workspace id, its owner's user id or whole email, or part of the owner's email or name. Empty = all. */
  q?: string;
  page?: number;
  plan?: PersonalPlan | "all";
  sort?: AdminWorkspaceSort;
};

export type AdminWorkspaceRow = {
  id: string;
  ownerId: string;
  ownerEmail: string | null;
  ownerName: string | null;
  plan: PersonalPlan;
  /** Where the plan comes from: a live subscription, a grant, or neither. */
  planSource: PlanSource;
  /** A billing hold in force right now (`activeBillingHold`) — view-only. */
  billingHold: boolean;
  /** The workspace's currency code — a setting, not an amount. */
  currency: string;
  createdAt: string;
  members: number;
  spaces: number;
  /** Live profiles. */
  profiles: number;
  transactions: number;
  lastTransactionAt: string | null;
  aiActionsThisMonth: number;
  aiAllowance: number;
  storageBytes: number;
  storageQuota: number;
  files: number;
  budgets: number;
  invoices: number;
};

export type AdminWorkspaceMember = {
  userId: string;
  email: string | null;
  name: string | null;
  role: "viewer" | "editor" | "admin";
  isOwner: boolean;
  /** Live transactions they entered in this workspace. */
  transactions: number;
  bannedAt: string | null;
};

export type AdminWorkspaceDetail = AdminWorkspaceRow & {
  memberList: AdminWorkspaceMember[];
  /** The live provider subscription, if any — status and dates only, no amounts. */
  subscription: {
    status: string;
    plan: PersonalPlan;
    period: string;
    cancelAtPeriodEnd: boolean;
    currentPeriodEnd: string | null;
    /** The buyer's id, for a link to their side panel. */
    buyerUserId: string | null;
  } | null;
  categories: number;
  tags: number;
  pendingInvites: number;
  /** Admin actions on this workspace, newest first (≤ 50). */
  audit: AdminAuditEntry[];
};

export type ListPurchasesInput = {
  page?: number;
  /** Default `paying`. */
  status?: PurchaseFilter;
  plan?: PaidPersonalPlan | "all";
};

/** A person on Plans: who bought, who owns, who redeemed. */
export type AdminPerson = { id: string; email: string | null; name: string | null; bannedAt: string | null };

/**
 * One provider subscription on Plans → Purchased — status, dates and counts,
 * never an amount (the privacy contract above): no currency, recurring
 * amount, payment total, tax, refund, invoice link or customer id.
 */
export type AdminPurchaseRow = {
  id: string;
  /** The provider's subscription id — an id to look it up by in the provider's dashboard. */
  subscriptionId: string;
  workspaceId: string;
  /** Billing rows outlive their workspace (no FK): false once it's deleted. */
  workspaceExists: boolean;
  /** What the workspace is on now — the higher of what it pays for and what it was given; null once deleted. */
  workspacePlan: PersonalPlan | null;
  /** A billing hold in force on the workspace right now (`activeBillingHold`), or null. */
  billingHold: BillingHold | null;
  /** The best active admin/promo grant on the workspace (`grantedPlan`; "free" with none). */
  grantedPlan: PersonalPlan;
  /** Who started the checkout — the one who pays. Null once that account is deleted. */
  buyer: AdminPerson | null;
  plan: PersonalPlan;
  period: Period;
  /** The provider's own status word (`active`, `past_due`, `cancelled`, …). */
  status: string;
  state: PurchaseState;
  /** Still inside its free trial (`inTrialNow`). */
  inTrial: boolean;
  trialDays: number;
  trialEndsAt: string | null;
  /** Won't renew: it ends at `nextBillingDate`. */
  cancelAtPeriodEnd: boolean;
  /** When the current run of failed payments started (past due / on hold). */
  paymentFailedAt: string | null;
  /** First entitled (`activated_at`), or when the row was made if it never was. */
  startedAt: string;
  nextBillingDate: string | null;
  /** A downgrade waiting for the renewal (C3). */
  scheduled: { plan: PersonalPlan; period: Period | null; at: string | null } | null;
  endedAt: string | null;
  /** When it was made void (`superseded_at`) and why. */
  voidedAt: string | null;
  voidReason: string | null;
  /**
   * Void, but the provider still reports a status that bills (`entitlesPlan`:
   * active, past_due, on_hold): the cancellation we owe (`cancel_wanted`)
   * hasn't gone through yet — it may still charge, and what it took is refunded
   * by hand. A voided `pending` one (a checkout a newer one replaced) never
   * charged anything, so it isn't flagged.
   */
  voidStillLive: boolean;
  /**
   * Its payments that went through — succeeded, took money (not a trial's $0
   * start) and weren't refunded in full — renewals included. A count, never
   * an amount (the privacy contract above).
   */
  payments: number;
  /** Any of its payments was disputed, and the latest dispute's status. */
  disputed: boolean;
  disputeStatus: string | null;
  createdAt: string;
};

/**
 * Plans' summary strip: counts of subscriptions (not void) and of plans given
 * away now — each the total of the view its tile links to.
 */
export type AdminPurchaseSummary = {
  /** Paying subscriptions (`payingSubscription`) on each paid plan — plus + pro is the overview's "Subscribed". */
  plus: number;
  pro: number;
  trialing: number;
  cancelling: number;
  /** Past due or on hold (`isFailingStatus`). */
  failing: number;
  /** Of those, on hold — every retry failed. */
  onHold: number;
  /** Live at the provider but not paying: `pending` (not paid yet) or `paused`. */
  pending: number;
  /** Active plan grants (admin or promo code). */
  given: number;
};

export type ListGivenPlansInput = { page?: number; plan?: PaidPersonalPlan | "all" };

/** An active grant on Plans → Given away. */
export type AdminGivenPlanRow = AdminGrant & {
  workspaceId: string;
  /** What the workspace is on now — the higher of this and what it pays for. */
  workspacePlan: PersonalPlan;
  /** The plan its live subscription gives (`workspacePlanFor`; "free" with none). */
  paidPlan: PersonalPlan;
  owner: AdminPerson | null;
  /** The site admin who gave it (an admin grant). */
  grantedBy: { id: string; email: string | null } | null;
  /** Who redeemed the code (a code grant); null once that account is deleted. */
  redeemedBy: AdminPerson | null;
};

// ── Shared pieces ──────────────────────────────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000;
/** "Active" = seen in this many days. */
const ACTIVE_DAYS = 30;
/** "New" = joined in this many days. */
const NEW_DAYS = 7;
/** The overview's signup chart. */
const SIGNUP_DAYS = 30;
const AUDIT_SHOWN = 50;
/**
 * The window of a person's AI history. `ai_usage_log` is pruned (never below
 * 62 days — `pnpm db:health`), so there's no all-time count to show; 60 days
 * is always fully there.
 */
export const AI_HISTORY_DAYS = 60;

const USER_SORTS = ["joined", "lastSeen", "transactions"] as const satisfies readonly AdminUserSort[];
const USER_FILTERS = ["all", "active", "new", "banned", "duplicates", "disposable"] as const satisfies readonly AdminUserFilter[];
/** Accounts listed on a user page's "Same inbox". */
const SAME_INBOX_SHOWN = 50;
const WORKSPACE_SORTS = ["created", "transactions", "ai", "storage"] as const satisfies readonly AdminWorkspaceSort[];

type Db = ReturnType<typeof getDb>;

function ago(now: Date, days: number): Date {
  return new Date(now.getTime() - days * DAY_MS);
}

function iso(d: Date | null | undefined): string | null {
  return d ? d.toISOString() : null;
}

/** `sum(col)`, as text — pg returns bigint sums as strings; read it with `Number`. */
function sumText(col: AnyColumn) {
  return sql<string>`coalesce(sum(${col}), 0)::text`;
}

/**
 * AI actions taken from the monthly allowance, as text — `units` less
 * `topup_units`, exactly as the allowance itself counts them
 * (`aiActionsUsedThisMonth`, C4), so a number shown next to an allowance can
 * be compared with it.
 */
function allowanceUnitsText() {
  return sql<string>`coalesce(sum(${aiUsageLog.units} - ${aiUsageLog.topupUnits}), 0)::text`;
}

/**
 * A billing hold in force (`billing_hold_from` has passed) — the billing half
 * of `readOnlyWorkspaceSql`, and `activeBillingHold` in SQL. A hold whose
 * instant is still ahead is a B3 grace running: nothing is held yet.
 */
function billingHoldInForce(): SQL {
  return sql`(${workspaces.billingHold} is not null and ${workspaces.billingHoldFrom} is not null and ${workspaces.billingHoldFrom} <= now())`;
}

/** `count(*) filter (where col >= since)`. */
function countSince(col: AnyColumn, since: Date) {
  return sql<number>`count(*) filter (where ${col} >= ${since.toISOString()}::timestamptz)`.mapWith(Number);
}

/** `max(col)` of a timestamp, decoded the way the column is. */
function latest(col: AnyColumn): SQL<Date | null> {
  // `mapWith` on an untyped column loses the `Date | null` it decodes to.
  return sql`max(${col})`.mapWith(col) as SQL<Date | null>;
}

/** The row's live subscription — the same rule as `paidPlan` in `services/workspace-plan.ts`. */
function liveSubscription(): SQL {
  return and(inArray(workspaceSubscriptions.status, [...LIVE_STATUSES]), isNull(workspaceSubscriptions.supersededAt))!;
}

/** The live statuses that give the plan (`entitlesPlan`) — not `pending` (unpaid yet) or `paused`. */
const PAYING_STATUSES = LIVE_STATUSES.filter(entitlesPlan);
/** The live statuses that don't: `pending` and `paused`. */
const NOT_PAYING_STATUSES = LIVE_STATUSES.filter((s) => !entitlesPlan(s));

/**
 * A live subscription that pays for the plan now — what the overview's
 * "Subscribed" counts, and Plans → Purchased's default view lists. Exported
 * for the Plans tab badge (`services/attention-counts.ts`), which counts the
 * same rows.
 */
export function payingSubscription(): SQL {
  return and(inArray(workspaceSubscriptions.status, PAYING_STATUSES), isNull(workspaceSubscriptions.supersededAt))!;
}

/** A live subscription that doesn't pay (yet): an unpaid checkout or a paused one. */
function notPayingSubscription(): SQL {
  return and(inArray(workspaceSubscriptions.status, NOT_PAYING_STATUSES), isNull(workspaceSubscriptions.supersededAt))!;
}

/** `grantIsActive` (`lib/billing-rules.ts`) in SQL: not revoked, and no end or an end still ahead. */
function activeGrant(now: Date): SQL {
  return and(isNull(planGrants.revokedAt), or(isNull(planGrants.endsAt), gt(planGrants.endsAt, now)))!;
}

function tally(rows: readonly { key: string | null; n: number }[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) if (r.key) out.set(r.key, (out.get(r.key) ?? 0) + Number(r.n));
  return out;
}

function emptyPage<T>(page: number): AdminPage<T> {
  return { rows: [], total: 0, page, pageSize: ADMIN_PAGE_SIZE };
}

/** Admin actions matching `where`, newest first, with only their non-personal details. */
async function auditWhere(where: SQL): Promise<AdminAuditEntry[]> {
  const rows = await getDb()
    .select({
      id: adminAuditLog.id,
      action: adminAuditLog.action,
      adminEmail: users.email,
      workspaceId: adminAuditLog.workspaceId,
      targetUserId: adminAuditLog.targetUserId,
      details: adminAuditLog.details,
      createdAt: adminAuditLog.createdAt,
    })
    .from(adminAuditLog)
    .leftJoin(users, eq(users.id, adminAuditLog.adminUserId))
    .where(where)
    .orderBy(desc(adminAuditLog.createdAt), desc(adminAuditLog.id))
    .limit(AUDIT_SHOWN);
  return rows.map((r) => ({
    id: r.id,
    action: r.action,
    adminEmail: r.adminEmail,
    workspaceId: r.workspaceId,
    targetUserId: r.targetUserId,
    details: publicAuditDetails(r.details),
    createdAt: r.createdAt.toISOString(),
  }));
}

/**
 * Stored bytes per workspace, as the quota counts them (`getWorkspaceStorageUsage`):
 * vault files, transaction attachments, invoice/quote PDFs and seller logos.
 */
async function storageByWorkspace(db: Db, ids: string[]): Promise<Map<string, number>> {
  // trash: included on purpose, as in `getWorkspaceStorageUsage` — trashed files
  // keep counting toward storage until they're purged (abuse rule C6).
  const rows = await unionAll(
    db
      .select({ workspaceId: files.workspaceId, bytes: sumText(files.sizeBytes) })
      .from(files)
      .where(inArray(files.workspaceId, ids))
      .groupBy(files.workspaceId),
    db
      .select({ workspaceId: transactionAttachments.workspaceId, bytes: sumText(transactionAttachments.sizeBytes) })
      .from(transactionAttachments)
      .where(inArray(transactionAttachments.workspaceId, ids))
      .groupBy(transactionAttachments.workspaceId),
    db
      .select({ workspaceId: invoices.workspaceId, bytes: sumText(invoices.pdfSizeBytes) })
      .from(invoices)
      .where(inArray(invoices.workspaceId, ids))
      .groupBy(invoices.workspaceId),
    db
      .select({ workspaceId: invoiceSellers.workspaceId, bytes: sumText(invoiceSellers.logoSizeBytes) })
      .from(invoiceSellers)
      .where(inArray(invoiceSellers.workspaceId, ids))
      .groupBy(invoiceSellers.workspaceId),
  );
  return tally(rows.map((r) => ({ key: r.workspaceId, n: Number(r.bytes) })));
}

// ── Overview ───────────────────────────────────────────────────────────────

/** Every stored byte, all workspaces — the four sums `getWorkspaceStorageUsage` adds. */
async function totalStorageBytes(db: Db): Promise<number> {
  // trash: storage counts the trash until it's purged (abuse rule C6), as the quota does.
  const result = await db.execute<{ bytes: string }>(sql`
    select (
      (select coalesce(sum(${files.sizeBytes}), 0) from ${files})
      + (select coalesce(sum(${transactionAttachments.sizeBytes}), 0) from ${transactionAttachments})
      + (select coalesce(sum(${invoices.pdfSizeBytes}), 0) from ${invoices})
      + (select coalesce(sum(${invoiceSellers.logoSizeBytes}), 0) from ${invoiceSellers})
    )::text as bytes`);
  return Number(result.rows[0]?.bytes ?? 0);
}

/** Signups per UTC day since `from`, and how many of them added a transaction. */
async function signupsSince(db: Db, from: Date) {
  // trash: activation is something that happened — an account that added a
  // transaction and later trashed it still activated (the growth report's rule).
  const activated = db
    .selectDistinct({ userId: transactions.userId })
    .from(transactions)
    .where(inArray(transactions.userId, db.select({ id: users.id }).from(users).where(gte(users.createdAt, from))))
    .as("activated");
  const day = () => sql<string>`to_char(${users.createdAt} at time zone 'UTC', 'YYYY-MM-DD')`;
  return db
    .select({ day: day(), signups: count(), activated: count(activated.userId) })
    .from(users)
    .leftJoin(activated, eq(activated.userId, users.id))
    .where(gte(users.createdAt, from))
    .groupBy(day());
}

export async function getOverview(admin: Admin): Promise<AdminOverview> {
  assertAdmin(admin);
  const db = getDb();
  const now = new Date();
  const days = lastUtcDays(now, SIGNUP_DAYS);
  const signupsFrom = new Date(`${days[0]}T00:00:00.000Z`);

  const [
    [userCounts],
    planRows,
    [subscribed],
    [granted],
    [txnCounts],
    [ai],
    storageBytes,
    [fileCount],
    [splitCount],
    [invoiceCount],
    [feedbackCounts],
    signupRows,
  ] = await Promise.all([
    db
      .select({
        total: count(),
        new24h: countSince(users.createdAt, ago(now, 1)),
        new7d: countSince(users.createdAt, ago(now, 7)),
        new30d: countSince(users.createdAt, ago(now, 30)),
        active7d: countSince(users.lastSeenAt, ago(now, 7)),
        active30d: countSince(users.lastSeenAt, ago(now, ACTIVE_DAYS)),
        banned: sql<number>`count(*) filter (where ${users.bannedAt} is not null)`.mapWith(Number),
        onboarded: sql<number>`count(*) filter (where ${users.welcomedAt} is not null)`.mapWith(Number),
      })
      .from(users),
    db
      .select({
        plan: workspaces.plan,
        n: count(),
        onHold: sql<number>`count(*) filter (where ${billingHoldInForce()})`.mapWith(Number),
      })
      .from(workspaces)
      .groupBy(workspaces.plan),
    // Rows, as the views these tiles open list them: Plans → Purchased (paying)
    // and Plans → Given away (`getPurchaseSummary` counts the same two).
    db.select({ n: count() }).from(workspaceSubscriptions).where(payingSubscription()),
    db.select({ n: count() }).from(planGrants).where(activeGrant(now)),
    db
      .select({ n: count(), n7: countSince(transactions.createdAt, ago(now, 7)) })
      .from(transactions)
      .innerJoin(profiles, and(eq(profiles.id, transactions.profileId), notTrashed(profiles)))
      .where(notTrashed(transactions)),
    db
      .select({ units: allowanceUnitsText() })
      .from(aiUsageLog)
      .where(gte(aiUsageLog.createdAt, monthStartUtc(now))),
    totalStorageBytes(db),
    db
      .select({ n: count() })
      .from(files)
      .innerJoin(profiles, and(eq(profiles.id, files.profileId), notTrashed(profiles)))
      .where(notTrashed(files)),
    db.select({ n: count() }).from(splitGroups),
    db
      .select({ n: count() })
      .from(invoices)
      .innerJoin(profiles, and(eq(profiles.id, invoices.profileId), notTrashed(profiles))),
    db
      .select({
        fresh: sql<number>`count(*) filter (where ${feedback.status} = 'new')`.mapWith(Number),
        total: count(),
      })
      .from(feedback),
    signupsSince(db, signupsFrom),
  ]);

  const byPlan = Object.fromEntries(PERSONAL_PLANS.map((p) => [p, 0])) as Record<PersonalPlan, number>;
  let onHold = 0;
  for (const r of planRows) {
    byPlan[r.plan] = r.n;
    onHold += r.onHold;
  }
  const signups = new Map(signupRows.map((r) => [r.day, r]));

  return {
    users: {
      total: userCounts?.total ?? 0,
      new24h: userCounts?.new24h ?? 0,
      new7d: userCounts?.new7d ?? 0,
      new30d: userCounts?.new30d ?? 0,
      active7d: userCounts?.active7d ?? 0,
      active30d: userCounts?.active30d ?? 0,
      banned: userCounts?.banned ?? 0,
      onboarded: userCounts?.onboarded ?? 0,
    },
    workspaces: {
      total: planRows.reduce((sum, r) => sum + r.n, 0),
      byPlan,
      subscribed: subscribed?.n ?? 0,
      granted: granted?.n ?? 0,
      onHold,
    },
    usage: {
      transactions: txnCounts?.n ?? 0,
      transactions7d: txnCounts?.n7 ?? 0,
      aiActionsThisMonth: Number(ai?.units ?? 0),
      storageBytes,
      files: fileCount?.n ?? 0,
      splitGroups: splitCount?.n ?? 0,
      invoices: invoiceCount?.n ?? 0,
    },
    feedback: { new: feedbackCounts?.fresh ?? 0, total: feedbackCounts?.total ?? 0 },
    signupsByDay: days.map((day) => ({
      day,
      signups: signups.get(day)?.signups ?? 0,
      activated: signups.get(day)?.activated ?? 0,
    })),
  };
}

// ── Users ──────────────────────────────────────────────────────────────────

/** Part of an email or a name, anywhere in either, case-insensitive — `%`/`_` taken literally. */
function personMatches(term: string): SQL {
  const pattern = likePattern(term);
  return or(ilike(users.email, pattern), ilike(users.name, pattern))!;
}

/**
 * Accounts whose inbox key another account shares. The subquery reads
 * `users` under its own alias, so the outer row's column can't leak into it.
 */
function sharedInbox(): SQL {
  return sql`${emailKeySql(users.email)} in (
    select ${emailKeySql(sql`same_inbox.email`)} from ${users} same_inbox
    where same_inbox.email is not null group by 1 having count(*) > 1
  )`;
}

/** The email's domain (after the last "@") is a listed throwaway domain or a subdomain of one. */
function disposableDomain(): SQL {
  return disposableEmailSql(users.email);
}

/** The list's `where`, built fresh per query; `false` = the search can't match anyone. */
function userConditions(q: string | undefined, filter: AdminUserFilter, now: Date): SQL | undefined | false {
  const query = parseAdminQuery(q);
  if (query.kind === "none") return false;
  const conds: SQL[] = [];
  if (query.kind === "id") conds.push(eq(users.id, query.id));
  if (query.kind === "email") conds.push(sql`lower(${users.email}) = ${query.email}`);
  if (query.kind === "term") conds.push(personMatches(query.term));
  if (filter === "active") conds.push(gte(users.lastSeenAt, ago(now, ACTIVE_DAYS)));
  if (filter === "new") conds.push(gte(users.createdAt, ago(now, NEW_DAYS)));
  if (filter === "banned") conds.push(isNotNull(users.bannedAt));
  if (filter === "duplicates") conds.push(sharedInbox());
  if (filter === "disposable") conds.push(disposableDomain());
  return conds.length ? and(...conds) : undefined;
}

async function userPageIds(db: Db, where: SQL | undefined, sort: AdminUserSort, offset: number): Promise<string[]> {
  if (sort === "transactions") {
    const tc = db
      .select({ userId: transactions.userId, n: sql<number>`count(*)`.as("txn_count") })
      .from(transactions)
      .innerJoin(profiles, and(eq(profiles.id, transactions.profileId), notTrashed(profiles)))
      .where(notTrashed(transactions))
      .groupBy(transactions.userId)
      .as("tc");
    const rows = await db
      .select({ id: users.id })
      .from(users)
      .leftJoin(tc, eq(tc.userId, users.id))
      .where(where)
      .orderBy(sql`coalesce(${tc.n}, 0) desc`, desc(users.createdAt), desc(users.id))
      .limit(ADMIN_PAGE_SIZE)
      .offset(offset);
    return rows.map((r) => r.id);
  }
  const order =
    sort === "lastSeen"
      ? [sql`${users.lastSeenAt} desc nulls last`, desc(users.createdAt), desc(users.id)]
      : [desc(users.createdAt), desc(users.id)];
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(where)
    .orderBy(...order)
    .limit(ADMIN_PAGE_SIZE)
    .offset(offset);
  return rows.map((r) => r.id);
}

type LoadedUser = {
  row: AdminUserRow;
  /** The inbox key as the database computes it (`emailKeySql`), for the same-inbox list. */
  inboxKey: string | null;
  banReason: string | null;
  termsVersion: string | null;
  newsEmails: boolean;
};

/**
 * For each of `ids`, how many *other* accounts share its inbox key: every
 * account is keyed once (`emailKeySql`), grouped, and joined back to the page.
 */
async function sameInboxCounts(db: Db, ids: string[]): Promise<Map<string, number>> {
  const key = emailKeySql(sql`u.email`);
  const result = await db.execute<{ id: string; others: number | string }>(sql`
    with keyed as (select u.id, ${key} as k from ${users} u where u.email is not null),
    shared as (select k, count(*) as n from keyed group by k)
    select keyed.id, (shared.n - 1)::int as others
    from keyed join shared on shared.k = keyed.k
    where keyed.id in (${sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `,
    )})`);
  return new Map(result.rows.map((r) => [r.id, Number(r.others)]));
}

/** The rows for one page of accounts, in `ids` order: one grouped query per figure, none per row. */
async function loadUsers(ids: string[], now: Date): Promise<LoadedUser[]> {
  if (ids.length === 0) return [];
  const db = getDb();
  const [base, memberships, owned, txns, ai, fileRows, feedbackRows, sameInbox] = await Promise.all([
    db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        inboxKey: emailKeySql(users.email),
        createdAt: users.createdAt,
        lastSeenAt: users.lastSeenAt,
        // Only the channel's keys — never the rest of the bag (a "how did you
        // hear about us" answer can be free text).
        source: sql<string | null>`${users.acquisition}->>'source'`,
        ref: sql<string | null>`${users.acquisition}->>'ref'`,
        referrer: sql<string | null>`${users.acquisition}->>'referrer'`,
        capturedAt: sql<string | null>`${users.acquisition}->>'capturedAt'`,
        welcomedAt: users.welcomedAt,
        bannedAt: users.bannedAt,
        banReason: users.banReason,
        purchasesBlockedAt: users.purchasesBlockedAt,
        termsVersion: users.termsVersion,
        newsEmailsAt: users.newsEmailsAt,
      })
      .from(users)
      .where(inArray(users.id, ids)),
    db
      .select({ userId: workspaceMembers.userId, workspaceId: workspaceMembers.workspaceId })
      .from(workspaceMembers)
      .where(inArray(workspaceMembers.userId, ids)),
    db
      .select({ ownerId: workspaces.ownerId, id: workspaces.id, plan: workspaces.plan })
      .from(workspaces)
      .where(inArray(workspaces.ownerId, ids)),
    db
      .select({ userId: transactions.userId, n: count(), last: latest(transactions.createdAt) })
      .from(transactions)
      .innerJoin(profiles, and(eq(profiles.id, transactions.profileId), notTrashed(profiles)))
      .where(and(inArray(transactions.userId, ids), notTrashed(transactions)))
      .groupBy(transactions.userId),
    db
      .select({ userId: aiUsageLog.userId, units: allowanceUnitsText() })
      .from(aiUsageLog)
      .where(and(inArray(aiUsageLog.userId, ids), gte(aiUsageLog.createdAt, monthStartUtc(now))))
      .groupBy(aiUsageLog.userId),
    db
      .select({ userId: files.userId, n: count(), bytes: sumText(files.sizeBytes) })
      .from(files)
      .innerJoin(profiles, and(eq(profiles.id, files.profileId), notTrashed(profiles)))
      .where(and(inArray(files.userId, ids), notTrashed(files)))
      .groupBy(files.userId),
    db
      .select({ userId: feedback.userId, n: count() })
      .from(feedback)
      .where(inArray(feedback.userId, ids))
      .groupBy(feedback.userId),
    sameInboxCounts(db, ids),
  ]);

  const workspacesOf = new Map<string, Set<string>>();
  const join = (userId: string, workspaceId: string) => {
    const set = workspacesOf.get(userId) ?? new Set<string>();
    set.add(workspaceId);
    workspacesOf.set(userId, set);
  };
  for (const m of memberships) join(m.userId, m.workspaceId);
  const ownedOf = new Map<string, { n: number; best: PersonalPlan }>();
  for (const w of owned) {
    join(w.ownerId, w.id);
    const cur = ownedOf.get(w.ownerId) ?? { n: 0, best: "free" as PersonalPlan };
    ownedOf.set(w.ownerId, { n: cur.n + 1, best: higherPlan(cur.best, w.plan) });
  }
  const txnOf = new Map(txns.map((t) => [t.userId, t]));
  const aiOf = new Map(ai.map((a) => [a.userId, Number(a.units)]));
  const filesOf = new Map(fileRows.map((f) => [f.userId, f]));
  const feedbackOf = tally(feedbackRows.map((f) => ({ key: f.userId, n: f.n })));
  const byId = new Map(base.map((b) => [b.id, b]));

  return ids.flatMap((id) => {
    const u = byId.get(id);
    if (!u) return [];
    const t = txnOf.get(id);
    const f = filesOf.get(id);
    const row: AdminUserRow = {
      id: u.id,
      email: u.email,
      name: u.name,
      sameInboxCount: sameInbox.get(id) ?? 0,
      disposable: isDisposableEmail(u.email),
      isSiteAdmin: isAdminEmail(u.email),
      joinedAt: u.createdAt.toISOString(),
      lastSeenAt: iso(u.lastSeenAt),
      channel: acquisitionChannel({ source: u.source, ref: u.ref, referrer: u.referrer, capturedAt: u.capturedAt }),
      onboarded: u.welcomedAt !== null,
      workspacesOwned: ownedOf.get(id)?.n ?? 0,
      workspaces: workspacesOf.get(id)?.size ?? 0,
      bestPlan: ownedOf.get(id)?.best ?? "free",
      transactions: t?.n ?? 0,
      lastTransactionAt: iso(t?.last),
      aiActionsThisMonth: aiOf.get(id) ?? 0,
      files: f?.n ?? 0,
      storageBytes: Number(f?.bytes ?? 0),
      feedback: feedbackOf.get(id) ?? 0,
      bannedAt: iso(u.bannedAt),
      purchasesBlocked: u.purchasesBlockedAt !== null,
    };
    return [
      {
        row,
        inboxKey: u.inboxKey,
        banReason: u.banReason,
        termsVersion: u.termsVersion,
        newsEmails: u.newsEmailsAt !== null,
      },
    ];
  });
}

export async function listUsers(admin: Admin, input: ListUsersInput): Promise<AdminPage<AdminUserRow>> {
  assertAdmin(admin);
  const page = clampPage(input?.page);
  const sort = oneOf(input?.sort, USER_SORTS, "joined");
  const filter = oneOf(input?.filter, USER_FILTERS, "all");
  const now = new Date();
  const where = () => userConditions(input?.q, filter, now);
  const first = where();
  if (first === false) return emptyPage(page);
  const db = getDb();
  const [[total], ids] = await Promise.all([
    db.select({ n: count() }).from(users).where(first),
    userPageIds(db, where() || undefined, sort, (page - 1) * ADMIN_PAGE_SIZE),
  ]);
  const rows = (await loadUsers(ids, now)).map((u) => u.row);
  return { rows, total: total?.n ?? 0, page, pageSize: ADMIN_PAGE_SIZE };
}

/** The other accounts whose inbox key is `key`, oldest first. */
async function sameInboxAccounts(db: Db, userId: string, key: string | null): Promise<AdminSameInboxAccount[]> {
  if (!key) return [];
  const other = alias(users, "same_inbox");
  const rows = await db
    .select({
      id: other.id,
      email: other.email,
      name: other.name,
      createdAt: other.createdAt,
      bannedAt: other.bannedAt,
    })
    .from(other)
    .where(and(ne(other.id, userId), isNotNull(other.email), eq(emailKeySql(other.email), key)))
    .orderBy(asc(other.createdAt), asc(other.id))
    .limit(SAME_INBOX_SHOWN);
  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    name: r.name,
    joinedAt: r.createdAt.toISOString(),
    bannedAt: iso(r.bannedAt),
  }));
}

/**
 * Free trials started in the last `TRIAL_WINDOW_DAYS`, one per workspace: the
 * trial ledger's rows for this inbox (`trialLedgerKey` — `zoe+a@` and `zoe@`
 * are one inbox, and the ledger outlives a deleted account) and this account's
 * own trial subscriptions — the two halves of what B1 counts
 * (`trialDaysForPurchase`), less checkouts still open.
 */
async function trialsStarted(db: Db, userId: string, email: string | null, now: Date): Promise<number> {
  const since = ago(now, TRIAL_WINDOW_DAYS);
  const key = email ? await trialLedgerKey(email) : null;
  const result = await db.execute<{ n: string }>(sql`
    select count(distinct w)::text as n from (
      select ${billingTrialLedger.workspaceId} as w from ${billingTrialLedger}
      where ${billingTrialLedger.emailKey} = ${key ?? ""}
        and ${billingTrialLedger.createdAt} >= ${since}
      union
      select ${workspaceSubscriptions.workspaceId} from ${workspaceSubscriptions}
      where ${workspaceSubscriptions.buyerUserId} = ${userId}
        and ${workspaceSubscriptions.trialDays} > 0
        and ${workspaceSubscriptions.supersededAt} is null
        and ${workspaceSubscriptions.activatedAt} >= ${since}
    ) trials`);
  return Number(result.rows[0]?.n ?? 0);
}

/** null when there's no such account. */
export async function getUserDetail(admin: Admin, userId: string): Promise<AdminUserDetail | null> {
  assertAdmin(admin);
  if (typeof userId !== "string" || !isUuid(userId)) return null;
  const id = userId.toLowerCase();
  const db = getDb();
  const now = new Date();
  const [[loaded], [aiTotal], [splits], [invoiceCount], wsRows, audit] = await Promise.all([
    loadUsers([id], now),
    db
      .select({ units: sumText(aiUsageLog.units) })
      .from(aiUsageLog)
      .where(and(eq(aiUsageLog.userId, id), gte(aiUsageLog.createdAt, ago(now, AI_HISTORY_DAYS)))),
    db
      .select({ n: count() })
      .from(splitMembers)
      .where(and(eq(splitMembers.userId, id), eq(splitMembers.status, "joined"))),
    db
      .select({ n: count() })
      .from(invoices)
      .innerJoin(profiles, and(eq(profiles.id, invoices.profileId), notTrashed(profiles)))
      .where(eq(invoices.createdBy, id)),
    db
      .select({
        id: workspaces.id,
        ownerId: workspaces.ownerId,
        plan: workspaces.plan,
        createdAt: workspaces.createdAt,
        role: workspaceMembers.role,
      })
      .from(workspaces)
      .leftJoin(workspaceMembers, and(eq(workspaceMembers.workspaceId, workspaces.id), eq(workspaceMembers.userId, id)))
      .where(
        or(
          eq(workspaces.ownerId, id),
          inArray(
            workspaces.id,
            db.select({ id: workspaceMembers.workspaceId }).from(workspaceMembers).where(eq(workspaceMembers.userId, id)),
          ),
        ),
      )
      .orderBy(asc(workspaces.createdAt), asc(workspaces.id)),
    auditWhere(eq(adminAuditLog.targetUserId, id)),
  ]);
  if (!loaded) return null;

  const [sameInbox, trialsUsed] = await Promise.all([
    sameInboxAccounts(db, id, loaded.inboxKey),
    trialsStarted(db, id, loaded.row.email, now),
  ]);

  const wsIds = wsRows.map((w) => w.id);
  const [memberCounts, txnCounts] = wsIds.length
    ? await Promise.all([
        db
          .select({ key: workspaceMembers.workspaceId, n: count() })
          .from(workspaceMembers)
          .where(inArray(workspaceMembers.workspaceId, wsIds))
          .groupBy(workspaceMembers.workspaceId),
        db
          .select({ key: profiles.workspaceId, n: count() })
          .from(transactions)
          .innerJoin(profiles, and(eq(profiles.id, transactions.profileId), notTrashed(profiles)))
          .where(and(inArray(profiles.workspaceId, wsIds), notTrashed(transactions)))
          .groupBy(profiles.workspaceId),
      ])
    : [[], []];
  const membersOf = tally(memberCounts);
  const txnsOf = tally(txnCounts);

  return {
    ...loaded.row,
    banReason: loaded.banReason,
    termsVersion: loaded.termsVersion,
    newsEmails: loaded.newsEmails,
    aiActionsTotal: Number(aiTotal?.units ?? 0),
    splitGroups: splits?.n ?? 0,
    invoices: invoiceCount?.n ?? 0,
    sameInbox,
    trials: { used: trialsUsed, allowed: TRIALS_PER_PERSON },
    workspaceList: wsRows.map((w) => ({
      id: w.id,
      // An owner is always an admin; a missing row can only be the owner's.
      role: w.role ?? "admin",
      isOwner: w.ownerId === id,
      plan: w.plan,
      members: membersOf.get(w.id) ?? 0,
      transactions: txnsOf.get(w.id) ?? 0,
      createdAt: w.createdAt.toISOString(),
    })),
    audit,
  };
}

// ── Workspaces ─────────────────────────────────────────────────────────────

/** The list's `where`, built fresh per query; `false` = the search can't match anything. */
function workspaceConditions(q: string | undefined, plan: PersonalPlan | "all"): SQL | undefined | false {
  const query = parseAdminQuery(q);
  if (query.kind === "none") return false;
  const conds: SQL[] = [];
  if (query.kind === "id") conds.push(or(eq(workspaces.id, query.id), eq(workspaces.ownerId, query.id))!);
  if (query.kind === "email") {
    conds.push(
      inArray(
        workspaces.ownerId,
        getDb().select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${query.email}`),
      ),
    );
  }
  // Part of the owner's email or name — never the workspace's own name, which is typed content.
  if (query.kind === "term") {
    conds.push(inArray(workspaces.ownerId, getDb().select({ id: users.id }).from(users).where(personMatches(query.term))));
  }
  if (plan !== "all") conds.push(eq(workspaces.plan, plan));
  return conds.length ? and(...conds) : undefined;
}

async function workspacePageIds(
  db: Db,
  where: SQL | undefined,
  sort: AdminWorkspaceSort,
  offset: number,
  now: Date,
): Promise<string[]> {
  const tail = [desc(workspaces.createdAt), desc(workspaces.id)];
  // Each subquery's aliased figure has a name of its own: Drizzle refers to an
  // aliased `sql` field by its bare alias (`"file_bytes"`, not `"fb"."b"`), so
  // two subqueries sharing one would be an ambiguous column.
  let rows: { id: string }[];
  if (sort === "transactions") {
    const tc = db
      .select({ workspaceId: profiles.workspaceId, n: sql<number>`count(*)`.as("txn_count") })
      .from(transactions)
      .innerJoin(profiles, and(eq(profiles.id, transactions.profileId), notTrashed(profiles)))
      .where(notTrashed(transactions))
      .groupBy(profiles.workspaceId)
      .as("tc");
    rows = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .leftJoin(tc, eq(tc.workspaceId, workspaces.id))
      .where(where)
      .orderBy(sql`coalesce(${tc.n}, 0) desc`, ...tail)
      .limit(ADMIN_PAGE_SIZE)
      .offset(offset);
  } else if (sort === "ai") {
    const ac = db
      .select({
        workspaceId: aiUsageLog.workspaceId,
        n: sql<number>`sum(${aiUsageLog.units} - ${aiUsageLog.topupUnits})`.as("ai_units"),
      })
      .from(aiUsageLog)
      .where(gte(aiUsageLog.createdAt, monthStartUtc(now)))
      .groupBy(aiUsageLog.workspaceId)
      .as("ac");
    rows = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .leftJoin(ac, eq(ac.workspaceId, workspaces.id))
      .where(where)
      .orderBy(sql`coalesce(${ac.n}, 0) desc`, ...tail)
      .limit(ADMIN_PAGE_SIZE)
      .offset(offset);
  } else if (sort === "storage") {
    // trash: storage counts the trash until it's purged (abuse rule C6), as the quota does.
    const fb = db
      .select({ workspaceId: files.workspaceId, b: sql<number>`sum(${files.sizeBytes})`.as("file_bytes") })
      .from(files)
      .groupBy(files.workspaceId)
      .as("fb");
    const ab = db
      .select({ workspaceId: transactionAttachments.workspaceId, b: sql<number>`sum(${transactionAttachments.sizeBytes})`.as("attachment_bytes") })
      .from(transactionAttachments)
      .groupBy(transactionAttachments.workspaceId)
      .as("ab");
    const ib = db
      .select({ workspaceId: invoices.workspaceId, b: sql<number>`sum(${invoices.pdfSizeBytes})`.as("pdf_bytes") })
      .from(invoices)
      .groupBy(invoices.workspaceId)
      .as("ib");
    const lb = db
      .select({ workspaceId: invoiceSellers.workspaceId, b: sql<number>`sum(${invoiceSellers.logoSizeBytes})`.as("logo_bytes") })
      .from(invoiceSellers)
      .groupBy(invoiceSellers.workspaceId)
      .as("lb");
    rows = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .leftJoin(fb, eq(fb.workspaceId, workspaces.id))
      .leftJoin(ab, eq(ab.workspaceId, workspaces.id))
      .leftJoin(ib, eq(ib.workspaceId, workspaces.id))
      .leftJoin(lb, eq(lb.workspaceId, workspaces.id))
      .where(where)
      .orderBy(
        sql`coalesce(${fb.b}, 0) + coalesce(${ab.b}, 0) + coalesce(${ib.b}, 0) + coalesce(${lb.b}, 0) desc`,
        ...tail,
      )
      .limit(ADMIN_PAGE_SIZE)
      .offset(offset);
  } else {
    rows = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(where)
      .orderBy(...tail)
      .limit(ADMIN_PAGE_SIZE)
      .offset(offset);
  }
  return rows.map((r) => r.id);
}

/** The rows for one page of workspaces, in `ids` order: one grouped query per figure, none per row. */
async function loadWorkspaces(ids: string[], now: Date): Promise<AdminWorkspaceRow[]> {
  if (ids.length === 0) return [];
  const db = getDb();
  const [base, members, spaceRows, profileRows, txns, ai, storage, fileRows, budgetRows, invoiceRows, subs, grants] =
    await Promise.all([
      db
        .select({
          id: workspaces.id,
          ownerId: workspaces.ownerId,
          ownerEmail: users.email,
          ownerName: users.name,
          plan: workspaces.plan,
          billingHold: workspaces.billingHold,
          billingHoldFrom: workspaces.billingHoldFrom,
          currency: workspaces.currency,
          createdAt: workspaces.createdAt,
        })
        .from(workspaces)
        .leftJoin(users, eq(users.id, workspaces.ownerId))
        .where(inArray(workspaces.id, ids)),
      db
        .select({ key: workspaceMembers.workspaceId, n: count() })
        .from(workspaceMembers)
        .where(inArray(workspaceMembers.workspaceId, ids))
        .groupBy(workspaceMembers.workspaceId),
      db
        .select({ key: spaces.workspaceId, n: count() })
        .from(spaces)
        .where(inArray(spaces.workspaceId, ids))
        .groupBy(spaces.workspaceId),
      db
        .select({ key: profiles.workspaceId, n: count() })
        .from(profiles)
        .where(and(inArray(profiles.workspaceId, ids), notTrashed(profiles)))
        .groupBy(profiles.workspaceId),
      db
        .select({ workspaceId: profiles.workspaceId, n: count(), last: latest(transactions.createdAt) })
        .from(transactions)
        .innerJoin(profiles, and(eq(profiles.id, transactions.profileId), notTrashed(profiles)))
        .where(and(inArray(profiles.workspaceId, ids), notTrashed(transactions)))
        .groupBy(profiles.workspaceId),
      db
        .select({ workspaceId: aiUsageLog.workspaceId, units: allowanceUnitsText() })
        .from(aiUsageLog)
        .where(and(inArray(aiUsageLog.workspaceId, ids), gte(aiUsageLog.createdAt, monthStartUtc(now))))
        .groupBy(aiUsageLog.workspaceId),
      storageByWorkspace(db, ids),
      db
        .select({ key: files.workspaceId, n: count() })
        .from(files)
        .innerJoin(profiles, and(eq(profiles.id, files.profileId), notTrashed(profiles)))
        .where(and(inArray(files.workspaceId, ids), notTrashed(files)))
        .groupBy(files.workspaceId),
      // A budget on a trashed profile is hidden from everyone and not counted
      // toward the plan until the profile is restored.
      db
        .select({ key: budgets.workspaceId, n: count() })
        .from(budgets)
        .leftJoin(profiles, eq(profiles.id, budgets.profileId))
        .where(and(inArray(budgets.workspaceId, ids), or(isNull(budgets.profileId), isNull(profiles.deletedAt))))
        .groupBy(budgets.workspaceId),
      db
        .select({ key: invoices.workspaceId, n: count() })
        .from(invoices)
        .innerJoin(profiles, and(eq(profiles.id, invoices.profileId), notTrashed(profiles)))
        .where(inArray(invoices.workspaceId, ids))
        .groupBy(invoices.workspaceId),
      db
        .select({
          workspaceId: workspaceSubscriptions.workspaceId,
          status: workspaceSubscriptions.status,
          plan: workspaceSubscriptions.plan,
        })
        .from(workspaceSubscriptions)
        .where(and(inArray(workspaceSubscriptions.workspaceId, ids), liveSubscription())),
      db
        .select({
          workspaceId: planGrants.workspaceId,
          plan: planGrants.plan,
          revokedAt: planGrants.revokedAt,
          endsAt: planGrants.endsAt,
        })
        .from(planGrants)
        .where(and(inArray(planGrants.workspaceId, ids), isNull(planGrants.revokedAt))),
    ]);

  const membersOf = tally(members);
  const spacesOf = tally(spaceRows);
  const profilesOf = tally(profileRows);
  const txnOf = new Map(txns.map((t) => [t.workspaceId, t]));
  const aiOf = new Map(ai.map((a) => [a.workspaceId, Number(a.units)]));
  const filesOf = tally(fileRows);
  const budgetsOf = tally(budgetRows);
  const invoicesOf = tally(invoiceRows);
  const subOf = new Map(subs.map((s) => [s.workspaceId, s]));
  const grantsOf = new Map<string, typeof grants>();
  for (const g of grants) grantsOf.set(g.workspaceId, [...(grantsOf.get(g.workspaceId) ?? []), g]);
  const byId = new Map(base.map((b) => [b.id, b]));

  return ids.flatMap((id) => {
    const w = byId.get(id);
    if (!w) return [];
    const t = txnOf.get(id);
    const paid = workspacePlanFor(subOf.get(id) ?? null);
    const granted = grantedPlan(grantsOf.get(id) ?? [], now);
    return [
      {
        id: w.id,
        ownerId: w.ownerId,
        ownerEmail: w.ownerEmail,
        ownerName: w.ownerName,
        plan: w.plan,
        planSource: planSourceOf(w.plan, paid, granted),
        billingHold: activeBillingHold(w, now) !== null,
        currency: w.currency,
        createdAt: w.createdAt.toISOString(),
        members: membersOf.get(id) ?? 0,
        spaces: spacesOf.get(id) ?? 0,
        profiles: profilesOf.get(id) ?? 0,
        transactions: t?.n ?? 0,
        lastTransactionAt: iso(t?.last),
        aiActionsThisMonth: aiOf.get(id) ?? 0,
        aiAllowance: PLAN_LIMITS[w.plan].aiActionsPerMonth,
        storageBytes: storage.get(id) ?? 0,
        storageQuota: PLAN_LIMITS[w.plan].storageBytes,
        files: filesOf.get(id) ?? 0,
        budgets: budgetsOf.get(id) ?? 0,
        invoices: invoicesOf.get(id) ?? 0,
      },
    ];
  });
}

export async function listWorkspaces(admin: Admin, input: ListWorkspacesInput): Promise<AdminPage<AdminWorkspaceRow>> {
  assertAdmin(admin);
  const page = clampPage(input?.page);
  const sort = oneOf(input?.sort, WORKSPACE_SORTS, "created");
  const plan: PersonalPlan | "all" = isPersonalPlan(input?.plan) ? input.plan : "all";
  const now = new Date();
  const where = () => workspaceConditions(input?.q, plan);
  const first = where();
  if (first === false) return emptyPage(page);
  const db = getDb();
  const [[total], ids] = await Promise.all([
    db.select({ n: count() }).from(workspaces).where(first),
    workspacePageIds(db, where() || undefined, sort, (page - 1) * ADMIN_PAGE_SIZE, now),
  ]);
  const rows = await loadWorkspaces(ids, now);
  return { rows, total: total?.n ?? 0, page, pageSize: ADMIN_PAGE_SIZE };
}

/** null when there's no such workspace. */
export async function getWorkspaceDetail(admin: Admin, workspaceId: string): Promise<AdminWorkspaceDetail | null> {
  assertAdmin(admin);
  if (typeof workspaceId !== "string" || !isUuid(workspaceId)) return null;
  const id = workspaceId.toLowerCase();
  const db = getDb();
  const now = new Date();
  const [[row], memberRows, memberTxns, [sub], [categoryCount], [tagCount], [invites], audit] = await Promise.all([
    loadWorkspaces([id], now),
    db
      .select({
        userId: workspaceMembers.userId,
        role: workspaceMembers.role,
        email: users.email,
        name: users.name,
        bannedAt: users.bannedAt,
      })
      .from(workspaceMembers)
      .leftJoin(users, eq(users.id, workspaceMembers.userId))
      .where(eq(workspaceMembers.workspaceId, id))
      .orderBy(asc(workspaceMembers.createdAt), asc(workspaceMembers.userId)),
    db
      .select({ key: transactions.userId, n: count() })
      .from(transactions)
      .innerJoin(profiles, and(eq(profiles.id, transactions.profileId), notTrashed(profiles)))
      .where(and(eq(profiles.workspaceId, id), notTrashed(transactions)))
      .groupBy(transactions.userId),
    db
      .select({
        status: workspaceSubscriptions.status,
        plan: workspaceSubscriptions.plan,
        period: workspaceSubscriptions.period,
        cancelAtPeriodEnd: workspaceSubscriptions.cancelAtPeriodEnd,
        nextBillingDate: workspaceSubscriptions.nextBillingDate,
        buyerUserId: workspaceSubscriptions.buyerUserId,
      })
      .from(workspaceSubscriptions)
      .where(and(eq(workspaceSubscriptions.workspaceId, id), liveSubscription()))
      .orderBy(desc(workspaceSubscriptions.createdAt))
      .limit(1),
    db.select({ n: count() }).from(categories).where(eq(categories.workspaceId, id)),
    db.select({ n: count() }).from(tags).where(eq(tags.workspaceId, id)),
    db
      .select({ n: sql<number>`count(distinct ${workspaceInvites.email})`.mapWith(Number) })
      .from(workspaceInvites)
      .where(eq(workspaceInvites.workspaceId, id)),
    auditWhere(eq(adminAuditLog.workspaceId, id)),
  ]);
  if (!row) return null;
  const txnsOf = tally(memberTxns);

  return {
    ...row,
    memberList: memberRows.map((m) => ({
      userId: m.userId,
      email: m.email,
      name: m.name,
      role: m.role,
      isOwner: m.userId === row.ownerId,
      transactions: txnsOf.get(m.userId) ?? 0,
      bannedAt: iso(m.bannedAt),
    })),
    subscription: sub
      ? {
          status: sub.status,
          plan: sub.plan,
          period: sub.period,
          cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
          currentPeriodEnd: iso(sub.nextBillingDate),
          buyerUserId: sub.buyerUserId,
        }
      : null,
    categories: categoryCount?.n ?? 0,
    tags: tagCount?.n ?? 0,
    pendingInvites: invites?.n ?? 0,
    audit,
  };
}

// ── Plans: purchases and plans given away ──────────────────────────────────

const PURCHASE_PLANS = ["all", ...PAID_PERSONAL_PLANS] as const;

/** The live statuses that mean a payment is failing (`isFailingStatus`): past due and on hold. */
const FAILING_STATUSES = LIVE_STATUSES.filter(isFailingStatus);

/** `count(*) filter (where cond)`. */
function countWhere(cond: SQL | undefined) {
  return sql<number>`count(*) filter (where ${cond ?? sql`true`})`.mapWith(Number);
}

/** `inTrialNow` (`services/billing.ts`) in SQL, on a live subscription: active, its trial not over. */
function inTrialSql(now: Date): SQL {
  return and(liveSubscription(), eq(workspaceSubscriptions.status, "active"), gt(workspaceSubscriptions.trialEndsAt, now))!;
}

/**
 * A status filter's `where` (`PURCHASE_FILTERS`), built fresh per query;
 * undefined = every row. Trialing, cancelling and failing are parts of paying.
 */
function purchaseFilterSql(filter: PurchaseFilter, now: Date): SQL | undefined {
  switch (filter) {
    case "paying":
      return payingSubscription();
    case "trialing":
      return inTrialSql(now);
    case "cancelling":
      return and(payingSubscription(), eq(workspaceSubscriptions.cancelAtPeriodEnd, true));
    case "failing":
      return and(inArray(workspaceSubscriptions.status, FAILING_STATUSES), isNull(workspaceSubscriptions.supersededAt));
    case "pending":
      return notPayingSubscription();
    case "ended":
      // Everything that isn't live — a void row included, whatever its status says.
      return not(liveSubscription());
    case "all":
      return undefined;
  }
}

function person(
  id: string | null,
  email: string | null,
  name: string | null,
  bannedAt: Date | null,
): AdminPerson | null {
  return id ? { id, email, name, bannedAt: iso(bannedAt) } : null;
}

/**
 * Plans' summary strip — paying subscriptions by plan and by trouble, the
 * ones not paying yet, and plans given away now. Each is the total of the
 * view its tile opens (the same `purchaseFilterSql`).
 */
export async function getPurchaseSummary(admin: Admin): Promise<AdminPurchaseSummary> {
  assertAdmin(admin);
  const db = getDb();
  const now = new Date();
  const [[subs], [given]] = await Promise.all([
    db
      .select({
        plus: countWhere(and(purchaseFilterSql("paying", now), eq(workspaceSubscriptions.plan, "plus"))),
        pro: countWhere(and(purchaseFilterSql("paying", now), eq(workspaceSubscriptions.plan, "pro"))),
        trialing: countWhere(purchaseFilterSql("trialing", now)),
        cancelling: countWhere(purchaseFilterSql("cancelling", now)),
        failing: countWhere(purchaseFilterSql("failing", now)),
        onHold: countWhere(and(eq(workspaceSubscriptions.status, "on_hold"), isNull(workspaceSubscriptions.supersededAt))),
        pending: countWhere(purchaseFilterSql("pending", now)),
      })
      .from(workspaceSubscriptions),
    db.select({ n: count() }).from(planGrants).where(activeGrant(now)),
  ]);
  return {
    plus: subs?.plus ?? 0,
    pro: subs?.pro ?? 0,
    trialing: subs?.trialing ?? 0,
    cancelling: subs?.cancelling ?? 0,
    failing: subs?.failing ?? 0,
    onHold: subs?.onHold ?? 0,
    pending: subs?.pending ?? 0,
    given: given?.n ?? 0,
  };
}

/**
 * Every plan bought through the payment provider, newest first: one row per
 * provider subscription, with its buyer (email and name), its workspace (by
 * id), plan, period, status and dates, how many of its payments went through
 * and whether one was disputed — never an amount (the privacy contract above).
 * `status` narrows it (`PURCHASE_FILTERS`, default `paying`), `plan` to Plus or Pro.
 */
export async function listPurchases(admin: Admin, input: ListPurchasesInput): Promise<AdminPage<AdminPurchaseRow>> {
  assertAdmin(admin);
  const page = clampPage(input?.page);
  const filter = oneOf(input?.status, PURCHASE_FILTERS, "paying");
  const plan = oneOf(input?.plan, PURCHASE_PLANS, "all");
  const now = new Date();
  const where = () =>
    and(purchaseFilterSql(filter, now), plan === "all" ? undefined : eq(workspaceSubscriptions.plan, plan));
  const db = getDb();
  const [[total], base] = await Promise.all([
    db.select({ n: count() }).from(workspaceSubscriptions).where(where()),
    db
      .select({
        id: workspaceSubscriptions.id,
        subscriptionId: workspaceSubscriptions.subscriptionId,
        workspaceId: workspaceSubscriptions.workspaceId,
        plan: workspaceSubscriptions.plan,
        period: workspaceSubscriptions.period,
        status: workspaceSubscriptions.status,
        trialDays: workspaceSubscriptions.trialDays,
        trialEndsAt: workspaceSubscriptions.trialEndsAt,
        activatedAt: workspaceSubscriptions.activatedAt,
        nextBillingDate: workspaceSubscriptions.nextBillingDate,
        cancelAtPeriodEnd: workspaceSubscriptions.cancelAtPeriodEnd,
        scheduledPlan: workspaceSubscriptions.scheduledPlan,
        scheduledPeriod: workspaceSubscriptions.scheduledPeriod,
        scheduledAt: workspaceSubscriptions.scheduledAt,
        paymentFailedAt: workspaceSubscriptions.paymentFailedAt,
        endedAt: workspaceSubscriptions.endedAt,
        supersededAt: workspaceSubscriptions.supersededAt,
        voidReason: workspaceSubscriptions.voidReason,
        createdAt: workspaceSubscriptions.createdAt,
        buyerId: users.id,
        buyerEmail: users.email,
        buyerName: users.name,
        buyerBannedAt: users.bannedAt,
        // The workspace may be gone: billing rows have no FK to it.
        wsId: workspaces.id,
        wsPlan: workspaces.plan,
        billingHold: workspaces.billingHold,
        billingHoldFrom: workspaces.billingHoldFrom,
      })
      .from(workspaceSubscriptions)
      .leftJoin(users, eq(users.id, workspaceSubscriptions.buyerUserId))
      .leftJoin(workspaces, eq(workspaces.id, workspaceSubscriptions.workspaceId))
      .where(where())
      .orderBy(desc(workspaceSubscriptions.createdAt), desc(workspaceSubscriptions.id))
      .limit(ADMIN_PAGE_SIZE)
      .offset((page - 1) * ADMIN_PAGE_SIZE),
  ]);
  if (base.length === 0) return { rows: [], total: total?.n ?? 0, page, pageSize: ADMIN_PAGE_SIZE };

  const subIds = base.map((r) => r.subscriptionId);
  const wsIds = [...new Set(base.map((r) => r.workspaceId))];
  const [payments, grants] = await Promise.all([
    // Counts and the latest dispute's status only — never an amount, a currency or an invoice link.
    db
      .select({
        subscriptionId: billingPayments.subscriptionId,
        // Charges that went through: succeeded, took money (a trial starts with
        // a $0 payment — the webhook's own `total_amount > 0` guard) and weren't
        // refunded in full. The amounts are a condition only, never selected.
        succeeded: countWhere(
          and(
            eq(billingPayments.status, "succeeded"),
            gt(billingPayments.totalAmountMinor, 0),
            lt(billingPayments.refundedMinor, billingPayments.totalAmountMinor),
          ),
        ),
        disputed: countWhere(isNotNull(billingPayments.disputedAt)),
        disputeStatus: sql<string | null>`(array_agg(${billingPayments.disputeStatus} order by ${billingPayments.disputedAt} desc) filter (where ${billingPayments.disputedAt} is not null))[1]`,
      })
      .from(billingPayments)
      .where(and(inArray(billingPayments.workspaceId, wsIds), inArray(billingPayments.subscriptionId, subIds)))
      .groupBy(billingPayments.subscriptionId),
    db
      .select({
        workspaceId: planGrants.workspaceId,
        plan: planGrants.plan,
        revokedAt: planGrants.revokedAt,
        endsAt: planGrants.endsAt,
      })
      .from(planGrants)
      .where(and(inArray(planGrants.workspaceId, wsIds), activeGrant(now))),
  ]);
  const paymentsOf = new Map(payments.map((p) => [p.subscriptionId, p]));
  const grantsOf = new Map<string, typeof grants>();
  for (const g of grants) grantsOf.set(g.workspaceId, [...(grantsOf.get(g.workspaceId) ?? []), g]);

  const rows = base.map((r): AdminPurchaseRow => {
    const p = paymentsOf.get(r.subscriptionId);
    const superseded = r.supersededAt !== null;
    const inTrial = !superseded && inTrialNow(r, now);
    return {
      id: r.id,
      subscriptionId: r.subscriptionId,
      workspaceId: r.workspaceId,
      workspaceExists: r.wsId !== null,
      workspacePlan: r.wsPlan,
      billingHold: r.wsId ? activeBillingHold({ billingHold: r.billingHold, billingHoldFrom: r.billingHoldFrom }, now) : null,
      grantedPlan: grantedPlan(grantsOf.get(r.workspaceId) ?? [], now),
      buyer: person(r.buyerId, r.buyerEmail, r.buyerName, r.buyerBannedAt),
      plan: r.plan,
      period: r.period,
      status: r.status,
      state: purchaseState({ status: r.status, superseded, cancelAtPeriodEnd: r.cancelAtPeriodEnd, inTrial }),
      inTrial,
      trialDays: r.trialDays,
      trialEndsAt: iso(r.trialEndsAt),
      cancelAtPeriodEnd: r.cancelAtPeriodEnd,
      paymentFailedAt: iso(r.paymentFailedAt),
      startedAt: (r.activatedAt ?? r.createdAt).toISOString(),
      nextBillingDate: iso(r.nextBillingDate),
      scheduled: r.scheduledPlan
        ? { plan: r.scheduledPlan, period: r.scheduledPeriod, at: iso(r.scheduledAt) }
        : null,
      endedAt: iso(r.endedAt),
      voidedAt: iso(r.supersededAt),
      voidReason: r.voidReason,
      voidStillLive: superseded && entitlesPlan(r.status),
      payments: p?.succeeded ?? 0,
      disputed: (p?.disputed ?? 0) > 0,
      disputeStatus: p?.disputeStatus ?? null,
      createdAt: r.createdAt.toISOString(),
    };
  });
  return { rows, total: total?.n ?? 0, page, pageSize: ADMIN_PAGE_SIZE };
}

/**
 * The plans given away that count right now — admin grants and redeemed
 * promo codes, not revoked, with no end or an end still ahead — newest first:
 * the workspace (by id) and its owner, the plan, where it came from and who
 * gave or redeemed it, when, and when it ends; plus what the workspace pays
 * for, since it gets the higher of the two. `plan` narrows it to Plus or Pro.
 */
export async function listGivenPlans(admin: Admin, input: ListGivenPlansInput): Promise<AdminPage<AdminGivenPlanRow>> {
  assertAdmin(admin);
  const page = clampPage(input?.page);
  const plan = oneOf(input?.plan, PURCHASE_PLANS, "all");
  const now = new Date();
  const where = () => and(activeGrant(now), plan === "all" ? undefined : eq(planGrants.plan, plan));
  const db = getDb();
  const owner = alias(users, "grant_owner");
  const granter = alias(users, "grant_granter");
  const redeemer = alias(users, "grant_redeemer");
  const [[total], base] = await Promise.all([
    db.select({ n: count() }).from(planGrants).where(where()),
    db
      .select({
        id: planGrants.id,
        plan: planGrants.plan,
        source: planGrants.source,
        note: planGrants.note,
        endsAt: planGrants.endsAt,
        revokedAt: planGrants.revokedAt,
        createdAt: planGrants.createdAt,
        workspaceId: planGrants.workspaceId,
        workspacePlan: workspaces.plan,
        ownerId: owner.id,
        ownerEmail: owner.email,
        ownerName: owner.name,
        ownerBannedAt: owner.bannedAt,
        granterId: granter.id,
        granterEmail: granter.email,
        redeemerId: redeemer.id,
        redeemerEmail: redeemer.email,
        redeemerName: redeemer.name,
        redeemerBannedAt: redeemer.bannedAt,
      })
      .from(planGrants)
      .innerJoin(workspaces, eq(workspaces.id, planGrants.workspaceId))
      .leftJoin(owner, eq(owner.id, workspaces.ownerId))
      .leftJoin(granter, eq(granter.id, planGrants.grantedByUserId))
      .leftJoin(redeemer, eq(redeemer.id, planGrants.redeemedByUserId))
      .where(where())
      .orderBy(desc(planGrants.createdAt), desc(planGrants.id))
      .limit(ADMIN_PAGE_SIZE)
      .offset((page - 1) * ADMIN_PAGE_SIZE),
  ]);
  if (base.length === 0) return { rows: [], total: total?.n ?? 0, page, pageSize: ADMIN_PAGE_SIZE };

  const wsIds = [...new Set(base.map((r) => r.workspaceId))];
  const subs = await db
    .select({
      workspaceId: workspaceSubscriptions.workspaceId,
      status: workspaceSubscriptions.status,
      plan: workspaceSubscriptions.plan,
    })
    .from(workspaceSubscriptions)
    .where(and(inArray(workspaceSubscriptions.workspaceId, wsIds), liveSubscription()));
  const subOf = new Map(subs.map((s) => [s.workspaceId, s]));

  const rows = base.map(
    (r): AdminGivenPlanRow => ({
      ...toAdminGrant(r, now),
      workspaceId: r.workspaceId,
      workspacePlan: r.workspacePlan,
      paidPlan: workspacePlanFor(subOf.get(r.workspaceId) ?? null),
      owner: person(r.ownerId, r.ownerEmail, r.ownerName, r.ownerBannedAt),
      grantedBy: r.granterId ? { id: r.granterId, email: r.granterEmail } : null,
      redeemedBy: person(r.redeemerId, r.redeemerEmail, r.redeemerName, r.redeemerBannedAt),
    }),
  );
  return { rows, total: total?.n ?? 0, page, pageSize: ADMIN_PAGE_SIZE };
}
