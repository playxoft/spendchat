import type { Metadata } from "next";
import { requireAdminPage } from "@/lib/admin";
import { billingAvailable } from "@/lib/billing-config";
import { DodoError } from "@/lib/dodo";
import { describeError } from "@/lib/logger";
import * as admin from "@/services/admin";
import { listStudentRecords } from "@/services/students";
import { AdminPageHeader } from "@/components/admin/admin-ui";
import { AdminDiscounts } from "@/components/app/admin/admin-discounts";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Discount codes" };

/**
 * Discount codes at the payment provider — typed on its checkout, the card is
 * still taken. Read live from the provider, so the list can fail on its own
 * (billing not set up, or an API key without the discounts permissions).
 */
export default async function AdminDiscountsPage() {
  const user = await requireAdminPage();
  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="Discount codes"
        description="A percentage off a plan for some billing periods, at the payment provider. The card is still taken; for a plan with no card at all, use a promo code."
      />
      {billingAvailable() ? (
        <Discounts user={user} />
      ) : (
        <p className="rounded-lg border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          Payments aren&apos;t set up on this server, so there are no provider discount codes. Promo codes still work.
        </p>
      )}
    </div>
  );
}

async function Discounts({ user }: { user: { id: string; email: string | null } }) {
  let discounts: Awaited<ReturnType<typeof admin.listDiscounts>> | null = null;
  let error: string | null = null;
  const students = await listStudentRecords(user);
  try {
    discounts = await admin.listDiscounts(user);
  } catch (err) {
    error =
      err instanceof DodoError && err.providerCode === "INSUFFICIENT_PERMISSION"
        ? "the provider's API key can't manage discounts. Give the key in DODO_PAYMENTS_API_KEY the discounts:read and discounts:write permissions (Dodo → Developer → API Keys), or make a new key with them."
        : describeError(err);
  }
  return <AdminDiscounts discounts={discounts} error={error} students={students} />;
}
