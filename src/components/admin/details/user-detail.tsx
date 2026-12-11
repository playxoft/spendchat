import { Check } from "lucide-react";
import { adminViewHref } from "@/lib/admin-view";
import { PLAN_NAMES } from "@/lib/plans";
import { shortId } from "@/lib/privacy-mask";
import { AI_HISTORY_DAYS, getUserDetail } from "@/services/admin-monitor";
import { getBanGround, listNotices } from "@/services/account-notices";
import { getFirebaseBanState } from "@/services/admin-bans";
import { Badge } from "@/components/ui/badge";
import { PlanBadge } from "@/components/app/plan-badge";
import {
  AdminEmpty,
  AdminSection,
  StatTile,
  formatBytes,
  formatCount,
  formatDate,
  formatDateTime,
  formatRelative,
  personEmail,
  personName,
} from "../admin-ui";
import { AdminAuditList } from "../audit-list";
import { BanControls, type FirebaseView } from "../ban-controls";
import { ClickableRow } from "../clickable-row";
import { CopyId } from "../copy-id";
import { NoticeHistory } from "../notice-composer";
import { AbuseBadges, SiteAdminTag, UserStatusBadges } from "../users-table";
import { AdminViewLink } from "../view-link";
import { DetailNotFound, DetailTiles, type PanelAdmin } from "./parts";

const ROLE_LABEL = { viewer: "Viewer", editor: "Editor", admin: "Admin" } as const;

const tag = "h-4.5 px-1.5 text-[11px] leading-none";
const link = "underline-offset-4 outline-none hover:underline focus-visible:underline";
const sub = "text-[11px] text-muted-foreground";

/**
 * One person in the side panel: their email, name and id, the abuse signals
 * (other accounts on the same inbox, a throwaway domain, free trials the inbox
 * has started), when they joined and were last seen, how much they use
 * SpendChat (counts only), the workspaces they're in, the ban and warning
 * controls, and the notices we've sent them (as written, before the server
 * filled in their name). Nothing they recorded and nothing about their money.
 */
