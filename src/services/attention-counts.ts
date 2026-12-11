import "server-only";
import { and, count, eq, gt, gte, inArray, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { accountAppeals, contactMessages, feedback, users, workspaceSubscriptions, workspaces } from "@/db/schema";
import { LIVE_STATUSES, entitlesPlan } from "@/lib/billing-rules";

/**
 * Counts of what's waiting for the site admins and what arrived since a given
 * moment — numbers only, never a row. Shared by the admin console's tab badges
 * (`services/admin-attention.ts`, which checks the caller is a site admin)
 * and the Telegram alerts (`services/ops-alerts.ts`, which run on our own
 * events), so the two always say the same thing. Not an `admin*` service: it
 * has no caller of its own to check, and exposes no row.
 */

export type WaitingCounts = { feedback: number; contact: number; appeals: number };

/** Feedback still `new`, contact messages still `new` (spam is filed apart), appeals still `open`. */
export async function countWaiting(): Promise<WaitingCounts> {
  const db = getDb();
  const [[fb], [contact], [appeals]] = await Promise.all([
    db.select({ n: count() }).from(feedback).where(eq(feedback.status, "new")),
    db.select({ n: count() }).from(contactMessages).where(eq(contactMessages.status, "new")),
    db.select({ n: count() }).from(accountAppeals).where(eq(accountAppeals.status, "open")),
  ]);
  return { feedback: fb?.n ?? 0, contact: contact?.n ?? 0, appeals: appeals?.n ?? 0 };
}

/** A subscription that pays for its plan now — the Plans list's default ("Paying") filter. */
const PAYING_STATUSES = LIVE_STATUSES.filter(entitlesPlan);

export type ArrivalCounts = { users: number; workspaces: number; plans: number };

/**
 * Rows created after each instant: accounts, workspaces, and paying
 * subscriptions (the ones the Plans list shows by default, so the badge never
 * points at something the list hides).
 */
export async function countArrivals(since: { users: Date; workspaces: Date; plans: Date }): Promise<ArrivalCounts> {
  const db = getDb();
  const [[u], [w], [p]] = await Promise.all([
    db.select({ n: count() }).from(users).where(gt(users.createdAt, since.users)),
    db.select({ n: count() }).from(workspaces).where(gt(workspaces.createdAt, since.workspaces)),
    db
      .select({ n: count() })
      .from(workspaceSubscriptions)
      .where(
        and(
          gt(workspaceSubscriptions.createdAt, since.plans),
          inArray(workspaceSubscriptions.status, PAYING_STATUSES),
          isNull(workspaceSubscriptions.supersededAt),
        ),
      ),
  ]);
  return { users: u?.n ?? 0, workspaces: w?.n ?? 0, plans: p?.n ?? 0 };
}

/** Accounts created since the start of today (UTC) — the Telegram signup alert's running tally. */
export async function countSignupsToday(now: Date = new Date()): Promise<number> {
  const midnight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const [row] = await getDb()
    .select({ n: count() })
    .from(users)
    .where(gte(users.createdAt, midnight));
  return row?.n ?? 0;
}
