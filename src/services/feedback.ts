import "server-only";
import { and, count, desc, eq, gte, isNotNull, lt, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "@/db";
import { feedback, users, FEEDBACK_KINDS, FEEDBACK_STATUSES } from "@/db/schema";
import { assertAdmin } from "@/lib/admin";
import { parseOrThrow } from "@/lib/api-response";
import { ApiError, notFound, tooManyRequests } from "@/lib/errors";
import { safeClientSummary, safePagePath } from "@/lib/feedback-client";
import { imageExtension, imageTypeOfKey, sniffImageType } from "@/lib/image-sniff";
import { describeError, logger } from "@/lib/logger";
import { deleteObject, deleteObjects, isR2Configured, signedGetUrl, uploadObject } from "@/lib/r2";
import { APP_VERSION } from "@/lib/version";
import { ADMIN_PAGE_SIZE, type AdminPage } from "@/services/admin-monitor";
import { audit } from "@/services/admin";
import { notifyFeedback } from "@/services/ops-alerts";

/**
 * Feedback people send from the account menu ("Send feedback"), with an
 * optional screenshot of their own screen, and the site admin's list of it
 * (`/admin/feedback`). See the `feedback` table for what's stored and why.
 *
 * Privacy: the admin list shows the sender by id, email and name (the
 * console's contract, `admin-monitor.ts`). The message itself is shown,
 * because reading it is the point; it's plain text the person wrote *to us*. Screenshots live under `feedback/<userId>/` in R2,
 * are served only through short-lived presigned URLs, and are not workspace
 * storage — nothing counts them toward a quota.
 */

type Admin = { id: string; email: string | null };

export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

export const FEEDBACK_MESSAGE_MAX = 2000;
/** Screenshot cap after the browser encodes it. */
export const FEEDBACK_SCREENSHOT_MAX_BYTES = 3 * 1024 * 1024;
export const FEEDBACK_SCREENSHOT_TYPES = ["image/jpeg", "image/webp", "image/png"] as const;
/** Per person per UTC day. */
export const FEEDBACK_PER_DAY = 10;
/** Feedback older than this is deleted, screenshot and all, by the daily sweep (`purgeOldFeedback`). */
export const FEEDBACK_RETENTION_DAYS = 730;

export type SubmitFeedbackInput = {
  kind: FeedbackKind;
  message: string;
  /**
   * `location.pathname` — the service drops anything after `?` or `#`, and
   * keeps it only if it's a plain path (`safePagePath`), else null.
   */
  pagePath?: string | null;
  /**
   * Coarse client summary, e.g. "Chrome 131 · macOS · 1440×900" — kept only in
   * exactly that shape (`safeClientSummary`), else null.
   */
  client?: string | null;
};

export type FeedbackScreenshot = {
  bytes: Uint8Array;
  contentType: (typeof FEEDBACK_SCREENSHOT_TYPES)[number];
};

export type AdminFeedbackRow = {
  id: string;
  userId: string;
  userEmail: string | null;
  userName: string | null;
  userBanned: boolean;
  workspaceId: string | null;
  kind: FeedbackKind;
  message: string;
  pagePath: string | null;
  client: string | null;
  appVersion: string | null;
  status: FeedbackStatus;
  createdAt: string;
  /** Short-lived presigned GET (`signedGetUrl`), or null with no screenshot. */
  screenshotUrl: string | null;
  screenshotBytes: number | null;
};

export type ListFeedbackInput = {
  status?: FeedbackStatus | "all";
  kind?: FeedbackKind | "all";
  userId?: string;
  /** One message by its id (the ops alert's link) — every other filter is then ignored. */
  id?: string;
  page?: number;
};

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Reader = Pick<Db, "select"> | Tx;

/** How long an admin's screenshot link works. */
const SCREENSHOT_URL_SECONDS = 600;
/**
 * Advisory-lock namespace for one person's feedback (see the list beside
 * `BUDGET_ADD_LOCK_NAMESPACE` in `entitlements.ts`): the daily cap is
 * re-counted under it, so a burst of parallel submits can't all slip in.
 */
const FEEDBACK_LOCK_NAMESPACE = 96;

/**
 * A browser-supplied context field: kept when `accept` says it has the one
 * shape we write, else null — never a rejection (it's context, not content),
 * and never free text: these reach the admin console and the ops chat.
 */
function contextField(accept: (raw: string) => string | null) {
  return z
    .string()
    .max(10_000, "That's too long")
    .nullish()
    .transform((v) => (v == null ? null : accept(v)));
}

const submitSchema = z.object({
  kind: z.enum(FEEDBACK_KINDS, { error: "Pick bug, idea or other" }).default("other"),
  message: z
    .string({ error: "Write a message" })
    .trim()
    .min(1, "Write a message")
    .max(FEEDBACK_MESSAGE_MAX, `Keep it under ${FEEDBACK_MESSAGE_MAX} characters`),
  pagePath: contextField(safePagePath),
  client: contextField(safeClientSummary),
});

const uuidSchema = z.string().uuid();
const listSchema = z.object({
  status: z.enum([...FEEDBACK_STATUSES, "all"]).default("all"),
  kind: z.enum([...FEEDBACK_KINDS, "all"]).default("all"),
  userId: z.string().uuid("That user id isn't valid").optional(),
  id: z.string().uuid("That feedback id isn't valid").optional(),
  page: z.number().int().min(1).max(10_000).default(1),
});
const statusSchema = z.enum(FEEDBACK_STATUSES, { error: "Unknown status" });

function startOfUtcDay(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

async function sentToday(db: Reader, userId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(feedback)
    .where(and(eq(feedback.userId, userId), gte(feedback.createdAt, startOfUtcDay())));
  return row?.n ?? 0;
}

function overCap(): ApiError {
  return tooManyRequests(
    `You've sent ${FEEDBACK_PER_DAY} messages today — thank you! You can send more tomorrow.`,
  );
}

/**
 * Save one message, with its screenshot when there is one. The screenshot goes
 * to R2 first and the row second, so a row never points at bytes that aren't
 * there; if the row then can't be written, the object is deleted again. With R2
 * unconfigured or failing, the message is saved without its screenshot — the
 * words are what matter, and losing them to a bucket outage would be worse.
 */
export async function submitFeedback(
  userId: string,
  workspaceId: string | null,
  input: unknown,
  screenshot: FeedbackScreenshot | null,
): Promise<{ id: string }> {
  const data = parseOrThrow(submitSchema, input);
  const db = getDb();

  // Cheap early refusal, before anything is uploaded. Re-counted under the lock below.
  if ((await sentToday(db, userId)) >= FEEDBACK_PER_DAY) throw overCap();

  let screenshotKey: string | null = null;
  let screenshotBytes: number | null = null;
  if (screenshot) {
    // The route sniffs too; this keeps the service honest for any other caller.
    const type = sniffImageType(screenshot.bytes);
    if (!type || type !== screenshot.contentType) {
      throw new ApiError(415, "unsupported_media_type", "A screenshot can be a PNG, JPEG or WebP image");
    }
    if (screenshot.bytes.byteLength === 0 || screenshot.bytes.byteLength > FEEDBACK_SCREENSHOT_MAX_BYTES) {
      throw new ApiError(413, "payload_too_large", "That screenshot is too large");
    }
    if (isR2Configured()) {
      const key = `feedback/${userId}/${crypto.randomUUID()}.${imageExtension(type)}`;
      try {
        // A copy into a fresh ArrayBuffer: `bytes` may be a view into a larger one.
        await uploadObject(key, screenshot.bytes.slice().buffer as ArrayBuffer, type);
        screenshotKey = key;
        screenshotBytes = screenshot.bytes.byteLength;
      } catch (err) {
        logger.warn(`Feedback screenshot upload failed, saving the message without it: ${describeError(err)}`, {
          event: "feedback.screenshot_upload_failed",
          error: err,
        });
      }
    }
  }

  let id: string;
  try {
    id = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${FEEDBACK_LOCK_NAMESPACE}, hashtext(${userId}))`);
      if ((await sentToday(tx, userId)) >= FEEDBACK_PER_DAY) throw overCap();
      const [row] = await tx
        .insert(feedback)
        .values({
          userId,
          workspaceId,
          kind: data.kind,
          message: data.message,
          pagePath: data.pagePath,
          client: data.client,
          appVersion: APP_VERSION.slice(0, 32),
          screenshotKey,
          screenshotBytes,
        })
        .returning({ id: feedback.id });
      return row!.id;
    });
  } catch (err) {
    if (screenshotKey) await deleteObject(screenshotKey);
    throw err;
  }

  logger.info(`Feedback received (${data.kind}${screenshotKey ? ", with a screenshot" : ""})`, {
    event: "feedback.submitted",
    feedbackId: id,
    kind: data.kind,
    screenshot: Boolean(screenshotKey),
  });
  notifyFeedback(id);
  return { id };
}

/**
 * The admin's list: newest first, 50 a page, filtered by status, kind and
 * sender — or just the one message `id` names, whatever its status
 * (`getFeedback`, the console's side panel).
 */
export async function listFeedback(admin: Admin, input: ListFeedbackInput): Promise<AdminPage<AdminFeedbackRow>> {
  assertAdmin(admin);
  const q = parseOrThrow(listSchema, input);
  const db = getDb();

  const where: SQL[] = [];
  if (q.id) {
    where.push(eq(feedback.id, q.id));
  } else {
    if (q.status !== "all") where.push(eq(feedback.status, q.status));
    if (q.kind !== "all") where.push(eq(feedback.kind, q.kind));
    if (q.userId) where.push(eq(feedback.userId, q.userId));
  }
  const cond = where.length > 0 ? and(...where) : undefined;

  const [rows, [total]] = await Promise.all([
    db
      .select({
        id: feedback.id,
        userId: feedback.userId,
        email: users.email,
        name: users.name,
        bannedAt: users.bannedAt,
        workspaceId: feedback.workspaceId,
        kind: feedback.kind,
        message: feedback.message,
        pagePath: feedback.pagePath,
        client: feedback.client,
        appVersion: feedback.appVersion,
        status: feedback.status,
        createdAt: feedback.createdAt,
        screenshotKey: feedback.screenshotKey,
        screenshotBytes: feedback.screenshotBytes,
      })
      .from(feedback)
      .innerJoin(users, eq(users.id, feedback.userId))
      .where(cond)
      .orderBy(desc(feedback.createdAt), desc(feedback.id))
      .limit(ADMIN_PAGE_SIZE)
      .offset((q.page - 1) * ADMIN_PAGE_SIZE),
    db.select({ n: count() }).from(feedback).where(cond),
  ]);

  const canSign = isR2Configured();
  const out = await Promise.all(
    rows.map(async (r): Promise<AdminFeedbackRow> => {
      let screenshotUrl: string | null = null;
      if (r.screenshotKey && canSign) {
        try {
          screenshotUrl = await signedGetUrl(r.screenshotKey, {
            expiresSeconds: SCREENSHOT_URL_SECONDS,
            disposition: "inline",
            contentType: imageTypeOfKey(r.screenshotKey) ?? "application/octet-stream",
          });
        } catch (err) {
          logger.warn(`Couldn't sign a feedback screenshot link: ${describeError(err)}`, {
            event: "feedback.screenshot_sign_failed",
            feedbackId: r.id,
            error: err,
          });
        }
      }
      return {
        id: r.id,
        userId: r.userId,
        userEmail: r.email,
        userName: r.name,
        userBanned: r.bannedAt != null,
        workspaceId: r.workspaceId,
        kind: r.kind,
        message: r.message,
        pagePath: r.pagePath,
        client: r.client,
        appVersion: r.appVersion,
        status: r.status,
        createdAt: r.createdAt.toISOString(),
        screenshotUrl,
        screenshotBytes: r.screenshotKey ? r.screenshotBytes : null,
      };
    }),
  );

  return { rows: out, total: total?.n ?? 0, page: q.page, pageSize: ADMIN_PAGE_SIZE };
}