export async function UserDetail({ admin, id }: { admin: PanelAdmin; id: string }) {
  const [u, firebase, banGround, notices] = await Promise.all([
    getUserDetail(admin, id),
    // A Firebase lookup that throws (or an account that isn't there) shouldn't take the panel down.
    getFirebaseBanState(admin, id).catch((): FirebaseView => "unknown"),
    getBanGround(admin, id),
    listNotices(admin, id),
  ]);
  if (!u) return <DetailNotFound what="account" />;

  // The newest suspension notice of the current ban (the list is newest first) — what "Resend notice" copies.
  const banStart = u.bannedAt ? Date.parse(u.bannedAt) : null;
  const suspensionNotice =
    banStart === null
      ? null
      : (notices.find((n) => n.kind === "suspension" && Date.parse(n.createdAt) >= banStart) ?? null);

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <h2 className="break-all text-lg font-semibold tracking-tight">{personEmail(u.email)}</h2>
        <div className="flex flex-wrap items-center gap-1.5">
          <UserStatusBadges bannedAt={u.bannedAt} purchasesBlocked={u.purchasesBlocked} />
          {u.isSiteAdmin ? <SiteAdminTag /> : null}
          <AbuseBadges disposable={u.disposable} sameInboxCount={u.sameInboxCount} />
        </div>
        <CopyId id={u.id} label="Copy user id" />
      </div>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
        <Fact label="Name" title={u.name ?? undefined}>
          {personName(u.name)}
        </Fact>
        <Fact label="Joined" title={formatDateTime(u.joinedAt)}>
          {formatDate(u.joinedAt)}
        </Fact>
        <Fact label="Last seen" title={u.lastSeenAt ? formatDateTime(u.lastSeenAt) : undefined}>
          {formatRelative(u.lastSeenAt)}
        </Fact>
        <Fact label="Channel">{u.channel ?? "—"}</Fact>
        <Fact label="Onboarded">
          {u.onboarded ? (
            <span className="inline-flex items-center gap-1">
              <Check aria-hidden className="size-3.5" /> Yes
            </span>
          ) : (
            "Not yet"
          )}
        </Fact>
        <Fact label="Terms version">{u.termsVersion ?? "Not accepted"}</Fact>
        <Fact label="Product news">{u.newsEmails ? "Opted in" : "No"}</Fact>
        <Fact
          label="Trials used"
          title="Free trials this inbox started in the last 365 days, across workspaces and accounts (deleted ones included)"
        >
          {formatCount(u.trials.used)} of {formatCount(u.trials.allowed)} this year
        </Fact>
      </dl>

      <AdminSection heading="h3" title="Usage">
        <DetailTiles>
          <StatTile
            size="sm"
            label="Workspaces"
            value={formatCount(u.workspaces)}
            hint={`${formatCount(u.workspacesOwned)} owned · best ${PLAN_NAMES[u.bestPlan]}`}
          />
          <StatTile
            size="sm"
            label="Transactions"
            value={formatCount(u.transactions)}
            hint={u.lastTransactionAt ? `Last ${formatRelative(u.lastTransactionAt)}` : "None yet"}
          />
          <StatTile
            size="sm"
            label="AI actions this month"
            value={formatCount(u.aiActionsThisMonth)}
            hint={`${formatCount(u.aiActionsTotal)} in the last ${AI_HISTORY_DAYS} days`}
          />
          <StatTile size="sm" label="Files" value={formatCount(u.files)} hint={formatBytes(u.storageBytes)} />
          <StatTile size="sm" label="Split groups" value={formatCount(u.splitGroups)} />
          <StatTile size="sm" label="Invoices" value={formatCount(u.invoices)} />
          <StatTile
            size="sm"
            label="Feedback"
            value={formatCount(u.feedback)}
            hint="Open what they sent"
            // Their feedback, listed — with this panel still open beside it.
            href={adminViewHref("/admin/feedback", { user: u.id }, { kind: "user", id: u.id })}
          />
        </DetailTiles>
      </AdminSection>

      <AdminSection heading="h3" title={`Same inbox (${formatCount(u.sameInbox.length)})`}>
        {u.sameInbox.length === 0 ? (
          <AdminEmpty>No other account uses this inbox (case, +tags and Gmail dots ignored).</AdminEmpty>
        ) : (
          <ul className="divide-y overflow-hidden rounded-xl border">
            {u.sameInbox.map((o) => (
              <ClickableRow key={o.id} as="li" view={{ kind: "user", id: o.id }} className="px-3 py-2 text-sm">
                <div className="flex items-start gap-2">
                  <AdminViewLink kind="user" id={o.id} className={`min-w-0 break-all font-medium ${link}`}>
                    {personEmail(o.email)}
                  </AdminViewLink>
                  <span className="ml-auto shrink-0">
                    <UserStatusBadges bannedAt={o.bannedAt} purchasesBlocked={false} />
                  </span>
                </div>
                <div className={sub}>
                  <span>{personName(o.name)}</span>
                  <span aria-hidden> · </span>
                  <span className="font-mono" title={o.id}>
                    {shortId(o.id)}
                  </span>
                  <span aria-hidden> · </span>
                  <span className="tabular-nums">joined {formatDate(o.joinedAt)}</span>
                </div>
              </ClickableRow>
            ))}
          </ul>
        )}
      </AdminSection>

      <AdminSection heading="h3" title={`Workspaces (${formatCount(u.workspaceList.length)})`}>
        {u.workspaceList.length === 0 ? (
          <AdminEmpty>Not in any workspace.</AdminEmpty>
        ) : (
          <ul className="divide-y overflow-hidden rounded-xl border">
            {u.workspaceList.map((w) => (
              <ClickableRow key={w.id} as="li" view={{ kind: "workspace", id: w.id }} className="px-3 py-2 text-sm">
                <div className="flex flex-wrap items-center gap-1.5">
                  <AdminViewLink kind="workspace" id={w.id} title={w.id} className={`font-mono text-xs font-medium ${link}`}>
                    {shortId(w.id)}
                  </AdminViewLink>
                  <Badge variant="outline" className={tag}>
                    {ROLE_LABEL[w.role]}
                  </Badge>
                  {w.isOwner ? (
                    <Badge variant="secondary" className={tag}>
                      owner
                    </Badge>
                  ) : null}
                  <PlanBadge plan={w.plan} />
                  <span className={`ml-auto tabular-nums ${sub}`}>Created {formatDate(w.createdAt)}</span>
                </div>
                <div className={`${sub} tabular-nums`}>
                  {formatCount(w.members)} {w.members === 1 ? "member" : "members"} · {formatCount(w.transactions)}{" "}
                  {w.transactions === 1 ? "transaction" : "transactions"}
                </div>
              </ClickableRow>
            ))}
          </ul>
        )}
      </AdminSection>

      <AdminSection heading="h3" title="Access">
        <BanControls
          userId={u.id}
          bannedAt={u.bannedAt}
          banReason={u.banReason}
          banGround={banGround}
          isSiteAdmin={u.isSiteAdmin}
          isSelf={u.id === admin.id}
          hasEmail={Boolean(u.email)}
          suspensionNotice={
            suspensionNotice
              ? { emailStatus: suspensionNotice.emailStatus, createdAt: suspensionNotice.createdAt }
              : null
          }
          firebase={firebase}
        />
      </AdminSection>

      <AdminSection heading="h3" title="Notices sent">
        <NoticeHistory notices={notices} />
      </AdminSection>

      <AdminSection heading="h3" title="Admin activity">
        <AdminAuditList entries={u.audit} showTarget={false} empty="No admin has acted on this account." />
      </AdminSection>
    </div>
  );
}

function Fact({ label, title, children }: { label: string; title?: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="truncate" title={title}>
        {children}
      </dd>
    </div>
  );
}
