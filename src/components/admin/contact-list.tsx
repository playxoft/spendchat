import { Badge } from "@/components/ui/badge";
import { CONTACT_REASON_LABELS, CONTACT_STATUS_LABELS, type ContactStatus } from "@/lib/contact";
import { cn } from "@/lib/utils";
import type { AdminContactRow } from "@/services/contact";
import { formatDateTime, formatRelative } from "./admin-ui";
import { AdminViewLink } from "./view-link";

/**
 * The contact inbox's rows: who wrote (real name and email — the one place the
 * console shows them, so we can reply), the topic, the subject and the start of
 * the message as plain text. Each row opens the message in the side panel; the
 * one it shows is marked. Server-rendered.
 */

const tag = "h-4.5 px-1.5 text-[11px] leading-none";

export function ContactStatusBadge({ status, className }: { status: ContactStatus; className?: string }) {
  return (
    <Badge
      variant={status === "new" ? "default" : status === "spam" ? "destructive" : "outline"}
      className={cn(tag, className)}
    >
      {CONTACT_STATUS_LABELS[status]}
    </Badge>
  );
}

export function ContactList({ rows }: { rows: AdminContactRow[] }) {
  return (
    <ul className="divide-y overflow-hidden rounded-xl border bg-card">
      {rows.map((row) => (
        <li key={row.id}>
          <AdminViewLink
            kind="contact"
            id={row.id}
            className="block px-4 py-3 outline-none transition-colors hover:bg-muted/50 focus-visible:bg-muted/60 aria-[current=true]:bg-muted"
          >
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
              <span className={cn("min-w-0 truncate", row.status === "new" ? "font-semibold" : "font-medium")}>
                {row.name}
              </span>
              <span className="min-w-0 truncate text-muted-foreground">{row.email}</span>
              <span className="ml-auto flex shrink-0 items-center gap-1.5">
                <Badge variant="secondary" className={tag}>
                  {CONTACT_REASON_LABELS[row.reason]}
                </Badge>
                {row.status === "new" ? null : <ContactStatusBadge status={row.status} />}
                <time
                  dateTime={row.createdAt}
                  title={formatDateTime(row.createdAt)}
                  className="text-xs text-muted-foreground tabular-nums"
                >
                  {formatRelative(row.createdAt)}
                </time>
              </span>
            </div>
            <p className={cn("mt-1 truncate text-sm", row.status === "new" && "font-medium")}>{row.subject}</p>
            <p className="mt-0.5 line-clamp-2 break-words text-sm text-muted-foreground">{row.preview}</p>
          </AdminViewLink>
        </li>
      ))}
    </ul>
  );
}
