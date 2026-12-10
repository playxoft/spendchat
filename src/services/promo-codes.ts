import "server-only";
import { and, eq, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { planGrants, promoCodes, workspaces } from "@/db/schema";
import { parseOrThrow } from "@/lib/api-response";
import { ApiError, isUniqueViolation, notFound } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { PLAN_NAMES, planAtLeast } from "@/lib/plans";
import type { PaidPersonalPlan } from "@/lib/pricing";
import { grantEndsAt, normalizePromoCode, promoCodeHash, promoCodeState } from "@/lib/promo-codes";
import { redeemPromoCodeSchema } from "@/lib/validation";
import { requireWorkspaceRole } from "@/lib/workspaces";
import { getLiveSubscription, reserveCodeAttempt } from "@/services/billing";
import { lockWorkspaceBilling, settleWorkspacePlan } from "@/services/workspace-plan";

/**
 * Redeeming a promo code: a workspace admin types a code a site admin made
 * (`services/admin.ts`), and the workspace gets its plan for the code's
 * duration — no card, no payment provider. It's an ordinary `plan_grants` row
 * (`source = 'code'`), so the plan is settled exactly like an admin grant.
 *
 * Shaped like the other services the REST API wraps — `(userId, workspaceId,
 * input)`, Zod-validated here, stable error codes — so the mobile app's
 * endpoint (`POST /api/v1/billing/redeem`, not built yet) is a thin route over
 * `redeemPromoCode`. The error codes it can answer with:
 *
 *  - 400 `bad_request` / `validation_error` — not a code at all
 *  - 404 `promo_code_invalid` — no such code, or disabled, expired or used up
 *    (one answer for all four, so guessing learns nothing)
 *  - 409 `promo_code_used` — this workspace, or this person, already used it
 *  - 409 `promo_code_not_needed` — the workspace pays for a plan, or is
 *    already on the code's plan or higher
 *  - 429 `rate_limited` — `CODE_ATTEMPTS_PER_HOUR` tries an hour, right or wrong
 *
 * Rules: only a workspace admin redeems (it changes the workspace's plan); a
 * workspace with a live subscription can't (codes are for workspaces that
 * don't pay — and a code mustn't stack on a plan someone's card renews); a
 * code is once per workspace and once per person, ever (a revoked grant still
 * counts); the redemption count is taken under the code's row lock, so its cap
 * is exact.
 */

const workspaceIdSchema = z.string().uuid("That workspace isn't valid");

export type RedeemResult = { workspaceId: string; plan: PaidPersonalPlan; endsAt: string | null };

function invalidCode(): ApiError {
  return new ApiError(404, "promo_code_invalid", "That code isn't valid, or can't be used any more.");
}

export async function redeemPromoCode(userId: string, workspaceId: string, input: unknown): Promise<RedeemResult> {
  const id = parseOrThrow(workspaceIdSchema, workspaceId);
  const { code } = parseOrThrow(redeemPromoCodeSchema, input);
  await requireWorkspaceRole(userId, id, "admin");
  // Every try counts, a well-formed one or not.
  await reserveCodeAttempt(userId);
  const normalized = normalizePromoCode(code);
  if (!normalized) throw invalidCode();
  const hash = await promoCodeHash(normalized);
  const now = new Date();

  try {
    return await getDb().transaction(async (tx) => {
      await lockWorkspaceBilling(tx, id);
      const [pc] = await tx.select().from(promoCodes).where(eq(promoCodes.codeHash, hash)).limit(1).for("update");
      if (!pc || promoCodeState(pc, now) !== "active") throw invalidCode();

      const [used] = await tx
        .select({ id: planGrants.id })
        .from(planGrants)
        .where(
          and(
            eq(planGrants.promoCodeId, pc.id),
            or(eq(planGrants.workspaceId, id), eq(planGrants.redeemedByUserId, userId)),
          ),
        )
        .limit(1);
      if (used) throw codeUsed();

      const [ws] = await tx.select({ plan: workspaces.plan }).from(workspaces).where(eq(workspaces.id, id)).limit(1);
      if (!ws) throw notFound("Workspace not found");
      if (await getLiveSubscription(id, tx)) {
        throw new ApiError(
          409,
          "promo_code_not_needed",
          "This workspace already has a paid plan. Codes are for workspaces without one.",
        );
      }
      if (planAtLeast(ws.plan, pc.plan)) {
        throw new ApiError(409, "promo_code_not_needed", `This workspace is already on ${PLAN_NAMES[ws.plan]}.`);
      }

      const plan = pc.plan as PaidPersonalPlan;
      const endsAt = grantEndsAt(now, pc.durationDays);
      await tx.insert(planGrants).values({
        workspaceId: id,
        plan,
        source: "code",
        promoCodeId: pc.id,
        redeemedByUserId: userId,
        endsAt,
      });
      await tx
        .update(promoCodes)
        .set({ redemptions: sql`${promoCodes.redemptions} + 1` })
        .where(eq(promoCodes.id, pc.id));
      await settleWorkspacePlan(tx, id, now);
      logger.info(`A promo code gave a workspace ${PLAN_NAMES[plan]}`, {
        event: "promo.redeemed",
        workspaceId: id,
        promoCodeId: pc.id,
        plan,
        endsAt: endsAt?.toISOString() ?? null,
      });
      return { workspaceId: id, plan, endsAt: endsAt?.toISOString() ?? null };
    });
  } catch (err) {
    // Two tabs redeeming the same code for two workspaces at once: the
    // per-person unique index stops the second.
    if (isUniqueViolation(err)) throw codeUsed();
    throw err;
  }
}

function codeUsed(): ApiError {
  return new ApiError(409, "promo_code_used", "This code has already been used here.");
}
