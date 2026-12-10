import "server-only";
import { and, desc, eq, gte, inArray, isNotNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { accountNotices, users } from "@/db/schema";
import {
  APPEAL_WINDOW_DAYS,
  BAN_GROUND_KEYS,
  NOTICE_BODY_MAX,
  NOTICE_SUBJECT_MAX,
  getNoticeTemplate,
  isBanGround,
  noticeProblems,
  type BanGround,
  type NoticeKind,
  type NoticeTemplate,
} from "@/lib/account-notices";
import { assertAdmin } from "@/lib/admin";
import { signAppealToken } from "@/lib/appeal-token";
import { redactEmail, sendEmail } from "@/lib/email";
import { accountNoticeEmail, siteUrl } from "@/lib/email-templates";
import { validationError } from "@/lib/errors";
import { describeError, logger } from "@/lib/logger";
import { siteConfig } from "@/lib/site";

/**
 * Recording and emailing the notices a site admin sends about an account
 * (`account_notices`; the rules and templates are `lib/account-notices.ts`).
 *
 * A notice is written **in the same transaction** as what it announces (the
 * ban, the unban, the appeal's answer) — the record of what we told whom
 * can't drift from what we did — and emailed **after** that commits, so a
 * mail failure never undoes the decision. The body is stored as the admin
 * left it, placeholders unfilled: `{{name}}` is filled from the account at
 * send time (so the record says what the admin wrote, and a later rename
 * doesn't rewrite history) and the appeal link, a credential, is minted then
 * and never stored.
 *
 * `email_status`: `sent` once it's handed to the mail service (delivery
 * itself is fire-and-forget in `lib/email.ts`; a bounce shows in the logs as
 * `email.failed`), `skipped` when the account has no address or mail isn't
 * set up here, `failed` when building or queueing it threw. The admin who
 * sent it is told which (`NoticeDelivery` — `skipped` split into its two
 * reasons), and a notice that wasn't emailed is still on the record.
 *
 * Sent to the account's own address, from the usual sender, with replies
 * going to support. Not counted against any email quota: like the welcome
 * email it goes to the account's own verified address, and only a site admin
 * can trigger it.
 */

type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Admin = { id: string; email: string | null };

/** A notice's `email_status` as stored. */
export type NoticeEmailStatus = "sent" | "failed" | "skipped";

/**
 * How sending one notice went, as the admin is told: handed to the mail
 * service, not emailed because the account has no address (`no_address`) or
 * mail isn't set up on this server (`mail_off`) — both stored as `skipped` —
 * or `failed`. The notice is recorded in every case.
 */
export type NoticeDelivery = "sent" | "failed" | "no_address" | "mail_off";

function storedStatus(delivery: NoticeDelivery): NoticeEmailStatus {
  return delivery === "sent" || delivery === "failed" ? delivery : "skipped";
}

/** What the admin's composer sends: a template's key (or none) and the words as edited. */
export type NoticeInput = { templateKey: string | null; subject: string; body: string };

export const noticeInputSchema = z.object({
  templateKey: z.string().max(60).nullable().optional().default(null),
  subject: z
    .string({ error: "Give the notice a subject" })
    .trim()
    .min(1, "Give the notice a subject")
    .max(NOTICE_SUBJECT_MAX, `Keep the subject under ${NOTICE_SUBJECT_MAX} characters`),
  body: z
    .string({ error: "Write the notice" })
    .trim()
    .min(1, "Write the notice")
    .max(NOTICE_BODY_MAX, `Keep the notice under ${NOTICE_BODY_MAX.toLocaleString("en-US")} characters`),
});

export const banGroundSchema = z.enum(BAN_GROUND_KEYS as [BanGround, ...BanGround[]], {
  error: "Choose the ground for this",
});

/**
 * Check a parsed notice against the rules for its kind: placeholders it may
 * use, no `[[…]]` fill-ins left, and a template (when one is named) of the
 * same kind that passes `fits` (a restore's warning, an appeal's outcome).
 */
export function assertNoticeFits(
  notice: NoticeInput,
  kind: NoticeKind,
  fits: (template: NoticeTemplate) => boolean = () => true,
): void {
  const problem =
    noticeProblems(notice.subject, { kind, field: "subject" }) ?? noticeProblems(notice.body, { kind, field: "body" });
  if (problem) throw validationError(problem, { notice: problem });
  if (notice.templateKey !== null) {
    const template = getNoticeTemplate(notice.templateKey);
    if (!template || template.kind !== kind || !fits(template)) {
      throw validationError("That template doesn't fit this notice.");
    }
  }
}

/** Write one notice row inside the caller's transaction. Its email waits for `deliverNotice`. */
export async function recordNotice(
  tx: Tx,
  input: {
    userId: string;
    kind: NoticeKind;
    ground: string | null;
    notice: NoticeInput;
    sentBy: string;
    /** When it was sent — given, so a suspension notice is never "older" than its ban. */
    at?: Date;
  },
): Promise<string> {
  const [row] = await tx
    .insert(accountNotices)
    .values({
      userId: input.userId,
      kind: input.kind,
      ground: input.ground,
      templateKey: input.notice.templateKey,
      subject: input.notice.subject,
      body: input.notice.body,
      emailStatus: "skipped",
      sentBy: input.sentBy,
      createdAt: input.at ?? new Date(),
    })
    .returning({ id: accountNotices.id });
  return row!.id;
}

/* ------------------------------------------------------------------------- */
/* The appeal link's secret                                                   */
/* ------------------------------------------------------------------------- */

/** Used only where no server secret exists at all — tests and a bare `next dev`. */
const DEV_SECRET = "spendchat-account-appeal-dev-secret";
let warnedNoSecret = false;

/**
 * The HMAC key for appeal links: `APPEAL_TOKEN_SECRET` when it's set, else the
 * first server-only secret every deployment already has (the same fallbacks
 * as the contact form, under a label of its own, so nothing derived from it
 * leaves the server). Rotating it voids the links already sent — the appeal
 * page then points to /contact. In production with no secret at all there are
 * no appeal links (null), rather than links anyone could forge.
 */
export function appealSecret(): string | null {
  const found = [
    process.env.APPEAL_TOKEN_SECRET,
    process.env.CONTACT_FORM_SECRET,
    process.env.ZEPTOMAIL_TOKEN,
    process.env.R2_SECRET_ACCESS_KEY,
    process.env.NEON_POSTGRES_DATABASE_URL,
  ].find((v): v is string => typeof v === "string" && v.length >= 16);
  if (found) return found;
  if (process.env.NODE_ENV === "production") {
    if (!warnedNoSecret) {
      warnedNoSecret = true;
      logger.warn("Appeal links are off because the server has no secret to sign them with", {
        event: "appeal.secret_missing",
      });
    }
    return null;
  }
  return DEV_SECRET;
}

export function appealUrl(token: string): string {
  return siteUrl(`/appeal/${token}`);
}

/** The same test `lib/email.ts` makes before it sends anything. */
function mailConfigured(): boolean {
  return Boolean(process.env.ZEPTOMAIL_TOKEN && process.env.MAIL_FROM_ADDRESS);
}

/* ------------------------------------------------------------------------- */
/* Sending                                                                    */
/* ------------------------------------------------------------------------- */

/**
 * Email a recorded notice to the account's own address, after the change it
 * announces has committed. Never throws: whatever goes wrong is `failed` on
 * the row (and a warning in the logs), and the decision stands.
 */
export async function deliverNotice(noticeId: string): Promise<NoticeDelivery> {
  const db = getDb();
  let delivery: NoticeDelivery;
  try {
    const [row] = await db
      .select({
        userId: accountNotices.userId,
        kind: accountNotices.kind,
        subject: accountNotices.subject,
        body: accountNotices.body,
        createdAt: accountNotices.createdAt,
        email: users.email,
        name: users.name,
      })
      .from(accountNotices)
      .innerJoin(users, eq(users.id, accountNotices.userId))
      .where(eq(accountNotices.id, noticeId))
      .limit(1);
    if (!row) {
      logger.warn("An account notice couldn't be emailed because its record wasn't found", {
        event: "account_notice.failed",
        noticeId,
      });
      return "failed";
    }
    if (!row.email || !mailConfigured()) {
      delivery = row.email ? "mail_off" : "no_address";
      logger.warn(
        row.email
          ? "An account notice wasn't emailed because mail isn't set up on this server"
          : "An account notice wasn't emailed because the account has no email address",
        { event: "account_notice.skipped", noticeId, targetUserId: row.userId, kind: row.kind, reason: delivery },
      );
    } else {
      let link: string | null = null;
      if (row.kind === "suspension") {
        const secret = appealSecret();
        if (secret) {
          const expiresAt = new Date(row.createdAt.getTime() + APPEAL_WINDOW_DAYS * 86_400_000);
          link = appealUrl(await signAppealToken(secret, { userId: row.userId, noticeId, expiresAt }));
        }
      }
      const email = accountNoticeEmail({
        kind: row.kind,
        subject: row.subject,
        body: row.body,
        name: row.name,
        appealUrl: link,
        recipientEmail: row.email,
      });
      sendEmail({ to: row.email, replyTo: siteConfig.supportEmail, ...email });
      logger.info(`Account notice (${row.kind}) queued for ${redactEmail(row.email)}`, {
        event: "account_notice.queued",
        noticeId,
        targetUserId: row.userId,
        kind: row.kind,
      });
      delivery = "sent";
    }
  } catch (err) {
    logger.warn(`An account notice couldn't be emailed: ${describeError(err)}`, {
      event: "account_notice.failed",
      noticeId,
    });
    delivery = "failed";
  }
  try {
    await db.update(accountNotices).set({ emailStatus: storedStatus(delivery) }).where(eq(accountNotices.id, noticeId));
  } catch (err) {
    logger.warn(`Couldn't record how an account notice's email went: ${describeError(err)}`, {
      event: "account_notice.status_failed",
      noticeId,
    });
  }
  return delivery;
}

/* ------------------------------------------------------------------------- */
/* Reads                                                                      */
/* ------------------------------------------------------------------------- */

/** A notice as the admin's history shows it: the words as sent (placeholders unfilled) and who sent it. */
export type AdminNotice = {
  id: string;
  kind: NoticeKind;
  ground: string | null;
  templateKey: string | null;
  subject: string;
  body: string;
  emailStatus: NoticeEmailStatus;
  createdAt: string;
  /** The sending admin's email. */
  sentByEmail: string | null;
};

/** Every notice sent about one account, newest first (at most 100). */
export async function listNotices(admin: Admin, userId: string): Promise<AdminNotice[]> {
  assertAdmin(admin);
  if (!z.string().uuid().safeParse(userId).success) return [];
  const rows = await getDb()
    .select({
      id: accountNotices.id,
      kind: accountNotices.kind,
      ground: accountNotices.ground,
      templateKey: accountNotices.templateKey,
      subject: accountNotices.subject,
      body: accountNotices.body,
      emailStatus: accountNotices.emailStatus,
      createdAt: accountNotices.createdAt,
      sentBy: accountNotices.sentBy,
    })
    .from(accountNotices)
    .where(eq(accountNotices.userId, userId))
    .orderBy(desc(accountNotices.createdAt), desc(accountNotices.id))
    .limit(100);
  const senderEmails = await emailsOf(rows.map((r) => r.sentBy));
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    ground: r.ground,
    templateKey: r.templateKey,
    subject: r.subject,
    body: r.body,
    emailStatus: toStatus(r.emailStatus),
    createdAt: r.createdAt.toISOString(),
    sentByEmail: r.sentBy ? (senderEmails.get(r.sentBy) ?? null) : null,
  }));
}
function toStatus(value: string): NoticeEmailStatus {
  return value === "sent" || value === "failed" ? value : "skipped";
}

