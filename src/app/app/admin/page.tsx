import { redirect } from "next/navigation";
import { requireAdminPage } from "@/lib/admin";
import { adminSearchHref, isAddressSearch } from "@/lib/admin-monitor-rules";
import { resolveAdminSearch } from "@/services/admin-monitor";

export const dynamic = "force-dynamic";

/** Where the old Accounts tab's search and grant controls live now: Plans → Give a plan. */
const PLANS = "/admin/plans";
const GIVE = { tab: "give" };

/** The old one-page console's tabs → the `/admin` console's pages. */
const TAB_PATHS: Record<string, string> = {
  accounts: `${PLANS}?${new URLSearchParams(GIVE)}`,
  codes: "/admin/codes",
  discounts: "/admin/discounts",
  activity: "/admin/activity",
};

/**
 * `/app/admin` was the site admin's console before it moved to `/admin`. Old
 * links and bookmarks land on the matching page (`?tab=…`, and an Accounts
 * search keeps its `q` — anything with an "@" resolved on the server first, so
 * an address isn't carried into the new URL). Accounts, with a search or
 * without, opens Plans → Give a plan. Still a 404 to anyone who isn't a site
 * admin, so the redirect doesn't reveal where the console went.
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
  // Own keys only: `?tab=constructor` must not find `Object.prototype.constructor`.
  const tabPath = Object.hasOwn(TAB_PATHS, tab) ? TAB_PATHS[tab] : undefined;
  // The old page opened on Accounts, so a bare `?q=` was an Accounts search.
  const accountsSearch = q !== "" && (tab === "accounts" || tabPath === undefined);
  if (!accountsSearch) redirect(tabPath ?? "/admin");
  if (isAddressSearch(q)) redirect(adminSearchHref(PLANS, await resolveAdminSearch(user, q), GIVE));
  redirect(`${PLANS}?${new URLSearchParams({ q, ...GIVE })}`);
}
