import Link from "next/link";
import { shortId } from "@/lib/privacy-mask";
import { AdminEmpty, personEmail } from "@/components/admin/admin-ui";
import { dateTime } from "./admin-format";

/**
 * The admin audit trail (`admin_audit_log`) as a table: when, which admin
 * (their email), what, and the workspace / account it touched (short ids
 * linking to their pages). The shape both `listActivity` and a workspace's or
 * user's `audit` list return — only non-personal `details`.
 */
type Row = {
  id: string;
  action: string;
  adminEmail: string | null;
  workspaceId: string | null;
  targetUserId: string | null;
  details: Record<string, string | number | boolean | null>;
  createdAt: string;
};

const ACTION_LABEL: Record<string, string> = {
  grant_plan: "Gave a plan",
  revoke_grant: "Revoked a plan",
  create_promo_code: "Made a promo code",
  disable_promo_code: "Disabled a promo code",
  create_discount: "Made a discount code",
  delete_discount: "Deleted a discount code",
  ban_user: "Banned an account",
  unban_user: "Lifted a ban",
};

/** The short version of what an action changed, from its audit details. */
function summary(r: Row): string {
  const d = r.details;
  const parts: string[] = [];
  if (typeof d.plan === "string") parts.push(d.plan === "pro" ? "Pro" : d.plan === "plus" ? "Plus" : d.plan);
  if (typeof d.durationDays === "number") parts.push(`${d.durationDays} days`);
  else if (d.durationDays === null) parts.push("no end");
  if (typeof d.hint === "string") parts.push(d.hint);
  if (typeof d.code === "string") parts.push(d.code);
  if (typeof d.percent === "number") parts.push(`${d.percent}% off`);
  if (typeof d.maxRedemptions === "number") parts.push(`${d.maxRedemptions} uses`);
  if (typeof d.reason === "string") parts.push(d.reason);
  return parts.join(" · ");
}

const link = "font-mono text-xs underline-offset-4 hover:underline";

/** The audit rows, newest first. `showWorkspace` / `showUser` drop a column a page already implies. */
export function AuditTable({
  rows,
  showWorkspace = true,
  showUser = true,
}: {
  rows: Row[];
  showWorkspace?: boolean;
  showUser?: boolean;
}) {
  if (rows.length === 0) return <AdminEmpty>No admin actions yet.</AdminEmpty>;
  return (
    <div className="overflow-x-auto rounded-xl border">
      <table className="w-full text-sm">
        <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
          <tr className="border-b">
            <th className="px-3 py-2 font-medium">When</th>
            <th className="px-3 py-2 font-medium">Who</th>
            <th className="px-3 py-2 font-medium">What</th>
            {showWorkspace ? <th className="px-3 py-2 font-medium">Workspace</th> : null}
            {showUser ? <th className="px-3 py-2 font-medium">Account</th> : null}
            <th className="px-3 py-2 font-medium">Details</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map((r) => (
            <tr key={r.id} className="align-top">
              <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">{dateTime(r.createdAt)}</td>
              <td className="whitespace-nowrap px-3 py-2">{personEmail(r.adminEmail)}</td>
              <td className="whitespace-nowrap px-3 py-2">{ACTION_LABEL[r.action] ?? r.action}</td>
              {showWorkspace ? (
                <td className="whitespace-nowrap px-3 py-2">
                  {r.workspaceId ? (
                    <Link href={`/admin/workspaces/${r.workspaceId}`} className={link} title={r.workspaceId}>
                      {shortId(r.workspaceId)}
                    </Link>
                  ) : (
                    "—"
                  )}
                </td>
              ) : null}
              {showUser ? (
                <td className="whitespace-nowrap px-3 py-2">
                  {r.targetUserId ? (
                    <Link href={`/admin/users/${r.targetUserId}`} className={link} title={r.targetUserId}>
                      {shortId(r.targetUserId)}
                    </Link>
                  ) : (
                    "—"
                  )}
                </td>
              ) : null}
              <td className="px-3 py-2 text-muted-foreground">{summary(r)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The last 100 admin actions, newest first — the Activity page. */
export function AdminActivity({ rows }: { rows: Row[] }) {
  return <AuditTable rows={rows} />;
}