/** Emails of the given accounts (the admins who sent or answered), one query. */
export async function emailsOf(ids: (string | null)[]): Promise<Map<string, string | null>> {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (unique.length === 0) return new Map();
  const rows = await getDb()
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(inArray(users.id, unique));
  return new Map(rows.map((r) => [r.id, r.email]));
}

/** The account's current ground, for the admin's user page (null when not suspended). */
export async function getBanGround(admin: Admin, userId: string): Promise<BanGround | null> {
  assertAdmin(admin);
  if (!z.string().uuid().safeParse(userId).success) return null;
  const [row] = await getDb()
    .select({ ground: users.banGround })
    .from(users)
    .where(and(eq(users.id, userId), isNotNull(users.bannedAt)))
    .limit(1);
  return isBanGround(row?.ground) ? row.ground : null;
}

/** Who a suspended web session belongs to, from its verified token (`getSessionState`). */
export type SuspendedSessionAccount = { firebaseUid: string; email: string | null };

/** What `/suspended` may tell the person about their own suspension. */
export type SuspensionShown = {
  /** The ground they were told; null when not on file (or not suspended after all). */
  ground: BanGround | null;
  /** A suspension notice for the **current** ban was handed to the mail service. */
  noticeEmailed: boolean;
};

const NOTHING_SHOWN: SuspensionShown = { ground: null, noticeEmailed: false };

