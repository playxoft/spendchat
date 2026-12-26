import "server-only";
import { and, eq, isNull, lte, or, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { accountSuspended, conflict, sessionEnded } from "@/lib/errors";
import { signedInAt, type FirebaseTokenClaims } from "@/lib/firebase-verify";
import { setLogContext } from "@/lib/log-context";
import type { AttributionInput } from "@/lib/attribution";
import type { SessionUser } from "@/lib/auth";

/**
 * Emails are stored lowercased so "one account per email" is case-insensitive
 * (Foo@x.com === foo@x.com). Enforced at the DB by a unique index on
 * `lower(email)` (`users_email_lower_uq`); normalizing here keeps the stored
 * value canonical too. Returns null for missing/blank emails.
 */
function normalizeEmail(email: unknown): string | null {
  return typeof email === "string" && email.trim() ? email.trim().toLowerCase() : null;
}

/** Postgres unique-violation (23505), possibly wrapped by the driver/ORM. */
function isUniqueViolation(err: unknown): boolean {
  for (let e = err, depth = 0; e && depth < 5; e = (e as { cause?: unknown }).cause, depth++) {
    if (typeof e === "object" && (e as { code?: unknown }).code === "23505") return true;
  }
  return false;
}

/** The columns every lookup here returns: the session user, the ban, and the session cutoff. */
const sessionColumns = {
  id: users.id,
  email: users.email,
  name: users.name,
  bannedAt: users.bannedAt,
  sessionsValidFrom: users.sessionsValidFrom,
};

type AccountRow = SessionUser & { bannedAt: Date | null; sessionsValidFrom: Date | null };

/**
 * The account a lookup reached, or a 403 `account_suspended` when a site admin
 * has banned it (`users.banned_at`). Every path out of `resolveUser` comes
 * through here, so no session — web cookie, refresh, or API bearer — can
 * belong to a banned account. The user id is stamped on the request's logs
 * first, so the refusal's own log line says whose it was.
 *
 * A sign-in from before the account's last password change or reset
 * (`users.sessions_valid_from`) is refused the same way, with a 401 — so every
 * other device is out at once, not when its ID token expires up to an hour
 * later. The comparison is Firebase's own: `auth_time` < `validSince`.
 */
function admit(row: AccountRow, claims: FirebaseTokenClaims): SessionUser {
  if (row.bannedAt) {
    setLogContext({ userId: row.id });
    throw accountSuspended();
  }
  if (row.sessionsValidFrom && signedInAt(claims) < row.sessionsValidFrom) {
    setLogContext({ userId: row.id });
    throw sessionEnded();
  }
  return { id: row.id, email: row.email, name: row.name };
}

/**
 * Attach `firebaseUid` to the existing account with this (already normalized)
 * email, returning it — or null when no such account exists. A single UPDATE
 * keyed on `lower(email)` (unique), so concurrent linkers can't duplicate.
 *
 * A banned account is returned (so the caller refuses it) but **not**
 * relinked: the `CASE` keeps its `firebase_uid`, which is the Firebase account
 * the ban disabled. Relinking would move the ban's Firebase lock off the login
 * it was put on, and unbanning would then re-enable the wrong one. The same
 * goes for a sign-in that a password change ended, which is refused too.
 */
async function linkAccountByEmail(
  firebaseUid: string,
  email: string,
  signedIn: Date,
): Promise<AccountRow | null> {
  const db = getDb();
  const [row] = await db
    .update(users)
    .set({
      firebaseUid: sql`case when ${users.bannedAt} is null and (${users.sessionsValidFrom} is null or ${users.sessionsValidFrom} <= ${signedIn.toISOString()}::timestamptz) then ${firebaseUid} else ${users.firebaseUid} end`,
      updatedAt: new Date(),
    })
    .where(sql`lower(${users.email}) = ${email}`)
    .returning(sessionColumns);
  return row ?? null;
}

/**
 * Translate a verified Firebase token into our internal identity.
 *
 * `users.firebase_uid` maps the provider's UID to our own `uuidv7` `id`, which
 * is the value every table stores as `user_id` / `owner_id`. This is the ONLY
 * place the Firebase UID becomes an internal id; both the web session
 * (`getCurrentUser`) and the mobile API (`requireApiUser`) route through here,
 * so nothing downstream ever sees a provider id.
 *
 * Hot path is a single indexed SELECT (returning user). A first-seen user is
 * inserted (with a concurrency-safe upsert). Email/name/image are seeded on
 * insert; they refresh via the session route rather than on every read.
 *
 * `options.acquisition` is the browser's first-touch attribution (see
 * `lib/attribution.ts`, already validated by the session route). It is stored
 * on that first INSERT and nowhere else: an existing or linked account keeps
 * the origin it was created with.
 *
 * Account linking: when a new Firebase UID arrives with a *verified* email that
 * already has an account (e.g. Google sign-in after an email/password sign-up),
 * the UID is linked to that account instead of inserting a duplicate — the
 * `users_email_lower_uq` index would otherwise turn every such sign-in into a
 * 500. Unverified emails never claim an existing account; they get a clear 409.
 */
export type ResolveUserOptions = {
  /** First-touch attribution to store if this sign-in creates the account. */
  acquisition?: AttributionInput | null;
};

export async function resolveUser(
  claims: FirebaseTokenClaims,
  options: ResolveUserOptions = {},
): Promise<SessionUser> {
  const db = getDb();
  const firebaseUid = claims.sub;

  const existing = await db
    .select(sessionColumns)
    .from(users)
    .where(eq(users.firebaseUid, firebaseUid))
    .limit(1);
  if (existing[0]) return admit(existing[0], claims);

  const email = normalizeEmail(claims.email);
  const name = (claims.name as string | undefined) ?? null;
  const image = (claims.picture as string | undefined) ?? null;
  const emailVerified = claims.email_verified === true;

  // Same email, different provider: link rather than insert a duplicate.
  if (email && emailVerified) {
    const linked = await linkAccountByEmail(firebaseUid, email, signedInAt(claims));
    if (linked) return admit(linked, claims);
  }

  // First sign-in: create the row. onConflictDoUpdate keeps it safe if two
  // concurrent requests race to insert the same new user.
  try {
    const [row] = await db
      .insert(users)
      .values({ firebaseUid, email, name, image, acquisition: options.acquisition ?? null })
      .onConflictDoUpdate({ target: users.firebaseUid, set: { updatedAt: new Date() } })
      .returning(sessionColumns);
    return admit(row!, claims);
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    // The email index rejected the insert: either we lost a race with a
    // concurrent first sign-in (retry the link), or the email is unverified
    // and already belongs to an account it must not claim.
    if (email && emailVerified) {
      const linked = await linkAccountByEmail(firebaseUid, email, signedInAt(claims));
      if (linked) return admit(linked, claims);
    }
    throw conflict("This email is already registered with a different sign-in method");
  }
}

/**
 * Would signing in with these claims reach an existing SpendChat account —
 * by its Firebase UID, or by a verified email that `resolveUser` would link —
 * rather than create a new one? Asked by the session route before it creates
 * an account for a sign-in that hasn't accepted the terms yet. Firebase's own
 * "new user" flag can't answer this: a Google login can already exist in
 * Firebase with no SpendChat account behind it (one deleted here whose login
 * stayed, or an unfinished email sign-up it was linked to).
 */
export async function accountExistsFor(claims: FirebaseTokenClaims): Promise<boolean> {
  const db = getDb();
  const [byUid] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.firebaseUid, claims.sub))
    .limit(1);
  if (byUid) return true;
  const email = normalizeEmail(claims.email);
  if (!email || claims.email_verified !== true) return false;
  const [byEmail] = await db
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.email}) = ${email}`)
    .limit(1);
  return Boolean(byEmail);
}

/**
 * Refresh the mutable profile fields from a fresh token (called on sign-in and
 * on every hourly session refresh). Returns our internal user id for the
 * account, or null when no row exists yet (a brand-new user's row is created
 * lazily on first `getCurrentUser`). The id comes from the UPDATE's `RETURNING`,
 * so there's no extra query — the caller uses it to attribute the request in logs.
 *
 * `email` is always kept in step with the provider (it's the login identity).
 * `name`/`image` are only *seeded* from the token — `coalesce(existing, claim)`
 * keeps whatever the user already has, so an edited username or an uploaded
 * avatar (`users.image` pointing at our R2 bucket) survives the hourly refresh
 * instead of being overwritten by the Google `name`/`picture` claim. The very
 * first seed still happens: `resolveUser` sets them on the initial INSERT.
 *
 * A banned account is refused here too (403 `account_suspended`) — the
 * session route takes this path instead of `resolveUser` for every existing
 * account, so it's the gate there. So is a sign-in that a password change ended
 * (401). Its row is **not** rewritten: the UPDATE
 * only matches unbanned rows, so a suspended account keeps the email/name it
 * had when it was banned (what the ban and any appeal refer to). When the
 * UPDATE matches nothing, one more lookup tells "banned" or "ended" (refused) from "no
 * row yet" (null) — only on that rare path, so the hot refresh stays one query.
 */
export async function syncUserProfile(claims: FirebaseTokenClaims): Promise<string | null> {
  const db = getDb();
  const name = (claims.name as string | undefined) ?? null;
  const image = (claims.picture as string | undefined) ?? null;
  const [row] = await db
    .update(users)
    .set({
      email: normalizeEmail(claims.email),
      name: sql`coalesce(${users.name}, ${name})`,
      image: sql`coalesce(${users.image}, ${image})`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(users.firebaseUid, claims.sub),
        isNull(users.bannedAt),
        or(isNull(users.sessionsValidFrom), lte(users.sessionsValidFrom, signedInAt(claims))),
      ),
    )
    .returning(sessionColumns);
  if (row) return admit(row, claims).id;
  const [held] = await db
    .select(sessionColumns)
    .from(users)
    .where(eq(users.firebaseUid, claims.sub))
    .limit(1);
  return held ? admit(held, claims).id : null;
}
