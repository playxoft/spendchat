import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { accountAppeals, users } from "@/db/schema";
import type { BanGround } from "@/lib/account-notices";
import { assertAdmin, isAdminEmail } from "@/lib/admin";
import { parseOrThrow } from "@/lib/api-response";
import { badRequest, conflict, notFound, validationError } from "@/lib/errors";
import { getFirebaseUserDisabled, setFirebaseUserDisabled, type FirebaseUserState } from "@/lib/firebase-admin";
import { describeError, logger } from "@/lib/logger";
import { audit } from "@/services/admin";
import {
  assertNoticeFits,
  banGroundSchema,
  deliverNotice,
  noticeInputSchema,
  recordNotice,
  type NoticeEmailStatus,
  type NoticeInput,
} from "@/services/account-notices";

/**
 * Banning, unbanning and warning an account, for site admins (`/admin/users/<id>`).
 * A ban is two locks, applied together:
 *  1. **Database** — `users.banned_at` (+ `ban_ground`, the ground the person
 *     is told, and `ban_reason`, the admin's private note). `resolveUser`
 *     refuses a banned account on every session path, so this alone stops the
 *     web app and the REST API at once.
 *  2. **Firebase** — the Firebase account is disabled and its refresh tokens
 *     revoked (Identity Toolkit `accounts:update`, `lib/firebase-admin.ts`), so
 *     the person can't sign in or mint new tokens. Needs `FIREBASE_SERVICE_ACCOUNT`;
 *     unset = `not_configured`, and the database lock still holds.
 * Unban reverses both and clears the ground and the note. Nothing else in the
 * account is deleted or changed. Site admins (`ADMIN_EMAILS`) and the caller
 * themselves can't be banned or warned.
 *
 * **We tell the person** (Terms §11/§18.2): a ban, an unban and a warning can
 * each carry a notice (`services/account-notices.ts`) — recorded in
 * `account_notices` in the same transaction as the change, emailed after it
 * commits. A suspension notice carries the appeal link (`services/appeals.ts`).
 *
 * Every change is written to `admin_audit_log` in the same transaction; its
 * details are the ground and the template key, never the words or the note.
 *
 * The database is the source of truth: it commits first, and the Firebase call
 * and the email after it can only report how they went — never undo the ban or
 * throw — so an admin sees the half that didn't take and can push it again
 * (`syncFirebaseBan`). Repeating a ban with the same ground and note changes,
 * records and sends nothing; a new ground or note updates them (audited, and
 * emailed when a notice is given) but keeps the original `banned_at`. Unbanning
 * an account that isn't banned does nothing at all.
 */

type Admin = { id: string; email: string | null };
type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

/** What Firebase says about the account after the call. */
export type FirebaseBanState = "disabled" | "enabled" | "not_configured" | "no_account" | "failed";

export type BanResult = {
  bannedAt: string | null;
  /** `unchanged`: nothing needed doing, so Firebase wasn't called. */
  firebase: FirebaseBanState | "unchanged";
  /** How the notice's email went; null when no notice was sent. */
  notice: NoticeEmailStatus | null;
};

export type BanUserInput = {
  userId: string;
  ground: BanGround;
  /** The private note — site admins only. */
  reason: string;
  /** The suspension notice to email; null = don't tell them by email. */
  notice: NoticeInput | null;
};

export type UnbanUserInput = {
  userId: string;
  /** Null or left out = restore quietly. */
  notice?: NoticeInput | null;
  /** The notice is a warning ("Restore with a warning"). */
  warning?: boolean;
};

export type WarnUserInput = { userId: string; ground: BanGround; notice: NoticeInput };

export type WarnResult = { notice: NoticeEmailStatus };

const userIdSchema = z.string().uuid("That account id isn't valid");
const banSchema = z.object({
  userId: userIdSchema,
  ground: banGroundSchema,
  reason: z
    .string({ error: "Add a private note for the other admins" })
    .trim()
    .min(1, "Add a private note for the other admins")
    .max(500, "Keep the note under 500 characters"),
  // Required, even as null: a ban without a notice is a choice, not an omission.
  notice: noticeInputSchema.nullable(),
});
const unbanSchema = z.object({
  userId: userIdSchema,
  notice: noticeInputSchema.nullable().optional().default(null),
  warning: z.boolean().optional().default(false),
});
const warnSchema = z.object({
  userId: userIdSchema,
  ground: banGroundSchema,
  notice: noticeInputSchema,
});

