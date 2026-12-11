import { Badge } from "@/components/ui/badge";
import {
  APPEAL_RESOLUTION_LABELS,
  APPEAL_STATUS_LABELS,
  banGroundLabel,
  type AppealResolution,
  type AppealStatus,
} from "@/lib/account-notices";
import { cn } from "@/lib/utils";
import type { AdminAppealRow } from "@/services/appeals";
import { formatDateTime, formatRelative, personEmail } from "./admin-ui";
import { AdminViewLink } from "./view-link";

/**
 * The appeals inbox's rows: the account (email, and name when there is one), the
 * ground of the suspension it answers, its status or outcome, and the start of
 * what they wrote as plain text. Each row opens the appeal in the side panel;
 * the one it shows is marked. Server-rendered.
 */

const tag = "h-4.5 px-1.5 text-[11px] leading-none";

export function AppealStatusBadge({
  status,
  resolution,
  className,
}: {
  status: AppealStatus;
  resolution: string | null;
  className?: string;
}) {
  const outcome = resolution && resolution in APPEAL_RESOLUTION_LABELS ? APPEAL_RESOLUTION_LABELS[resolution as AppealResolution] : null;
  return (
    <Badge variant={status === "open" ? "default" : "outline"} className={cn(tag, className)}>
      {status === "open" ? APPEAL_STATUS_LABELS.open : (outcome ?? APPEAL_STATUS_LABELS[status])}
    </Badge>
  );
}

export function AppealList({ rows }: { rows: AdminAppealRow[] }) {
  return (
    <ul className="divide-y overflow-hidden rounded-xl border bg-card">
      {rows.map((row) => (
        <li key={row.id}>
          <AdminViewLink
            kind="appeal"
            id={row.id}
            className="block px-4 py-3 outline-none transition-colors hover:bg-muted/50 focus-visible:bg-muted/60 aria-[current=true]:bg-muted"
          >
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
              <span className={cn("min-w-0 truncate", row.status === "open" ? "font-semibold" : "font-medium")}>
                {personEmail(row.email)}
              </span>
              {row.name ? <span className="min-w-0 truncate text-muted-foreground">{row.name}</span> : null}
              <span className="min-w-0 truncate text-muted-foreground">{banGroundLabel(row.ground) ?? "No ground recorded"}</span>
              <span className="ml-auto flex shrink-0 items-center gap-1.5">
                <AppealStatusBadge status={row.status} resolution={row.resolution} />
                <time
                  dateTime={row.createdAt}
                  title={formatDateTime(row.createdAt)}
                  className="text-xs text-muted-foreground tabular-nums"
                >
                  {formatRelative(row.createdAt)}
                </time>
              </span>
            </div>
            <p className="mt-1 line-clamp-2 break-words text-sm text-muted-foreground">{row.preview}</p>
          </AdminViewLink>
        </li>
      ))}
    </ul>
  );
}
