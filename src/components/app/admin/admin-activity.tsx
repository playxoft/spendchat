import { APPEAL_RESOLUTION_LABELS, banGroundLabel, type AppealResolution } from "@/lib/account-notices";
import { shortId } from "@/lib/privacy-mask";
import { AdminEmpty, personEmail } from "@/components/admin/admin-ui";
import { auditActionLabel } from "@/components/admin/audit-labels";
import { AdminViewLink } from "@/components/admin/view-link";
import { dateTime } from "./admin-format";

/**
 * The admin audit trail (`admin_audit_log`) as a table: when, which admin
 * (their email), what, and the workspace / account it touched (short ids
 * opening them in the side panel). The shape both `listActivity` and a
 * workspace's or user's `audit` list return — only non-personal `details`.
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

/**
 * The short version of what an action changed, from its audit details — which
 * `publicAuditDetails` has already stripped of anything personal, every code
 * and a promo code's hint included.
 */
function summary(r: Row): string {
  const d = r.details;
  const parts: string[] = [];
  if (typeof d.plan === "string") parts.push(d.plan === "pro" ? "Pro" : d.plan === "plus" ? "Plus" : d.plan);
  if (typeof d.durationDays === "number") parts.push(`${d.durationDays} days`);
  else if (d.durationDays === null) parts.push("no end");
  if (typeof d.percent === "number") parts.push(`${d.percent}% off`);
  if (typeof d.maxRedemptions === "number") parts.push(`${d.maxRedemptions} uses`);
  // A suspension's (or warning's) ground and an appeal's outcome, by the labels the person saw.
  const ground = typeof d.ground === "string" ? banGroundLabel(d.ground) : null;
  if (ground) parts.push(ground);
  if (typeof d.resolution === "string" && Object.hasOwn(APPEAL_RESOLUTION_LABELS, d.resolution)) {
    parts.push(APPEAL_RESOLUTION_LABELS[d.resolution as AppealResolution]);
  }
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
              <td className="whitespace-nowrap px-3 py-2">{auditActionLabel(r.action)}</td>
              {showWorkspace ? (
                <td className="whitespace-nowrap px-3 py-2">
                  {r.workspaceId ? (
                    <AdminViewLink kind="workspace" id={r.workspaceId} className={link} title={r.workspaceId}>
                      {shortId(r.workspaceId)}
                    </AdminViewLink>
                  ) : (
                    "—"
                  )}
                </td>
              ) : null}
              {showUser ? (
                <td className="whitespace-nowrap px-3 py-2">
                  {r.targetUserId ? (
                    <AdminViewLink kind="user" id={r.targetUserId} className={link} title={r.targetUserId}>
                      {shortId(r.targetUserId)}
                    </AdminViewLink>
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