function toBanState(state: FirebaseUserState): FirebaseBanState {
  return state === "not_found" ? "no_account" : state;
}

/**
 * Make the Firebase account match the ban. Runs after the database committed,
 * so it never throws — whatever goes wrong is `failed`, and the database ban
 * holds either way.
 */
export async function applyToFirebase(
  targetUserId: string,
  firebaseUid: string,
  banned: boolean,
): Promise<FirebaseBanState> {
  let state: FirebaseBanState;
  try {
    state = toBanState(await setFirebaseUserDisabled(firebaseUid, banned));
  } catch (err) {
    logger.warn(`Couldn't ${banned ? "disable" : "re-enable"} the account in Firebase: ${describeError(err)}`, {
      event: "admin.ban_firebase_error",
      targetUserId,
      banned,
    });
    return "failed";
  }
  if (state === "failed") {
    logger.warn(
      `The account's ${banned ? "ban" : "unban"} is saved, but Firebase didn't take it; an admin can sync it again`,
      { event: "admin.ban_firebase_failed", targetUserId, banned },
    );
  }
  return state;
}

/** The account row the ban functions work on, locked for the rest of the transaction. */
async function lockAccount(tx: Tx, userId: string) {
  const [row] = await tx
    .select({
      id: users.id,
      email: users.email,
      firebaseUid: users.firebaseUid,
      bannedAt: users.bannedAt,
      banReason: users.banReason,
      banGround: users.banGround,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)
    .for("update");
  if (!row) throw notFound("No account with that id");
  return row;
}

/**
 * Lift the ban on a locked, banned account inside the caller's transaction:
 * clear the ban, its ground and its note, close any open appeal (it's moot
 * now), and audit it. The caller sends the notice and re-enables Firebase
 * after commit. Shared by `unbanUser` and the appeal outcomes.
 */
export async function clearBan(
  tx: Tx,
  admin: Admin,
  userId: string,
  details: { ground: string | null; templateKey: string | null },
): Promise<void> {
  const now = new Date();
  await tx
    .update(users)
    .set({ bannedAt: null, banReason: null, banGround: null, updatedAt: now })
    .where(eq(users.id, userId));
  await tx
    .update(accountAppeals)
    .set({ status: "closed", resolution: "unbanned", updatedAt: now })
    .where(and(eq(accountAppeals.userId, userId), eq(accountAppeals.status, "open")));
  await audit(tx, admin, "user.unban", { targetUserId: userId }, details);
}

/** Ban: DB first (with its notice and audit row, in one transaction), then Firebase, then the email. */
export async function banUser(admin: Admin, input: unknown): Promise<BanResult> {
  assertAdmin(admin);
  const { userId, ground, reason, notice } = parseOrThrow(banSchema, input);
  if (notice) assertNoticeFits(notice, "suspension");
  if (userId === admin.id) throw badRequest("You can't ban your own account.");

  const target = await getDb().transaction(async (tx) => {
    const row = await lockAccount(tx, userId);
    if (isAdminEmail(row.email)) {
      throw conflict("Site admins can't be banned. Take them off ADMIN_EMAILS first.");
    }
    // Already banned on the same ground with the same note: nothing to change, record or send.
    if (row.bannedAt && row.banReason === reason && row.banGround === ground) {
      return { firebaseUid: row.firebaseUid, bannedAt: row.bannedAt, noticeId: null };
    }
    const now = new Date();
    const bannedAt = row.bannedAt ?? now;
    await tx.update(users).set({ bannedAt, banReason: reason, banGround: ground, updatedAt: now }).where(eq(users.id, userId));
    const noticeId = notice
      ? await recordNotice(tx, { userId, kind: "suspension", ground, notice, sentBy: admin.id, at: now })
      : null;
    await audit(tx, admin, "user.ban", { targetUserId: userId }, { ground, templateKey: notice?.templateKey ?? null });
    return { firebaseUid: row.firebaseUid, bannedAt, noticeId };
  });

  const firebase = await applyToFirebase(userId, target.firebaseUid, true);
  const sent = target.noticeId ? await deliverNotice(target.noticeId) : null;
  return { bannedAt: target.bannedAt.toISOString(), firebase, notice: sent };
}

/**
 * Unban: clear the DB ban (audited, with its notice when one is given), then
 * re-enable in Firebase and send the notice. An account that isn't banned is
 * left exactly as it is — no write, no Firebase call, no email.
 */
export async function unbanUser(admin: Admin, input: unknown): Promise<BanResult> {
  assertAdmin(admin);
  const { userId, notice, warning } = parseOrThrow(unbanSchema, typeof input === "string" ? { userId: input } : input);
  const kind = warning ? "warning" : "reinstatement";
  if (warning && !notice) throw validationError("A warning needs its notice.");
  if (notice) assertNoticeFits(notice, kind, (t) => (warning ? t.restores === true : true));

  const done = await getDb().transaction(async (tx) => {
    const row = await lockAccount(tx, userId);
    if (!row.bannedAt) return null;
    await clearBan(tx, admin, userId, { ground: row.banGround, templateKey: notice?.templateKey ?? null });
    const noticeId = notice
      ? await recordNotice(tx, { userId, kind, ground: row.banGround, notice, sentBy: admin.id })
      : null;
    return { firebaseUid: row.firebaseUid, noticeId };
  });
  if (!done) return { bannedAt: null, firebase: "unchanged", notice: null };

  const firebase = await applyToFirebase(userId, done.firebaseUid, false);
  const sent = done.noticeId ? await deliverNotice(done.noticeId) : null;
  return { bannedAt: null, firebase, notice: sent };
}

/** A warning: a notice on the record and in their inbox, no ban. */
export async function warnUser(admin: Admin, input: unknown): Promise<WarnResult> {
  assertAdmin(admin);
  const { userId, ground, notice } = parseOrThrow(warnSchema, input);
  assertNoticeFits(notice, "warning", (t) => !t.restores);
  if (userId === admin.id) throw badRequest("You can't warn your own account.");

  const noticeId = await getDb().transaction(async (tx) => {
    const row = await lockAccount(tx, userId);
    if (isAdminEmail(row.email)) throw conflict("Site admins can't be warned here.");
    if (row.bannedAt) {
      throw conflict("This account is suspended. To restore it with a warning, use Unban → Restore with a warning.");
    }
    const id = await recordNotice(tx, { userId, kind: "warning", ground, notice, sentBy: admin.id });
    await audit(tx, admin, "user.warn", { targetUserId: userId }, { ground, templateKey: notice.templateKey });
    return id;
  });

  return { notice: await deliverNotice(noticeId) };
}

/** Re-apply the DB state to Firebase (after a `failed`), idempotent. Audited with the outcome. */
export async function syncFirebaseBan(admin: Admin, userId: string): Promise<BanResult> {
  assertAdmin(admin);
  const id = parseOrThrow(userIdSchema, userId);
  const [row] = await getDb()
    .select({ firebaseUid: users.firebaseUid, bannedAt: users.bannedAt })
    .from(users)
    .where(eq(users.id, id))
    .limit(1);
  if (!row) throw notFound("No account with that id");
  const banned = row.bannedAt !== null;
  const firebase = await applyToFirebase(id, row.firebaseUid, banned);
  await audit(getDb(), admin, "user.firebase_sync", { targetUserId: id }, { banned, firebase });
  return { bannedAt: row.bannedAt?.toISOString() ?? null, firebase, notice: null };
}

/** Live Firebase state for the detail page (one lookup call). */
export async function getFirebaseBanState(admin: Admin, userId: string): Promise<FirebaseBanState> {
  assertAdmin(admin);
  const id = parseOrThrow(userIdSchema, userId);
  const [row] = await getDb()
    .select({ firebaseUid: users.firebaseUid })
    .from(users)
    .where(eq(users.id, id))
    .limit(1);
  if (!row) throw notFound("No account with that id");
  try {
    return toBanState(await getFirebaseUserDisabled(row.firebaseUid));
  } catch (err) {
    logger.warn(`Couldn't read the account's state from Firebase: ${describeError(err)}`, {
      event: "admin.ban_firebase_error",
      targetUserId: id,
    });
    return "failed";
  }
}
