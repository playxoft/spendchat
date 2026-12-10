import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireAdminPage } from "@/lib/admin";
import { adminSearchHref, isAddressSearch } from "@/lib/admin-monitor-rules";
import * as admin from "@/services/admin";
import { resolveAdminSearch } from "@/services/admin-monitor";
import { AdminPageHeader } from "@/components/admin/admin-ui";
import { AdminSearchForm } from "@/components/admin/admin-search-form";
import { AdminAccounts } from "@/components/app/admin/admin-accounts";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Plans" };

const PATH = "/admin/plans";

/**
 * Give a workspace a plan for free (no card), or take one back: find a person
 * by part of their email or name, their whole email, or an id, see their
 * workspaces (short ids), and give or revoke from there. A workspace's own
 * page has the same controls. Anything with an "@" is resolved on the server
 * before it reaches the URL (`AdminSearchForm`); one that arrives in `?q=`
 * anyway (an old link) is resolved and redirected.
 */
export default async function AdminPlansPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireAdminPage();
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 200) : "";
  if (isAddressSearch(q)) redirect(adminSearchHref(PATH, await resolveAdminSearch(user, q)));
  // An address (or too-short) search that matched no one lands here with no `q` at all.
  const nomatch = !q && sp.nomatch === "1";
  const accounts = q ? await admin.searchAccounts(user, q) : nomatch ? [] : null;

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="Plans"
        description="Give a workspace Plus or Pro with no card, or end a plan given earlier. The workspace gets whichever is higher — what it pays for or what it was given."
      />

      <AdminSearchForm
        path={PATH}
        q={q}
        placeholder="Email, name or id"
        label="Find accounts by part of an email or a name, a whole email address, an account id, or a workspace id"
        clearHref={q || nomatch ? PATH : null}
      />

      {accounts ? (
        <AdminAccounts accounts={accounts} />
      ) : (
        <p className="text-sm text-muted-foreground">
          Find someone by their email or name (part of either works), or an id, to see their workspaces. A plan is given
          to one workspace — usually the one they own.
        </p>
      )}
    </div>
  );
}
