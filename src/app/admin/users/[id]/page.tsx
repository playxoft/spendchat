import { notFound, redirect } from "next/navigation";
import { requireAdminPage } from "@/lib/admin";
import { adminViewRedirect } from "@/lib/admin-view";

/**
 * An account used to have its own page here. It opens in the console's side
 * panel now — `/admin/users?view=user:<id>` — and this URL (in Telegram alerts
 * and bookmarks) redirects there. Still a 404 to anyone who isn't a site admin.
 */
export default async function AdminUserRedirect({ params }: { params: Promise<{ id: string }> }) {
  await requireAdminPage();
  const { id } = await params;
  redirect(adminViewRedirect("user", id) ?? notFound());
}
