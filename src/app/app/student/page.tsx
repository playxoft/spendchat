import type { Metadata } from "next";
import Link from "next/link";
import { BadgeCheck, CircleAlert, GraduationCap, Hourglass, MailCheck } from "lucide-react";
import { requireUser } from "@/lib/auth";
import { PERIOD_LABEL, STUDENT_DISCOUNT_MONTHS, studentOffer } from "@/lib/pricing";
import {
  STUDENT_CODE_VALID_DAYS,
  STUDENT_CONFIRM_HOURS,
  STUDENT_MIN_AGE,
  STUDENT_PHOTO_MAX_DAYS,
  STUDENT_REJECT_REASONS,
  STUDENT_REPLY_WORKING_DAYS,
} from "@/lib/students";
import { AccountControls } from "@/components/app/account-controls";
import { Button } from "@/components/ui/button";
import { getStudentStatus, type MyStudentApplication, type StudentStatus } from "@/services/student-applications";
import { CopyCode } from "@/components/student-code";
import { ChangeCodePeriod, StudentApplyForm, WithdrawButton } from "./_components/student-apply";

export const dynamic = "force-dynamic";

// Private app page (robots-disallowed under /app) — a title is all it needs.
export const metadata: Metadata = { title: "Student discount" };

const DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const DATE_TIME = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  hour: "numeric",
  minute: "2-digit",
  timeZone: "UTC",
  timeZoneName: "short",
});

/** Whether the form shows, given where they are. */
function canApply(s: StudentStatus): boolean {
  if (s.underAge || s.verifiedAt) return false;
  const a = s.application;
  if (!a) return true;
  if (a.status === "rejected") return a.rejectReason !== "already_used";
  return a.status === "awaiting_email" || a.status === "expired" || a.status === "withdrawn";
}

/**
 * The student discount, signed in (`/student` links here through sign-in):
 * where their application is — waiting for the email link, being checked,
 * approved with the code, or turned down and why — and the form to apply
 * (`StudentApplyForm` → `POST /api/student/apply`). Everything is decided in
 * `services/student-applications.ts`.
 */
export default async function StudentApplyPage() {
  const user = await requireUser();
  const status = await getStudentStatus(user.id);
  const open = canApply(status);
  const waiting = status.application?.status === "awaiting_email";

  return (
    <div className="mx-auto max-w-3xl px-4 pb-16 pt-6">
      <div className="flex items-start justify-between gap-4">
        <header className="max-w-2xl">
          <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <GraduationCap aria-hidden className="size-4" /> For students {STUDENT_MIN_AGE}+
          </p>
          <h1 className="mt-2 text-balance text-2xl font-semibold tracking-tight sm:text-3xl">Student discount</h1>
          <p className="mt-2 text-pretty text-muted-foreground">
            {studentOffer()} Plus or Pro for {STUDENT_DISCOUNT_MONTHS} months, whichever way you pay. Once per person.
          </p>
        </header>
        <AccountControls />
      </div>

      <div className="mt-8 space-y-8">
        <StatusCard status={status} />

        {open ? (
          waiting ? (
            <details className="group rounded-xl border bg-card">
              <summary className="cursor-pointer list-none px-5 py-4 text-sm font-medium [&::-webkit-details-marker]:hidden">
                Wrong address, or no email after a few minutes? Send it again
              </summary>
              <div className="border-t px-5 py-5">
                <StudentApplyForm defaultName={status.name} defaultEmail={status.application?.email ?? null} />
              </div>
            </details>
          ) : (
            <section aria-labelledby="apply" className="rounded-xl border bg-card p-5 sm:p-6">
              <h2 id="apply" className="text-lg font-semibold tracking-tight">
                {status.application ? "Apply again" : "Apply for your code"}
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Use your college email and we can usually approve you straight away. No college email? Add a photo of
                your student ID and a person checks it within {STUDENT_REPLY_WORKING_DAYS} working days.
              </p>
              <div className="mt-5">
                <StudentApplyForm defaultName={status.name} defaultEmail={null} />
              </div>
            </section>
          )
        ) : null}

        <HowItWorks />
      </div>
    </div>
  );
}

