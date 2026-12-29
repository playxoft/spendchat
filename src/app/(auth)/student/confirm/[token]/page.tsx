import { createMetadata } from "@/lib/seo";
import { siteConfig } from "@/lib/site";
import { STUDENT_APPLY_HREF, STUDENT_CONFIRM_HOURS } from "@/lib/students";
import { getStudentLinkState } from "@/services/student-applications";
import { ConfirmStudentEmail } from "./confirm-student-email";

// Reads the database on every visit — never cached.
export const dynamic = "force-dynamic";

/**
 * A tokenised, per-person page: never indexed (`noIndex`; `/student/confirm/`
 * is also disallowed in robots.ts). The canonical is the bare path, so the
 * token is never echoed into the page's metadata.
 */
export const metadata = createMetadata({
  title: "Confirm your student email",
  description: "Confirm the email address you gave for the SpendChat student discount.",
  path: "/student/confirm",
  noIndex: true,
});

/**
 * The page behind the link in a student discount confirmation email. Opening
 * it changes nothing — a mail scanner may follow the link — only the button
 * confirms (`POST /api/student/confirm`). No sign-in needed: the link's secret
 * is what says this person reads the inbox.
 */
export default async function StudentConfirmPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const state = await getStudentLinkState(token);

  if (state.status !== "ok") {
    const expired = state.status === "expired";
    return (
      <div className="space-y-4 text-center">
        <h1 className="text-2xl font-semibold tracking-tight">
          {expired ? "This link has expired" : "This link doesn't work any more"}
        </h1>
        <p className="text-sm text-muted-foreground">
          {expired
            ? `Confirmation links work for ${STUDENT_CONFIRM_HOURS} hours. You can send a new one from SpendChat.`
            : "It may have been used already. Sign in to SpendChat and open Student discount to see where your application is."}
        </p>
        <p className="text-sm">
          <a href={STUDENT_APPLY_HREF} className="font-medium underline-offset-4 hover:underline">
            Open Student discount
          </a>
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <ConfirmStudentEmail token={token} email={state.email} institution={state.institution} proof={state.proof} />
      <p className="text-center text-sm text-muted-foreground">
        This page never asks for your password or payment details. Questions?{" "}
        <a href={`mailto:${siteConfig.supportEmail}`} className="underline-offset-4 hover:underline">
          {siteConfig.supportEmail}
        </a>
      </p>
    </div>
  );
}
