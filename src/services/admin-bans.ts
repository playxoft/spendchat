import "server-only";
import { and, desc, eq, gte } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { accountAppeals, accountNotices, users } from "@/db/schema";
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
  type NoticeDelivery,
  type NoticeInput,
} from "@/services/account-notices";

/**
 * Banning, unbanning and warning an account, for site admins (an account's side panel, `/admin/users?view=user:<id>`).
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
 * **We tell the person** (Terms §11/§18.2, and the statement of reasons the
 * EU DSA asks for): a new suspension **always** carries a notice
 * (`services/account-notices.ts`) — recorded in `account_notices` in the same
 * transaction as the ban, emailed after it commits, with the appeal link
 * (`services/appeals.ts`). An account with no email address, or a server
 * with no mail set up, still gets the notice on the record, and the admin is
 * told it wasn't emailed (and can `resendSuspensionNotice` later). On a ban
 * already in place, a new ground needs a new notice; a reworded private note
 * doesn't. Warnings are notices by definition; a restore may be quiet.
 *
 * Every change is written to `admin_audit_log` in the same transaction; its
 * details are the ground and the template key, never the words or the note.
 *
 * The database is the source of truth: it commits first, and the Firebase call
 * and the email after it can only report how they went — never undo the ban or
 * throw — so an admin sees the half that didn't take and can push it again
 * (`syncFirebaseBan`). Two admins acting on the same account at once can't
 * leave Firebase behind the database: see `settleFirebase`. Repeating a ban
 * with the same ground and note and no notice changes, records and sends
 * nothing; a new ground or note updates them (audited) but keeps the original
 * `banned_at`; a notice given with it is always recorded and sent, changed or
 * not. Unbanning an account that isn't banned does nothing at all.
 */

type Admin = { id: string; email: string | null };
type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

/** What Firebase says about the account after the call. */
export type FirebaseBanState = "disabled" | "enabled" | "not_configured" | "no_account" | "failed";

export type BanResult = {
  /** The ban as this change left it in the database. */
  bannedAt: string | null;
  /** `unchanged`: nothing needed doing, so Firebase wasn't called. */
  firebase: FirebaseBanState | "unchanged";
  /**
   * Another admin changed this account's ban while this change was being
   * applied, and Firebase was made to follow the newer one — the page shows
   * where it stands now.
   */
  concurrentChange: boolean;
  /** How the notice's email went; null when no notice was given. */
  notice: NoticeDelivery | null;
};

