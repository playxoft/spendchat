import Link from "next/link";
import { APPEAL_REPLY_DAYS_TEXT, banGroundLabel } from "@/lib/account-notices";
import { createMetadata } from "@/lib/seo";
import { siteConfig } from "@/lib/site";
import { getAppealLinkState, type AppealLinkState } from "@/services/appeals";
import { AppealForm } from "./appeal-form";

// Reads the database on every visit — never cached.
export const dynamic = "force-dynamic";

/**
 * A tokenised, per-person page: never indexed (`noIndex`; `/appeal/` is also
 * disallowed in robots.ts). The canonical is the bare path, so the token is
 * never echoed into the page's metadata.
 */
export const metadata = createMetadata({
  title: "Appeal a suspension",
  description:
    "Ask SpendChat to review the suspension of your account. A person reads every appeal and replies by email.",
  path: "/appeal",
  noIndex: true,
});

const DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/**
 * The page behind the link in a suspension notice. The person can't sign in,
 * so the signed token in the URL is what says it's them; everything here is
 * decided on the server (`getAppealLinkState`) — a valid link shows the form,
 * anything else a plain explanation with /contact as the way on.
 */
export default async function AppealPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const state = await getAppealLinkState(token);

  if (state.status !== "ok") return <Gone state={state.status} />;

  const ground = banGroundLabel(state.ground);
  return (
    <div className="space-y-6">
      <div className="space-y-2 text-center">
        <h1 className="text-2xl font-semibold tracking-tight">Appeal a suspension</h1>
        <p className="text-sm text-muted-foreground">
          Your SpendChat account was suspended on {DATE.format(new Date(state.suspendedAt))}. A person on our team
          will review your appeal and reply by email, {APPEAL_REPLY_DAYS_TEXT}.
        </p>
      </div>

      <dl className="space-y-2 rounded-lg border bg-muted/40 px-3 py-2.5 text-sm">
        {ground ? (
          <div className="flex flex-wrap gap-x-2">
            <dt className="text-muted-foreground">Ground</dt>
            <dd className="font-medium">{ground}</dd>
          </div>
        ) : null}
        <div className="flex flex-wrap gap-x-2">
          <dt className="text-muted-foreground">Appeal by</dt>
          <dd className="font-medium">{DATE.format(new Date(state.expiresAt))}</dd>
        </div>
        <div>
          <dt className="sr-only">What it means</dt>
          <dd className="text-muted-foreground">
            You can&apos;t sign in while it&apos;s suspended. Your data is kept — nothing has been deleted.
          </dd>
        </div>
      </dl>

      <AppealForm token={token} />

      <p className="text-center text-xs text-muted-foreground">
        This page never asks for your password or payment details. Questions?{" "}
        <a href={`mailto:${siteConfig.supportEmail}`} className="underline-offset-4 hover:underline">
          {siteConfig.supportEmail}
        </a>
      </p>
    </div>
  );
}

const GONE: Record<Exclude<AppealLinkState["status"], "ok">, { title: string; text: string }> = {
  invalid: {
    title: "This link doesn't work",
    text: "We couldn't read this appeal link. Check that you copied all of it from the email, or contact us and we'll help.",
  },
  expired: {
    title: "This link has expired",
    text: "Appeal links work for 30 days. If you still want us to review the decision, contact us.",
  },
  restored: {
    title: "Nothing to appeal",
    text: "This account isn't suspended by this decision any more. If you can't sign in, contact us.",
  },
  open: {
    title: "We have your appeal",
    text: `A person on our team is reviewing it, and we'll reply by email, ${APPEAL_REPLY_DAYS_TEXT}.`,
  },
  answered: {
    title: "We've replied to your appeal",
    text: "Our reply is in your email. If something has changed, reply to that email.",
  },
};

function Gone({ state }: { state: Exclude<AppealLinkState["status"], "ok"> }) {
  const { title, text } = GONE[state];
  return (
    <div className="space-y-4 text-center">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      <p className="text-sm text-muted-foreground">{text}</p>
      <p className="text-sm">
        <Link href="/contact" className="font-medium underline-offset-4 hover:underline">
          Contact us
        </Link>
      </p>
    </div>
  );
}
