import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { shortId } from "@/lib/privacy-mask";
import type { AdminWorkspaceMember, AdminWorkspaceRow } from "@/services/admin-monitor";
import { ClickableRow } from "./clickable-row";
import { formatBytes, formatCount, formatDate, formatDateTime, formatRelative, personEmail, personName } from "./admin-ui";
import { AdminViewLink } from "./view-link";
import { WorkspacePlanBadges } from "./workspace-badges";

/**
 * The admin's workspace list and a workspace's member list. Server-rendered; a
 * workspace row opens it in the side panel and the short id is the real link
 * for keyboards; the owner's email opens theirs. A workspace is its short id —
 * never its name, which its members typed — a person their email and name, and
 * nothing here is an amount: counts, sizes, plans and dates only.
 */

const num = "text-right tabular-nums";
/** Columns that matter less on a phone; the workspace's panel shows them all. */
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
          {rows.map((w) => (
            <ClickableRow key={w.id} view={{ kind: "workspace", id: w.id }} className="border-b">
              <TableCell className="pl-3">
                <AdminViewLink kind="workspace" id={w.id} className={`font-mono font-medium ${link}`} title={w.id}>
                  {shortId(w.id)}
                </AdminViewLink>
              </TableCell>
              <TableCell className="max-w-56">
                <AdminViewLink kind="user" id={w.ownerId} className={`break-all ${link}`}>
                  {personEmail(w.ownerEmail)}
                </AdminViewLink>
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
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/**
 * A workspace's members in its side panel, one compact row each: email (opens
 * their panel), role, owner and banned badges, then name · short id · the live
 * transactions they entered here.
 */
export function WorkspaceMemberList({ members }: { members: AdminWorkspaceMember[] }) {
  return (
    <ul className="divide-y overflow-hidden rounded-xl border">
      {members.map((m) => (
        <ClickableRow key={m.userId} as="li" view={{ kind: "user", id: m.userId }} className="px-3 py-2 text-sm">
          <div className="flex items-start gap-2">
            <AdminViewLink kind="user" id={m.userId} className={`min-w-0 break-all font-medium ${link}`}>
              {personEmail(m.email)}
            </AdminViewLink>
            <span className="ml-auto inline-flex shrink-0 flex-wrap items-center justify-end gap-1">
              <Badge variant="outline" className={tag}>
                {m.role}
              </Badge>
              {m.isOwner ? (
                <Badge variant="secondary" className={tag}>
                  owner
                </Badge>
              ) : null}
              {m.bannedAt ? (
                <Badge variant="destructive" className={tag} title={`Banned ${formatDate(m.bannedAt)}`}>
                  Banned
                </Badge>
              ) : null}
            </span>
          </div>
          <div className="text-[11px] text-muted-foreground">
            <span>{personName(m.name)}</span>
            <span aria-hidden> · </span>
            <span className="font-mono" title={m.userId}>
              {shortId(m.userId)}
            </span>
            <span aria-hidden> · </span>
            <span className="tabular-nums" title="Live transactions they entered in this workspace">
              {formatCount(m.transactions)} {m.transactions === 1 ? "transaction" : "transactions"}
            </span>
          </div>
        </ClickableRow>
      ))}
    </ul>
  );
}
