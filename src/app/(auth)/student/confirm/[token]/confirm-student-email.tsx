"use client";

import * as React from "react";
import { BadgeCheck, CircleAlert, Hourglass, Loader2, MailCheck } from "lucide-react";
import { STUDENT_APPLY_HREF } from "@/lib/students";
import type { StudentProof } from "@/lib/students";
import { Button } from "@/components/ui/button";
import { CopyCode } from "@/components/student-code";
import type { StudentConfirmResult } from "@/services/student-applications";

/** Upgrade, through sign-in when they aren't signed in on this device. A full page load, into the app. */
const UPGRADE_HREF = `/sign-in?next=${encodeURIComponent("/app/upgrade")}`;

/**
 * The one button that confirms, and what happened: a recognised college email
 * shows its code here (it's emailed to their account too); a photo goes to a
 * person; an address that already had the discount is told so.
 */
export function ConfirmStudentEmail({
  token,
  email,
  account,
  proof,
}: {
  token: string;
  email: string;
  /** The SpendChat account asking, masked. */
  account: string;
  proof: StudentProof;
}) {
  const [pending, setPending] = React.useState(false);
  const [result, setResult] = React.useState<StudentConfirmResult | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  async function confirm() {
    setPending(true);
    setError(null);
    try {
      const res = await fetch("/api/student/confirm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const json = (await res.json().catch(() => null)) as { result?: StudentConfirmResult; error?: string } | null;
      if (!res.ok || !json?.result) {
        setError(json?.error ?? "Couldn't confirm right now. Please try again in a minute.");
        return;
      }
      setResult(json.result);
    } catch {
      setError("Couldn't reach SpendChat. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  if (result?.outcome === "approved") {
    return (
      <div className="space-y-4 text-center">
        <BadgeCheck aria-hidden className="mx-auto size-8 text-emerald-600 dark:text-emerald-400" />
        <h1 className="text-2xl font-semibold tracking-tight">You&apos;re verified</h1>
        <p className="text-sm text-muted-foreground">
          Here&apos;s your one-time code. We&apos;ve also emailed it to the address on your SpendChat account.
        </p>
        <div className="flex justify-center">
          <CopyCode code={result.code} />
        </div>
        <p className="text-sm text-muted-foreground">
          Choose Plus or Pro, {result.billed}, and enter it at checkout. It works once, until {result.validUntil}.
        </p>
        <Button asChild size="lg">
          <a href={UPGRADE_HREF}>Choose a plan</a>
        </Button>
      </div>
    );
  }

  if (result?.outcome === "review") {
    return (
      <div className="space-y-4 text-center">
        <Hourglass aria-hidden className="mx-auto size-8 text-muted-foreground" />
        <h1 className="text-2xl font-semibold tracking-tight">Thanks, your email is confirmed</h1>
        <p className="text-sm text-muted-foreground">
          {proof === "student_id"
            ? `A person on our team checks your student ID within ${result.workingDays} working days and emails you. The photo is deleted as soon as it's checked.`
            : `We're getting your code ready. You'll have it by email within ${result.workingDays} working days, and it shows in SpendChat under Student discount.`}
        </p>
        <p className="text-sm">
          <a href={STUDENT_APPLY_HREF} className="font-medium underline-offset-4 hover:underline">
            Open Student discount
          </a>
        </p>
      </div>
    );
  }

  if (result) {
    const text =
      result.outcome === "rejected"
        ? result.message
        : result.outcome === "expired"
          ? "This link has expired. You can send a new one from SpendChat."
          : "This link doesn't work any more. It may have been used already.";
    return (
      <div className="space-y-4 text-center">
        <CircleAlert aria-hidden className="mx-auto size-8 text-muted-foreground" />
        <h1 className="text-2xl font-semibold tracking-tight">
          {result.outcome === "rejected" ? "We can't give the discount again" : "That didn't work"}
        </h1>
        <p className="text-sm text-muted-foreground">{text}</p>
        <p className="text-sm">
          <a href={STUDENT_APPLY_HREF} className="font-medium underline-offset-4 hover:underline">
            Open Student discount
          </a>
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5 text-center">
      <MailCheck aria-hidden className="mx-auto size-8 text-muted-foreground" />
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">Confirm your student email</h1>
        <p className="text-sm text-muted-foreground">
          Confirm that <strong className="break-all font-medium text-foreground">{email}</strong> is yours, for the
          student discount on the SpendChat account <span className="font-medium text-foreground">{account}</span>.
        </p>
        <p className="text-sm text-muted-foreground">Not your account? Close this page and nothing happens.</p>
      </div>
      {error ? (
        <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <Button size="lg" onClick={confirm} disabled={pending} className="w-full sm:w-auto">
        {pending ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}
        Confirm my email
      </Button>
    </div>
  );
}
