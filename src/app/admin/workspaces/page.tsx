import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireAdminPage } from "@/lib/admin";
import { adminSearchHref, isAddressSearch } from "@/lib/admin-monitor-rules";
import { adminViewParam } from "@/lib/admin-view";
import type { PersonalPlan } from "@/lib/plans";
import {
  ADMIN_PAGE_SIZE,
  adminSearchView,
  listWorkspaces,
  resolveAdminSearch,
  type AdminWorkspaceSort,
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
import { WorkspacesTable } from "@/components/admin/workspaces-table";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Workspaces" };

const PATH = "/admin/workspaces";

const PLANS: { key: PersonalPlan | "all"; label: string }[] = [
  { key: "all", label: "All" },
  { key: "free", label: "Free" },
  { key: "plus", label: "Plus" },
  { key: "pro", label: "Pro" },
];

const SORTS: { key: AdminWorkspaceSort; label: string }[] = [
  { key: "created", label: "Created" },
  { key: "transactions", label: "Transactions" },
  { key: "ai", label: "AI" },
  { key: "storage", label: "Storage" },
];

function one(raw: string | string[] | undefined): string {
  return typeof raw === "string" ? raw : "";
}

function pick<T extends string>(raw: string, options: { key: T }[], fallback: T): T {
  return options.some((o) => o.key === raw) ? (raw as T) : fallback;
}

/**
 * Every workspace, newest first by default — by short id (never its name),
 * with its owner's email and name, its plan and how much it's used (counts,
 * sizes, dates — never an amount). Search takes a workspace id, an owner's
 * user id or whole email, or part of the owner's email or name. Anything with
 * an "@" is resolved on the server before it reaches the URL (`AdminSearchForm`);
 * one that arrives in `?q=` anyway (an old link) is resolved and redirected.
 */
export default async function AdminWorkspacesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireAdminPage();
  const sp = await searchParams;
  const q = one(sp.q).trim().slice(0, 200);
  const plan = pick(one(sp.plan), PLANS, "all");
  const sort = pick(one(sp.sort), SORTS, "created");
  const page = pageParam(sp.page);
  const keep = {
    plan: plan === "all" ? undefined : plan,
    sort: sort === "created" ? undefined : sort,
  };
  if (isAddressSearch(q)) {
    const target = await resolveAdminSearch(user, q);
    redirect(adminSearchHref(PATH, target, keep, await adminSearchView(user, target)));
  }
  // An address (or too-short) search that matched no one lands here with no `q` at all.
  const nomatch = !q && one(sp.nomatch) === "1";

  const result = nomatch
    ? { rows: [], total: 0, page: 1, pageSize: ADMIN_PAGE_SIZE }
    : await listWorkspaces(user, { q: q || undefined, page, plan, sort });

  // What every link on the page keeps — the open side panel too; defaults are left out of the URL.
  const params = { q: q || undefined, ...keep, view: adminViewParam(sp.view) };
  const searched = Boolean(q) || nomatch;

  return (
    <>
      <div className="space-y-5">
        <AdminPageHeader
          title="Workspaces"
          description={
            <>
              {formatCount(result.total)} {result.total === 1 ? "workspace" : "workspaces"}
              {searched ? " match" : plan === "all" ? "" : " on this plan"}. Shown by id with the owner&apos;s email and
              name — a workspace&apos;s own name and its amounts stay out of here.
            </>
          }
        />

        <AdminSearchForm
          path={PATH}
          q={q}
          keep={keep}
          placeholder="Owner's email or name, or an id"
          label="Find workspaces by part of the owner's email or name, the owner's whole email address, a workspace id or an owner's user id"
          clearHref={searched ? adminHref(PATH, params, { q: undefined }) : null}
        />

        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <AdminChipLinks
            label="Plan"
            items={PLANS.map((p) => ({
              key: p.key,
              label: p.label,
              href: adminHref(PATH, params, { plan: p.key === "all" ? undefined : p.key, page: undefined }),
              active: plan === p.key,
            }))}
          />
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">Sort by</span>
            <AdminChipLinks
              label="Sort by"
              items={SORTS.map((s) => ({
                key: s.key,
                label: s.label,
                href: adminHref(PATH, params, { sort: s.key === "created" ? undefined : s.key, page: undefined }),
                active: sort === s.key,
              }))}
            />
          </div>
        </div>

        {result.rows.length === 0 ? (
          <AdminEmpty>
            {searched
              ? "No workspace matches. Search takes part of the owner's email or name (at least 2 characters), their whole email address, or a full workspace or user id."
              : "No workspaces in this view."}
          </AdminEmpty>
        ) : (
          <WorkspacesTable rows={result.rows} />
        )}

        <AdminPagination path={PATH} params={params} page={result.page} pageSize={result.pageSize} total={result.total} />
      </div>
      <AdminDetailPanel admin={user} view={sp.view} />
    </>
  );
}
