"use client";

import * as React from "react";
import Link from "next/link";
import { CheckCircle2, Loader2 } from "lucide-react";
import { APPEAL_MESSAGE_MAX, APPEAL_MESSAGE_MIN, APPEAL_REPLY_DAYS_TEXT } from "@/lib/account-notices";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

/**
 * The appeal itself: one textarea, posted with the link's token to
 * `POST /api/appeal`. Whatever the server refuses comes back as a sentence
 * written for this page, shown as it is.
 */
export function AppealForm({ token }: { token: string }) {
  const id = React.useId();
  const [message, setMessage] = React.useState("");
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [sent, setSent] = React.useState(false);
  const length = message.trim().length;
  const valid = length >= APPEAL_MESSAGE_MIN && length <= APPEAL_MESSAGE_MAX;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!valid || pending) return;
    setPending(true);
    setError(null);
    try {
      const res = await fetch("/api/appeal", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, message }),
      });
      if (res.ok) {
        setSent(true);
        return;
      }
      const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
      setError(typeof body?.error === "string" ? body.error : "We couldn't send your appeal. Please try again.");
    } catch {
      setError("We couldn't reach SpendChat. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  if (sent) {
    return (
      <div role="status" className="space-y-2 rounded-lg border px-4 py-5 text-center">
        <CheckCircle2 aria-hidden className="mx-auto size-6 text-foreground" />
        <p className="font-medium">We&apos;ve got your appeal</p>
        <p className="text-sm text-muted-foreground">
          A person on our team will review it and reply by email, {APPEAL_REPLY_DAYS_TEXT}. You don&apos;t need to do
          anything else.
        </p>
        <p className="pt-1 text-sm">
          <Link href="/" className="underline-offset-4 hover:underline">
            Back to home
          </Link>
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-message`}>Tell us why you think this was a mistake</Label>
        <Textarea
          id={`${id}-message`}
          value={message}
          onChange={(e) => setMessage(e.target.value.slice(0, APPEAL_MESSAGE_MAX))}
          maxLength={APPEAL_MESSAGE_MAX}
          rows={8}
          required
          disabled={pending}
          placeholder="What happened, from your side. Anything that helps us check — dates, what you were doing."
          aria-describedby={`${id}-count${error ? ` ${id}-error` : ""}`}
        />
        <p id={`${id}-count`} className="flex justify-between text-xs tabular-nums text-muted-foreground">
          <span>{length < APPEAL_MESSAGE_MIN ? `At least ${APPEAL_MESSAGE_MIN} characters` : ""}</span>
          <span>
            {message.length.toLocaleString("en-US")}/{APPEAL_MESSAGE_MAX.toLocaleString("en-US")}
          </span>
        </p>
      </div>
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <Button type="submit" className="w-full" disabled={!valid || pending}>
        {pending ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}
        Send appeal
      </Button>
    </form>
  );
}
