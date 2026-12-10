import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Check } from "lucide-react";
import { requireAdminPage } from "@/lib/admin";
import { PLAN_NAMES } from "@/lib/plans";
import { shortId } from "@/lib/privacy-mask";
import { AI_HISTORY_DAYS, getUserDetail } from "@/services/admin-monitor";
import { getBanGround, listNotices } from "@/services/account-notices";
import { getFirebaseBanState } from "@/services/admin-bans";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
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
} from "@/components/admin/admin-ui";
import { AdminAuditList } from "@/components/admin/audit-list";
import { BanControls, type FirebaseView } from "@/components/admin/ban-controls";
import { ClickableRow } from "@/components/admin/clickable-row";
import { CopyId } from "@/components/admin/copy-id";
import { NoticeHistory } from "@/components/admin/notice-composer";
import { AbuseBadges, SiteAdminTag, UserStatusBadges } from "@/components/admin/users-table";

export const metadata: Metadata = { title: "User" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ROLE_LABEL = { viewer: "Viewer", editor: "Editor", admin: "Admin" } as const;

/**
 * One person, as the admin sees them: their email, name and id, the abuse
 * signals (other accounts on the same inbox, a throwaway domain, free trials
 * the inbox has started), when they joined and were last seen, how much they
 * use SpendChat (counts only), the workspaces they're in, the ban and warning
 * controls, and the notices we've sent them (as written, before the server
 * filled in their name). Nothing they recorded and nothing about their money.
 */
export default async function AdminUserPage({ params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdminPage();
  const { id } = await params;
  if (!UUID.test(id)) notFound();

  const [u, firebase, banGround, notices] = await Promise.all([
    getUserDetail(admin, id),
    // A Firebase lookup that throws (or an account that isn't there) shouldn't take the page down.
    getFirebaseBanState(admin, id).catch((): FirebaseView => "unknown"),
    getBanGround(admin, id),
    listNotices(admin, id),
  ]);
  if (!u) notFound();

  // The newest suspension notice of the current ban (the list is newest first) — what "Resend notice" copies.
  const banStart = u.bannedAt ? Date.parse(u.bannedAt) : null;
  const suspensionNotice =
    banStart === null
      ? null
      : (notices.find((n) => n.kind === "suspension" && Date.parse(n.createdAt) >= banStart) ?? null);

  const num = "text-right tabular-nums";

  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <Link
          href="/admin/users"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft aria-hidden className="size-4" /> Users
        </Link>
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="break-all text-xl font-semibold tracking-tight">{personEmail(u.email)}</h1>
            <UserStatusBadges bannedAt={u.bannedAt} purchasesBlocked={u.purchasesBlocked} />
            {u.isSiteAdmin ? <SiteAdminTag /> : null}
            <AbuseBadges disposable={u.disposable} sameInboxCount={u.sameInboxCount} />
          </div>
          <CopyId id={u.id} label="Copy user id" />
        </div>

        <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3 lg:grid-cols-4">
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
      </div>

      <AdminSection title="Usage">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          <StatTile
            label="Workspaces"
            value={formatCount(u.workspaces)}
            hint={`${formatCount(u.workspacesOwned)} owned · best ${PLAN_NAMES[u.bestPlan]}`}
          />
          <StatTile
            label="Transactions"
            value={formatCount(u.transactions)}
            hint={u.lastTransactionAt ? `Last ${formatRelative(u.lastTransactionAt)}` : "None yet"}
          />
          <StatTile
            label="AI actions this month"
            value={formatCount(u.aiActionsThisMonth)}
            hint={`${formatCount(u.aiActionsTotal)} in the last ${AI_HISTORY_DAYS} days`}
          />
          <StatTile label="Files" value={formatCount(u.files)} hint={formatBytes(u.storageBytes)} />
          <StatTile label="Split groups" value={formatCount(u.splitGroups)} />
          <StatTile label="Invoices" value={formatCount(u.invoices)} />
          <StatTile
            label="Feedback"
            value={formatCount(u.feedback)}
            hint="Open what they sent"
            href={`/admin/feedback?user=${u.id}`}
          />
        </div>
      </AdminSection>

      <AdminSection title={`Same inbox (${formatCount(u.sameInbox.length)})`}>
        {u.sameInbox.length === 0 ? (
          <AdminEmpty>No other account uses this inbox (case, +tags and Gmail dots ignored).</AdminEmpty>
        ) : (
          <div className="rounded-xl border">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="pl-3">Email</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Joined</TableHead>
                  <TableHead className="pr-3">Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {u.sameInbox.map((o) => {
                  const href = `/admin/users/${o.id}`;
                  return (
                    <ClickableRow key={o.id} href={href} className="border-b">
                      <TableCell className="pl-3">
                        <Link
                          href={href}
                          className="break-all font-medium underline-offset-4 outline-none hover:underline focus-visible:underline"
                        >
                          {personEmail(o.email)}
                        </Link>
                        <div className="font-mono text-[11px] text-muted-foreground" title={o.id}>
                          {shortId(o.id)}
                        </div>
                      </TableCell>
                      <TableCell>{personName(o.name)}</TableCell>
                      <TableCell className="tabular-nums">{formatDate(o.joinedAt)}</TableCell>
                      <TableCell className="pr-3">
                        <UserStatusBadges bannedAt={o.bannedAt} purchasesBlocked={false} />
                      </TableCell>
                    </ClickableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </AdminSection>

      <AdminSection title="Workspaces">
        {u.workspaceList.length === 0 ? (
          <AdminEmpty>Not in any workspace.</AdminEmpty>
        ) : (
          <div className="rounded-xl border">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="pl-3">Workspace</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Plan</TableHead>
                  <TableHead className={num}>Members</TableHead>
                  <TableHead className={num}>Transactions</TableHead>
                  <TableHead className="pr-3">Created</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {u.workspaceList.map((w) => {
                  const href = `/admin/workspaces/${w.id}`;
                  return (
                    <ClickableRow key={w.id} href={href} className="border-b">
                      <TableCell className="pl-3">
                        <Link
                          href={href}
                          title={w.id}
                          className="font-mono text-xs underline-offset-4 outline-none hover:underline focus-visible:underline"
                        >
                          {shortId(w.id)}
                        </Link>
                      </TableCell>
                      <TableCell>
                        <span className="inline-flex items-center gap-1.5">
                          {ROLE_LABEL[w.role]}
                          {w.isOwner ? (
                            <Badge variant="secondary" className="h-4.5 px-1.5 text-[11px] leading-none">
                              owner
                            </Badge>
                          ) : null}
                        </span>
                      </TableCell>
                      <TableCell>
                        <PlanBadge plan={w.plan} />
                      </TableCell>
                      <TableCell className={num}>{formatCount(w.members)}</TableCell>
                      <TableCell className={num}>{formatCount(w.transactions)}</TableCell>
                      <TableCell className="pr-3 tabular-nums">{formatDate(w.createdAt)}</TableCell>
                    </ClickableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </AdminSection>

      <AdminSection title="Access">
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

      <AdminSection title="Notices sent">
        <NoticeHistory notices={notices} />
      </AdminSection>

      <AdminSection title="Admin activity">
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
