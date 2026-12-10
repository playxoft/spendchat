"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { signOut } from "firebase/auth";
import { Button } from "@/components/ui/button";
import { clearSession, getFirebaseAuth, syncSession } from "@/lib/firebase";
import { isFirebaseUserDisabled } from "@/lib/auth-errors";

/**
 * Signs this browser out of a suspended account — out of Firebase (so
 * `AuthBridge` stops re-posting a token the server will refuse) and out of
 * the server's session cookies — then offers a way on. "Use another account"
 * waits for that, so the sign-in page it opens finds nobody signed in.
 *
 * `confirmed`: the server saw this browser's session belong to a suspended
 * account, so sign out straight away. Otherwise the server saw no session,
 * and this page may just have been opened from a link: a browser still signed
 * in to Firebase asks the server about that account first, and is signed out
 * only if the answer is "suspended" (or Firebase itself says the account is
 * disabled). An account in good standing goes back to the app instead.
 */
export function SuspendedSignOut({ confirmed }: { confirmed: boolean }) {
  const [signedOut, setSignedOut] = useState(false);

  useEffect(() => {
    let live = true;
    const done = () => {
      if (live) setSignedOut(true);
    };
    const signOutHere = async () => {
      // Each step on its own: a failure in one mustn't skip the other.
      await signOut(getFirebaseAuth()).catch(() => {});
      await clearSession().catch(() => {});
    };

    void (async () => {
      if (confirmed) {
        await signOutHere();
        return done();
      }
      const auth = getFirebaseAuth();
      await auth.authStateReady().catch(() => {});
      if (!auth.currentUser) return done();
      let answer: Awaited<ReturnType<typeof syncSession>> | "disabled";
      try {
        // Never creates an account: a Firebase user with none gets a 428 here, not a new account.
        answer = await syncSession({ askTermsIfNew: true });
      } catch (err) {
        // A refresh Firebase refuses because the account is disabled is the ban's other lock.
        answer = isFirebaseUserDisabled(err) ? "disabled" : "failed";
      }
      if (answer === "suspended" || answer === "disabled") {
        await signOutHere();
        return done();
      }
      if (answer === "ok") {
        window.location.replace("/app");
        return;
      }
      done();
    })();
    return () => {
      live = false;
    };
  }, [confirmed]);

  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:justify-center">
      <Button asChild variant="outline">
        <Link href="/">Back to home</Link>
      </Button>
      {signedOut ? (
        <Button asChild variant="ghost">
          <Link href="/sign-in">Use another account</Link>
        </Button>
      ) : (
        <p className="self-center text-sm text-muted-foreground" aria-live="polite">
          Signing you out…
        </p>
      )}
    </div>
  );
}
