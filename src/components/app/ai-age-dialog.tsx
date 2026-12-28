"use client";

import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { answerAiAge } from "@/actions/settings";
import { AI_MIN_AGE } from "@/lib/ai-age-rules";

export type AiAgeAsk = "ai_age_required" | "ai_age_restricted";

/**
 * What an AI call that the age rule stopped opens (`lib/ai-age.ts`): the
 * one-time "Are you 18 or older?" question, or — for someone who said they're
 * under 18 — why AI is off. Opened from `PlanProvider.reportFailure`, which
 * every AI surface (AI entry, voice, SpendChat AI) already sends failures to.
 */
export function AiAgeDialog({ ask, onClose }: { ask: AiAgeAsk | null; onClose: () => void }) {
  const [pending, startTransition] = React.useTransition();
  const [answeredMinor, setAnsweredMinor] = React.useState(false);
  const restricted = ask === "ai_age_restricted" || answeredMinor;

  function answer(adult: boolean) {
    startTransition(async () => {
      const res = await answerAiAge({ adult });
      if (!res.ok) return void toast.error(res.error);
      if (adult) {
        toast.success("Thanks — AI features are on. Try that again.");
        onClose();
      } else {
        setAnsweredMinor(true);
      }
    });
  }

  return (
    <Dialog
      open={ask !== null}
      onOpenChange={(open) => {
        if (open) return;
        setAnsweredMinor(false);
        onClose();
      }}
    >
      <DialogContent className="sm:max-w-md">
        {restricted ? (
          <>
            <DialogHeader>
              <DialogTitle>AI features are for {AI_MIN_AGE}+</DialogTitle>
              <DialogDescription>
                You told us you&apos;re under {AI_MIN_AGE}, so AI entry, voice entry and SpendChat AI are off. Everything
                else works the same: add, organise and review your money by hand.
              </DialogDescription>
            </DialogHeader>
            <p className="text-sm text-muted-foreground">
              Turned {AI_MIN_AGE}? Change your answer in{" "}
              <Link href="/app/settings/account" className="text-foreground underline underline-offset-4" onClick={onClose}>
                Settings → Account
              </Link>
              .
            </p>
            <DialogFooter>
              <Button
                onClick={() => {
                  setAnsweredMinor(false);
                  onClose();
                }}
              >
                OK
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Are you {AI_MIN_AGE} or older?</DialogTitle>
              <DialogDescription>
                SpendChat&apos;s AI features (AI entry, voice entry and SpendChat AI) are for people {AI_MIN_AGE} and
                older, as our AI provider&apos;s terms require. We ask once; you can change it in Settings → Account.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" disabled={pending} onClick={() => answer(false)}>
                I&apos;m under {AI_MIN_AGE}
              </Button>
              <Button disabled={pending} onClick={() => answer(true)}>
                {pending ? <Loader2 aria-hidden className="animate-spin" /> : null}
                I&apos;m {AI_MIN_AGE} or older
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
