import { PLAN_NAMES } from "@/lib/plans";
import { PERIOD_LABEL, type Period } from "@/lib/pricing";
import { shortId } from "@/lib/privacy-mask";
import { getWorkspaceDetail, type AdminWorkspaceDetail } from "@/services/admin-monitor";
import * as admin from "@/services/admin";
import {
  AdminEmpty,
  AdminSection,
  StatTile,
  formatBytes,
  formatCount,
  formatDate,
  formatRelative,
  personEmail,
  personName,
} from "../admin-ui";
import { AdminAuditList } from "../audit-list";
import { CopyId } from "../copy-id";
import { GrantList, GrantPlanButton } from "../grant-controls";
import { AdminViewLink } from "../view-link";
import { WorkspacePlanBadges } from "../workspace-badges";
import { WorkspaceMemberList } from "../workspaces-table";
import { DetailNotFound, DetailTiles, type PanelAdmin } from "./parts";

const link = "underline-offset-4 outline-none hover:underline focus-visible:underline";

/**
 * One workspace in the side panel: how much it's used, who's in it (email and
 * name), what it pays for (status and dates — no amounts), the plans given to
 * it — with "Give a plan" and "Revoke" — and what admins did to it. Named by
 * its short id, never its name; no transaction, file or anything else a member
 * typed is read.
 */
export async function WorkspaceDetail({ admin: user, id }: { admin: PanelAdmin; id: string }) {
  const ws = await getWorkspaceDetail(user, id);
  if (!ws) return <DetailNotFound what="workspace" />;
  // Only for a workspace that exists — by the id the database returned — so an id
  // one accepts is never an error in the other.
  const grants = await admin.listWorkspaceGrants(user, ws.id);

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-lg font-semibold tracking-tight">Workspace {shortId(ws.id)}</h2>
          <WorkspacePlanBadges plan={ws.plan} planSource={ws.planSource} billingHold={ws.billingHold} />
        </div>
        <p className="text-sm text-muted-foreground">
          Created {formatDate(ws.createdAt)} · owned by{" "}
          <AdminViewLink kind="user" id={ws.ownerId} className={`break-all text-foreground ${link}`}>
            {personEmail(ws.ownerEmail)}
          </AdminViewLink>
          {ws.ownerName ? ` (${personName(ws.ownerName)})` : ""} · currency{" "}
          <span className="font-mono text-xs">{ws.currency}</span>
        </p>
        <CopyId id={ws.id} label="Copy workspace id" />
      </div>

      <DetailTiles>
        <StatTile size="sm" label="Members" value={formatCount(ws.members)} hint={`${formatCount(ws.pendingInvites)} invites pending`} />
        <StatTile size="sm" label="Spaces" value={formatCount(ws.spaces)} hint={`${formatCount(ws.profiles)} live profiles`} />
        <StatTile
          size="sm"
          label="Transactions"
          value={formatCount(ws.transactions)}
          hint={ws.lastTransactionAt ? `last ${formatRelative(ws.lastTransactionAt)}` : "none yet"}
        />
        <StatTile
          size="sm"
          label="AI actions this month"
          value={formatCount(ws.aiActionsThisMonth)}
          hint={`of ${formatCount(ws.aiAllowance)} allowed`}
        />
        <StatTile size="sm" label="Storage" value={formatBytes(ws.storageBytes)} hint={`of ${formatBytes(ws.storageQuota)}`} />
        <StatTile size="sm" label="Files" value={formatCount(ws.files)} />
        <StatTile size="sm" label="Budgets" value={formatCount(ws.budgets)} />
        <StatTile size="sm" label="Invoices & quotes" value={formatCount(ws.invoices)} />
        <StatTile size="sm" label="Categories" value={formatCount(ws.categories)} />
        <StatTile size="sm" label="Tags" value={formatCount(ws.tags)} />
      </DetailTiles>

      <AdminSection heading="h3" title="Subscription">
        <SubscriptionCard subscription={ws.subscription} />
      </AdminSection>

      <AdminSection
        heading="h3"
        title="Plans given"
        actions={<GrantPlanButton workspace={{ id: ws.id, grants, subscriptionPlan: ws.subscription?.plan ?? null }} />}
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

      <AdminSection heading="h3" title={`Members (${formatCount(ws.memberList.length)})`}>
        {ws.memberList.length === 0 ? <AdminEmpty>No members.</AdminEmpty> : <WorkspaceMemberList members={ws.memberList} />}
      </AdminSection>

      <AdminSection heading="h3" title="Admin activity">
        <AdminAuditList entries={ws.audit} showWorkspace={false} empty="No admin has acted on this workspace." />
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
        <AdminViewLink kind="user" id={sub.buyerUserId} title={sub.buyerUserId} className={`font-mono text-xs ${link}`}>
          {shortId(sub.buyerUserId)}
        </AdminViewLink>
      ) : (
        <span className="text-muted-foreground">gone (account deleted)</span>
      ),
    },
  ];
  return (
    <dl className="divide-y rounded-xl border text-sm">
      {rows.map((r) => (
        <div key={r.label} className="flex items-center justify-between gap-3 px-3 py-1.5">
          <dt className="text-muted-foreground">{r.label}</dt>
          <dd className="text-right">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}
