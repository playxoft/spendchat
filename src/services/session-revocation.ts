import "server-only";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { afterResponse } from "@/lib/defer";
import { sessionEnded } from "@/lib/errors";
import { lookupSessionsValidFrom, type FirebaseTokenClaims } from "@/lib/firebase-verify";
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
 * with the new password. Older tokens skip the call, so the hourly refresh and
 * ordinary page loads cost nothing extra.
 *
 * If Google doesn't answer, the sign-in still goes through: other sessions then
 * end when their ID token expires, as they did before this existed.
 */

/** How recent a sign-in must be to be worth asking Firebase about. */
const FRESH_SIGN_IN_SECONDS = 10 * 60;

function isFreshSignIn(claims: FirebaseTokenClaims): boolean {
  return typeof claims.auth_time === "number" && Date.now() / 1000 - claims.auth_time < FRESH_SIGN_IN_SECONDS;
}

/**
 * Record the account's session cutoff from a verified token. Throws a 401 when
 * Firebase says the token itself has been revoked; any other failure is logged.
 */
export async function recordSessionCutoff(
  userId: string,
  idToken: string,
  claims: FirebaseTokenClaims,
): Promise<void> {
  if (!isFreshSignIn(claims)) return;
  const validFrom = await lookupSessionsValidFrom(idToken);
  if (validFrom === "revoked") throw sessionEnded();
  if (!validFrom) {
    logger.warn("Couldn't ask Firebase which sessions a sign-in ended, so older ones last until their token expires", {
      event: "auth.session_cutoff_unknown",
    });
    return;
  }
  try {
    // Only ever forward, so a slower, older answer can't bring a session back.
    await getDb()
      .update(users)
      .set({ sessionsValidFrom: validFrom })
      .where(
        and(eq(users.id, userId), or(isNull(users.sessionsValidFrom), lt(users.sessionsValidFrom, validFrom))),
      );
  } catch (err) {
    logger.error(`Saving which sessions a sign-in ended failed: ${describeError(err)}`, {
      event: "auth.session_cutoff_failed",
    });
  }
}

/** Sign-ins this isolate has already asked about, so an app's burst of calls asks once. */
const asked = new Set<string>();
const ASKED_MAX = 1_000;

/**
 * The same for the REST API, which has no sign-in request of its own: the first
 * call after a sign-in asks, after the response.
 */
export function noteSessionCutoff(userId: string, idToken: string, claims: FirebaseTokenClaims): void {
  if (!isFreshSignIn(claims)) return;
  const key = `${userId}:${claims.auth_time}`;
  if (asked.has(key)) return;
  if (asked.size >= ASKED_MAX) asked.clear();
  asked.add(key);
  afterResponse("session cutoff", async () => {
    // A revoked token is refused by its next request once the cutoff is known.
    await recordSessionCutoff(userId, idToken, claims).catch(() => {});
  });
}
