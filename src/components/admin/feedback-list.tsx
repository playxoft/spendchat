"use client";

import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Bug, Check, Eye, ImageIcon, Lightbulb, Loader2, MessageSquare, RotateCcw, Trash2 } from "lucide-react";
import { adminDeleteFeedback, adminSetFeedbackStatus } from "@/actions/feedback";
import type { AdminFeedbackRow, FeedbackKind, FeedbackStatus } from "@/services/feedback";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { formatBytes, formatDateTime, formatRelative, personEmail } from "@/components/admin/admin-ui";
import { cn } from "@/lib/utils";

const KIND: Record<FeedbackKind, { label: string; icon: React.ComponentType<{ className?: string }> }> = {
  bug: { label: "Bug", icon: Bug },
  idea: { label: "Idea", icon: Lightbulb },
  other: { label: "Other", icon: MessageSquare },
};

const STATUS_LABEL: Record<FeedbackStatus, string> = { new: "New", seen: "Seen", resolved: "Resolved" };

/**
 * The admin's feedback cards. The message is rendered as plain text in a
 * `whitespace-pre-wrap` block — React escapes it, and nothing here parses HTML
 * or Markdown.
 */
export function FeedbackList({ rows }: { rows: AdminFeedbackRow[] }) {
  return (
    <ul className="space-y-3">
      {rows.map((row) => (
        <li key={row.id}>
          <FeedbackCard row={row} />
        </li>
      ))}
    </ul>
  );
}

function FeedbackCard({ row }: { row: AdminFeedbackRow }) {
  const [pending, startTransition] = React.useTransition();
  const kind = KIND[row.kind];
  const KindIcon = kind.icon;

  function setStatus(next: FeedbackStatus) {
    startTransition(async () => {
      const res = await adminSetFeedbackStatus(row.id, next);
      if (!res.ok) toast.error(res.error);
      else toast.success(next === "new" ? "Reopened" : `Marked ${STATUS_LABEL[next].toLowerCase()}`);
    });
  }

  function remove() {
    startTransition(async () => {
      const res = await adminDeleteFeedback(row.id);
      if (!res.ok) toast.error(res.error);
      else toast.success("Feedback deleted");
    });
  }

  return (
    <article
      aria-busy={pending || undefined}
      className={cn("rounded-xl border bg-card p-4 transition-opacity", pending && "opacity-60")}
    >
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <Badge variant={row.kind === "bug" ? "destructive" : "secondary"}>
          <KindIcon aria-hidden className="size-3" />
          {kind.label}
        </Badge>
        <Badge variant={row.status === "new" ? "default" : "outline"}>{STATUS_LABEL[row.status]}</Badge>
        <Link
          href={`/admin/users/${row.userId}`}
          className="break-all font-medium underline-offset-4 hover:underline"
          title="Open this account"
        >
          {personEmail(row.userEmail)}
        </Link>
        {row.userName ? <span className="text-muted-foreground">{row.userName}</span> : null}
        {row.userBanned ? <Badge variant="destructive">Banned</Badge> : null}
        <time
          dateTime={row.createdAt}
          title={formatDateTime(row.createdAt)}
          className="ml-auto text-xs text-muted-foreground tabular-nums"
          // "5 min ago" can tick over between the server render and hydration.
          suppressHydrationWarning
        >
          {formatRelative(row.createdAt)}
        </time>
      </header>

      <div className="mt-3 flex flex-col gap-4 sm:flex-row">
        <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-sm leading-relaxed">{row.message}</p>
        {row.screenshotUrl ? <ScreenshotThumb url={row.screenshotUrl} bytes={row.screenshotBytes} /> : null}
      </div>

      <dl className="mt-3 grid gap-x-4 gap-y-1 text-xs text-muted-foreground sm:grid-cols-[auto_1fr]">
        <Meta label="Page" value={row.pagePath} mono />
        <Meta label="Client" value={row.client} />
        <Meta label="Version" value={row.appVersion} mono />
      </dl>

      <footer className="mt-3 flex flex-wrap items-center justify-end gap-2 border-t pt-3">
        {row.status === "new" ? (
          <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => setStatus("seen")}>
            <Eye aria-hidden className="size-4" /> Mark seen
          </Button>
        ) : null}
        {row.status !== "resolved" ? (
          <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => setStatus("resolved")}>
            <Check aria-hidden className="size-4" /> Resolve
          </Button>
        ) : null}
        {row.status !== "new" ? (
          <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => setStatus("new")}>
            <RotateCcw aria-hidden className="size-4" /> Reopen
          </Button>
        ) : null}
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button type="button" variant="ghost" size="sm" disabled={pending} className="text-destructive">
              {pending ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <Trash2 aria-hidden className="size-4" />}
              Delete
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete this feedback?</AlertDialogTitle>
              <AlertDialogDescription>
                The message{row.screenshotUrl ? " and its screenshot are" : " is"} deleted for good. The deletion is
                recorded in the admin activity log.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={remove} className={buttonVariants({ variant: "destructive" })}>
                Delete
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </footer>
    </article>
  );
}

function Meta({ label, value, mono }: { label: string; value: string | null; mono?: boolean }) {
  return (
    <>
      <dt className="font-medium">{label}</dt>
      <dd className={cn("min-w-0 break-all", mono && "font-mono")}>{value ?? "—"}</dd>
    </>
  );
}

/** A thumbnail that opens the full screenshot in a dialog. The link is presigned and lasts ten minutes. */
function ScreenshotThumb({ url, bytes }: { url: string; bytes: number | null }) {
  const [broken, setBroken] = React.useState(false);
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button
          type="button"
          className="group relative h-28 w-full shrink-0 overflow-hidden rounded-lg border bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring/50 sm:w-44"
          aria-label="View the screenshot"
        >
          {broken ? (
            <span className="flex h-full flex-col items-center justify-center gap-1 px-2 text-center text-xs text-muted-foreground">
              <ImageIcon aria-hidden className="size-4" />
              Link expired — reload the page
            </span>
          ) : (
            // eslint-disable-next-line @next/next/no-img-element -- a presigned R2 URL; nothing to optimise
            <img
              src={url}
              alt="Screenshot sent with this feedback"
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={() => setBroken(true)}
              className="h-full w-full object-cover object-top transition-opacity group-hover:opacity-90"
            />
          )}
        </button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-5xl" closeOnOutsideClick>
        <DialogHeader>
          <DialogTitle>Screenshot</DialogTitle>
          <DialogDescription>
            {bytes != null ? `${formatBytes(bytes)} · ` : ""}
            <a href={url} target="_blank" rel="noopener noreferrer" className="underline-offset-4 hover:underline">
              Open in a new tab
            </a>
          </DialogDescription>
        </DialogHeader>
        {/* eslint-disable-next-line @next/next/no-img-element -- a presigned R2 URL; nothing to optimise */}
        <img
          src={url}
          alt="Screenshot sent with this feedback, full size"
          referrerPolicy="no-referrer"
          className="max-h-[75vh] w-full rounded-md border object-contain"
        />
      </DialogContent>
    </Dialog>
  );
}
