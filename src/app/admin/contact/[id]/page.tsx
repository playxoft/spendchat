import { notFound, redirect } from "next/navigation";
import { requireAdminPage } from "@/lib/admin";
import { adminViewRedirect } from "@/lib/admin-view";

/**
 * A contact message used to have its own page here. It opens in the console's
 * side panel now — `/admin/contact?view=contact:<id>` — and this URL (in
 * Telegram alerts and bookmarks) redirects there. Still a 404 to anyone who
 * isn't a site admin.
 */
export default async function AdminContactMessageRedirect({ params }: { params: Promise<{ id: string }> }) {
  await requireAdminPage();
  const { id } = await params;
  redirect(adminViewRedirect("contact", id) ?? notFound());
}
