import { redirect } from "next/navigation";
import { requireAdminPage } from "@/lib/admin";
import { adminSearchHref, isWholeEmail } from "@/lib/admin-monitor-rules";
import { resolveAdminSearch } from "@/services/admin-monitor";

export const dynamic = "force-dynamic";

/** The old one-page console's tabs → the `/admin` console's pages. */
const TAB_PATHS: Record<string, string> = {
  accounts: "/admin/plans",
  codes: "/admin/codes",
  discounts: "/admin/discounts",
  activity: "/admin/activity",
};

/**
 * `/app/admin` was the site admin's console before it moved to `/admin`. Old
 * links and bookmarks land on the matching page (`?tab=…`, and an Accounts
 * search keeps its `q` — a whole email resolved to the account's id first, so
 * the address isn't carried into the new URL). Still a 404 to anyone who isn't a
 * site admin, so the redirect doesn't reveal where the console went.
 */
export default async function LegacyAdminPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireAdminPage();
  const sp = await searchParams;
  const tab = typeof sp.tab === "string" ? sp.tab : "";
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 200) : "";
  // The old page opened on Accounts, so a bare `?q=` was an Accounts search.
  const target = TAB_PATHS[tab] ?? (q ? TAB_PATHS.accounts! : "/admin");
  if (!q || target !== TAB_PATHS.accounts) redirect(target);
  if (isWholeEmail(q)) redirect(adminSearchHref("/admin/plans", await resolveAdminSearch(user, q)));
  redirect(`${target}?${new URLSearchParams({ q })}`);
}
