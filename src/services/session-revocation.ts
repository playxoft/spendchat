import "server-only";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { afterResponse } from "@/lib/defer";
import { sessionEnded } from "@/lib/errors";
import { lookupSessionsValidFrom, signedInAt, type FirebaseTokenClaims } from "@/lib/firebase-verify";
import { describeError, logger } from "@/lib/logger";

/**
 * Ending every other session when a password changes.
 *
 * Passwords are changed in the browser or on Firebase's hosted reset page, so
 * our server is never told. Firebase does revoke the account's refresh tokens,
 * but an ID token already issued stays valid for up to an hour, and we verify
 * those without asking Google. So on every *fresh* sign-in we ask Firebase
 * from when the account's sessions count (`validSince`) and keep it in
 * `users.sessions_valid_from`, which `resolveUser` checks on every request.
 *
 * A fresh sign-in is enough: changing the password re-issues the changing
 * browser's token with a new `auth_time`, and after a reset the person signs in
 * with the new password. Later refreshes of an older sign-in skip the call.
 *
 * If Google doesn't answer, the sign-in still goes through and we ask again:
 * once after the response, then on the next page load or API call. Until one
 * succeeds, other sessions last until their ID token expires.
 */

/**
 * How recent a sign-in must be to be worth asking Firebase about: nearly an ID
 * token's hour, since that's how long an older session could still matter.
 * Under the hour, so a token about to expire isn't mistaken for a revoked one.
 */
const FRESH_SIGN_IN_SECONDS = 50 * 60;

function isFreshSignIn(claims: FirebaseTokenClaims): boolean {
  return typeof claims.auth_time === "number" && Date.now() / 1000 - claims.auth_time < FRESH_SIGN_IN_SECONDS;
}

/**
 * Record the account's session cutoff from a verified token. False when it
 * couldn't be learned or saved (logged), so the caller can try again. Throws a
 * 401 when this sign-in itself has been ended.
 */
export async function recordSessionCutoff(
  userId: string,
  idToken: string,
  claims: FirebaseTokenClaims,
): Promise<boolean> {
  if (!isFreshSignIn(claims)) return true;
  const signedIn = signedInAt(claims);
  const answer = await lookupSessionsValidFrom(idToken);
  if (!answer) {
    logger.warn("Couldn't ask Firebase which sessions a sign-in ended, so older ones last until their token expires", {
      event: "auth.session_cutoff_unknown",
    });
    return false;
  }
  // Revoked: the exact moment isn't given, only that it's after this sign-in
  // (Firebase counts in whole seconds).
  const validFrom = answer === "revoked" ? new Date(signedIn.getTime() + 1000) : answer;
  let current: Date | null | undefined;
  try {
    const db = getDb();
    // Only ever forward, so a slower, older answer can't bring a session back.
    await db
      .update(users)
      .set({ sessionsValidFrom: validFrom })
      .where(
        and(eq(users.id, userId), or(isNull(users.sessionsValidFrom), lt(users.sessionsValidFrom, validFrom))),
      );
    // Read back: the password may have changed in another tab while we asked,
    // and this sign-in must not be handed new cookies after that.
    const [row] = await db
      .select({ at: users.sessionsValidFrom })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    current = row?.at;
  } catch (err) {
    logger.error(`Saving which sessions a sign-in ended failed: ${describeError(err)}`, {
      event: "auth.session_cutoff_failed",
    });
    if (answer === "revoked") throw sessionEnded();
    return false;
  }
  if (answer === "revoked" || (current && signedIn < current)) throw sessionEnded();
  return true;
}

/** Ask once more after the response, when the first try got no answer. */
export function retrySessionCutoff(userId: string, idToken: string, claims: FirebaseTokenClaims): void {
  afterResponse("session cutoff retry", async () => {
    // Ended meanwhile: the cutoff is saved, so its next request is refused.
    await recordSessionCutoff(userId, idToken, claims).catch(() => {});
  });
}

/** Sign-ins this isolate has an answer for, so an app's burst of calls asks once. */
const asked = new Set<string>();
const ASKED_MAX = 1_000;

/**
 * The same for the REST API, which has no sign-in request of its own: the first
 * call after a sign-in asks, after the response. A failed try is forgotten, so
 * the next call asks again.
 */
export function noteSessionCutoff(userId: string, idToken: string, claims: FirebaseTokenClaims): void {
  if (!isFreshSignIn(claims)) return;
  const key = `${userId}:${claims.auth_time}`;
  if (asked.has(key)) return;
  if (asked.size >= ASKED_MAX) asked.clear();
  asked.add(key);
  afterResponse("session cutoff", async () => {
    // Ended: the cutoff is saved, so its next request is refused.
    const known = await recordSessionCutoff(userId, idToken, claims).catch(() => true);
    if (!known) asked.delete(key);
  });
}