/**
 * One message, whatever its status — the console's side panel
 * (`/admin/feedback?view=feedback:<id>`, where the Telegram alert's old
 * `?id=` link lands). Null for an unknown or malformed id.
 */
export async function getFeedback(admin: Admin, id: string): Promise<AdminFeedbackRow | null> {
  assertAdmin(admin);
  if (!z.string().uuid().safeParse(id).success) return null;
  const page = await listFeedback(admin, { id });
  return page.rows[0] ?? null;
}

/** Mark as seen / resolved, or reopen (`new`). 404 for an unknown id. */
export async function setFeedbackStatus(admin: Admin, feedbackId: string, status: FeedbackStatus): Promise<void> {
  assertAdmin(admin);
  if (!uuidSchema.safeParse(feedbackId).success) throw notFound();
  const next = parseOrThrow(statusSchema, status);
  const updated = await getDb()
    .update(feedback)
    .set({ status: next, updatedAt: new Date() })
    .where(eq(feedback.id, feedbackId))
    .returning({ id: feedback.id });
  if (updated.length === 0) throw notFound();
  logger.info(`Site admin marked feedback as ${next}`, { event: "feedback.status_set", feedbackId, status: next });
}

/**
 * Delete a message and its screenshot. The row (and its audit entry) go in one
 * transaction; the object after the commit — storage has no rollback, so bytes
 * deleted for a transaction that then aborted would be gone for a row that isn't.
 */
