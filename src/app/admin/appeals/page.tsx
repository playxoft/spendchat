import type { Metadata } from "next";
import { APPEAL_STATUS_LABELS, type AppealStatus } from "@/lib/account-notices";
import { requireAdminPage } from "@/lib/admin";
import { adminViewParam } from "@/lib/admin-view";
import { listAppeals, type AppealFilter } from "@/services/appeals";
import { AdminDetailPanel } from "@/components/admin/detail-panel";
import {
  AdminChipLinks,
  AdminEmpty,
  AdminPageHeader,
  AdminPagination,
  adminHref,
  formatCount,
  pageParam,
} from "@/components/admin/admin-ui";
import { AppealList } from "@/components/admin/appeal-list";

export const metadata: Metadata = { title: "Appeals" };

const PATH = "/admin/appeals";
const FILTERS: AppealFilter[] = ["open", "answered", "closed", "all"];

function one(raw: string | string[] | undefined): string {
  return typeof raw === "string" ? raw : "";
}

/**
 * Appeals against suspensions, newest first. Opens on **Open** — the ones
 * waiting for a reply; answering one moves it to Answered, and an appeal
 * made moot by an unban from the account's panel is Closed. Accounts are shown
 * by email and name; the appeal text is plain text.
 */
export default async function AdminAppealsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const admin = await requireAdminPage();
  const sp = await searchParams;
  const raw = one(sp.status);
  const status: AppealFilter = (FILTERS as string[]).includes(raw) ? (raw as AppealFilter) : "open";
  const page = pageParam(sp.page);
  // What every link on the page keeps — the open side panel too; defaults are left out of the URL.
  const params = { status: status === "open" ? undefined : status, view: adminViewParam(sp.view) };

  const result = await listAppeals(admin, { status, page });
  const everything = Object.values(result.counts).reduce((a, b) => a + b, 0);

  return (
    <>
      <div className="space-y-5">
        <AdminPageHeader
          title="Appeals"
          description={
            <>
              {formatCount(result.total)} {result.total === 1 ? "appeal" : "appeals"}
              {status === "all" ? "" : " in this view"}. Each one is a person asking us to look again at a
              suspension — reply within 3 business days.
            </>
          }
        />

        <AdminChipLinks
          label="Status"
          items={FILTERS.map((s) => ({
            key: s,
            label: `${s === "all" ? "All" : APPEAL_STATUS_LABELS[s as AppealStatus]} · ${formatCount(s === "all" ? everything : result.counts[s as AppealStatus])}`,
            href: adminHref(PATH, params, { status: s === "open" ? undefined : s, page: undefined }),
            active: status === s,
          }))}
        />

        {result.rows.length === 0 ? (
          <AdminEmpty>{status === "open" ? "No open appeals — you're all caught up." : "Nothing here."}</AdminEmpty>
        ) : (
          <>
            <AppealList rows={result.rows} />
            <AdminPagination
              path={PATH}
              params={params}
              page={result.page}
              pageSize={result.pageSize}
              total={result.total}
            />
          </>
        )}
      </div>
      <AdminDetailPanel admin={admin} view={sp.view} />
    </>
  );
}
