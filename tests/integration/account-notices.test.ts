import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { accountAppeals, accountNotices, adminAuditLog, users } from "@/db/schema";
import { adminBanUser, adminResendSuspensionNotice, adminUnbanUser, adminWarnUser } from "@/actions/admin";
import { adminReplyToAppeal } from "@/actions/appeals";
import { appealReplyTemplate, getNoticeTemplate, restoreTemplates } from "@/lib/account-notices";
import { checkAppealToken, signAppealToken } from "@/lib/appeal-token";
import { sendEmail } from "@/lib/email";
import { ApiError } from "@/lib/errors";
import * as firebaseAdmin from "@/lib/firebase-admin";
import { siteConfig } from "@/lib/site";
import * as notices from "@/services/account-notices";
import * as bans from "@/services/admin-bans";
import * as appeals from "@/services/appeals";
import { registerUser } from "./helpers/seed";
import { signInAs, uid } from "./helpers/session";
import { getTestDb } from "./helpers/test-db";

vi.mock("@/lib/firebase-admin", () => ({
  isFirebaseAdminConfigured: vi.fn(() => true),
  setFirebaseUserDisabled: vi.fn(async (_uid: string, disabled: boolean) => (disabled ? "disabled" : "enabled")),
  getFirebaseUserDisabled: vi.fn(async () => "enabled"),
}));

/**
 * What we tell a person when a site admin acts on their account (Terms §11):
 * the notice recorded with the change and emailed after it (`services/account-notices.ts`),
 * warnings, appeals from the signed link (`services/appeals.ts`), and the
 * admin's reply with its outcome — all behind the site-admin gate, and with
 * nothing in the admin's views that names the person.
 */

const db = () => getTestDb();
const BOSS = { id: "", email: "boss@example.com" };
const sent = vi.mocked(sendEmail);
const setDisabled = vi.mocked(firebaseAdmin.setFirebaseUserDisabled);
const MESSAGE = "I think this was a mistake: I only invited my own family members to our shared workspace.";

async function codeOf(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (err) {
    return err instanceof ApiError ? err.code : String(err);
  }
}

function notice(key: string, edit?: (body: string) => string) {
  const t = getNoticeTemplate(key)!;
  return { templateKey: t.key, subject: t.subject, body: edit ? edit(t.body) : t.body };
}

/** A template with its `[[…]]` fill-ins written. */
function filled(key: string) {
  return notice(key, (b) => b.replace(/\[\[[^\]]*\]\]/g, "please keep invitations to people you know"));
}

const SUSPEND = () => notice("suspension_spam_abuse");

async function banRhea(n: ReturnType<typeof notice> | null = SUSPEND()): Promise<bans.BanResult> {
  return bans.banUser(BOSS, { userId: uid("rhea"), ground: "spam_abuse", reason: "mass invites", notice: n });
}

async function rhea() {
  const [row] = await db().select().from(users).where(eq(users.id, uid("rhea")));
  return row!;
}

async function noticeRows() {
  return db().select().from(accountNotices).orderBy(accountNotices.createdAt, accountNotices.id);
}

async function auditRows() {
  return db().select().from(adminAuditLog).orderBy(adminAuditLog.createdAt, adminAuditLog.id);
}

