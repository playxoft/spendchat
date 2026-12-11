import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PlanBadge } from "@/components/app/plan-badge";
import { shortId } from "@/lib/privacy-mask";
import type { AdminUserRow } from "@/services/admin-monitor";
import { ClickableRow } from "./clickable-row";
import { formatBytes, formatCount, formatDate, formatDateTime, formatRelative, personEmail, personName } from "./admin-ui";
import { AdminViewLink } from "./view-link";

/**
 * The admin's people list. Server-rendered (times are relative to the request,
 * so there's nothing to hydrate); a row opens the person in the side panel, and
 * the email is the real link for keyboards. A person is their email, name
 * and id, with the abuse signals beside them — nothing about their money and
 * nothing they recorded.
 */

const tag = "h-4.5 px-1.5 text-[11px] leading-none";
/** The signal badges: amber, like the console's off-production chip — something to look at, not a verdict. */
const signal = `${tag} border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400`;

/**
 * "Disposable" (a throwaway-inbox domain) and "Same inbox ×N" (other accounts
 * whose email reaches the same inbox) — signals for a human to weigh.
 */
export function AbuseBadges({ disposable, sameInboxCount }: { disposable: boolean; sameInboxCount: number }) {
  if (!disposable && sameInboxCount === 0) return null;
  return (
    <>
      {disposable ? (
        <Badge variant="outline" className={signal} title="The email is at a well-known throwaway-inbox domain">
          Disposable
        </Badge>
      ) : null}
      {sameInboxCount > 0 ? (
        <Badge
          variant="outline"
          className={signal}
          title={`${formatCount(sameInboxCount)} other ${sameInboxCount === 1 ? "account reaches" : "accounts reach"} the same inbox (case, +tags and Gmail dots ignored)`}
        >
          Same inbox ×{formatCount(sameInboxCount)}
        </Badge>
      ) : null}
    </>
  );
}

/** Active / Banned, plus "No purchases" when a dispute blocked their card. */
export function UserStatusBadges({ bannedAt, purchasesBlocked }: { bannedAt: string | null; purchasesBlocked: boolean }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {bannedAt ? (
        <Badge variant="destructive" className={tag} title={`Banned ${formatDate(bannedAt)}`}>
          Banned
        </Badge>
      ) : (
        <Badge variant="outline" className={tag}>
          Active
        </Badge>
      )}
      {purchasesBlocked ? (
        <Badge variant="outline" className={tag} title="A second dispute blocked their purchases">
          No purchases
        </Badge>
      ) : null}
    </span>
  );
}

export function SiteAdminTag() {
  return (
    <Badge variant="secondary" className={tag}>
      site admin
    </Badge>
  );
}

const num = "text-right tabular-nums";

export function UsersTable({ rows }: { rows: AdminUserRow[] }) {
  return (
    <div className="rounded-xl border">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="pl-3">Person</TableHead>
            <TableHead>Joined</TableHead>
            <TableHead>Last seen</TableHead>
            <TableHead>Channel</TableHead>
            <TableHead>Plan</TableHead>
            <TableHead className={num} title="Owned / all memberships">
              Workspaces
            </TableHead>
            <TableHead className={num}>Transactions</TableHead>
            <TableHead className={num} title="AI actions taken from monthly allowances this UTC month (top-ups not counted)">
              AI (month)
            </TableHead>
            <TableHead className={num}>Files</TableHead>
            <TableHead className={num}>Feedback</TableHead>
            <TableHead className="pr-3">Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => {
            return (
              <ClickableRow key={r.id} view={{ kind: "user", id: r.id }} className="border-b">
                <TableCell className="pl-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <AdminViewLink
                      kind="user"
                      id={r.id}
                      className="break-all font-medium underline-offset-4 outline-none hover:underline focus-visible:underline"
                    >
                      {personEmail(r.email)}
                    </AdminViewLink>
                    {r.isSiteAdmin ? <SiteAdminTag /> : null}
                    <AbuseBadges disposable={r.disposable} sameInboxCount={r.sameInboxCount} />
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    <span>{personName(r.name)}</span>
                    <span aria-hidden> · </span>
                    <span className="font-mono" title={r.id}>
                      {shortId(r.id)}
                    </span>
                  </div>
                </TableCell>
                <TableCell className="tabular-nums">{formatDate(r.joinedAt)}</TableCell>
                <TableCell className="text-muted-foreground" title={r.lastSeenAt ? formatDateTime(r.lastSeenAt) : undefined}>
                  {formatRelative(r.lastSeenAt)}
                </TableCell>
                <TableCell className="text-muted-foreground">{r.channel ?? "—"}</TableCell>
                <TableCell>
                  <PlanBadge plan={r.bestPlan} />
                </TableCell>
                <TableCell className={num}>
                  {formatCount(r.workspacesOwned)}
                  <span className="text-muted-foreground"> / {formatCount(r.workspaces)}</span>
                </TableCell>
                <TableCell className={num}>{formatCount(r.transactions)}</TableCell>
                <TableCell className={num}>{formatCount(r.aiActionsThisMonth)}</TableCell>
                <TableCell className={num}>
                  {formatCount(r.files)}
                  {r.storageBytes > 0 ? (
                    <span className="text-muted-foreground"> · {formatBytes(r.storageBytes)}</span>
                  ) : null}
                </TableCell>
                <TableCell className={num}>{formatCount(r.feedback)}</TableCell>
                <TableCell className="pr-3">
                  <UserStatusBadges bannedAt={r.bannedAt} purchasesBlocked={r.purchasesBlocked} />
                </TableCell>
              </ClickableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
