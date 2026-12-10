import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { accountNotices, adminAuditLog, users } from "@/db/schema";
import { getNoticeTemplate } from "@/lib/account-notices";
import { ApiError } from "@/lib/errors";
import * as firebaseAdmin from "@/lib/firebase-admin";
import { adminBanUser, adminSyncFirebaseBan, adminUnbanUser } from "@/actions/admin";
import * as bans from "@/services/admin-bans";
import { registerUser } from "./helpers/seed";
import { signInAs, uid } from "./helpers/session";
import { getTestDb } from "./helpers/test-db";

// Firebase is the one edge: the admin client is a spy that answers like a
// configured project unless a test says otherwise.
vi.mock("@/lib/firebase-admin", () => ({
  isFirebaseAdminConfigured: vi.fn(() => true),
  setFirebaseUserDisabled: vi.fn(async (_uid: string, disabled: boolean) => (disabled ? "disabled" : "enabled")),
  getFirebaseUserDisabled: vi.fn(async () => "enabled"),
}));

/**
 * Site admins banning and unbanning accounts (`services/admin-bans.ts`): the
 * database lock and its audit row commit together, Firebase follows and can
 * only report how it went, and the gate (site admins only, never yourself or
 * another site admin) holds before anything is read. The notices that go with
 * them (and warnings, and appeals) are `account-notices.test.ts`.
 */

const db = () => getTestDb();
const BOSS = { id: "", email: "boss@example.com" };
const setDisabled = vi.mocked(firebaseAdmin.setFirebaseUserDisabled);
const getDisabled = vi.mocked(firebaseAdmin.getFirebaseUserDisabled);

async function codeOf(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (err) {
    return err instanceof ApiError ? err.code : String(err);
  }
}

async function userRow(alias: string) {
  const [row] = await db().select().from(users).where(eq(users.id, uid(alias)));
  return row!;
}

/** A suspension notice from its template (mail isn't set up in these tests, so it's recorded, not emailed). */
const NOTICE = () => {
  const t = getNoticeTemplate("suspension_spam_abuse")!;
  return { templateKey: t.key, subject: t.subject, body: t.body };
};

/** A ban with its notice — a new suspension always has one. */
function ban(userId: string, reason: string) {
  return { userId, ground: "spam_abuse", reason, notice: NOTICE() };
}

async function noticeRows() {
  return db().select().from(accountNotices).orderBy(accountNotices.createdAt, accountNotices.id);
}

async function auditRows() {
  return db().select().from(adminAuditLog).orderBy(adminAuditLog.createdAt, adminAuditLog.id);
}

beforeEach(async () => {
  process.env.ADMIN_EMAILS = "Boss@Example.com chief@example.com";
  await registerUser("boss");
  await registerUser("chief");
  await registerUser("target");
  BOSS.id = uid("boss");
  setDisabled.mockImplementation(async (_uid, disabled) => (disabled ? "disabled" : "enabled"));
  getDisabled.mockImplementation(async () => "enabled");
});

afterAll(() => {
  delete process.env.ADMIN_EMAILS;
});

