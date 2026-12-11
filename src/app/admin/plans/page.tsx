import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireAdminPage } from "@/lib/admin";
import { adminSearchHref, isAddressSearch, type PurchaseFilter } from "@/lib/admin-monitor-rules";
import { adminViewParam } from "@/lib/admin-view";
import type { PaidPersonalPlan } from "@/lib/pricing";
import * as admin from "@/services/admin";
import {
  adminSearchView,
  getPurchaseSummary,
  listGivenPlans,
  listPurchases,
  resolveAdminSearch,
} from "@/services/admin-monitor";
import { AdminDetailPanel } from "@/components/admin/detail-panel";
import {
  AdminChipLinks,
  AdminEmpty,
  AdminPageHeader,
  AdminPagination,
  AdminTabLinks,
  StatTile,
  adminHref,
  formatCount,
  pageParam,
} from "@/components/admin/admin-ui";
import { AdminSearchForm } from "@/components/admin/admin-search-form";
import { GivenPlansTable, PurchasesTable } from "@/components/admin/purchases-table";
import { AdminAccounts } from "@/components/app/admin/admin-accounts";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Plans" };

const PATH = "/admin/plans";
/** What a search here carries, so it lands back on Give a plan — an empty one too. */
const GIVE = { tab: "give" };

type Tab = "purchased" | "given" | "give";

const TABS: { key: Tab; label: string }[] = [
  { key: "purchased", label: "Purchased" },
  { key: "given", label: "Given away" },
  { key: "give", label: "Give a plan" },
];

const STATUSES: { key: PurchaseFilter; label: string }[] = [
  { key: "paying", label: "Paying" },
  { key: "trialing", label: "On trial" },
  { key: "cancelling", label: "Cancelling" },
  { key: "failing", label: "Payment failing" },
  { key: "pending", label: "Pending / paused" },
  { key: "ended", label: "Ended or void" },
  { key: "all", label: "All" },
];

const PLANS: { key: PaidPersonalPlan | "all"; label: string }[] = [
  { key: "all", label: "Any plan" },
  { key: "plus", label: "Plus" },
  { key: "pro", label: "Pro" },
];

function one(raw: string | string[] | undefined): string {
  return typeof raw === "string" ? raw : "";
}

function pick<T extends string>(raw: string, options: { key: T }[], fallback: T): T {
  return options.some((o) => o.key === raw) ? (raw as T) : fallback;
}

/**
 * Plans, in three views:
 * - **Purchased** (the default): every plan bought through the payment
 *   provider — the buyer (email and name), the workspace (short id), plan,
 *   period, status and dates, how many charges went through and whether one
 *   was disputed. Never an amount (`listPurchases`). It opens on the paying
 *   ones — the overview's "Subscribed", the Plus + Pro tiles here; an unpaid
 *   checkout or a paused one is under "Pending / paused".
 * - **Given away**: the admin grants and promo-code plans running now.
 * - **Give a plan**: find a person by part of their email or name, their
 *   whole email, or an id, see their workspaces (short ids), and give or
 *   revoke from there. A workspace's side panel has the same controls.
 *
 * Anything with an "@" is resolved on the server before it reaches the URL
 * (`AdminSearchForm`); one that arrives in `?q=` anyway (an old link) is
 * resolved and redirected. A search — an empty one, or its no-match, too —
 * always opens "Give a plan": its redirect carries `tab=give`.
 */
