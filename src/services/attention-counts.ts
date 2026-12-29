import "server-only";
import { and, count, eq, gt, gte, sql } from "drizzle-orm";
import { getDb } from "@/db";
import {
  accountAppeals,
  contactMessages,
  feedback,
  studentApplications,
  users,
  workspaceSubscriptions,
  workspaces,
} from "@/db/schema";
import { payingSubscription } from "@/services/admin-monitor";

/**
 * Counts of what's waiting for the site admins and what arrived since a given
 * moment — numbers only, never a row. Shared by the admin console's tab badges
 * (`services/admin-attention.ts`, which checks the caller is a site admin)
 * and the Telegram alerts (`services/ops-alerts.ts`, which run on our own
 * events), so the two always say the same thing. Not an `admin*` service: it
 * has no caller of its own to check, and exposes no row.
 */

export type WaitingCounts = { feedback: number; contact: number; appeals: number; students: number };

/**
 * Feedback still `new`, contact messages still `new` (spam is filed apart),
 * appeals still `open`, student discount applications still `in_review`.
 */
export async function countWaiting(): Promise<WaitingCounts> {
  const db = getDb();
  const [[fb], [contact], [appeals], [students]] = await Promise.all([
    db.select({ n: count() }).from(feedback).where(eq(feedback.status, "new")),
    db.select({ n: count() }).from(contactMessages).where(eq(contactMessages.status, "new")),
    db.select({ n: count() }).from(accountAppeals).where(eq(accountAppeals.status, "open")),
    db.select({ n: count() }).from(studentApplications).where(eq(studentApplications.status, "in_review")),
  ]);
  return { feedback: fb?.n ?? 0, contact: contact?.n ?? 0, appeals: appeals?.n ?? 0, students: students?.n ?? 0 };
}

export type ArrivalCounts = { users: number; workspaces: number; plans: number };

/**
 * What arrived after each instant: accounts and workspaces created, and
 * subscriptions that started paying — the Plans list's default rows, through
 * the list's own predicate, so the badge never points at something it hides.
 *
 * A subscription arrives when it starts paying, not when its row was written:
 * the webhook writes the row on the first event, which can be an unpaid
 * `pending`, and `activated_at` is set when it first gives the plan. Whichever
 * is later counts, because `activated_at` is the provider's event time — a
 * webhook retried after the admin looked would otherwise land in the past.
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
          payingSubscription(),
          sql`greatest(${workspaceSubscriptions.activatedAt}, ${workspaceSubscriptions.createdAt}) > ${since.plans.toISOString()}::timestamptz`,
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
