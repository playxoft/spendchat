import "server-only";
import { and, eq, gt, inArray, isNull, lte, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { planGrants, workspaceSubscriptions, workspaces } from "@/db/schema";
import { LIVE_STATUSES, grantedPlan, higherPlan, workspacePlanFor } from "@/lib/billing-rules";
import { describeError, logger } from "@/lib/logger";
import type { PersonalPlan } from "@/lib/plans";

/**
 * **The one place `workspaces.plan` is decided**: the higher of what the
 * workspace pays for (its live subscription, through the billing webhook) and
 * what it was given (its best active `plan_grants` row — an admin grant or a
 * redeemed promo code). Every writer of the plan calls `settleWorkspacePlan`
 * under the workspace's billing lock, so a webhook can't undo a grant and a
 * grant can't undo a payment.
 */

type Db = ReturnType<typeof getDb>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Reader = Pick<Db, "select"> | Tx;

/**
 * Advisory-lock namespace for one workspace's billing state (see the list
 * beside `BUDGET_ALERT_LOCK_NAMESPACE` in `email-quota.ts`): the webhook's
 * events, grants, revokes and redemptions for the same workspace serialize.
 */
export const BILLING_LOCK_NAMESPACE = 90;

export async function lockWorkspaceBilling(tx: Tx, workspaceId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(${BILLING_LOCK_NAMESPACE}, hashtext(${workspaceId}))`);
}

/** The best plan the workspace's active grants give it at `now` (Free with none). */
export async function activeGrantPlan(db: Reader, workspaceId: string, now: Date = new Date()): Promise<PersonalPlan> {
  const rows = await db
    .select({ plan: planGrants.plan, revokedAt: planGrants.revokedAt, endsAt: planGrants.endsAt })
    .from(planGrants)
    .where(and(eq(planGrants.workspaceId, workspaceId), isNull(planGrants.revokedAt)));
  return grantedPlan(rows, now);
}

/** What the workspace's live subscription pays for (Free with none). */
async function paidPlan(db: Reader, workspaceId: string): Promise<PersonalPlan> {
  const [live] = await db
    .select({ status: workspaceSubscriptions.status, plan: workspaceSubscriptions.plan })
    .from(workspaceSubscriptions)
    .where(
      and(
        eq(workspaceSubscriptions.workspaceId, workspaceId),
        inArray(workspaceSubscriptions.status, [...LIVE_STATUSES]),
        isNull(workspaceSubscriptions.supersededAt),
      ),
    )
    .limit(1);
  return workspacePlanFor(live ?? null);
}

/** `paid` (from the live subscription) lifted by any active grant. */
export async function planWithGrants(db: Reader, workspaceId: string, paid: PersonalPlan, now: Date = new Date()): Promise<PersonalPlan> {
  return higherPlan(paid, await activeGrantPlan(db, workspaceId, now));
}

/**
 * Bring `workspaces.plan` in line with the subscription and the grants. Call
 * inside a transaction holding `lockWorkspaceBilling`. Returns the change, or
 * null when the plan was already right (or the workspace is gone).
 */
export async function settleWorkspacePlan(
  tx: Tx,
  workspaceId: string,
  now: Date = new Date(),
): Promise<{ from: PersonalPlan; to: PersonalPlan } | null> {
  const [ws] = await tx.select({ plan: workspaces.plan }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  if (!ws) return null;
  const plan = await planWithGrants(tx, workspaceId, await paidPlan(tx, workspaceId), now);
  if (plan === ws.plan) return null;
  await tx.update(workspaces).set({ plan, updatedAt: new Date() }).where(eq(workspaces.id, workspaceId));
  logger.info(`Workspace plan changed from ${ws.plan} to ${plan}`, {
    event: "plan.settled",
    workspaceId,
    from: ws.plan,
    to: plan,
  });
  return { from: ws.plan, to: plan };
}

/** How far back the daily sweep looks for grants that ended — re-settling is idempotent, so a missed run heals. */
export const GRANT_SWEEP_LOOKBACK_DAYS = 35;

/**
 * The daily cron's half for grants: every workspace with a grant that ended
 * in the last `GRANT_SWEEP_LOOKBACK_DAYS` is re-settled (a no-op when its plan
 * is already right), one transaction per workspace so one failure doesn't
 * stop the rest. A grant ends at most a day late.
 */
export async function settleEndedGrants(now: Date = new Date()): Promise<{ checked: number; changed: number; failed: number }> {
  const db = getDb();
  const since = new Date(now.getTime() - GRANT_SWEEP_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
  const rows = await db
    .selectDistinct({ workspaceId: planGrants.workspaceId })
    .from(planGrants)
    .where(and(isNull(planGrants.revokedAt), lte(planGrants.endsAt, now), gt(planGrants.endsAt, since)));
  let changed = 0;
  let failed = 0;
  for (const { workspaceId } of rows) {
    try {
      const change = await db.transaction(async (tx) => {
        await lockWorkspaceBilling(tx, workspaceId);
        return settleWorkspacePlan(tx, workspaceId, now);
      });
      if (change) changed += 1;
    } catch (err) {
      failed += 1;
      logger.error(`Settling a workspace whose plan grant ended failed: ${describeError(err)}`, {
        event: "plan.grant_sweep_failed",
        workspaceId,
        error: err,
      });
    }
  }
  logger.info(`Plan grant sweep checked ${rows.length} workspaces and changed ${changed}`, {
    event: "plan.grant_sweep",
    checked: rows.length,
    changed,
    failed,
  });
  return { checked: rows.length, changed, failed };
}
