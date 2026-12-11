import type { AdminAuditEntry } from "@/services/admin-monitor";
import { shortId } from "@/lib/privacy-mask";
import { AdminEmpty, formatDateTime, personEmail } from "./admin-ui";
import { auditActionLabel } from "./audit-labels";
import { AdminViewLink } from "./view-link";

/**
 * Admin actions on one person or workspace, newest first — who did it (their email),
 * what, when, and the non-personal details the service kept (plan, end date,
 * a ban's reason…); the workspace or account it touched opens in the side
 * panel. Server-rendered.
 */

function detailValue(v: string | number | boolean | null): string {
  if (v === null) return "—";
  if (typeof v === "boolean") return v ? "yes" : "no";
  return String(v);
}

export function AdminAuditList({
  entries,
  empty = "No admin actions yet.",
  showWorkspace = true,
  showTarget = true,
}: {
  entries: AdminAuditEntry[];
  empty?: string;
  /** false in that workspace's own panel. */
  showWorkspace?: boolean;
  /** false in that person's own panel. */
  showTarget?: boolean;
}) {
  if (entries.length === 0) return <AdminEmpty>{empty}</AdminEmpty>;
  return (
    <ol className="divide-y rounded-xl border">
      {entries.map((e) => {
        const details = Object.entries(e.details);
        return (
          <li key={e.id} className="space-y-1 px-4 py-3 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
              <span className="font-medium">{auditActionLabel(e.action)}</span>
              <time dateTime={e.createdAt} className="text-xs tabular-nums text-muted-foreground">
                {formatDateTime(e.createdAt)}
              </time>
            </div>
            <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
              <span>by {personEmail(e.adminEmail)}</span>
              {showWorkspace && e.workspaceId ? (
                <AdminViewLink kind="workspace" id={e.workspaceId} className="font-mono hover:text-foreground hover:underline">
                  workspace {shortId(e.workspaceId)}
                </AdminViewLink>
              ) : null}
              {showTarget && e.targetUserId ? (
                <AdminViewLink kind="user" id={e.targetUserId} className="font-mono hover:text-foreground hover:underline">
                  user {shortId(e.targetUserId)}
                </AdminViewLink>
              ) : null}
            </p>
            {details.length > 0 ? (
              <dl className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs">
                {details.map(([k, v]) => (
                  <div key={k} className="flex min-w-0 gap-1">
                    <dt className="text-muted-foreground">{k}</dt>
                    <dd className="min-w-0 break-words">{detailValue(v)}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