/** The appeal token in the last email sent. */
function lastAppealToken(): string {
  const text = sent.mock.calls.at(-1)![0].text!;
  const m = /\/appeal\/(v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/.exec(text);
  if (!m) throw new Error("No appeal link in the email");
  return m[1]!;
}

/** Ban Rhea with a notice and appeal it; the appeal's id, and the link it came from. */
async function openAppeal(): Promise<string> {
  await banRhea();
  appealToken = lastAppealToken();
  return (await appeals.submitAppeal({ token: appealToken, message: MESSAGE })).id;
}
let appealToken = "";

beforeEach(async () => {
  process.env.ADMIN_EMAILS = "boss@example.com chief@example.com";
  // Mail "configured", so notices are handed to the (mocked) sender.
  process.env.ZEPTOMAIL_TOKEN = "test-zeptomail-token-0123456789abcdef";
  process.env.MAIL_FROM_ADDRESS = "noreply@spendchat.app";
  await registerUser("boss");
  await registerUser("chief");
  await registerUser("rhea");
  BOSS.id = uid("boss");
});

afterEach(() => {
  delete process.env.ZEPTOMAIL_TOKEN;
  delete process.env.MAIL_FROM_ADDRESS;
});

afterAll(() => {
  delete process.env.ADMIN_EMAILS;
});

describe("a ban with a notice", () => {
  it("records the notice with the ban, then emails it to the account — name filled, appeal link signed for that notice", async () => {
    signInAs("boss");
    const res = await adminBanUser({ userId: uid("rhea"), ground: "spam_abuse", reason: "mass invites", notice: SUSPEND() });
    expect(res).toMatchObject({ ok: true, firebase: "disabled", concurrentChange: false, notice: "sent" });

    const [n] = await noticeRows();
    expect(n).toMatchObject({
      userId: uid("rhea"),
      kind: "suspension",
      ground: "spam_abuse",
      templateKey: "suspension_spam_abuse",
      subject: "Your SpendChat account has been suspended",
      emailStatus: "sent",
      sentBy: uid("boss"),
    });
    // Stored as the admin left it: no name, no link.
    expect(n!.body).toContain("Hi {{name}},");
    expect(n!.body).toContain("{{appeal_link}}");
    expect(n!.createdAt.getTime()).toBe((await rhea()).bannedAt!.getTime());

    expect(sent).toHaveBeenCalledTimes(1);
    const email = sent.mock.calls[0]![0];
    expect(email.to).toBe("rhea@example.com");
    expect(email.replyTo).toBe(siteConfig.supportEmail);
    expect(email.subject).toBe("Your SpendChat account has been suspended");
    expect(email.text).toContain("Hi rhea,");
    expect(email.html).toContain("Appeal this decision");
    const check = await checkAppealToken(notices.appealSecret()!, lastAppealToken());
    expect(check).toMatchObject({ status: "ok", claims: { userId: uid("rhea"), noticeId: n!.id } });
    if (check.status === "ok") {
      expect(check.claims.expiresAt.getTime()).toBe(Math.floor((n!.createdAt.getTime() + 30 * 86_400_000) / 1000) * 1000);
    }

    expect((await auditRows()).map((r) => [r.action, r.details])).toEqual([
      ["user.ban", { ground: "spam_abuse", templateKey: "suspension_spam_abuse" }],
    ]);
  });

  it("is recorded but not emailed when mail isn't set up or there's no address — and the admin is told which", async () => {
    delete process.env.ZEPTOMAIL_TOKEN;
    expect((await banRhea()).notice).toBe("mail_off");
    expect((await noticeRows())[0]!.emailStatus).toBe("skipped");
    expect(sent).not.toHaveBeenCalled();

    process.env.ZEPTOMAIL_TOKEN = "test-zeptomail-token-0123456789abcdef";
    await db().update(users).set({ bannedAt: null, banGround: null, banReason: null, email: null }).where(eq(users.id, uid("rhea")));
    expect((await banRhea()).notice).toBe("no_address");
    expect((await noticeRows()).map((r) => r.emailStatus)).toEqual(["skipped", "skipped"]);
    expect(sent).not.toHaveBeenCalled();
  });

  it("is required: a new suspension with no notice is refused, and nothing is banned or recorded", async () => {
    expect(await codeOf(banRhea(null))).toBe("validation_error");
    expect((await rhea()).bannedAt).toBeNull();
    expect(await noticeRows()).toEqual([]);
    expect(await auditRows()).toEqual([]);
    expect(setDisabled).not.toHaveBeenCalled();
  });

  it("refuses a notice with an unknown placeholder, an unwritten [[fill-in]], a link it can't have, or the wrong template — and bans nothing", async () => {
    for (const bad of [
      notice("suspension_spam_abuse", (b) => b.replace("{{name}}", "{{nmae}}")),
      notice("suspension_other"),
      { ...SUSPEND(), subject: "Appeal at {{appeal_link}}" },
      { ...SUSPEND(), templateKey: "reinstated" },
      { ...SUSPEND(), templateKey: "made_up" },
      { ...SUSPEND(), body: "   " },
      { ...SUSPEND(), body: "x".repeat(5001) },
    ]) {
      expect(await codeOf(banRhea(bad))).toBe("validation_error");
    }
    expect((await rhea()).bannedAt).toBeNull();
    expect(await noticeRows()).toEqual([]);
    expect(await auditRows()).toEqual([]);
    expect(sent).not.toHaveBeenCalled();
  });
});

describe("sending a suspension notice again", () => {
  it("resends a copy of this ban's newest notice — fresh appeal link, its own row, audited without the words", async () => {
    delete process.env.ZEPTOMAIL_TOKEN;
    expect((await banRhea()).notice).toBe("mail_off");
    process.env.ZEPTOMAIL_TOKEN = "test-zeptomail-token-0123456789abcdef";

    signInAs("boss");
    expect(await adminResendSuspensionNotice(uid("rhea"))).toMatchObject({ ok: true, notice: "sent" });
    const rows = await noticeRows();
    expect(rows.map((r) => [r.kind, r.templateKey, r.ground, r.emailStatus])).toEqual([
      ["suspension", "suspension_spam_abuse", "spam_abuse", "skipped"],
      ["suspension", "suspension_spam_abuse", "spam_abuse", "sent"],
    ]);
    expect(rows[1]!.body).toBe(rows[0]!.body);
    expect(rows[1]!.createdAt.getTime()).toBeGreaterThanOrEqual(rows[0]!.createdAt.getTime());
    // The link is for the new notice, so the 30 days count from now.
    const check = await checkAppealToken(notices.appealSecret()!, lastAppealToken());
    expect(check).toMatchObject({ status: "ok", claims: { noticeId: rows[1]!.id } });
    expect((await auditRows()).map((r) => [r.action, r.details])).toEqual([
      ["user.ban", { ground: "spam_abuse", templateKey: "suspension_spam_abuse" }],
      ["user.notice_resend", { noticeId: rows[1]!.id, kind: "suspension", ground: "spam_abuse" }],
    ]);
    // The account itself is untouched, and Firebase isn't called again.
    expect(setDisabled).toHaveBeenCalledTimes(1);
  });

  it("is refused for an account that isn't suspended, or a ban with no notice to copy — and for anyone but a site admin", async () => {
    expect(await codeOf(bans.resendSuspensionNotice(BOSS, uid("rhea")))).toBe("conflict");
    await db().update(users).set({ bannedAt: new Date(), banGround: "spam_abuse", banReason: "old" }).where(eq(users.id, uid("rhea")));
    expect(await codeOf(bans.resendSuspensionNotice(BOSS, uid("rhea")))).toBe("conflict");
    expect(await codeOf(bans.resendSuspensionNotice(BOSS, "nope"))).toBe("validation_error");
    expect(await codeOf(bans.resendSuspensionNotice({ id: uid("rhea"), email: "rhea@example.com" }, uid("rhea")))).toBe(
      "not_found",
    );
    expect(await noticeRows()).toEqual([]);
    expect(await auditRows()).toEqual([]);
    expect(sent).not.toHaveBeenCalled();
  });

  it("ignores a notice from an earlier, lifted ban", async () => {
    await banRhea();
    await bans.unbanUser(BOSS, uid("rhea"));
    await db().update(accountNotices).set({ createdAt: new Date(Date.now() - 3_600_000) });
    await db().update(users).set({ bannedAt: new Date(), banGround: "spam_abuse", banReason: "again" }).where(eq(users.id, uid("rhea")));
    expect(await codeOf(bans.resendSuspensionNotice(BOSS, uid("rhea")))).toBe("conflict");
  });
});

describe("what /suspended may say", () => {
  const session = async () => ({ firebaseUid: (await rhea()).firebaseUid, email: "rhea@example.com" });

  it("says the notice was emailed only when one about this ban was", async () => {
    expect(await notices.suspensionShownTo(await session())).toEqual({ ground: null, noticeEmailed: false });

    delete process.env.ZEPTOMAIL_TOKEN;
    await banRhea();
    expect(await notices.suspensionShownTo(await session())).toEqual({ ground: "spam_abuse", noticeEmailed: false });

    process.env.ZEPTOMAIL_TOKEN = "test-zeptomail-token-0123456789abcdef";
    await bans.resendSuspensionNotice(BOSS, uid("rhea"));
    expect(await notices.suspensionShownTo(await session())).toEqual({ ground: "spam_abuse", noticeEmailed: true });
    // Found by the verified email too (a new login for a banned account isn't relinked).
    expect(await notices.suspensionShownTo({ firebaseUid: "another-login", email: "RHEA@example.com" })).toEqual({
      ground: "spam_abuse",
      noticeEmailed: true,
    });
    expect(await notices.suspensionShownTo({ firebaseUid: "another-login", email: null })).toEqual({
      ground: null,
      noticeEmailed: false,
    });
    expect(await notices.suspensionShownTo(null)).toEqual({ ground: null, noticeEmailed: false });

    // A notice emailed for an earlier ban says nothing about a later one.
    await bans.unbanUser(BOSS, uid("rhea"));
    await db().update(accountNotices).set({ createdAt: new Date(Date.now() - 3_600_000) });
    await db().update(users).set({ bannedAt: new Date(), banGround: "payment_fraud", banReason: "x" }).where(eq(users.id, uid("rhea")));
    expect(await notices.suspensionShownTo(await session())).toEqual({ ground: "payment_fraud", noticeEmailed: false });
  });
});

describe("restoring", () => {
  it("quietly: clears the ban and its ground, sends nothing", async () => {
    await banRhea();
    sent.mockClear();
    signInAs("boss");
    expect(await adminUnbanUser({ userId: uid("rhea"), notice: null })).toMatchObject({ ok: true, notice: null });
    const row = await rhea();
    expect([row.bannedAt, row.banGround, row.banReason]).toEqual([null, null, null]);
    expect((await noticeRows()).map((r) => r.kind)).toEqual(["suspension"]);
    expect(sent).not.toHaveBeenCalled();
  });

  it("with a warning: one warning notice, emailed without an appeal link, and the ground cleared", async () => {
    await banRhea();
    sent.mockClear();
    const res = await bans.unbanUser(BOSS, { userId: uid("rhea"), notice: filled("reinstated_warned"), warning: true });
    expect(res).toMatchObject({ bannedAt: null, firebase: "enabled", notice: "sent" });
    expect((await rhea()).banGround).toBeNull();

    const rows = await noticeRows();
    expect(rows.map((r) => [r.kind, r.templateKey, r.ground])).toEqual([
      ["suspension", "suspension_spam_abuse", "spam_abuse"],
      ["warning", "reinstated_warned", "spam_abuse"],
    ]);
    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent.mock.calls[0]![0].subject).toBe("Your SpendChat account has been restored, with a warning");
    expect(sent.mock.calls[0]![0].html).not.toContain("Appeal this decision");
    expect((await auditRows()).map((r) => [r.action, r.details])).toEqual([
      ["user.ban", { ground: "spam_abuse", templateKey: "suspension_spam_abuse" }],
      ["user.unban", { ground: "spam_abuse", templateKey: "reinstated_warned" }],
    ]);
  });

  it("checks the notice fits the kind of restore", async () => {
    await banRhea();
    const plain = { templateKey: "reinstated", subject: "s", body: "Hi {{name}}" };
    expect(await codeOf(bans.unbanUser(BOSS, { userId: uid("rhea"), notice: plain, warning: true }))).toBe("validation_error");
    expect(await codeOf(bans.unbanUser(BOSS, { userId: uid("rhea"), notice: null, warning: true }))).toBe("validation_error");
    expect(
      await codeOf(bans.unbanUser(BOSS, { userId: uid("rhea"), notice: { ...plain, body: "{{appeal_link}}" } })),
    ).toBe("validation_error");
    expect((await rhea()).bannedAt).not.toBeNull();
    const t = restoreTemplates(false)[0]!;
    expect((await bans.unbanUser(BOSS, { userId: uid("rhea"), notice: notice(t.key) })).notice).toBe("sent");
    expect((await noticeRows()).map((r) => r.kind)).toEqual(["suspension", "reinstatement"]);
  });
});