/**
 * The suspended account a session belongs to, for `/suspended`: its ground,
 * and whether we've emailed a notice about this ban — so the page says "we've
 * emailed you" only when we have, and points to /contact otherwise. Found the
 * way `resolveUser` finds it (the Firebase uid, or the verified email a
 * banned account keeps when a new login arrives for it). `account` is null
 * when the server couldn't tell whose session it was; nothing else about the
 * account is read or shown, and the private note never is.
 */
export async function suspensionShownTo(account: SuspendedSessionAccount | null): Promise<SuspensionShown> {
  if (!account) return NOTHING_SHOWN;
  try {
    const db = getDb();
    const email = account.email?.trim().toLowerCase() || null;
    const [row] = await db
      .select({ id: users.id, bannedAt: users.bannedAt, ground: users.banGround })
      .from(users)
      .where(
        and(
          isNotNull(users.bannedAt),
          email
            ? or(eq(users.firebaseUid, account.firebaseUid), sql`lower(${users.email}) = ${email}`)
            : eq(users.firebaseUid, account.firebaseUid),
        ),
      )
      .limit(1);
    if (!row?.bannedAt) return NOTHING_SHOWN;
    const [emailed] = await db
      .select({ id: accountNotices.id })
      .from(accountNotices)
      .where(
        and(
          eq(accountNotices.userId, row.id),
          eq(accountNotices.kind, "suspension"),
          eq(accountNotices.emailStatus, "sent"),
          // This ban's notices only: one from an earlier, lifted ban says nothing about this one.
          gte(accountNotices.createdAt, row.bannedAt),
        ),
      )
      .limit(1);
    return { ground: isBanGround(row.ground) ? row.ground : null, noticeEmailed: Boolean(emailed) };
  } catch (err) {
    logger.warn(`Couldn't read the suspension shown on the suspended page: ${describeError(err)}`, {
      event: "account_notice.suspended_page_failed",
    });
    return NOTHING_SHOWN;
  }
}