export async function deleteFeedback(admin: Admin, feedbackId: string): Promise<void> {
  assertAdmin(admin);
  if (!uuidSchema.safeParse(feedbackId).success) throw notFound();
  const gone = await getDb().transaction(async (tx) => {
    const [row] = await tx
      .delete(feedback)
      .where(eq(feedback.id, feedbackId))
      .returning({
        userId: feedback.userId,
        workspaceId: feedback.workspaceId,
        kind: feedback.kind,
        screenshotKey: feedback.screenshotKey,
      });
    if (!row) throw notFound();
    await audit(tx, admin, "delete_feedback", { targetUserId: row.userId, workspaceId: row.workspaceId }, {
      feedbackId,
      kind: row.kind,
      screenshot: row.screenshotKey != null,
    });
    return row;
  });
  if (gone.screenshotKey) await deleteObject(gone.screenshotKey);
}

/** R2 keys of a person's feedback screenshots, for `deleteAccount`. */
export async function collectFeedbackObjectKeys(userId: string, db: Reader = getDb()): Promise<string[]> {
  const rows = await db
    .select({ key: feedback.screenshotKey })
    .from(feedback)
    .where(and(eq(feedback.userId, userId), isNotNull(feedback.screenshotKey)));
  return rows.map((r) => r.key).filter((k): k is string => Boolean(k));
}

/**
 * The daily sweep's half for feedback: delete messages older than
 * `FEEDBACK_RETENTION_DAYS`, then their screenshots. Rows first and objects
 * after, as in `deleteFeedback` — storage has no rollback; `deleteObjects`
 * never throws and logs what it couldn't remove.
 */
export async function purgeOldFeedback(now: Date = new Date()): Promise<{ deleted: number; screenshots: number }> {
  const cutoff = new Date(now.getTime() - FEEDBACK_RETENTION_DAYS * 86_400_000);
  const gone = await getDb()
    .delete(feedback)
    .where(lt(feedback.createdAt, cutoff))
    .returning({ screenshotKey: feedback.screenshotKey });
  const keys = gone.map((r) => r.screenshotKey).filter((k): k is string => Boolean(k));
  if (keys.length > 0) await deleteObjects(keys);
  if (gone.length > 0) {
    logger.info(
      `Feedback retention deleted ${gone.length} message(s) and submitted ${keys.length} screenshot(s) for deletion`,
      { event: "feedback.retention", deleted: gone.length, screenshots: keys.length },
    );
  }
  return { deleted: gone.length, screenshots: keys.length };
}
