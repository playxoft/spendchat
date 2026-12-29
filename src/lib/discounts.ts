import { BILLING_APP, PLAN_SKUS, planSku, skuOfProduct, skuPlan, type DodoProducts } from "@/lib/billing-catalog";
import type { PaidPersonalPlan, Period } from "@/lib/pricing";

/**
 * Discount codes at the payment provider, as pure functions — the request a
 * site admin's form becomes, and the provider's answer read back. These are
 * the *card-required* way to give a plan away: the buyer types the code on
 * the provider's checkout (plan checkouts allow codes, `lib/payments.ts`), the
 * card is kept, and renewals bill once `cycles` run out. The webhook grants
 * the plan by product, never by amount, so a 100% code needs nothing special.
 * (The card-free way is our own promo codes — `lib/promo-codes.ts`.)
 *
 * The provider account sells for other brands too, so every code we make is
 * restricted to our plan products and carries our `metadata.app` mark, and
 * the list shows only codes that are ours by either.
 */

/** The provider's `POST /discounts` body (only the fields we send). */
export type DodoDiscountRequest = {
  type: "percentage";
  /** Basis points: 10000 = 100%. */
  amount: number;
  code?: string;
  name?: string;
  restricted_to: string[];
  /** Billing cycles it applies to; null = every renewal. */
  subscription_cycles: number | null;
  usage_limit: number | null;
  expires_at: string | null;
  /**
   * Keep the discount when the subscription changes plan — it then applies to
   * the new product if the code covers it (`restricted_to`). The provider's
   * default is false: a plan change drops the discount.
   */
  preserve_on_plan_change?: boolean;
  metadata: Record<string, string>;
};

/** A discount as we show it. */
export type Discount = {
  id: string;
  code: string;
  name: string | null;
  percent: number;
  cycles: number | null;
  used: number;
  usageLimit: number | null;
  expiresAt: string | null;
  createdAt: string | null;
  /** The plan × period products it's restricted to, as SKUs we sell (others dropped). */
  skus: string[];
};

export type DiscountForm = {
  code: string | null;
  percent: number;
  cycles: number | null;
  plans: PaidPersonalPlan[];
  periods: Period[];
  usageLimit: number | null;
  lastDay: string | null;
  name: string | null;
  /** Student codes: switching between Plus and Pro keeps the discount (the owner's choice, 2026-12-30). */
  preserveOnPlanChange?: boolean;
};

/** The end of a last day (`YYYY-MM-DD`, UTC): the first instant of the next one. */
export function endOfDay(day: string): Date {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + 1));
}

/** The provider request for an admin's form. */
export function discountRequest(form: DiscountForm, products: DodoProducts, adminUserId: string): DodoDiscountRequest {
  const restricted = new Set<string>();
  for (const plan of form.plans) for (const period of form.periods) restricted.add(products[planSku(plan, period)]);
  return {
    type: "percentage",
    amount: form.percent * 100,
    ...(form.code ? { code: form.code } : {}),
    ...(form.name ? { name: form.name } : {}),
    restricted_to: [...restricted],
    subscription_cycles: form.cycles,
    usage_limit: form.usageLimit,
    expires_at: form.lastDay ? endOfDay(form.lastDay).toISOString() : null,
    ...(form.preserveOnPlanChange ? { preserve_on_plan_change: true } : {}),
    metadata: { app: BILLING_APP, created_by: adminUserId },
  };
}

function str(v: unknown): string | null {
  return typeof v === "string" && v ? v : null;
}
function int(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : null;
}

/** One provider discount object, or null if it isn't one we can read. */
export function parseDiscount(raw: unknown, products: DodoProducts): Discount | null {
  if (!raw || typeof raw !== "object") return null;
  const d = raw as Record<string, unknown>;
  const id = str(d.discount_id);
  const code = str(d.code);
  const amount = int(d.amount);
  if (!id || !code || amount === null) return null;
  const restricted = Array.isArray(d.restricted_to) ? d.restricted_to : [];
  const skus = restricted
    .map((p) => skuOfProduct(products, typeof p === "string" ? p : null))
    .filter((s): s is (typeof PLAN_SKUS)[number] => s !== null && s !== "topup");
  return {
    id,
    code,
    name: str(d.name),
    // A flat code (made elsewhere) has no percent; the list shows it as 0.
    percent: d.type === "percentage" ? amount / 100 : 0,
    cycles: int(d.subscription_cycles),
    used: int(d.times_used) ?? 0,
    usageLimit: int(d.usage_limit),
    expiresAt: str(d.expires_at),
    createdAt: str(d.created_at),
    skus,
  };
}

/** Is this provider discount ours — marked by our checkouts' app tag, or restricted to our products only? */
export function isOurDiscount(raw: unknown, products: DodoProducts): boolean {
  if (!raw || typeof raw !== "object") return false;
  const d = raw as { metadata?: unknown; restricted_to?: unknown };
  const meta = d.metadata && typeof d.metadata === "object" ? (d.metadata as Record<string, unknown>) : {};
  if (meta.app === BILLING_APP) return true;
  const restricted = Array.isArray(d.restricted_to) ? d.restricted_to : [];
  return restricted.length > 0 && restricted.every((p) => typeof p === "string" && skuOfProduct(products, p) !== null);
}

/** "Plus monthly, Pro yearly" — a discount's products in words. */
export function describeSkus(skus: readonly string[]): string {
  return skus
    .filter((s): s is (typeof PLAN_SKUS)[number] => (PLAN_SKUS as readonly string[]).includes(s))
    .map((s) => {
      const { plan, period } = skuPlan(s);
      return `${plan === "plus" ? "Plus" : "Pro"} ${period}`;
    })
    .join(", ");
}
