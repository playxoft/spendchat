"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Ban, Check, CircleDot, Loader2, Mail, Reply, Trash2 } from "lucide-react";
import { adminDeleteContactMessage, adminSetContactStatus } from "@/actions/contact";
import { CONTACT_STATUS_LABELS, type ContactStatus } from "@/lib/contact";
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
import { cn } from "@/lib/utils";
import { useAdminViewHref } from "./view-link";

const STATUS_ICON: Record<ContactStatus, React.ComponentType<{ className?: string }>> = {
  new: CircleDot,
  replied: Reply,
  closed: Check,
  spam: Ban,
};

const ORDER: ContactStatus[] = ["new", "replied", "closed", "spam"];

/**
 * A contact message's controls: reply by email (a `mailto:` built on the
 * server), the four statuses, and delete. Deleting closes the side panel and
 * leaves the inbox as it was (filters, page).
 */
export function ContactMessageActions({
  id,
  status,
  mailto,
  supportEmail,
}: {
  id: string;
  status: ContactStatus;
  mailto: string;
  supportEmail: string;
}) {
  const router = useRouter();
  const closeHref = useAdminViewHref(null);
  const [pending, startTransition] = React.useTransition();
  const [busy, setBusy] = React.useState<ContactStatus | "delete" | null>(null);

  function setStatus(next: ContactStatus) {
    if (next === status) return;
    setBusy(next);
    startTransition(async () => {
      const res = await adminSetContactStatus(id, next);
      setBusy(null);
      if (!res.ok) toast.error(res.error);
      else toast.success(next === "new" ? "Marked as new" : `Marked as ${CONTACT_STATUS_LABELS[next].toLowerCase()}`);
    });
  }

  function remove() {
    setBusy("delete");
    startTransition(async () => {
      const res = await adminDeleteContactMessage(id);
      if (!res.ok) {
        setBusy(null);
        toast.error(res.error);
        return;
      }
      toast.success("Message deleted");
      router.replace(closeHref, { scroll: false });
    });
  }

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <a href={mailto} className={cn(buttonVariants(), "w-full")}>
          <Mail aria-hidden className="size-4" /> Reply by email
        </a>
        <p className="text-xs text-muted-foreground">
          Opens your mail app with the reply started. Send it from {supportEmail}, then mark it replied.
        </p>
      </div>

      <div className="space-y-2">
        <h3 id="contact-status-label" className="text-xs font-medium text-muted-foreground">
          Status
        </h3>
        <div role="group" aria-labelledby="contact-status-label" className="grid grid-cols-2 gap-1.5">
          {ORDER.map((s) => {
            const Icon = STATUS_ICON[s];
            const current = s === status;
            return (
              <Button
                key={s}
                type="button"
                size="sm"
                variant={current ? "secondary" : "outline"}
                aria-pressed={current}
                disabled={pending}
                onClick={() => setStatus(s)}
                className={cn("justify-start", current && "font-semibold")}
              >
                {busy === s ? (
                  <Loader2 aria-hidden className="size-4 animate-spin" />
                ) : (
                  <Icon aria-hidden className="size-4" />
                )}
                {CONTACT_STATUS_LABELS[s]}
              </Button>
            );
          })}
        </div>
      </div>

      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button type="button" variant="ghost" size="sm" disabled={pending} className="w-full text-destructive">
            {busy === "delete" ? (
              <Loader2 aria-hidden className="size-4 animate-spin" />
            ) : (
              <Trash2 aria-hidden className="size-4" />
            )}
            Delete message
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this message?</AlertDialogTitle>
            <AlertDialogDescription>
              It&apos;s deleted for good, with the sender&apos;s name and email. The deletion is recorded in the admin
              activity log (by id and topic only).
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
    </div>
  );
}
