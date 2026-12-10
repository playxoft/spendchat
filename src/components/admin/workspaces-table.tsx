import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { shortId } from "@/lib/privacy-mask";
import type { AdminWorkspaceMember, AdminWorkspaceRow } from "@/services/admin-monitor";
import { ClickableRow } from "./clickable-row";
import { formatBytes, formatCount, formatDate, formatDateTime, formatRelative, personEmail, personName } from "./admin-ui";
import { WorkspacePlanBadges } from "./workspace-badges";

/**
 * The admin's workspace list and a workspace's member list. Server-rendered; a
 * workspace row opens its page and the short id is the real link for
 * keyboards and new tabs. A workspace is its short id — never its name, which
 * its members typed — a person their email and name, and nothing here is an
 * amount: counts, sizes, plans and dates only.
 */

const num = "text-right tabular-nums";
/** Columns that matter less on a phone; the workspace's own page shows them all. */
const wide = "hidden md:table-cell";
const tag = "h-4.5 px-1.5 text-[11px] leading-none";
const link = "underline-offset-4 outline-none hover:underline focus-visible:underline";

/** "used / of", with the "of" muted. */
function Of({ used, of }: { used: string; of: string }) {
  return (
    <>
      {used}
      <span className="text-muted-foreground"> / {of}</span>
    </>
  );
}

export function WorkspacesTable({ rows }: { rows: AdminWorkspaceRow[] }) {
  return (
    <div className="rounded-xl border">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="pl-3">Workspace</TableHead>
            <TableHead>Owner</TableHead>
            <TableHead>Plan</TableHead>
            <TableHead className={wide}>Currency</TableHead>
            <TableHead className={num}>Members</TableHead>
            <TableHead className={`${num} ${wide}`} title="Spaces / live profiles">
              Spaces / profiles
            </TableHead>
            <TableHead className={num}>Transactions</TableHead>
            <TableHead className={num} title="AI actions used from the allowance this UTC month (top-ups not counted) / the plan's allowance">
              AI (month)
            </TableHead>
            <TableHead className={num} title="Stored / the plan's quota">
              Storage
            </TableHead>
            <TableHead className={`${num} ${wide}`}>Files</TableHead>
            <TableHead className={`${num} ${wide}`}>Budgets</TableHead>
            <TableHead className={`${num} ${wide}`}>Invoices</TableHead>
            <TableHead className="pr-3">Created</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((w) => {
            const href = `/admin/workspaces/${w.id}`;
            return (
              <ClickableRow key={w.id} href={href} className="border-b">
                <TableCell className="pl-3">
                  <Link href={href} className={`font-mono font-medium ${link}`} title={w.id}>
                    {shortId(w.id)}
                  </Link>
                </TableCell>
                <TableCell className="max-w-56">
                  <Link href={`/admin/users/${w.ownerId}`} className={`break-all ${link}`}>
                    {personEmail(w.ownerEmail)}
                  </Link>
                  <div className="truncate text-[11px] text-muted-foreground">{personName(w.ownerName)}</div>
                </TableCell>
                <TableCell>
                  <WorkspacePlanBadges plan={w.plan} planSource={w.planSource} billingHold={w.billingHold} />
                </TableCell>
                <TableCell className={`${wide} font-mono text-xs text-muted-foreground`}>{w.currency}</TableCell>
                <TableCell className={num}>{formatCount(w.members)}</TableCell>
                <TableCell className={`${num} ${wide}`}>
                  <Of used={formatCount(w.spaces)} of={formatCount(w.profiles)} />
                </TableCell>
                <TableCell className={num}>
                  <div>{formatCount(w.transactions)}</div>
                  <div
                    className="text-[11px] text-muted-foreground"
                    title={w.lastTransactionAt ? formatDateTime(w.lastTransactionAt) : undefined}
                  >
                    {w.lastTransactionAt ? formatRelative(w.lastTransactionAt) : "none yet"}
                  </div>
                </TableCell>
                <TableCell className={num}>
                  <Of used={formatCount(w.aiActionsThisMonth)} of={formatCount(w.aiAllowance)} />
                </TableCell>
                <TableCell className={`${num} whitespace-nowrap`}>
                  <Of used={formatBytes(w.storageBytes)} of={formatBytes(w.storageQuota)} />
                </TableCell>
                <TableCell className={`${num} ${wide}`}>{formatCount(w.files)}</TableCell>
                <TableCell className={`${num} ${wide}`}>{formatCount(w.budgets)}</TableCell>
                <TableCell className={`${num} ${wide}`}>{formatCount(w.invoices)}</TableCell>
                <TableCell className="pr-3 tabular-nums">{formatDate(w.createdAt)}</TableCell>
              </ClickableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

export function WorkspaceMembersTable({ members }: { members: AdminWorkspaceMember[] }) {
  return (
    <div className="rounded-xl border">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="pl-3">Person</TableHead>
            <TableHead>Role</TableHead>
            <TableHead className={num} title="Live transactions they entered in this workspace">
              Transactions
            </TableHead>
            <TableHead className="pr-3">Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {members.map((m) => {
            const href = `/admin/users/${m.userId}`;
            return (
              <ClickableRow key={m.userId} href={href} className="border-b">
                <TableCell className="pl-3">
                  <Link href={href} className={`break-all font-medium ${link}`}>
                    {personEmail(m.email)}
                  </Link>
                  <div className="text-[11px] text-muted-foreground">
                    <span>{personName(m.name)}</span>
                    <span aria-hidden> · </span>
                    <span className="font-mono" title={m.userId}>
                      {shortId(m.userId)}
                    </span>
                  </div>
                </TableCell>
                <TableCell>
                  <span className="inline-flex flex-wrap items-center gap-1">
                    <Badge variant="outline" className={tag}>
                      {m.role}
                    </Badge>
                    {m.isOwner ? (
                      <Badge variant="secondary" className={tag}>
                        owner
                      </Badge>
                    ) : null}
                  </span>
                </TableCell>
                <TableCell className={num}>{formatCount(m.transactions)}</TableCell>
                <TableCell className="pr-3">
                  {m.bannedAt ? (
                    <Badge variant="destructive" className={tag} title={`Banned ${formatDate(m.bannedAt)}`}>
                      Banned
                    </Badge>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
              </ClickableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
