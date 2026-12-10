import Link from "next/link";
import { redirect } from "next/navigation";
import { banGroundLabel } from "@/lib/account-notices";
import { getSessionState } from "@/lib/auth";
import { ACCOUNT_SUSPENDED_MESSAGE } from "@/lib/auth-errors";
import { createMetadata } from "@/lib/seo";
import { groundOfSuspendedSession } from "@/services/account-notices";
import { SuspendedSignOut } from "./suspended-sign-out";

export const dynamic = "force-dynamic";

export const metadata = createMetadata({
  title: "Account suspended",
  description:
    "This SpendChat account has been suspended. We've emailed the details and how to appeal; contact us if you can't find them.",
  path: "/suspended",
  noIndex: true,
});

/**
 * Where a suspended account lands (a site admin's ban): `requireUser` sends
 * the protected routes here, and the browser comes here when the session
 * route answers `account_suspended`.
 *
 * What we tell them (Terms §11): that the account is suspended, the ground
 * when the server can see whose session this is (the session cookie is still
 * there — `requireUser`'s redirect — so `groundOfSuspendedSession` can read
 * it), and that the details and the appeal link are in their email, with
 * /contact as the fallback. Never the admin's private note.
 *
 * Signing out: an account that isn't suspended has no business here, so a
 * live session goes back to the app, and a link to this page must not sign
 * anyone out. The browser is signed out at once only when the server saw a
 * suspended session; with no session at all (the session route clears the
 * cookies of the browser it sends here) the client asks the server about its
 * own Firebase sign-in first (`SuspendedSignOut`).
 */
export default async function SuspendedPage() {
  const state = await getSessionState();
  if (state.status === "active") redirect("/app");
  const confirmed = state.status === "suspended";
  const ground = confirmed ? banGroundLabel(await groundOfSuspendedSession()) : null;

  return (
    <div className="space-y-6 text-center">
      <div className="space-y-3">
        <h1 className="text-2xl font-semibold tracking-tight">Account suspended</h1>
        <p className="text-sm text-muted-foreground">{ACCOUNT_SUSPENDED_MESSAGE}</p>
        {ground ? (
          <p className="rounded-lg border bg-muted/40 px-3 py-2 text-sm">
            <span className="text-muted-foreground">Ground: </span>
            <span className="font-medium">{ground}</span>
          </p>
        ) : null}
        <p className="text-sm text-muted-foreground">
          We&apos;ve emailed you the details and how to appeal. Your data is kept — nothing in your account has been
          deleted. If you can&apos;t find the email,{" "}
          <Link href="/contact" className="font-medium text-foreground underline-offset-4 hover:underline">
            contact us
          </Link>
          .
        </p>
      </div>
      <SuspendedSignOut confirmed={confirmed} />
    </div>
  );
}
