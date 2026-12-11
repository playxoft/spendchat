"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { adminReplyToAppeal } from "@/actions/appeals";
import { APPEAL_RESOLUTIONS, APPEAL_RESOLUTION_LABELS, appealReplyTemplate, type AppealResolution } from "@/lib/account-notices";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";
import { NoticeComposer, noticeError, templateValue, type NoticeValue } from "./notice-composer";

/**
 * The reply to an open appeal: pick the outcome — keep the suspension,
 * restore the account, or restore it with a warning — which prefills its
 * template, edit it, send. One email; a restore also lifts the ban (and
 * re-enables Firebase) in the same step. The server fills in their name.
 */

const HINTS: Record<AppealResolution, string> = {
  upheld: "The account stays suspended. Say why.",
  unbanned: "Lift the ban; they can sign in again.",
  unbanned_warned: "Lift the ban, with a warning in the reply.",
};

export function AppealReply({ appealId, suspended }: { appealId: string; suspended: boolean }) {
  const router = useRouter();
  const [outcome, setOutcome] = React.useState<AppealResolution>(suspended ? "upheld" : "unbanned");
  const [notice, setNotice] = React.useState<NoticeValue>(templateValue(appealReplyTemplate(outcome)));
  const [confirming, setConfirming] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const problem = noticeError("appeal_reply", notice);

  function pick(next: AppealResolution) {
    setOutcome(next);
    setNotice(templateValue(appealReplyTemplate(next)));
  }

  async function send() {
    setPending(true);
    try {
      const res = await adminReplyToAppeal({ appealId, resolution: outcome, notice });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      const mailed = {
        sent: "Reply emailed.",
        no_address: "The reply is recorded, but not emailed: the account has no email address.",
        mail_off: "The reply is recorded, but not emailed: mail isn't set up on this server.",
        failed: "The reply is recorded, but the email couldn't be sent.",
      }[res.notice];
      const lifted =
        res.firebase === "unchanged"
          ? ""
          : res.concurrentChange
            ? " Account restored — but another admin changed its ban at the same moment; check the account's panel."
            : res.firebase === "failed"
              ? " Account restored, but Firebase didn't update — retry it in the account's panel."
              : " Account restored.";
      const clean = res.notice === "sent" && res.firebase !== "failed" && !res.concurrentChange;
      (clean ? toast.success : toast.warning)(`${mailed}${lifted}`);
      setConfirming(false);
      router.refresh();
    } catch {
      toast.error("Something went wrong. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <section aria-labelledby="reply-heading" className="space-y-4 rounded-xl border bg-card p-4">
      <h3 id="reply-heading" className="text-sm font-semibold">
        Reply
      </h3>

      {/* One per line: the side panel is too narrow for three across. */}
      <div role="radiogroup" aria-label="Outcome" className="grid gap-2">
        {APPEAL_RESOLUTIONS.map((r) => {
          const off = r === "upheld" && !suspended;
          return (
            <button
              key={r}
              type="button"
              role="radio"
              aria-checked={outcome === r}
              onClick={() => pick(r)}
              disabled={pending || off}
              className={cn(
                "rounded-lg border px-3 py-2 text-left text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50",
                outcome === r ? "border-foreground bg-accent/60" : "hover:bg-accent/40",
              )}
            >
              <span className="block font-medium">{r === "upheld" ? "Keep the suspension" : APPEAL_RESOLUTION_LABELS[r]}</span>
              <span className="block text-xs text-muted-foreground">{HINTS[r]}</span>
            </button>
          );
        })}
      </div>

      <NoticeComposer
        key={outcome}
        kind="appeal_reply"
        templates={[appealReplyTemplate(outcome)]}
        value={notice}
        onChange={setNotice}
        disabled={pending}
      />

      <div className="flex justify-end border-t pt-4">
        <Button onClick={() => setConfirming(true)} disabled={problem !== null || pending}>
          <Send aria-hidden className="size-4" /> Send reply
        </Button>
      </div>

      <AlertDialog open={confirming} onOpenChange={(o) => !pending && setConfirming(o)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Send this reply?</AlertDialogTitle>
            <AlertDialogDescription>
              {outcome === "upheld"
                ? "They're emailed that the suspension stays. The appeal is marked answered."
                : "The ban is lifted now — they can sign in again — and they're emailed the reply. The appeal is marked answered."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              onClick={(e) => {
                e.preventDefault();
                void send();
              }}
            >
              {pending ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}
              {outcome === "upheld" ? "Send reply" : "Restore and send"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
