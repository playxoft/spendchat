"use client";

import { useEffect } from "react";
import { onIdTokenChanged } from "firebase/auth";
import { getFirebaseAuth, isSuspendedResponse, trackBridgeRequest } from "@/lib/firebase";
import { SUSPENDED_PATH, isFirebaseUserDisabled } from "@/lib/auth-errors";
import { notifyHandoffChange } from "@/lib/app-redirect";
import { clearStoredAttribution, readStoredAttribution } from "@/lib/attribution";

/**
 * Keeps the server's `__session` cookie in sync with Firebase's client-side
 * auth. Fires on sign-in, on the ~hourly ID-token refresh, and on sign-out:
 *   - signed in  → POST the fresh ID token to `/api/auth/session` (sets cookie)
 *   - signed out → DELETE `/api/auth/session` (clears cookie)
 * Mounted once in the root layout so every route keeps the cookie current.
 *
 * A suspended account (403 `account_suspended` — the server has already
 * cleared its cookies) is sent to `/suspended`, which signs Firebase out. Not
 * when it's already there (that page's own load posts here too), and not from
 * an appeal page (`/appeal/<token>`): a suspended person opening the link from
 * their notice in a browser still signed in must be able to send the appeal.
 */
export function AuthBridge() {
  useEffect(() => {
    const unsub = onIdTokenChanged(getFirebaseAuth(), async (user) => {
      try {
        if (user) {
          const idToken = await user.getIdToken();
          const res = await trackBridgeRequest(fetch("/api/auth/session", {
            method: "POST",
            headers: { "content-type": "application/json" },
            // The refresh token lets the server re-mint ID tokens for a month,
            // so the user isn't logged out an hour after closing the app.
            body: JSON.stringify({
              idToken,
              refreshToken: user.refreshToken,
              // Used only if this sign-in creates the account (lib/attribution.ts).
              attribution: readStoredAttribution(),
              // The bridge only keeps existing accounts signed in; it never
              // creates one. It runs on the sign-in page too, where it would
              // otherwise race the Google button and make the account before
              // the person has agreed to the terms. A new account gets a 428
              // here and is created by the sign-in flow's own `syncSession`.
              askTermsIfNew: true,
            }),
          }));
          // Sent once; forget it so the hourly refresh doesn't carry it again.
          // (A 428 keeps it for the sign-in flow's own request.)
          if (res.ok) clearStoredAttribution();
          else if (
            window.location.pathname !== SUSPENDED_PATH &&
            !window.location.pathname.startsWith("/appeal/") &&
            (await isSuspendedResponse(res))
          ) {
            window.location.replace(SUSPENDED_PATH);
            return;
          }
        } else {
          await fetch("/api/auth/session", { method: "DELETE" });
        }
        // Those two requests are what set and clear the landing page's session
        // hint, server-side — nothing in the browser can see that write. Say so
        // here, or `/` renders its handoff against a hint that arrived after it
        // last looked, and only a reload would fix it (in either direction: a
        // card that never appears, or one still offering the app after sign-out).
        notifyHandoffChange();
      } catch (err) {
        // A login disabled by a suspension makes the SDK's own token refresh
        // fail with `auth/user-disabled`: show the suspended page (which signs
        // the browser out) rather than leaving a session that can't refresh.
        if (
          isFirebaseUserDisabled(err) &&
          window.location.pathname !== SUSPENDED_PATH &&
          !window.location.pathname.startsWith("/appeal/")
        ) {
          window.location.replace(SUSPENDED_PATH);
        }
        // Otherwise a transient network error — the next token change re-syncs.
      }
    });
    return () => unsub();
  }, []);

  return null;
}
