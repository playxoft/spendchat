"use client";

import * as React from "react";
import { toast } from "sonner";
import { Check, Loader2, X } from "lucide-react";
import { adminApproveStudent, adminRejectStudent } from "@/actions/students";
import {
  STUDENT_ADMIN_REJECT_REASONS,
  STUDENT_REJECT_NOTE_MAX,
  STUDENT_REJECT_REASONS,
  type StudentProof,
  type StudentRejectReason,
} from "@/lib/students";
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
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

/**
 * Approve (makes the code at the provider, records the student, emails the
 * code) or turn down (a reason they're told, an optional note) a waiting
 * application. Both delete the photo and are in the admin activity log.
 */
export function StudentActions({ id, proof }: { id: string; proof: StudentProof }) {
  const [pending, startTransition] = React.useTransition();
  const [rejecting, setRejecting] = React.useState(false);
  const [reason, setReason] = React.useState<StudentRejectReason>("unreadable");
  const [note, setNote] = React.useState("");

  function approve() {
    startTransition(async () => {
      const res = await adminApproveStudent(id);
      if (!res.ok) toast.error(res.error);
      else toast.success("Approved — the code is made and emailed");
    });
  }

  function reject() {
    startTransition(async () => {
      const res = await adminRejectStudent(id, { reason, note: note.trim() || undefined });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success("Turned down — they've been emailed why");
      setRejecting(false);
    });
  }

  return (
    <section className="space-y-3 rounded-xl border p-4">
      <h3 className="text-sm font-semibold">Decide</h3>
      {rejecting ? (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor={`reason-${id}`}>Reason they&apos;re told</Label>
            <select
              id={`reason-${id}`}
              value={reason}
              onChange={(e) => setReason(e.target.value as StudentRejectReason)}
              className="h-9 w-full rounded-md border bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              {STUDENT_ADMIN_REJECT_REASONS.map((r) => (
                <option key={r} value={r}>
                  {STUDENT_REJECT_REASONS[r]}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`note-${id}`}>Note to them (optional)</Label>
            <Textarea
              id={`note-${id}`}
              value={note}
              maxLength={STUDENT_REJECT_NOTE_MAX}
              onChange={(e) => setNote(e.target.value)}
              rows={3}
              placeholder="For example: the date on the card has passed — a photo of this year's card works."
            />
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => setRejecting(false)}>
              Cancel
            </Button>
            <Button type="button" variant="destructive" size="sm" disabled={pending} onClick={reject}>
              {pending ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <X aria-hidden className="size-4" />}
              Turn down and email them
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button type="button" size="sm" disabled={pending}>
                {pending ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <Check aria-hidden className="size-4" />}
                Approve
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Approve this student?</AlertDialogTitle>
                <AlertDialogDescription>
                  {proof === "student_id"
                    ? "This makes their one-time 40% code at the payment provider, records them (once per person) and emails the code. The photo is deleted."
                    : "Their college email was confirmed but the code couldn't be made on its own. This makes it now, records them and emails it."}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={approve}>Approve and send the code</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => setRejecting(true)}>
            <X aria-hidden className="size-4" /> Turn down
          </Button>
        </div>
      )}
    </section>
  );
}