function StatusCard({ status }: { status: StudentStatus }) {
  const a = status.application;

  if (status.underAge) {
    return (
      <Card icon={CircleAlert} title={`The student discount is for people ${STUDENT_MIN_AGE} or older`}>
        You told us you&apos;re under {STUDENT_MIN_AGE}, so you can&apos;t apply. Everything on the Free plan works the
        same for you.
      </Card>
    );
  }

  if (a?.status === "approved" && a.code) return <Approved application={a} />;

  if (status.verifiedAt) {
    return (
      <Card icon={BadgeCheck} title="You've had the student discount" tone="good">
        You were verified on {DATE.format(new Date(status.verifiedAt))}. It&apos;s once per person, so it can&apos;t be
        given again. Your code is in the email we sent you.
      </Card>
    );
  }

  if (!a) return null;

  switch (a.status) {
    case "awaiting_email":
      // Between the link running out and the daily clean-up, say so rather than show a past time.
      if (a.linkExpired) {
        return (
          <Card icon={CircleAlert} title="Your confirmation link has expired" tone="warn">
            The link we sent to <strong className="break-all font-medium text-foreground">{a.email}</strong> wasn&apos;t
            clicked within {STUDENT_CONFIRM_HOURS} hours. Send it again below.
          </Card>
        );
      }
      return (
        <Card icon={MailCheck} title="Check your inbox" action={<WithdrawButton />}>
          We sent a link to <strong className="break-all font-medium text-foreground">{a.email}</strong>. Click it to
          confirm the address is yours
          {a.linkExpiresAt ? <> — it works until {DATE_TIME.format(new Date(a.linkExpiresAt))}</> : null}. Can&apos;t
          find it? Check your spam folder.
        </Card>
      );
    case "in_review": {
      const to = status.accountEmail ? (
        <>
          {" "}at <strong className="break-all font-medium text-foreground">{status.accountEmail}</strong>, the email on
          your SpendChat account
        </>
      ) : null;
      // A confirmed college email lands here only when its code couldn't be made
      // there and then; the daily job keeps trying, and an admin can approve it.
      return a.proof === "college_email" ? (
        <Card icon={Hourglass} title="Your email is confirmed — your code is on its way" action={<WithdrawButton />}>
          We couldn&apos;t make your code just now, so we&apos;ll keep trying and email it to you{to} as soon as
          it&apos;s ready, usually within a day. It will show on this page too.
        </Card>
      ) : (
        <Card icon={Hourglass} title="We're checking your student ID" action={<WithdrawButton />}>
          A person on our team checks it within {STUDENT_REPLY_WORKING_DAYS} working days and emails you{to}. Your photo
          is deleted as soon as it&apos;s checked. Found your college email? Withdraw this and apply with it instead.
        </Card>
      );
    }
    case "rejected":
      return (
        <Card icon={CircleAlert} title="We couldn't approve your last application" tone="warn">
          <span className="block">{STUDENT_REJECT_REASONS[a.rejectReason ?? "other"]}</span>
          {a.rejectNote ? (
            <span className="mt-2 block whitespace-pre-wrap break-words">A note from our team: {a.rejectNote}</span>
          ) : null}
          {a.rejectReason !== "already_used" ? (
            <span className="mt-2 block">You&apos;re welcome to apply again below.</span>
          ) : null}
        </Card>
      );
    case "expired":
      return (
        <Card icon={CircleAlert} title="Your last application expired" tone="warn">
          {a.confirmed
            ? `We couldn't check it in time, sorry. Photos are never kept longer than ${STUDENT_PHOTO_MAX_DAYS} days.`
            : `Its confirmation link wasn't clicked within ${STUDENT_CONFIRM_HOURS} hours.`}{" "}
          Apply again below.
        </Card>
      );
    case "withdrawn":
    case "approved":
      return null;
  }
}

function Approved({ application: a }: { application: MyStudentApplication }) {
  const validUntil = a.decidedAt
    ? DATE.format(new Date(new Date(a.decidedAt).getTime() + STUDENT_CODE_VALID_DAYS * 86_400_000))
    : null;
  return (
    <section aria-labelledby="your-code" className="rounded-xl border border-emerald-600/30 bg-emerald-600/5 p-5 sm:p-6">
      <h2 id="your-code" className="flex items-center gap-2 text-lg font-semibold tracking-tight">
        <BadgeCheck aria-hidden className="size-5 text-emerald-600 dark:text-emerald-400" /> You&apos;re verified
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Your one-time code: {studentOffer()} Plus or Pro, {PERIOD_LABEL[a.period].billed}, for {STUDENT_DISCOUNT_MONTHS}{" "}
        months.
      </p>
      <div className="mt-4">
        <CopyCode code={a.code!} />
      </div>
      <p className="mt-4 text-sm text-muted-foreground">
        Pick Plus or Pro, choose {PERIOD_LABEL[a.period].billed} at checkout, and enter the code there.
        {validUntil ? ` It works once, until ${validUntil}.` : " It works once."}
      </p>
      <Button asChild className="mt-4">
        <Link href="/app/upgrade">Choose a plan</Link>
      </Button>
      <ChangeCodePeriod current={a.period} />
    </section>
  );
}

function Card({
  icon: Icon,
  title,
  tone,
  action,
  children,
}: {
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  title: string;
  tone?: "good" | "warn";
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section
      className={
        tone === "good"
          ? "rounded-xl border border-emerald-600/30 bg-emerald-600/5 p-5"
          : tone === "warn"
            ? "rounded-xl border border-amber-500/30 bg-amber-500/5 p-5"
            : "rounded-xl border bg-muted/30 p-5"
      }
    >
      <h2 className="flex items-center gap-2 font-semibold tracking-tight">
        <Icon aria-hidden className="size-5 shrink-0 text-muted-foreground" /> {title}
      </h2>
      <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{children}</p>
      {action ? <div className="mt-3">{action}</div> : null}
    </section>
  );
}

function HowItWorks() {
  return (
    <section aria-labelledby="how" className="text-sm text-muted-foreground">
      <h2 id="how" className="font-medium text-foreground">
        How it works
      </h2>
      <ol className="mt-2 list-decimal space-y-1.5 pl-5 marker:text-muted-foreground/60">
        <li>Fill in the form. We email a link to the address you give.</li>
        <li>Click the link within {STUDENT_CONFIRM_HOURS} hours to confirm it&apos;s yours.</li>
        <li>
          A college email we recognise gets its code straight away. An ID photo is checked by a person within{" "}
          {STUDENT_REPLY_WORKING_DAYS} working days, then deleted.
        </li>
        <li>
          Enter the code at checkout. It works once, on Plus or Pro, and stays with you if you switch between them.
          Picked the wrong billing period? You can switch your code before you use it.
        </li>
      </ol>
      <p className="mt-3">
        The full rules are on the{" "}
        <a href="/student" className="text-foreground underline underline-offset-4">
          student discount page
        </a>
        .
      </p>
    </section>
  );
}
