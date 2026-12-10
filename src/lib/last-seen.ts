import "server-only";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { afterResponse } from "@/lib/defer";
import { describeError, logger } from "@/lib/logger";

/**
 * `users.last_seen_at` — roughly when a person last used SpendChat, for the
 * site admin's monitoring only. Never an access decision, never shown to the
 * person, and never on a request's critical path: it's written after the
 * response, and at most once per `LAST_SEEN_EVERY_MS` per person.
 *
 * Two throttles, so the busy path costs nothing:
 *  - **in the isolate** (`noteLastSeen`): a Map of when this Worker isolate
 *    last scheduled a stamp per person, so most requests schedule nothing;
 *  - **in the UPDATE's own WHERE** (`stampLastSeen`): a row stamped within the
 *    window isn't written again, so other isolates (and the session route)
 *    can't turn a busy person into a write per request either.
 */
export const LAST_SEEN_EVERY_MS = 10 * 60 * 1000;

/** Most people tracked per isolate before the Map is dropped and starts over. */
const MAX_TRACKED = 10_000;

const lastScheduled = new Map<string, number>();

/**
 * Stamp `last_seen_at = now()` unless it was stamped within the window — one
 * UPDATE. A failure is logged and swallowed: "last seen" must never fail or
 * slow the request it rides on.
 */
export async function stampLastSeen(userId: string): Promise<void> {
  try {
    await getDb()
      .update(users)
      .set({ lastSeenAt: sql`now()` })
      .where(
        and(
          eq(users.id, userId),
          or(
            isNull(users.lastSeenAt),
            lt(users.lastSeenAt, sql`now() - interval '${sql.raw(String(LAST_SEEN_EVERY_MS / 1000))} seconds'`),
          ),
        ),
      );
  } catch (err) {
    logger.warn(`Recording when an account was last seen failed: ${describeError(err)}`, {
      event: "last_seen.failed",
      error: err,
    });
  }
}

/**
 * Note that this person is using the app now: schedules `stampLastSeen` to run
 * after the response (`afterResponse`), unless this isolate already did within
 * `LAST_SEEN_EVERY_MS`. Called by the REST API's auth seam on every request
 * and by the session route on every sign-in and hourly refresh.
 */
export function noteLastSeen(userId: string, now: number = Date.now()): void {
  const last = lastScheduled.get(userId);
  if (last !== undefined && now - last < LAST_SEEN_EVERY_MS) return;
  // Bounded: a long-lived isolate serving many people forgets them all at
  // once rather than growing without limit. The DB's WHERE still throttles.
  if (lastScheduled.size >= MAX_TRACKED) lastScheduled.clear();
  lastScheduled.set(userId, now);
  afterResponse("last-seen stamp", () => stampLastSeen(userId));
}

/** Forget the in-isolate throttle — tests only. */
export function resetLastSeenThrottle(): void {
  lastScheduled.clear();
}
