import type { Metadata } from "next";
import { requireAdminPage } from "@/lib/admin";
import * as admin from "@/services/admin";
import { AdminPageHeader } from "@/components/admin/admin-ui";
import { AdminActivity } from "@/components/app/admin/admin-activity";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Activity" };

/** The last 100 admin actions (`admin_audit_log`), newest first — kept for good. */
export default async function AdminActivityPage() {
  const user = await requireAdminPage();
  const rows = await admin.listActivity(user);
  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="Activity"
        description="Every change made in the admin console, by which admin — the last 100, kept for good."
      />
      <AdminActivity rows={rows} />
    </div>
  );
}
