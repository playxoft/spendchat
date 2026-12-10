import "server-only";
import { and, count, desc, eq, gt, ne, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { accountAppeals, accountNotices, users } from "@/db/schema";
import {
  APPEAL_MESSAGE_MAX,
  APPEAL_MESSAGE_MIN,
  APPEAL_RESOLUTIONS,
  APPEALS_PER_DAY,
  isBanGround,
  type AppealResolution,
  type AppealStatus,
  type BanGround,
} from "@/lib/account-notices";
import { assertAdmin } from "@/lib/admin";
import { parseOrThrow } from "@/lib/api-response";
import { checkAppealToken, isAppealTokenShape, type AppealTokenClaims } from "@/lib/appeal-token";
import { ApiError, conflict, notFound } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { audit } from "@/services/admin";
import { clearBan, settleFirebase, type FirebaseBanState } from "@/services/admin-bans";
import {
  appealSecret,
  assertNoticeFits,
  deliverNotice,
  emailsOf,
  noticeInputSchema,
  recordNotice,
  type NoticeDelivery,
} from "@/services/account-notices";
import { notifyAppealReceived } from "@/services/ops-alerts";

/**
 * Appeals against a suspension (Terms §11): sent by the suspended person
 * from the signed link in their suspension notice — they can't sign in, so
 * the token (`lib/appeal-token.ts`) is how we know it's them — and answered by
 * a site admin at `/admin/appeals`.
 *
 * Who may appeal: the holder of an unexpired link for a suspension notice that
 * belongs to the account's **current** ban (sent at or after `banned_at` — a
 * link from an earlier, lifted ban can't reopen anything). One open appeal at
 * a time, `APPEALS_PER_DAY` in 24 hours, and none once we've answered an
 * appeal on that notice (they reply to our email instead). Each refusal is a
 * polite sentence the appeal page can show as it is.
 *
 * The answer is one email — an `appeal_reply` notice — and an outcome: keep
 * the suspension, restore the account, or restore it with a warning (the
 * reply carries the warning). Restoring goes through `clearBan`, the same
 * path as an unban from the user page, in the same transaction as the reply;
 * Firebase is re-enabled after commit (`settleFirebase`, which follows any
 * change another admin made meanwhile). All audited (`appeal.reply`, and
 * `user.unban` for a restore). Lock order is the account row, then the
 * appeal — the same as an unban (`clearBan` closes the account's appeals
 * under the account's lock) — so the two can't deadlock.
 *
 * What the admin sees follows the console's privacy contract
 * (`admin-monitor.ts`): the account by id, email and name. The appeal text
 * itself is shown — like a contact message, it's written to us so that we'd
 * read it — but never leaves the console: the Telegram alert carries the
 * ground and a masked email only.
 */

type Admin = { id: string; email: string | null };

/** Per page in the admin list. */
export const APPEALS_PAGE_SIZE = 50;
const PREVIEW_CHARS = 160;
const DAY_MS = 86_400_000;

const uuidSchema = z.string().uuid();

/* ------------------------------------------------------------------------- */
/* The person's side                                                          */
/* ------------------------------------------------------------------------- */

/** What the appeal page shows for a link. */
export type AppealLinkState =
  | { status: "ok"; ground: BanGround | null; suspendedAt: string; expiresAt: string }
  /** An appeal is waiting for our reply. */
  | { status: "open" }
  /** We've already answered an appeal on this notice. */
  | { status: "answered" }
  /** The account isn't suspended by this decision any more. */
  | { status: "restored" }
  | { status: "expired" }
  | { status: "invalid" };

type Refusal = Exclude<AppealLinkState["status"], "ok">;

const REFUSALS: Record<Refusal, { status: number; code: string; message: string }> = {
  invalid: {
    status: 404,
    code: "appeal_link_invalid",
    message: "This appeal link isn't valid. Check that you copied all of it, or contact us instead.",
  },
  expired: {
    status: 410,
    code: "appeal_link_expired",
    message: "This appeal link has expired. If you still want us to review the decision, contact us.",
  },
  restored: {
    status: 409,
    code: "appeal_not_suspended",
    message: "This account isn't suspended by this decision any more, so there's nothing to appeal.",
  },
  open: {
    status: 409,
    code: "appeal_open",
    message: "We already have your appeal and a person on our team is looking at it. We'll reply by email.",
  },
  answered: {
    status: 409,
    code: "appeal_answered",
    message: "We've already replied to your appeal by email. If something has changed, reply to that email.",
  },
};

function refusal(kind: Refusal): ApiError {
  const r = REFUSALS[kind];
  return new ApiError(r.status, r.code, r.message);
}

type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

async function verify(token: unknown): Promise<{ status: "ok"; claims: AppealTokenClaims } | { status: Refusal }> {
  if (!isAppealTokenShape(token)) return { status: "invalid" };
  const secret = appealSecret();
  if (!secret) return { status: "invalid" };
  const check = await checkAppealToken(secret, token);
  if (check.status === "invalid") return { status: "invalid" };
  if (check.status === "expired") return { status: "expired" };
  return { status: "ok", claims: check.claims };
}

/**
 * Where the link stands against the database: the account, the notice it
 * names, and whether an appeal can be sent on it now. `lock` takes the
 * account row `FOR UPDATE`, so two submissions can't both pass the "one
 * open" and per-day checks.
 */
async function standing(
  db: Db | Tx,
  claims: AppealTokenClaims,
  opts: { lock: boolean; now: Date },
): Promise<{ status: "ok"; ground: BanGround | null; suspendedAt: Date } | { status: Refusal | "busy" }> {
  const q = db
    .select({ bannedAt: users.bannedAt, banGround: users.banGround })
    .from(users)
    .where(eq(users.id, claims.userId))
    .limit(1);
  const [account] = opts.lock ? await q.for("update") : await q;
  if (!account) return { status: "invalid" };

  const [notice] = await db
    .select({ createdAt: accountNotices.createdAt, ground: accountNotices.ground })
    .from(accountNotices)
    .where(
      and(
        eq(accountNotices.id, claims.noticeId),
        eq(accountNotices.userId, claims.userId),
        eq(accountNotices.kind, "suspension"),
      ),
    )
    .limit(1);
  if (!notice) return { status: "invalid" };
  if (!account.bannedAt || notice.createdAt.getTime() < account.bannedAt.getTime()) return { status: "restored" };

  const [openRow] = await db
    .select({ id: accountAppeals.id })
    .from(accountAppeals)
    .where(and(eq(accountAppeals.userId, claims.userId), eq(accountAppeals.status, "open")))
    .limit(1);
  if (openRow) return { status: "open" };

  const [answered] = await db
    .select({ id: accountAppeals.id })
    .from(accountAppeals)
    .where(and(eq(accountAppeals.noticeId, claims.noticeId), ne(accountAppeals.status, "open")))
    .limit(1);
  if (answered) return { status: "answered" };

  const [recent] = await db
    .select({ n: count() })
    .from(accountAppeals)
    .where(and(eq(accountAppeals.userId, claims.userId), gt(accountAppeals.createdAt, new Date(opts.now.getTime() - DAY_MS))));
  if ((recent?.n ?? 0) >= APPEALS_PER_DAY) return { status: "busy" };

  const ground = account.banGround ?? notice.ground;
  return { status: "ok", ground: isBanGround(ground) ? ground : null, suspendedAt: account.bannedAt };
}

/** The appeal page's state for a link — read only, no session needed. */
export async function getAppealLinkState(token: string): Promise<AppealLinkState> {
  const v = await verify(token);
  if (v.status !== "ok") return { status: v.status };
  const s = await standing(getDb(), v.claims, { lock: false, now: new Date() });
  if (s.status === "busy") return { status: "open" };
  if (s.status !== "ok") return { status: s.status };
  return {
    status: "ok",
    ground: s.ground,
    suspendedAt: s.suspendedAt.toISOString(),
    expiresAt: v.claims.expiresAt.toISOString(),
  };
}

const submitSchema = z.object({
  token: z.string({ error: "This appeal link isn't valid." }).max(200),
  message: z
    .string({ error: "Tell us why you think this was a mistake" })
    .trim()
    .min(APPEAL_MESSAGE_MIN, `Write at least ${APPEAL_MESSAGE_MIN} characters, so we can understand what happened`)
    .max(APPEAL_MESSAGE_MAX, `Keep it under ${APPEAL_MESSAGE_MAX.toLocaleString("en-US")} characters`),
});

/**
 * Store one appeal from the appeal page and tell the team (`notifyAppealReceived`).
 * `input` is the posted JSON `{ token, message }`. Throws a polite `ApiError`
 * for every refusal (see `REFUSALS`), a 422 for a message out of bounds and a
 * 429 past the daily cap.
 */
export async function submitAppeal(input: unknown, now: Date = new Date()): Promise<{ id: string }> {
  const raw = (input && typeof input === "object" ? input : {}) as { token?: unknown };
  const v = await verify(raw.token);
  if (v.status !== "ok") throw refusal(v.status);
  const { message } = parseOrThrow(submitSchema, input);
  const { userId, noticeId } = v.claims;

  const id = await getDb().transaction(async (tx) => {
    const s = await standing(tx, v.claims, { lock: true, now });
    if (s.status === "busy") {
      throw new ApiError(429, "rate_limited", "You've sent several appeals today. Please wait a day, or reply to our email.");
    }
    if (s.status !== "ok") throw refusal(s.status);
    const [row] = await tx
      .insert(accountAppeals)
      .values({ userId, noticeId, message, status: "open", createdAt: now, updatedAt: now })
      .returning({ id: accountAppeals.id });
    return row!.id;
  });

  logger.info("A suspended account sent an appeal", { event: "appeal.received", appealId: id, targetUserId: userId });
  notifyAppealReceived(id);
  return { id };
}

/* ------------------------------------------------------------------------- */
/* The admin's side                                                           */
/* ------------------------------------------------------------------------- */

export type AdminAppealRow = {
  id: string;
  userId: string;
  email: string | null;
  name: string | null;
  /** The ground of the suspension it answers. */
  ground: string | null;
  status: AppealStatus;
  resolution: string | null;
  /** The start of what they wrote, plain text. */
  preview: string;
  createdAt: string;
  repliedAt: string | null;
};

export type AppealsPage = {
  rows: AdminAppealRow[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<AppealStatus, number>;
};

export type AppealFilter = AppealStatus | "all";

const listSchema = z.object({
  status: z.enum(["open", "answered", "closed", "all"]).default("open"),
  page: z.number().int().min(1).max(10_000).default(1),
});

/** Appeals, newest first, 50 a page, with a count per status. */
export async function listAppeals(admin: Admin, input: { status?: AppealFilter; page?: number }): Promise<AppealsPage> {
  assertAdmin(admin);
  const q = parseOrThrow(listSchema, input);
  const db = getDb();
  const cond: SQL | undefined = q.status === "all" ? undefined : eq(accountAppeals.status, q.status);

  const [rows, [total], byStatus] = await Promise.all([
    db
      .select({
        id: accountAppeals.id,
        userId: accountAppeals.userId,
        email: users.email,
        name: users.name,
        ground: accountNotices.ground,
        status: accountAppeals.status,
        resolution: accountAppeals.resolution,
        preview: sql<string>`left(${accountAppeals.message}, ${PREVIEW_CHARS})`,
        createdAt: accountAppeals.createdAt,
        repliedAt: accountAppeals.repliedAt,
      })
      .from(accountAppeals)
      .innerJoin(users, eq(users.id, accountAppeals.userId))
      .leftJoin(accountNotices, eq(accountNotices.id, accountAppeals.noticeId))
      .where(cond)
      .orderBy(desc(accountAppeals.createdAt), desc(accountAppeals.id))
      .limit(APPEALS_PAGE_SIZE)
      .offset((q.page - 1) * APPEALS_PAGE_SIZE),
    db.select({ n: count() }).from(accountAppeals).where(cond),
    db.select({ status: accountAppeals.status, n: count() }).from(accountAppeals).groupBy(accountAppeals.status),
  ]);

  const counts: Record<AppealStatus, number> = { open: 0, answered: 0, closed: 0 };
  for (const r of byStatus) counts[r.status] = r.n;

  return {
    rows: rows.map((r) => ({
      id: r.id,
      userId: r.userId,
      email: r.email,
      name: r.name,
      ground: r.ground,
      status: r.status,
      resolution: r.resolution,
      preview: r.preview,
      createdAt: r.createdAt.toISOString(),
      repliedAt: r.repliedAt?.toISOString() ?? null,
    })),
    total: total?.n ?? 0,
    page: q.page,
    pageSize: APPEALS_PAGE_SIZE,
    counts,
  };
}

type NoticeView = { id: string; subject: string; body: string; ground: string | null; createdAt: string };

export type AdminAppeal = {
  id: string;
  status: AppealStatus;
  resolution: AppealResolution | null;
  message: string;
  createdAt: string;
  repliedAt: string | null;
  /** The email of the admin who answered. */
  repliedByEmail: string | null;
  account: { id: string; email: string | null; name: string | null; bannedAt: string | null; ground: string | null };
  /** The suspension notice it answers (as sent, placeholders unfilled). */
  notice: NoticeView | null;
  /** Our reply, once there is one. */
  reply: (NoticeView & { emailStatus: string }) | null;
};

function asResolution(value: string | null): AppealResolution | null {
  return (APPEAL_RESOLUTIONS as readonly string[]).includes(value ?? "") ? (value as AppealResolution) : null;
}

/** One appeal in full, or null for an unknown or malformed id. */
export async function getAppeal(admin: Admin, id: string): Promise<AdminAppeal | null> {
  assertAdmin(admin);
  if (!uuidSchema.safeParse(id).success) return null;
  const db = getDb();
  const [a] = await db
    .select({
      id: accountAppeals.id,
      userId: accountAppeals.userId,
      noticeId: accountAppeals.noticeId,
      status: accountAppeals.status,
      resolution: accountAppeals.resolution,
      message: accountAppeals.message,
      createdAt: accountAppeals.createdAt,
      repliedAt: accountAppeals.repliedAt,
      repliedBy: accountAppeals.repliedBy,
      email: users.email,
      name: users.name,
      bannedAt: users.bannedAt,
      banGround: users.banGround,
    })
    .from(accountAppeals)
    .innerJoin(users, eq(users.id, accountAppeals.userId))
    .where(eq(accountAppeals.id, id))
    .limit(1);
  if (!a) return null;

  const noticeColumns = {
    id: accountNotices.id,
    subject: accountNotices.subject,
    body: accountNotices.body,
    ground: accountNotices.ground,
    createdAt: accountNotices.createdAt,
    emailStatus: accountNotices.emailStatus,
  };
  const [[notice], [reply], admins] = await Promise.all([
    a.noticeId
      ? db.select(noticeColumns).from(accountNotices).where(eq(accountNotices.id, a.noticeId)).limit(1)
      : Promise.resolve([]),
    // The reply is the appeal_reply notice written with the answer, at the same instant.
    a.repliedAt
      ? db
          .select(noticeColumns)
          .from(accountNotices)
          .where(
            and(
              eq(accountNotices.userId, a.userId),
              eq(accountNotices.kind, "appeal_reply"),
              eq(accountNotices.createdAt, a.repliedAt),
            ),
          )
          .limit(1)
      : Promise.resolve([]),
    emailsOf([a.repliedBy]),
  ]);
  const view = (n: typeof notice): NoticeView | null =>
    n ? { id: n.id, subject: n.subject, body: n.body, ground: n.ground, createdAt: n.createdAt.toISOString() } : null;

  return {
    id: a.id,
    status: a.status,
    resolution: asResolution(a.resolution),
    message: a.message,
    createdAt: a.createdAt.toISOString(),
    repliedAt: a.repliedAt?.toISOString() ?? null,
    repliedByEmail: a.repliedBy ? (admins.get(a.repliedBy) ?? null) : null,
    account: {
      id: a.userId,
      email: a.email,
      name: a.name,
      bannedAt: a.bannedAt?.toISOString() ?? null,
      ground: a.banGround,
    },
    notice: view(notice),
    reply: reply ? { ...view(reply)!, emailStatus: reply.emailStatus } : null,
  };
}

export type ReplyToAppealInput = {
  appealId: string;
  resolution: AppealResolution;
  notice: { templateKey: string | null; subject: string; body: string };
};

export type AppealReplyResult = {
  resolution: AppealResolution;
  /** How the reply's email went. */
  notice: NoticeDelivery;
  /** Firebase after a restore; `unchanged` when nothing was lifted. */
  firebase: FirebaseBanState | "unchanged";
  /** Another admin changed the ban while the restore reached Firebase (see `settleFirebase`). */
  concurrentChange: boolean;
};

const replySchema = z.object({
  appealId: z.string().uuid("That appeal id isn't valid"),
  resolution: z.enum(APPEAL_RESOLUTIONS, { error: "Choose an outcome" }),
  notice: noticeInputSchema,
});

/**
 * Answer an open appeal: record and email the reply, mark the appeal
 * answered, and for a restore lift the ban — all in one transaction, then
 * Firebase and the email after it commits.
 */
export async function replyToAppeal(admin: Admin, input: unknown): Promise<AppealReplyResult> {
  assertAdmin(admin);
  const { appealId, resolution, notice } = parseOrThrow(replySchema, input);
  assertNoticeFits(notice, "appeal_reply", (t) => t.outcome === resolution);

  // Whose appeal it is, read without a lock: the account row is locked first, below.
  const [owner] = await getDb()
    .select({ userId: accountAppeals.userId })
    .from(accountAppeals)
    .where(eq(accountAppeals.id, appealId))
    .limit(1);
  if (!owner) throw notFound("No appeal with that id");

  const done = await getDb().transaction(async (tx) => {
    // The account first, then the appeal — `unbanUser` → `clearBan` locks in the same order.
    const [account] = await tx
      .select({ firebaseUid: users.firebaseUid, bannedAt: users.bannedAt, banGround: users.banGround })
      .from(users)
      .where(eq(users.id, owner.userId))
      .limit(1)
      .for("update");
    if (!account) throw notFound("No appeal with that id");

    // Re-checked under its lock: it may have been answered, or closed by an unban, meanwhile.
    const [appeal] = await tx
      .select({ userId: accountAppeals.userId, status: accountAppeals.status })
      .from(accountAppeals)
      .where(eq(accountAppeals.id, appealId))
      .limit(1)
      .for("update");
    if (!appeal || appeal.userId !== owner.userId) throw notFound("No appeal with that id");
    if (appeal.status !== "open") throw conflict("This appeal has already been answered.");
    if (resolution === "upheld" && !account.bannedAt) {
      throw conflict("This account isn't suspended any more, so there's no suspension to keep.");
    }

    const now = new Date();
    const noticeId = await recordNotice(tx, {
      userId: appeal.userId,
      kind: "appeal_reply",
      ground: account.banGround,
      notice,
      sentBy: admin.id,
      at: now,
    });
    await tx
      .update(accountAppeals)
      .set({ status: "answered", resolution, repliedBy: admin.id, repliedAt: now, updatedAt: now })
      .where(eq(accountAppeals.id, appealId));
    await audit(
      tx,
      admin,
      "appeal.reply",
      { targetUserId: appeal.userId },
      { appealId, resolution, templateKey: notice.templateKey },
    );
    const lift = resolution !== "upheld" && account.bannedAt !== null;
    if (lift) {
      await clearBan(tx, admin, appeal.userId, { ground: account.banGround, templateKey: notice.templateKey });
    }
    return { userId: appeal.userId, firebaseUid: account.firebaseUid, noticeId, lift };
  });

  const settled = done.lift ? await settleFirebase(admin, done.userId, done.firebaseUid, false) : null;
  const sent = await deliverNotice(done.noticeId);
  return {
    resolution,
    notice: sent,
    firebase: settled?.state ?? "unchanged",
    concurrentChange: settled?.concurrentChange ?? false,
  };
}