describe("who can ban", () => {
  it("only site admins — anyone else gets a 404 and nothing is read or written", async () => {
    const notAdmin = { id: uid("target"), email: "target@example.com" };
    const T = uid("chief");
    for (const call of [
      bans.banUser(notAdmin, ban(T, "spam")),
      bans.resendSuspensionNotice(notAdmin, T),
      bans.unbanUser(notAdmin, T),
      bans.unbanUser(notAdmin, { userId: T, notice: null }),
      bans.warnUser(notAdmin, { userId: T, ground: "spam_abuse", notice: { templateKey: null, subject: "s", body: "b" } }),
      bans.syncFirebaseBan(notAdmin, T),
      bans.getFirebaseBanState(notAdmin, T),
      // The gate comes before validation: bad input still looks like nothing's there.
      bans.banUser(notAdmin, { userId: "nope", reason: "" }),
    ]) {
      expect(await codeOf(call)).toBe("not_found");
    }

    signInAs("target");
    expect(await adminBanUser(ban(uid("boss"), "spam"))).toMatchObject({
      ok: false,
      code: "not_found",
    });
    expect(await adminUnbanUser({ userId: uid("boss") })).toMatchObject({ ok: false, code: "not_found" });
    expect(await adminSyncFirebaseBan(uid("boss"))).toMatchObject({ ok: false, code: "not_found" });

    expect((await userRow("boss")).bannedAt).toBeNull();
    expect(await auditRows()).toEqual([]);
    expect(setDisabled).not.toHaveBeenCalled();
    expect(getDisabled).not.toHaveBeenCalled();
  });

  it("never yourself, never another site admin, never an account that doesn't exist", async () => {
    expect(await codeOf(bans.banUser(BOSS, ban(BOSS.id, "oops")))).toBe("bad_request");
    expect(await codeOf(bans.banUser(BOSS, ban(uid("chief"), "coup")))).toBe("conflict");
    expect(await codeOf(bans.banUser(BOSS, ban("018f0000-0000-7000-8000-000000000000", "spam")))).toBe("not_found");
    const missing = "018f0000-0000-7000-8000-000000000000";
    expect(await codeOf(bans.unbanUser(BOSS, missing))).toBe("not_found");
    expect(await codeOf(bans.syncFirebaseBan(BOSS, missing))).toBe("not_found");
    expect(await codeOf(bans.getFirebaseBanState(BOSS, missing))).toBe("not_found");
    expect((await userRow("boss")).bannedAt).toBeNull();
    expect((await userRow("chief")).bannedAt).toBeNull();
    expect(await auditRows()).toEqual([]);
    expect(setDisabled).not.toHaveBeenCalled();
  });

  it("needs a valid id, a ground, a private note of 1–500 characters, and — for a new suspension — its notice", async () => {
    const T = uid("target");
    for (const input of [
      { ...ban(T, "spam"), userId: "not-a-uuid" },
      ban(T, "   "),
      ban(T, "x".repeat(501)),
      { ...ban(T, "spam"), ground: "rude" },
      { userId: T, reason: "spam", notice: NOTICE() },
      // No silent suspensions (Terms §11): no notice, or a null one, is refused.
      { userId: T, ground: "spam_abuse", reason: "spam" },
      { userId: T, ground: "spam_abuse", reason: "spam", notice: null },
      { userId: T },
      null,
    ]) {
      expect(await codeOf(bans.banUser(BOSS, input))).toBe("validation_error");
    }
    expect(await codeOf(bans.unbanUser(BOSS, "not-a-uuid"))).toBe("validation_error");
    expect((await userRow("target")).bannedAt).toBeNull();
    expect(await noticeRows()).toEqual([]);
    expect(await auditRows()).toEqual([]);
    expect(setDisabled).not.toHaveBeenCalled();
  });
});

