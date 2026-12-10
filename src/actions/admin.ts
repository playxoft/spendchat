"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { runAction, type ActionResult } from "@/lib/action-result";
import { isUuid } from "@/lib/admin-monitor-rules";
import type { Discount } from "@/lib/discounts";
import type { PersonalPlan } from "@/lib/plans";
import type { AdminCreateDiscountInput, AdminCreatePromoCodeInput, AdminGrantPlanInput } from "@/lib/validation";
import * as admin from "@/services/admin";
import * as bans from "@/services/admin-bans";
import type {
  BanResult,
  BanUserInput,
  ResendNoticeResult,
  UnbanUserInput,
  WarnResult,
  WarnUserInput,
} from "@/services/admin-bans";

/**
 * The site admin's changes (the `/admin` console). Each service checks the
 * caller is a site admin itself (`assertAdmin` — anyone else gets 404
 * `not_found`); these only authenticate, log and refresh the console — the
 * whole `/admin` tree, since a grant shows on Plans, a workspace's page and the
 * activity list alike. Reads happen in the pages.
 */

const ADMIN_PATH = "/admin";

/** Give a workspace Plus or Pro for a while (or for good), no card. */
export async function adminGrantPlan(
  input: AdminGrantPlanInput,
): Promise<ActionResult<{ plan: PersonalPlan; endsAt: string | null }>> {
  const user = await requireUser();
  // The input is untrusted until `grantPlan` validates it, so the log's
  // workspace id is read defensively: a missing or malformed body must come
  // back as that validation's 400, not a TypeError before it runs.
  const raw = input && typeof input === "object" ? (input as { workspaceId?: unknown }).workspaceId : undefined;
  const workspaceId = typeof raw === "string" && isUuid(raw) ? raw : undefined;
  return runAction(
    "adminGrantPlan",
    async () => {
      const res = await admin.grantPlan(user, input);
      revalidatePath(ADMIN_PATH, "layout");
      return res;
    },
    { userId: user.id, workspaceId },
  );
}

/** End a grant now. */
export async function adminRevokeGrant(grantId: string): Promise<ActionResult<{ plan: PersonalPlan }>> {
  const user = await requireUser();
  return runAction(
    "adminRevokeGrant",
    async () => {
      const res = await admin.revokeGrant(user, grantId);
      revalidatePath(ADMIN_PATH, "layout");
      return res;
    },
    { userId: user.id },
  );
}

/** Make a promo code; the code comes back once, here. */
export async function adminCreatePromoCode(
  input: AdminCreatePromoCodeInput,
): Promise<ActionResult<{ id: string; code: string }>> {
  const user = await requireUser();
  return runAction(
    "adminCreatePromoCode",
    async () => {
      const res = await admin.createPromoCode(user, input);
      revalidatePath(ADMIN_PATH, "layout");
      return res;
    },
    { userId: user.id },
  );
}

/** Stop a promo code being redeemed. */
export async function adminDisablePromoCode(promoCodeId: string): Promise<ActionResult> {
  const user = await requireUser();
  return runAction(
    "adminDisablePromoCode",
    async () => {
      await admin.disablePromoCode(user, promoCodeId);
      revalidatePath(ADMIN_PATH, "layout");
      return {};
    },
    { userId: user.id },
  );
}

/** Make a percentage discount code at the payment provider (the buyer's card is still taken). */
export async function adminCreateDiscount(input: AdminCreateDiscountInput): Promise<ActionResult<{ discount: Discount }>> {
  const user = await requireUser();
  return runAction(
    "adminCreateDiscount",
    async () => {
      const discount = await admin.createDiscount(user, input);
      revalidatePath(ADMIN_PATH, "layout");
      return { discount };
    },
    { userId: user.id },
  );
}

/** Retire one of our discount codes at the payment provider. */
export async function adminDeleteDiscount(discountId: string): Promise<ActionResult> {
  const user = await requireUser();
  return runAction(
    "adminDeleteDiscount",
    async () => {
      await admin.deleteDiscount(user, discountId);
      revalidatePath(ADMIN_PATH, "layout");
      return {};
    },
    { userId: user.id },
  );
}

// ── Bans, warnings and notices ───────────────────────────────────────────────

/** Ban an account (always with its notice): our database first, then Firebase, then the email. */
export async function adminBanUser(input: BanUserInput): Promise<ActionResult<BanResult>> {
  const user = await requireUser();
  return runAction(
    "adminBanUser",
    async () => {
      const res = await bans.banUser(user, input);
      revalidatePath(ADMIN_PATH, "layout");
      return res;
    },
    { userId: user.id },
  );
}

/** Lift a ban, in both places — quietly, with a notice, or with a warning. */
export async function adminUnbanUser(input: UnbanUserInput): Promise<ActionResult<BanResult>> {
  const user = await requireUser();
  return runAction(
    "adminUnbanUser",
    async () => {
      const res = await bans.unbanUser(user, input);
      revalidatePath(ADMIN_PATH, "layout");
      return res;
    },
    { userId: user.id },
  );
}

/** Send an account a warning (no ban). */
export async function adminWarnUser(input: WarnUserInput): Promise<ActionResult<WarnResult>> {
  const user = await requireUser();
  return runAction(
    "adminWarnUser",
    async () => {
      const res = await bans.warnUser(user, input);
      revalidatePath(ADMIN_PATH, "layout");
      return res;
    },
    { userId: user.id },
  );
}

/** Email the current suspension's notice again (a fresh copy, with a new appeal link). */
export async function adminResendSuspensionNotice(userId: string): Promise<ActionResult<ResendNoticeResult>> {
  const user = await requireUser();
  return runAction(
    "adminResendSuspensionNotice",
    async () => {
      const res = await bans.resendSuspensionNotice(user, userId);
      revalidatePath(ADMIN_PATH, "layout");
      return res;
    },
    { userId: user.id },
  );
}

/** Push our ban state to Firebase again, after it failed there. */
export async function adminSyncFirebaseBan(userId: string): Promise<ActionResult<BanResult>> {
  const user = await requireUser();
  return runAction(
    "adminSyncFirebaseBan",
    async () => {
      const res = await bans.syncFirebaseBan(user, userId);
      revalidatePath(ADMIN_PATH, "layout");
      return res;
    },
    { userId: user.id },
  );
}
