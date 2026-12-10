import Link from "next/link";
import type { AdminAuditEntry } from "@/services/admin-monitor";
import { shortId } from "@/lib/privacy-mask";
import { AdminEmpty, formatDateTime, personEmail } from "./admin-ui";

/**
 * Admin actions on one person or workspace, newest first — who did it (their email),
 * what, when, and the non-personal details the service kept (plan, end date,
 * a ban's reason…). Server-rendered.
 */

const ACTION_LABEL: Record<string, string> = {
  "user.ban": "Suspended the account",
  "user.unban": "Restored the account",
  "user.warn": "Sent a warning",
  "user.firebase_sync": "Re-synced the Firebase login",
  "appeal.reply": "Answered an appeal",
};

/** "plan.grant" → "Plan grant" when there's no hand-written label. */
function actionLabel(action: string): string {
  const known = ACTION_LABEL[action];
  if (known) return known;
  const words = action.replace(/[._]+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : action;
}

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
  /** false on that workspace's own page. */
  showWorkspace?: boolean;
  /** false on that person's own page. */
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
              <span className="font-medium">{actionLabel(e.action)}</span>
              <time dateTime={e.createdAt} className="text-xs tabular-nums text-muted-foreground">
                {formatDateTime(e.createdAt)}
              </time>
            </div>
            <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
              <span>by {personEmail(e.adminEmail)}</span>
              {showWorkspace && e.workspaceId ? (
                <Link href={`/admin/workspaces/${e.workspaceId}`} className="font-mono hover:text-foreground hover:underline">
                  workspace {shortId(e.workspaceId)}
                </Link>
              ) : null}
              {showTarget && e.targetUserId ? (
                <Link href={`/admin/users/${e.targetUserId}`} className="font-mono hover:text-foreground hover:underline">
                  user {shortId(e.targetUserId)}
                </Link>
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