describe("banning", () => {
  it("sets the ban, its ground and its note, audits it in the same change, then disables the Firebase account", async () => {
    signInAs("boss");
    const res = await adminBanUser({ ...ban(uid("target"), "  card testing  "), ground: "payment_fraud" });
    // Mail isn't set up here: the notice is on the record and the admin is told it wasn't emailed.
    expect(res).toMatchObject({ ok: true, firebase: "disabled", concurrentChange: false, notice: "mail_off" });
    expect((await noticeRows()).map((n) => [n.kind, n.ground, n.emailStatus])).toEqual([
      ["suspension", "payment_fraud", "skipped"],
    ]);

    const row = await userRow("target");
    expect(row.bannedAt).toBeInstanceOf(Date);
    expect(row.banReason).toBe("card testing");
    expect(row.banGround).toBe("payment_fraud");
    expect(res.ok && res.bannedAt).toBe(row.bannedAt!.toISOString());

    const audit = await auditRows();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      adminUserId: uid("boss"),
      action: "user.ban",
      targetUserId: uid("target"),
      workspaceId: null,
      // The ground and the template — never the private note or the words sent.
      details: { ground: "payment_fraud", templateKey: "suspension_spam_abuse" },
    });
    expect(setDisabled).toHaveBeenCalledTimes(1);
    expect(setDisabled).toHaveBeenCalledWith(row.firebaseUid, true);
    // Nothing else in the account changes.
    expect(row).toMatchObject({ email: "target@example.com", name: "target" });
  });

  it("keeps the database ban when Firebase fails — it answers failed, never throws — and a sync pushes it again", async () => {
    setDisabled.mockResolvedValueOnce("failed");
    const res = await bans.banUser(BOSS, ban(uid("target"), "fraud"));
    expect(res.firebase).toBe("failed");
    expect(res.bannedAt).toBeTruthy();
    expect((await userRow("target")).bannedAt).not.toBeNull();
    expect(await auditRows()).toHaveLength(1);

    setDisabled.mockRejectedValueOnce(new Error("boom"));
    expect((await bans.syncFirebaseBan(BOSS, uid("target"))).firebase).toBe("failed");
    expect((await userRow("target")).bannedAt).not.toBeNull();

    const synced = await bans.syncFirebaseBan(BOSS, uid("target"));
    expect(synced).toEqual({ bannedAt: res.bannedAt, firebase: "disabled", concurrentChange: false, notice: null });
    expect(setDisabled).toHaveBeenLastCalledWith((await userRow("target")).firebaseUid, true);
    // A sync changes nothing about the account, but each one is on the record with how it went.
    expect((await auditRows()).map((r) => [r.action, r.details])).toEqual([
      ["user.ban", { ground: "spam_abuse", templateKey: "suspension_spam_abuse" }],
      ["user.firebase_sync", { banned: true, firebase: "failed" }],
      ["user.firebase_sync", { banned: true, firebase: "disabled" }],
    ]);
  });

  it("reports not_configured and no_account from Firebase as they are, with the database ban in place", async () => {
    setDisabled.mockResolvedValueOnce("not_configured");
    expect((await bans.banUser(BOSS, ban(uid("target"), "spam"))).firebase).toBe("not_configured");
    setDisabled.mockResolvedValueOnce("not_found");
    expect((await bans.syncFirebaseBan(BOSS, uid("target"))).firebase).toBe("no_account");
    expect((await userRow("target")).bannedAt).not.toBeNull();
  });

  it("again with the same ground and note and no notice changes and records nothing; a new note or ground keeps the first banned_at", async () => {
    const first = await bans.banUser(BOSS, ban(uid("target"), "spam"));
    const again = await bans.banUser(BOSS, { ...ban(uid("target"), "spam"), notice: null });
    expect(again).toMatchObject({ bannedAt: first.bannedAt, notice: null });
    expect(await auditRows()).toHaveLength(1);
    expect(await noticeRows()).toHaveLength(1);

    // A reworded private note needs no notice; a new ground does (it's what they're told).
    const reworded = await bans.banUser(BOSS, { ...ban(uid("target"), "spam and chargebacks"), notice: null });
    expect(reworded.bannedAt).toBe(first.bannedAt);
    expect(
      await codeOf(
        bans.banUser(BOSS, { ...ban(uid("target"), "spam and chargebacks"), ground: "payment_fraud", notice: null }),
      ),
    ).toBe("validation_error");
    const regrounded = await bans.banUser(BOSS, { ...ban(uid("target"), "spam and chargebacks"), ground: "payment_fraud" });
    expect(regrounded).toMatchObject({ bannedAt: first.bannedAt, notice: "mail_off" });
    const row = await userRow("target");
    expect(row.banReason).toBe("spam and chargebacks");
    expect(row.banGround).toBe("payment_fraud");
    expect(row.bannedAt!.toISOString()).toBe(first.bannedAt);
    expect((await auditRows()).map((r) => [r.action, r.details])).toEqual([
      ["user.ban", { ground: "spam_abuse", templateKey: "suspension_spam_abuse" }],
      ["user.ban", { ground: "spam_abuse", templateKey: null }],
      ["user.ban", { ground: "payment_fraud", templateKey: "suspension_spam_abuse" }],
    ]);
    expect((await noticeRows()).map((n) => n.ground)).toEqual(["spam_abuse", "payment_fraud"]);
    // Firebase is told every time — re-applying a disable is harmless.
    expect(setDisabled).toHaveBeenCalledTimes(4);
  });

  it("with the same ground and note but a notice: records, audits and sends that notice — nothing else changes", async () => {
    const first = await bans.banUser(BOSS, ban(uid("target"), "spam"));
    const res = await bans.banUser(BOSS, ban(uid("target"), "spam"));
    expect(res).toMatchObject({ bannedAt: first.bannedAt, notice: "mail_off" });
    expect((await noticeRows()).map((n) => n.kind)).toEqual(["suspension", "suspension"]);
    expect((await auditRows()).map((r) => [r.action, r.details])).toEqual([
      ["user.ban", { ground: "spam_abuse", templateKey: "suspension_spam_abuse" }],
      ["user.notice_sent", { kind: "suspension", ground: "spam_abuse", templateKey: "suspension_spam_abuse" }],
    ]);
    expect((await userRow("target")).bannedAt!.toISOString()).toBe(first.bannedAt);
  });
});

describe("Firebase and the database, with two admins at once", () => {
  it("follows an unban that commits while the ban's Firebase call is in flight", async () => {
    const T = uid("target");
    const firebaseUid = (await userRow("target")).firebaseUid;
    // Another admin's unban commits while this ban's disable is on its way to Google.
    setDisabled.mockImplementationOnce(async () => {
      await db().update(users).set({ bannedAt: null, banReason: null, banGround: null }).where(eq(users.id, T));
      return "disabled";
    });
    const res = await bans.banUser(BOSS, ban(T, "spam"));
    expect(res).toMatchObject({ firebase: "enabled", concurrentChange: true });
    expect(setDisabled.mock.calls).toEqual([
      [firebaseUid, true],
      [firebaseUid, false],
    ]);
    expect((await userRow("target")).bannedAt).toBeNull();
  });

  it("reports failed when the ban keeps changing under it", async () => {
    const T = uid("target");
    // Every call lands just as someone flips the ban again.
    setDisabled.mockImplementation(async (_uid, disabled) => {
      await db()
        .update(users)
        .set({ bannedAt: disabled ? null : new Date() })
        .where(eq(users.id, T));
      return disabled ? "disabled" : "enabled";
    });
    const res = await bans.banUser(BOSS, ban(T, "spam"));
    expect(res).toMatchObject({ firebase: "failed", concurrentChange: true });
    expect(setDisabled).toHaveBeenCalledTimes(3);
  });

  it("the shared helpers check for a site admin themselves", async () => {
    const notAdmin = { id: uid("target"), email: "target@example.com" };
    const firebaseUid = (await userRow("target")).firebaseUid;
    expect(await codeOf(bans.settleFirebase(notAdmin, uid("chief"), firebaseUid, true))).toBe("not_found");
    expect(
      await codeOf(
        db().transaction((tx) => bans.clearBan(tx, notAdmin, uid("chief"), { ground: null, templateKey: null })),
      ),
    ).toBe("not_found");
    expect(setDisabled).not.toHaveBeenCalled();
    expect(await auditRows()).toEqual([]);
  });
});