describe("warnings", () => {
  it("record and email a warning without touching the account", async () => {
    signInAs("boss");
    const res = await adminWarnUser({ userId: uid("rhea"), ground: "spam_abuse", notice: notice("warning_spam_abuse") });
    expect(res).toMatchObject({ ok: true, notice: "sent" });
    expect((await rhea()).bannedAt).toBeNull();
    expect((await noticeRows()).map((r) => [r.kind, r.ground, r.templateKey])).toEqual([
      ["warning", "spam_abuse", "warning_spam_abuse"],
    ]);
    expect(sent.mock.calls[0]![0]).toMatchObject({ to: "rhea@example.com", subject: "A warning about your SpendChat account" });
    expect((await auditRows()).map((r) => [r.action, r.targetUserId, r.details])).toEqual([
      ["user.warn", uid("rhea"), { ground: "spam_abuse", templateKey: "warning_spam_abuse" }],
    ]);
    expect(setDisabled).not.toHaveBeenCalled();
  });

  it("never for yourself, a site admin or a suspended account, and never with a restore's template", async () => {
    const warn = (userId: string, n = notice("warning_spam_abuse")) =>
      bans.warnUser(BOSS, { userId, ground: "spam_abuse", notice: n });
    expect(await codeOf(warn(BOSS.id))).toBe("bad_request");
    expect(await codeOf(warn(uid("chief")))).toBe("conflict");
    expect(await codeOf(warn(uid("rhea"), filled("reinstated_warned")))).toBe("validation_error");
    await banRhea();
    expect(await codeOf(warn(uid("rhea")))).toBe("conflict");
    expect((await noticeRows()).map((r) => r.kind)).toEqual(["suspension"]);
  });
});

