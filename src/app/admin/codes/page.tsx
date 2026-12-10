import type { Metadata } from "next";
import { requireAdminPage } from "@/lib/admin";
import * as admin from "@/services/admin";
import { AdminPageHeader } from "@/components/admin/admin-ui";
import { AdminCodes } from "@/components/app/admin/admin-codes";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Promo codes" };

/** Promo codes: a plan with no card and no payment provider, redeemed in Settings → Billing. */
export default async function AdminCodesPage() {
  const user = await requireAdminPage();
  const codes = await admin.listPromoCodes(user);
  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="Promo codes"
        description="Redeemed in Settings → Billing → “Have a code?”, a code gives the redeemer's workspace a plan for a while — no card, no payment provider."
      />
      <AdminCodes codes={codes} />
    </div>
  );
}
