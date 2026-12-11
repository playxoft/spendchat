import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireAdminPage } from "@/lib/admin";
import { adminSearchHref, isAddressSearch } from "@/lib/admin-monitor-rules";
import { adminViewParam } from "@/lib/admin-view";
import {
  ADMIN_PAGE_SIZE,
  adminSearchView,
  listUsers,
  resolveAdminSearch,
  type AdminUserFilter,
  type AdminUserSort,
} from "@/services/admin-monitor";
import { AdminDetailPanel } from "@/components/admin/detail-panel";
import { AdminSearchForm } from "@/components/admin/admin-search-form";
import {
  AdminChipLinks,
  AdminEmpty,
  AdminPageHeader,
  AdminPagination,
  adminHref,
  formatCount,
  pageParam,
} from "@/components/admin/admin-ui";
import { UsersTable } from "@/components/admin/users-table";

export const metadata: Metadata = { title: "Users" };

const PATH = "/admin/users";

const FILTERS: { key: AdminUserFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "active", label: "Active, 30 days" },
  { key: "new", label: "New, 7 days" },
  { key: "banned", label: "Banned" },
  { key: "duplicates", label: "Possible duplicates" },
  { key: "disposable", label: "Disposable" },
];

const SORTS: { key: AdminUserSort; label: string }[] = [
  { key: "joined", label: "Joined" },
  { key: "lastSeen", label: "Last seen" },
  { key: "transactions", label: "Transactions" },
];

function one(raw: string | string[] | undefined): string {
  return typeof raw === "string" ? raw : "";
}

function pick<T extends string>(raw: string, options: { key: T }[], fallback: T): T {
  return options.some((o) => o.key === raw) ? (raw as T) : fallback;
}

/**
 * Everyone with an account, newest first by default — by email, name and id,
 * with the abuse signals (a shared inbox, a throwaway domain) as badges and
 * filters. Search takes part of an email or a name, a whole email, or an id.
 * Anything with an "@" is resolved on the server before it reaches the URL
 * (`AdminSearchForm`); one that arrives in `?q=` anyway (an old link) is
 * resolved and redirected. A part with no "@" stays in `?q=` as typed.
 */
export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireAdminPage();
  const sp = await searchParams;
  const q = one(sp.q).trim().slice(0, 200);
  const filter = pick(one(sp.filter), FILTERS, "all");
  const sort = pick(one(sp.sort), SORTS, "joined");
  const page = pageParam(sp.page);
  const keep = {
    filter: filter === "all" ? undefined : filter,
    sort: sort === "joined" ? undefined : sort,
  };
  if (isAddressSearch(q)) {
    const target = await resolveAdminSearch(user, q);
    redirect(adminSearchHref(PATH, target, keep, await adminSearchView(user, target)));
  }
  // An address (or too-short) search that matched no one lands here with no `q` at all.
  const nomatch = !q && one(sp.nomatch) === "1";

  const result = nomatch
    ? { rows: [], total: 0, page: 1, pageSize: ADMIN_PAGE_SIZE }
    : await listUsers(user, { q: q || undefined, page, sort, filter });

  // What every link on the page keeps — the open side panel too; defaults are left out of the URL.
  const params = { q: q || undefined, ...keep, view: adminViewParam(sp.view) };
  const searched = Boolean(q) || nomatch;

  return (
    <>
      <div className="space-y-5">
        <AdminPageHeader
          title="Users"
          description={
            <>
              {formatCount(result.total)} {result.total === 1 ? "account" : "accounts"}
              {searched ? " match" : filter === "all" ? "" : " in this view"}. Accounts with their email and name — amounts
              and anything people record stay out of here.
            </>
          }
        />

        <AdminSearchForm
          path={PATH}
          q={q}
          keep={keep}
          placeholder="Email, name or id"
          label="Find accounts by part of an email or a name, a whole email address, or a user id"
          clearHref={searched ? adminHref(PATH, params, { q: undefined }) : null}
        />

        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <AdminChipLinks
            label="Filter"
            items={FILTERS.map((f) => ({
              key: f.key,
              label: f.label,
              href: adminHref(PATH, params, { filter: f.key === "all" ? undefined : f.key, page: undefined }),
              active: filter === f.key,
            }))}
          />
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">Sort by</span>
            <AdminChipLinks
              label="Sort by"
              items={SORTS.map((s) => ({
                key: s.key,
                label: s.label,
                href: adminHref(PATH, params, { sort: s.key === "joined" ? undefined : s.key, page: undefined }),
                active: sort === s.key,
              }))}
            />
          </div>
        </div>

        {result.rows.length === 0 ? (
          <AdminEmpty>
            {searched
              ? "No account matches. Search takes part of an email or a name (at least 2 characters), a whole email address, or a full id."
              : "No accounts in this view."}
          </AdminEmpty>
        ) : (
          <UsersTable rows={result.rows} />
        )}

        <AdminPagination path={PATH} params={params} page={result.page} pageSize={result.pageSize} total={result.total} />
      </div>
      <AdminDetailPanel admin={user} view={sp.view} />
    </>
  );
}