describe("appeals", () => {
  it("are accepted from the emailed link while the account is suspended by that notice — one open at a time", async () => {
    await banRhea();
    const token = lastAppealToken();
    expect(await appeals.getAppealLinkState(token)).toMatchObject({ status: "ok", ground: "spam_abuse" });

    const { id } = await appeals.submitAppeal({ token, message: `  ${MESSAGE}  ` });
    const [row] = await db().select().from(accountAppeals);
    expect(row).toMatchObject({ id, userId: uid("rhea"), status: "open", message: MESSAGE });
    expect(row!.noticeId).toBe((await noticeRows())[0]!.id);

    expect(await appeals.getAppealLinkState(token)).toEqual({ status: "open" });
    expect(await codeOf(appeals.submitAppeal({ token, message: MESSAGE }))).toBe("appeal_open");
  });

  it("need 20–5,000 characters", async () => {
    await banRhea();
    const token = lastAppealToken();
    expect(await codeOf(appeals.submitAppeal({ token, message: "too short" }))).toBe("validation_error");
    expect(await codeOf(appeals.submitAppeal({ token, message: "x".repeat(5001) }))).toBe("validation_error");
    expect(await codeOf(appeals.submitAppeal({ token }))).toBe("validation_error");
    expect(await db().select().from(accountAppeals)).toEqual([]);
  });

  it("are refused, politely, from a forged, expired or outdated link", async () => {
    await banRhea();
    const token = lastAppealToken();
    const [n] = await noticeRows();
    const secret = notices.appealSecret()!;

    expect(await codeOf(appeals.submitAppeal({ token: `${token.slice(0, -2)}AA`, message: MESSAGE }))).toBe("appeal_link_invalid");
    expect(await codeOf(appeals.submitAppeal({ token: "nonsense", message: MESSAGE }))).toBe("appeal_link_invalid");
    const expired = await signAppealToken(secret, { userId: uid("rhea"), noticeId: n!.id, expiresAt: new Date(Date.now() - 1000) });
    expect(await codeOf(appeals.submitAppeal({ token: expired, message: MESSAGE }))).toBe("appeal_link_expired");
    expect(await appeals.getAppealLinkState(expired)).toEqual({ status: "expired" });
    // A real signature for a notice that isn't a suspension of this account.
    const stray = await signAppealToken(secret, { userId: uid("boss"), noticeId: n!.id, expiresAt: new Date(Date.now() + 86_400_000) });
    expect(await codeOf(appeals.submitAppeal({ token: stray, message: MESSAGE }))).toBe("appeal_link_invalid");

    // Restored: nothing to appeal.
    await bans.unbanUser(BOSS, uid("rhea"));
    expect(await appeals.getAppealLinkState(token)).toEqual({ status: "restored" });
    expect(await codeOf(appeals.submitAppeal({ token, message: MESSAGE }))).toBe("appeal_not_suspended");

    // Banned again later: the first ban's link still can't reopen anything.
    await db().update(accountNotices).set({ createdAt: new Date(Date.now() - 3_600_000) }).where(eq(accountNotices.id, n!.id));
    await banRhea();
    expect(await codeOf(appeals.submitAppeal({ token, message: MESSAGE }))).toBe("appeal_not_suspended");
    expect((await appeals.submitAppeal({ token: lastAppealToken(), message: MESSAGE })).id).toBeTruthy();
  });

  it("are capped at three a day per account", async () => {
    await banRhea();
    const token = lastAppealToken();
    const earlier = new Date(Date.now() - 3_600_000);
    await db()
      .insert(accountAppeals)
      .values([1, 2, 3].map(() => ({ userId: uid("rhea"), message: MESSAGE, status: "closed" as const, createdAt: earlier })));
    expect(await codeOf(appeals.submitAppeal({ token, message: MESSAGE }))).toBe("rate_limited");
  });
});

