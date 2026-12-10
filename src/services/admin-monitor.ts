import "server-only";
import { and, asc, count, desc, eq, gt, gte, ilike, inArray, isNotNull, isNull, ne, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { alias, unionAll } from "drizzle-orm/pg-core";
import { getDb } from "@/db";
import {
  adminAuditLog,
  aiUsageLog,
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
} from "@/db/schema";
import { assertAdmin, isAdminEmail } from "@/lib/admin";
import {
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
  type AdminSearchTarget,
  type PlanSource,
  publicAuditDetails,
} from "@/lib/admin-monitor-rules";
import {
  LIVE_STATUSES,
  TRIALS_PER_PERSON,
  entitlesPlan,
  TRIAL_WINDOW_DAYS,
  grantedPlan,
  higherPlan,
  workspacePlanFor,
} from "@/lib/billing-rules";
import { disposableDomainRegex, isDisposableEmail } from "@/lib/disposable-email";
import { emailKeySql } from "@/lib/email-key-sql";
import { monthStartUtc } from "@/lib/entitlements";
import { PERSONAL_PLANS, PLAN_LIMITS, isPersonalPlan, type PersonalPlan } from "@/lib/plans";
import { notTrashed } from "@/lib/trash-scope";
import { activeBillingHold } from "@/lib/workspaces";
import { trialLedgerKey } from "@/services/billing";

/**
 * The site admin's monitoring reads (`/admin`, `/admin/users`, `/admin/workspaces`):
 * how many people use SpendChat, how much, on which plans, and whether an
 * account looks like a duplicate or a throwaway — never anything about their
 * money or what they record. Every function takes the signed-in user and calls
 * `assertAdmin` itself (404 `not_found` for anyone else).
 *
 * PRIVACY CONTRACT (the owner's decision, 2026-12-01; the repo is public —
 * keep it when you add a field):
 * - People are shown to site admins by id, **real email address and name**
 *   (`users.email`, `users.name`) — the owner runs the service and has to
 *   judge whether an account is genuine, fake, or a duplicate used to farm
 *   free trials. Nothing else about a person: no avatar.
 * - Money is never read: no `amount_minor`, balance, budget amount, invoice
 *   total, price, payment or refund amount. Counts and dates only.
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
 *   part without an "@" may.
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
    /** With a live provider subscription that gives the plan (`entitlesPlan`: not pending or paused). */
    subscribed: number;
    /** With an active admin/promo `plan_grants` row. */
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
    /** The buyer's id, for a link to their page. */
    buyerUserId: string | null;
  } | null;
  categories: number;
  tags: number;
  pendingInvites: number;
  /** Admin actions on this workspace, newest first (≤ 50). */
  audit: AdminAuditEntry[];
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

/** A live subscription that pays for the plan now — what the overview's "Subscribed" counts. */
function payingSubscription(): SQL {
  return and(inArray(workspaceSubscriptions.status, PAYING_STATUSES), isNull(workspaceSubscriptions.supersededAt))!;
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
    db
      .select({ n: sql<number>`count(distinct ${workspaceSubscriptions.workspaceId})`.mapWith(Number) })
      .from(workspaceSubscriptions)
      .innerJoin(workspaces, eq(workspaces.id, workspaceSubscriptions.workspaceId))
      .where(payingSubscription()),
    db
      .select({ n: sql<number>`count(distinct ${planGrants.workspaceId})`.mapWith(Number) })
      .from(planGrants)
      .where(activeGrant(now)),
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
  return sql`substring(lower(regexp_replace(${users.email}, '^\\s+|\\s+$', '', 'g')) from '@([^@]*)$') ~ ${disposableDomainRegex}`;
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
