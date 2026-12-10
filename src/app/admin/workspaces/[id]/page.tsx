import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { requireAdminPage } from "@/lib/admin";
import { isUuid } from "@/lib/admin-monitor-rules";
import { PLAN_NAMES } from "@/lib/plans";
import { PERIOD_LABEL, type Period } from "@/lib/pricing";
import { shortId } from "@/lib/privacy-mask";
import { getWorkspaceDetail, type AdminWorkspaceDetail } from "@/services/admin-monitor";
import * as admin from "@/services/admin";
import {
  AdminEmpty,
  AdminPageHeader,
  AdminSection,
  StatTile,
  formatBytes,
  formatCount,
  formatDate,
  formatRelative,
  personEmail,
  personName,
} from "@/components/admin/admin-ui";
import { CopyId } from "@/components/admin/copy-id";
import { GrantList, GrantPlanButton } from "@/components/admin/grant-controls";
import { WorkspacePlanBadges } from "@/components/admin/workspace-badges";
import { WorkspaceMembersTable } from "@/components/admin/workspaces-table";
import { AuditTable } from "@/components/app/admin/admin-activity";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Workspace" };

const link = "underline-offset-4 hover:underline";

/**
 * One workspace: how much it's used, who's in it (email and name), what it pays for
 * (status and dates — no amounts), the plans given to it — with "Give a plan"
 * and "Revoke" — and what admins did to it. Named by its short id, never its
 * name; no transaction, file or anything else a member typed is read.
 */
export default async function AdminWorkspacePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireAdminPage();
  const { id } = await params;
  // The same id check `getWorkspaceDetail` and `listWorkspaceGrants` make, so an id
  // one accepts is never an error in the other — anything else is a clean 404.
  if (!isUuid(id)) notFound();
  const ws = await getWorkspaceDetail(user, id);
  if (!ws) notFound();
  // Only for a workspace that exists — by the id the database returned.
  const grants = await admin.listWorkspaceGrants(user, ws.id);

  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <Link
          href="/admin/workspaces"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          <ChevronLeft aria-hidden className="size-4" /> Workspaces
        </Link>
        <AdminPageHeader
          title={`Workspace ${shortId(ws.id)}`}
          description={
            <>
              Created {formatDate(ws.createdAt)} · owned by{" "}
              <Link href={`/admin/users/${ws.ownerId}`} className={`break-all ${link}`}>
                {personEmail(ws.ownerEmail)}
              </Link>
              {ws.ownerName ? ` (${personName(ws.ownerName)})` : ""}{" "}
              · currency <span className="font-mono text-xs">{ws.currency}</span>
            </>
          }
          actions={<WorkspacePlanBadges plan={ws.plan} planSource={ws.planSource} billingHold={ws.billingHold} />}
        />
        <CopyId id={ws.id} label="Copy workspace id" />
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        <StatTile label="Members" value={formatCount(ws.members)} hint={`${formatCount(ws.pendingInvites)} invites pending`} />
        <StatTile label="Spaces" value={formatCount(ws.spaces)} hint={`${formatCount(ws.profiles)} live profiles`} />
        <StatTile
          label="Transactions"
          value={formatCount(ws.transactions)}
          hint={ws.lastTransactionAt ? `last ${formatRelative(ws.lastTransactionAt)}` : "none yet"}
        />
        <StatTile
          label="AI actions this month"
          value={formatCount(ws.aiActionsThisMonth)}
          hint={`of ${formatCount(ws.aiAllowance)} allowed`}
        />
        <StatTile label="Storage" value={formatBytes(ws.storageBytes)} hint={`of ${formatBytes(ws.storageQuota)}`} />
        <StatTile label="Files" value={formatCount(ws.files)} />
        <StatTile label="Budgets" value={formatCount(ws.budgets)} />
        <StatTile label="Invoices & quotes" value={formatCount(ws.invoices)} />
        <StatTile label="Categories" value={formatCount(ws.categories)} />
        <StatTile label="Tags" value={formatCount(ws.tags)} />
      </div>

      <div className="grid gap-8 lg:grid-cols-2">
        <AdminSection title="Subscription">
          <SubscriptionCard subscription={ws.subscription} />
        </AdminSection>

        <AdminSection
          title="Plans given"
          actions={
            <GrantPlanButton
              workspace={{ id: ws.id, grants, subscriptionPlan: ws.subscription?.plan ?? null }}
            />
          }
        >
          {grants.length === 0 ? (
            <AdminEmpty>No plan has been given to this workspace — by an admin or a promo code.</AdminEmpty>
          ) : (
            <div className="rounded-xl border px-3 py-3">
              {grants.some((g) => g.active) ? null : (
                <p className="mb-2 text-sm text-muted-foreground">Nothing given is running now.</p>
              )}
              <GrantList workspaceId={ws.id} grants={grants} />
            </div>
          )}
        </AdminSection>
      </div>

      <AdminSection title={`Members (${formatCount(ws.memberList.length)})`}>
        {ws.memberList.length === 0 ? (
          <AdminEmpty>No members.</AdminEmpty>
        ) : (
          <WorkspaceMembersTable members={ws.memberList} />
        )}
      </AdminSection>

      <AdminSection title="Admin activity">
        <AuditTable rows={ws.audit} showWorkspace={false} />
      </AdminSection>
    </div>
  );
}

function SubscriptionCard({ subscription: sub }: { subscription: AdminWorkspaceDetail["subscription"] }) {
  if (!sub) {
    return <AdminEmpty>No live subscription — it pays for nothing.</AdminEmpty>;
  }
  const period = PERIOD_LABEL[sub.period as Period]?.toggle ?? sub.period;
  const rows: { label: string; value: React.ReactNode }[] = [
    { label: "Status", value: <span className="font-mono text-xs">{sub.status}</span> },
    { label: "Plan", value: PLAN_NAMES[sub.plan] },
    { label: "Billing period", value: period },
    { label: "Cancels at period end", value: sub.cancelAtPeriodEnd ? "Yes" : "No" },
    {
      label: sub.cancelAtPeriodEnd ? "Ends" : "Renews",
      value: sub.currentPeriodEnd ? formatDate(sub.currentPeriodEnd) : "—",
    },
    {
      label: "Buyer",
      value: sub.buyerUserId ? (
        <Link href={`/admin/users/${sub.buyerUserId}`} className={`font-mono text-xs ${link}`} title={sub.buyerUserId}>
          {shortId(sub.buyerUserId)}
        </Link>
      ) : (
        <span className="text-muted-foreground">gone (account deleted)</span>
      ),
    },
  ];
  return (
    <dl className="divide-y rounded-xl border text-sm">
      {rows.map((r) => (
        <div key={r.label} className="flex items-center justify-between gap-3 px-3 py-2">
          <dt className="text-muted-foreground">{r.label}</dt>
          <dd className="text-right">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}