describe("answering an appeal", () => {
  it("keeping the suspension: one reply email, the appeal answered, the ban kept, all audited", async () => {
    const id = await openAppeal();
    sent.mockClear();
    signInAs("boss");
    const res = await adminReplyToAppeal({ appealId: id, resolution: "upheld", notice: filled("appeal_upheld") });
    expect(res).toMatchObject({ ok: true, resolution: "upheld", notice: "sent", firebase: "unchanged" });

    expect((await rhea()).bannedAt).not.toBeNull();
    const [a] = await db().select().from(accountAppeals);
    expect(a).toMatchObject({ status: "answered", resolution: "upheld", repliedBy: uid("boss") });
    expect((await noticeRows()).map((r) => r.kind)).toEqual(["suspension", "appeal_reply"]);
    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent.mock.calls[0]![0]).toMatchObject({ to: "rhea@example.com", subject: "We've reviewed your appeal" });
    expect((await auditRows()).map((r) => [r.action, r.details])).toEqual([
      ["user.ban", { ground: "spam_abuse", templateKey: "suspension_spam_abuse" }],
      ["appeal.reply", { appealId: id, resolution: "upheld", templateKey: "appeal_upheld" }],
    ]);

    const view = await appeals.getAppeal(BOSS, id);
    expect(view?.reply).toMatchObject({ subject: "We've reviewed your appeal", emailStatus: "sent" });
    expect(view?.repliedByEmail).toBe("boss@example.com");

    // Answered once: the same link can't start another, and the reply can't be sent twice.
    expect(await codeOf(appeals.submitAppeal({ token: appealToken, message: MESSAGE }))).toBe("appeal_answered");
    expect(await appeals.getAppealLinkState(appealToken)).toEqual({ status: "answered" });
    expect(await codeOf(appeals.replyToAppeal(BOSS, { appealId: id, resolution: "upheld", notice: filled("appeal_upheld") }))).toBe(
      "conflict",
    );
  });

  it("restoring with a warning: lifts the ban (ground cleared, Firebase re-enabled) and sends one email", async () => {
    const id = await openAppeal();
    sent.mockClear();
    setDisabled.mockClear();
    const res = await appeals.replyToAppeal(BOSS, {
      appealId: id,
      resolution: "unbanned_warned",
      notice: filled("appeal_reinstated_warned"),
    });
    expect(res).toEqual({ resolution: "unbanned_warned", notice: "sent", firebase: "enabled", concurrentChange: false });

    const row = await rhea();
    expect([row.bannedAt, row.banGround, row.banReason]).toEqual([null, null, null]);
    expect(setDisabled).toHaveBeenCalledWith(row.firebaseUid, false);
    expect(sent).toHaveBeenCalledTimes(1);
    const [a] = await db().select().from(accountAppeals);
    expect(a).toMatchObject({ status: "answered", resolution: "unbanned_warned" });
    expect((await auditRows()).map((r) => r.action)).toEqual(["user.ban", "appeal.reply", "user.unban"]);
  });

  it("restoring: clears the ground too; the outcome must match its template", async () => {
    const id = await openAppeal();
    expect(
      await codeOf(appeals.replyToAppeal(BOSS, { appealId: id, resolution: "unbanned", notice: filled("appeal_upheld") })),
    ).toBe("validation_error");
    const t = appealReplyTemplate("unbanned");
    expect((await appeals.replyToAppeal(BOSS, { appealId: id, resolution: "unbanned", notice: notice(t.key) })).firebase).toBe(
      "enabled",
    );
    expect((await rhea()).banGround).toBeNull();
  });

  it("an appeal closed by an unban meanwhile can't be answered", async () => {
    const id = await openAppeal();
    await bans.unbanUser(BOSS, uid("rhea"));
    expect(
      await codeOf(appeals.replyToAppeal(BOSS, { appealId: id, resolution: "unbanned", notice: notice("appeal_reinstated") })),
    ).toBe("conflict");
    expect(await codeOf(appeals.replyToAppeal(BOSS, { appealId: "018f0000-0000-7000-8000-000000000000", resolution: "unbanned", notice: notice("appeal_reinstated") }))).toBe(
      "not_found",
    );
    expect((await noticeRows()).map((r) => r.kind)).toEqual(["suspension"]);
  });

  it("an unban from the user's page closes the open appeal", async () => {
    const id = await openAppeal();
    await bans.unbanUser(BOSS, uid("rhea"));
    const [a] = await db().select().from(accountAppeals).where(eq(accountAppeals.id, id));
    expect(a).toMatchObject({ status: "closed", resolution: "unbanned" });
    expect((await appeals.listAppeals(BOSS, { status: "closed" })).rows.map((r) => r.id)).toEqual([id]);
  });
});