export type BanUserInput = {
  userId: string;
  ground: BanGround;
  /** The private note — site admins only. */
  reason: string;
  /**
   * The suspension notice. Required for a new suspension; on a ban already in
   * place, required for a new ground and optional otherwise (null = change the
   * private note without telling them anything).
   */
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

export type WarnResult = { notice: NoticeDelivery };

export type ResendNoticeResult = { notice: NoticeDelivery };

const userIdSchema = z.string().uuid("That account id isn't valid");
const banSchema = z.object({
  userId: userIdSchema,
  ground: banGroundSchema,
  reason: z
    .string({ error: "Add a private note for the other admins" })
    .trim()
    .min(1, "Add a private note for the other admins")
    .max(500, "Keep the note under 500 characters"),
  // Whether it may be left out depends on the account (see `banUser`), which is read under its lock.
  notice: noticeInputSchema.nullable().optional().default(null),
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

/** One Firebase call. Never throws — whatever goes wrong is `failed`. */
async function callFirebase(targetUserId: string, firebaseUid: string, banned: boolean): Promise<FirebaseBanState> {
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

/** The ban as the database has it now (committed), or null when the account is gone. */
async function currentBan(userId: string): Promise<{ firebaseUid: string; banned: boolean } | null> {
  const [row] = await getDb()
    .select({ firebaseUid: users.firebaseUid, bannedAt: users.bannedAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row ? { firebaseUid: row.firebaseUid, banned: row.bannedAt !== null } : null;
}

/** "Apply, then re-read" rounds before a ban that keeps changing underneath is reported out of step. */
const FIREBASE_ROUNDS = 3;

export type FirebaseSettled = { state: FirebaseBanState; concurrentChange: boolean };

/**
 * Make the Firebase login match the database's ban, after the database
 * committed. Never throws; the database ban holds whatever happens here.
 *
 * Two admins can change one account's ban at once — a ban and an unban, an
 * unban and an appeal's restore — and each one's database change is
 * serialised by the account's row lock, but their Firebase calls run after
 * commit and can land in either order. So after each call this re-reads the
 * committed ban and, if it moved meanwhile, applies the newest state instead:
 * whichever call lands last is followed by a read of the final state, so
 * Firebase can't be left behind the database. (Holding the row lock across
 * the call would serialise it too, but would keep a transaction — and the
 * account row — locked through up to two 8-second Google timeouts.) A ban
 * still moving after `FIREBASE_ROUNDS` is reported `failed`, which the
 * admin's page offers to retry. Every caller must be a site admin.
 */
export async function settleFirebase(
  admin: Admin,
  targetUserId: string,
  firebaseUid: string,
  banned: boolean,
): Promise<FirebaseSettled> {
  assertAdmin(admin);
  let want = { firebaseUid, banned };
  let concurrentChange = false;
  for (let round = 1; ; round++) {
    const state = await callFirebase(targetUserId, want.firebaseUid, want.banned);
    let now: Awaited<ReturnType<typeof currentBan>>;
    try {
      now = await currentBan(targetUserId);
    } catch (err) {
      logger.warn(`Couldn't re-read the account's ban after the Firebase call: ${describeError(err)}`, {
        event: "admin.ban_firebase_reread_failed",
        targetUserId,
      });
      return { state, concurrentChange };
    }
    if (!now || now.banned === want.banned) return { state, concurrentChange };
    concurrentChange = true;
    if (round >= FIREBASE_ROUNDS) {
      logger.warn("The account's ban kept changing while Firebase was being updated; Firebase may not match it", {
        event: "admin.ban_firebase_out_of_step",
        targetUserId,
      });
      return { state: "failed", concurrentChange };
    }
    logger.info("Another admin changed the account's ban meanwhile; applying the newer state to Firebase", {
      event: "admin.ban_firebase_reapplied",
      targetUserId,
      banned: now.banned,
    });
    want = now;
  }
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
 * now), and audit it. The caller sends the notice and settles Firebase after
 * commit. Shared by `unbanUser` and the appeal outcomes; the caller must hold
 * the account row's lock (taken before any appeal row — `replyToAppeal` keeps
 * the same order, so the two can't deadlock).
 */
export async function clearBan(
  tx: Tx,
  admin: Admin,
  userId: string,
  details: { ground: string | null; templateKey: string | null },
): Promise<void> {
  assertAdmin(admin);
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

/**
 * Ban (or change a ban's ground or note): DB first, with its notice and audit
 * row in one transaction, then Firebase, then the email.
 *
 * A new suspension needs its notice — a 422 without one. On a ban already in
 * place a new ground needs one too (it's what the person was told), and a
 * notice given with an unchanged ground and note is still recorded, audited
 * (`user.notice_sent`) and sent: that's how an admin sends a fresh one.
 */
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
    if (!notice && !row.bannedAt) {
      throw validationError("A suspension needs its notice: tell them what we did and why.", {
        notice: "A suspension needs its notice.",
      });
    }
    if (!notice && row.banGround !== ground) {
      throw validationError("A new ground needs a new notice, so they're told what it is now.", {
        notice: "A new ground needs a new notice.",
      });
    }
    const changed = !row.bannedAt || row.banReason !== reason || row.banGround !== ground;
    // Already banned on the same ground with the same note, and nothing to send.
    if (!changed && !notice) {
      return { firebaseUid: row.firebaseUid, bannedAt: row.bannedAt!, noticeId: null };
    }
    const now = new Date();
    const bannedAt = row.bannedAt ?? now;
    if (changed) {
      await tx.update(users).set({ bannedAt, banReason: reason, banGround: ground, updatedAt: now }).where(eq(users.id, userId));
    }
    const noticeId = notice
      ? await recordNotice(tx, { userId, kind: "suspension", ground, notice, sentBy: admin.id, at: now })
      : null;
    await audit(
      tx,
      admin,
      changed ? "user.ban" : "user.notice_sent",
      { targetUserId: userId },
      changed ? { ground, templateKey: notice?.templateKey ?? null } : { kind: "suspension", ground, templateKey: notice!.templateKey },
    );
    return { firebaseUid: row.firebaseUid, bannedAt, noticeId };
  });

  const firebase = await settleFirebase(admin, userId, target.firebaseUid, true);
  const sent = target.noticeId ? await deliverNotice(target.noticeId) : null;
  return {
    bannedAt: target.bannedAt.toISOString(),
    firebase: firebase.state,
    concurrentChange: firebase.concurrentChange,
    notice: sent,
  };
}

/**
 * Send the current suspension's notice again — after its email failed or was
 * skipped (no address then, mail not set up), or was lost. A copy of the
 * newest suspension notice of this ban is recorded (one row per send, so the
 * history shows each attempt) and emailed, with a fresh appeal link counted
 * from now; audited as `user.notice_resend` with the new notice's id. 409 when the account isn't suspended or this ban has no notice
 * to copy (a ban from before notices were required — write one with
 * "Change ground or note").
 */
export async function resendSuspensionNotice(admin: Admin, userId: unknown): Promise<ResendNoticeResult> {
  assertAdmin(admin);
  const id = parseOrThrow(userIdSchema, userId);

  const noticeId = await getDb().transaction(async (tx) => {
    const row = await lockAccount(tx, id);
    if (!row.bannedAt) throw conflict("This account isn't suspended, so there's no suspension notice to send.");
    const [last] = await tx
      .select({
        ground: accountNotices.ground,
        templateKey: accountNotices.templateKey,
        subject: accountNotices.subject,
        body: accountNotices.body,
      })
      .from(accountNotices)
      .where(
        and(
          eq(accountNotices.userId, id),
          eq(accountNotices.kind, "suspension"),
          gte(accountNotices.createdAt, row.bannedAt),
        ),
      )
      .orderBy(desc(accountNotices.createdAt), desc(accountNotices.id))
      .limit(1);
    if (!last) {
      throw conflict("This suspension has no notice yet. Write one with “Change ground or note”.");
    }
    const ground = last.ground ?? row.banGround;
    const copy = await recordNotice(tx, {
      userId: id,
      kind: "suspension",
      ground,
      notice: { templateKey: last.templateKey, subject: last.subject, body: last.body },
      sentBy: admin.id,
    });
    // The record of the send: which notice, its kind and ground — never the words, the address or the name.
    await audit(tx, admin, "user.notice_resend", { targetUserId: id }, { noticeId: copy, kind: "suspension", ground });
    return copy;
  });

  return { notice: await deliverNotice(noticeId) };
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
  if (!done) return { bannedAt: null, firebase: "unchanged", concurrentChange: false, notice: null };

  const firebase = await settleFirebase(admin, userId, done.firebaseUid, false);
  const sent = done.noticeId ? await deliverNotice(done.noticeId) : null;
  return { bannedAt: null, firebase: firebase.state, concurrentChange: firebase.concurrentChange, notice: sent };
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
  const row = await currentBan(id);
  if (!row) throw notFound("No account with that id");
  const settled = await settleFirebase(admin, id, row.firebaseUid, row.banned);
  // What the database says after the settle (it follows any change that landed meanwhile).
  const [after] = await getDb().select({ bannedAt: users.bannedAt }).from(users).where(eq(users.id, id)).limit(1);
  const bannedAt = after ? after.bannedAt : null;
  await audit(getDb(), admin, "user.firebase_sync", { targetUserId: id }, { banned: bannedAt !== null, firebase: settled.state });
  return {
    bannedAt: bannedAt?.toISOString() ?? null,
    firebase: settled.state,
    concurrentChange: settled.concurrentChange,
    notice: null,
  };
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