export default async function AdminPlansPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireAdminPage();
  const sp = await searchParams;
  const q = one(sp.q).trim().slice(0, 200);
  if (isAddressSearch(q)) {
    const target = await resolveAdminSearch(user, q);
    redirect(adminSearchHref(PATH, target, GIVE, await adminSearchView(user, target)));
  }
  // An address (or too-short) search that matched no one lands here with no `q` at all.
  const nomatch = !q && one(sp.nomatch) === "1";
  const tab: Tab = q || nomatch ? "give" : pick(one(sp.tab), TABS, "purchased");
  const status = pick(one(sp.status), STATUSES, "paying");
  const plan = pick(one(sp.plan), PLANS, "all");
  const page = pageParam(sp.page);

  const [summary, purchases, given, accounts] = await Promise.all([
    getPurchaseSummary(user),
    tab === "purchased" ? listPurchases(user, { page, status, plan }) : null,
    tab === "given" ? listGivenPlans(user, { page, plan }) : null,
    tab === "give" && q ? admin.searchAccounts(user, q) : tab === "give" && nomatch ? [] : null,
  ]);

  // Every link here keeps the open side panel; defaults are left out of the URL.
  const keepView = { view: adminViewParam(sp.view) };
  const tabHref = (t: Tab) => adminHref(PATH, keepView, t === "purchased" ? {} : { tab: t });
  // What every link inside a view keeps.
  const purchasedParams = {
    status: status === "paying" ? undefined : status,
    plan: plan === "all" ? undefined : plan,
    ...keepView,
  };
  const givenParams = { tab: "given", plan: plan === "all" ? undefined : plan, ...keepView };
  const paying = summary.plus + summary.pro;

  return (
    <>
      <div className="space-y-5">
        <AdminPageHeader
          title="Plans"
          description="Who bought a plan, the plans given away, and giving one. Plans, periods, statuses, dates and counts — never an amount."
        />

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
          <StatTile
            label="Plus"
            value={formatCount(summary.plus)}
            hint="Paying subscriptions"
            href={adminHref(PATH, keepView, { plan: "plus" })}
          />
          <StatTile
            label="Pro"
            value={formatCount(summary.pro)}
            hint="Paying subscriptions"
            href={adminHref(PATH, keepView, { plan: "pro" })}
          />
          <StatTile
            label="On trial"
            value={formatCount(summary.trialing)}
            hint="Free trial still running"
            href={adminHref(PATH, keepView, { status: "trialing" })}
          />
          <StatTile
            label="Cancelling"
            value={formatCount(summary.cancelling)}
            hint="Won't renew"
            href={adminHref(PATH, keepView, { status: "cancelling" })}
          />
          <StatTile
            label="Payment failing"
            value={formatCount(summary.failing)}
            hint={`${formatCount(summary.onHold)} on hold`}
            href={adminHref(PATH, keepView, { status: "failing" })}
          />
          <StatTile
            label="Pending / paused"
            value={formatCount(summary.pending)}
            hint="Live, not paying"
            href={adminHref(PATH, keepView, { status: "pending" })}
          />
          <StatTile
            label="Given away"
            value={formatCount(summary.given)}
            hint="Admin or promo code, running now"
            href={tabHref("given")}
          />
        </div>

        <AdminTabLinks
          label="Plans views"
          items={TABS.map((t) => ({
            key: t.key,
            label:
              t.key === "give" ? (
                t.label
              ) : (
                <>
                  {t.label}
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {formatCount(t.key === "purchased" ? paying : summary.given)}
                  </span>
                </>
              ),
            href: tabHref(t.key),
            active: tab === t.key,
          }))}
        />

        {purchases ? (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              One row per subscription with the payment provider, newest first. A row opens the buyer — the person whose
              card pays. A workspace gets the higher of what it pays for and what it was given.
            </p>
            <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
              <AdminChipLinks
                label="Status"
                items={STATUSES.map((s) => ({
                  key: s.key,
                  label: s.label,
                  href: adminHref(PATH, purchasedParams, { status: s.key === "paying" ? undefined : s.key, page: undefined }),
                  active: status === s.key,
                }))}
              />
              <AdminChipLinks
                label="Plan"
                items={PLANS.map((p) => ({
                  key: p.key,
                  label: p.label,
                  href: adminHref(PATH, purchasedParams, { plan: p.key === "all" ? undefined : p.key, page: undefined }),
                  active: plan === p.key,
                }))}
              />
            </div>
            {purchases.rows.length === 0 ? (
              <AdminEmpty>
                {status === "paying" && plan === "all" ? "Nobody pays for a plan yet." : "No subscriptions in this view."}
              </AdminEmpty>
            ) : (
              <PurchasesTable rows={purchases.rows} />
            )}
            <AdminPagination
              path={PATH}
              params={purchasedParams}
              page={purchases.page}
              pageSize={purchases.pageSize}
              total={purchases.total}
            />
          </div>
        ) : null}

        {given ? (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Plans given with no card — by a site admin or a redeemed promo code — that count right now, newest first. End
              one from its workspace&apos;s panel (open the row), or find the person under Give a plan.
            </p>
            <AdminChipLinks
              label="Plan"
              items={PLANS.map((p) => ({
                key: p.key,
                label: p.label,
                href: adminHref(PATH, givenParams, { plan: p.key === "all" ? undefined : p.key, page: undefined }),
                active: plan === p.key,
              }))}
            />
            {given.rows.length === 0 ? (
              <AdminEmpty>No plan given away is running right now.</AdminEmpty>
            ) : (
              <GivenPlansTable rows={given.rows} />
            )}
            <AdminPagination path={PATH} params={givenParams} page={given.page} pageSize={given.pageSize} total={given.total} />
          </div>
        ) : null}

        {tab === "give" ? (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Give a workspace Plus or Pro with no card, or end a plan given earlier. The workspace gets whichever is higher
              — what it pays for or what it was given.
            </p>
            <AdminSearchForm
              path={PATH}
              q={q}
              keep={GIVE}
              placeholder="Email, name or id"
              label="Find accounts by part of an email or a name, a whole email address, an account id, or a workspace id"
              clearHref={q || nomatch ? tabHref("give") : null}
            />
            {accounts ? (
              <AdminAccounts accounts={accounts} />
            ) : (
              <p className="text-sm text-muted-foreground">
                Find someone by their email or name (part of either works), or an id, to see their workspaces. A plan is
                given to one workspace — usually the one they own.
              </p>
            )}
          </div>
        ) : null}
      </div>
      <AdminDetailPanel admin={user} view={sp.view} />
    </>
  );
}