describe("unbanning", () => {
  it("clears the ban, its ground and its note, audits it with nothing personal, and re-enables the Firebase account", async () => {
    await bans.banUser(BOSS, ban(uid("target"), "spam"));
    expect((await userRow("target")).banGround).toBe("spam_abuse");
    signInAs("boss");
    const res = await adminUnbanUser({ userId: uid("target") });
    expect(res).toMatchObject({ ok: true, bannedAt: null, firebase: "enabled", concurrentChange: false, notice: null });

    const row = await userRow("target");
    expect(row.bannedAt).toBeNull();
    expect(row.banReason).toBeNull();
    expect(row.banGround).toBeNull();
    expect((await auditRows()).map((r) => [r.action, r.targetUserId, r.details])).toEqual([
      ["user.ban", uid("target"), { ground: "spam_abuse", templateKey: "suspension_spam_abuse" }],
      ["user.unban", uid("target"), { ground: "spam_abuse", templateKey: null }],
    ]);
    expect(setDisabled).toHaveBeenLastCalledWith(row.firebaseUid, false);
  });

  it("does nothing at all for an account that isn't banned — no write, no Firebase call — and Firebase failing still clears the database", async () => {
    expect(await bans.unbanUser(BOSS, uid("target"))).toEqual({
      bannedAt: null,
      firebase: "unchanged",
      concurrentChange: false,
      notice: null,
    });
    expect(await auditRows()).toEqual([]);
    expect(setDisabled).not.toHaveBeenCalled();

    await bans.banUser(BOSS, ban(uid("target"), "spam"));
    setDisabled.mockResolvedValueOnce("failed");
    expect(await bans.unbanUser(BOSS, uid("target"))).toEqual({
      bannedAt: null,
      firebase: "failed",
      concurrentChange: false,
      notice: null,
    });
    expect((await userRow("target")).bannedAt).toBeNull();
    const calls = setDisabled.mock.calls.length;
    expect(await bans.unbanUser(BOSS, uid("target"))).toMatchObject({ firebase: "unchanged" });
    expect(setDisabled).toHaveBeenCalledTimes(calls);
    expect((await auditRows()).map((r) => r.action)).toEqual(["user.ban", "user.unban"]);

    // A sync of an unbanned account re-enables it in Firebase (the way to fix the failed half).
    signInAs("boss");
    expect(await adminSyncFirebaseBan(uid("target"))).toMatchObject({ ok: true, bannedAt: null, firebase: "enabled" });
    expect(setDisabled).toHaveBeenLastCalledWith((await userRow("target")).firebaseUid, false);
  });

  it("lifts a ban that predates the person being listed in ADMIN_EMAILS", async () => {
    await db().update(users).set({ bannedAt: new Date(), banReason: "old" }).where(eq(users.id, uid("chief")));
    expect((await bans.unbanUser(BOSS, uid("chief"))).bannedAt).toBeNull();
    expect((await userRow("chief")).bannedAt).toBeNull();
  });
});

describe("the live Firebase state", () => {
  it("is one lookup, mapped to the page's states", async () => {
    const T = uid("target");
    const firebaseUid = (await userRow("target")).firebaseUid;
    for (const [answer, shown] of [
      ["disabled", "disabled"],
      ["enabled", "enabled"],
      ["not_found", "no_account"],
      ["not_configured", "not_configured"],
      ["failed", "failed"],
    ] as const) {
      getDisabled.mockResolvedValueOnce(answer);
      expect(await bans.getFirebaseBanState(BOSS, T)).toBe(shown);
    }
    getDisabled.mockRejectedValueOnce(new Error("boom"));
    expect(await bans.getFirebaseBanState(BOSS, T)).toBe("failed");
    expect(getDisabled).toHaveBeenCalledTimes(6);
    expect(getDisabled).toHaveBeenCalledWith(firebaseUid);
    expect(setDisabled).not.toHaveBeenCalled();
  });
});