describe("the admin's side", () => {
  it("is site admins only — anyone else gets a 404 and nothing is read or written", async () => {
    const id = await openAppeal();
    const notAdmin = { id: uid("rhea"), email: "rhea@example.com" };
    for (const call of [
      appeals.listAppeals(notAdmin, {}),
      appeals.getAppeal(notAdmin, id),
      appeals.replyToAppeal(notAdmin, { appealId: id, resolution: "unbanned", notice: notice("appeal_reinstated") }),
      notices.listNotices(notAdmin, uid("rhea")),
      notices.getBanGround(notAdmin, uid("rhea")),
      bans.warnUser(notAdmin, { userId: uid("chief"), ground: "spam_abuse", notice: notice("warning_spam_abuse") }),
    ]) {
      expect(await codeOf(call)).toBe("not_found");
    }
    signInAs("rhea");
    expect(await adminReplyToAppeal({ appealId: id, resolution: "unbanned", notice: notice("appeal_reinstated") })).toMatchObject({
      ok: false,
      code: "not_found",
    });
    expect((await rhea()).bannedAt).not.toBeNull();
    const [a] = await db().select().from(accountAppeals);
    expect(a!.status).toBe("open");
  });

  it("shows site admins the person's email and name, and who sent each notice", async () => {
    const id = await openAppeal();
    const [list, appeal, history] = [
      await appeals.listAppeals(BOSS, { status: "all" }),
      await appeals.getAppeal(BOSS, id),
      await notices.listNotices(BOSS, uid("rhea")),
    ];
    expect(list.rows[0]).toMatchObject({ userId: uid("rhea"), email: "rhea@example.com", name: "rhea" });
    expect(appeal?.account).toMatchObject({ id: uid("rhea"), email: "rhea@example.com", name: "rhea" });
    expect(history[0]).toMatchObject({ sentByEmail: expect.stringContaining("@example.com") });
    const json = JSON.stringify([list, appeal, history, await notices.getBanGround(BOSS, uid("rhea"))]);
    expect(json).not.toContain("•••");
    // The notice history keeps the words as sent — the name still a placeholder.
    expect(json).toContain("Hi {{name}},");
  });
});
