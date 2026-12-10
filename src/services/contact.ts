import "server-only";
import { and, count, desc, eq, gte, inArray, isNotNull, like, lt, ne, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "@/db";
import { CONTACT_REASONS, CONTACT_STATUSES, contactMessages, opsAlertLog } from "@/db/schema";
import { assertAdmin } from "@/lib/admin";
import { parseOrThrow } from "@/lib/api-response";
import {
  CONTACT_HONEYPOT_FIELD,
  contactFieldsSchema,
  type ContactFields,
  type ContactReason,
  type ContactStatus,
} from "@/lib/contact";
import {
  CLOCK_SKEW_MS,
  FORM_TOKEN_TTL_MS,
  checkFormToken,
  formTokenId,
  hashSender,
  senderKey,
  signFormToken,
  utcDay,
} from "@/lib/contact-guard";
import { ApiError, notFound, tooManyRequests } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { siteConfig } from "@/lib/site";
import { ADMIN_PAGE_SIZE, type AdminPage } from "@/services/admin-monitor";
import { audit } from "@/services/admin";
import { notifyContactMessage } from "@/services/ops-alerts";

/**
 * The public contact form (`/contact` → `POST /api/contact`) and the site
 * admin's inbox of it (`/admin/contact`). See the `contact_messages` table for
 * what's stored.
 *
 * **Privacy.** This is the one admin screen that shows a real name and email —
 * the owner's decision: people write here so that we write back. Everything
 * else about the admin console's contract holds: nothing here reads an
 * account's data, Telegram gets only the summary `notifyContactMessage` makes
 * (it masks the email itself), logs carry ids and the topic — never a name, an
 * address or the text — and `ip_hash` is a keyed daily hash, never an address,
 * cleared after `CONTACT_IP_HASH_DAYS`. Messages are deleted after
 * `CONTACT_RETENTION_DAYS`; deleting an account only unlinks its messages
 * (`forgetContactSender`) — what someone wrote to us stays answerable.
 *
 * **Spam**, with no third-party script and no cookie:
 *   1. a honeypot field (`CONTACT_HONEYPOT_FIELD`) people can't see. Filled,
 *      the message is stored as `spam` — no alert, kept out of the site-wide
 *      count, under a ceiling of its own — if it came with a valid form token
 *      and valid fields (so an autofill false positive can still be found in
 *      the inbox), and dropped otherwise;
 *   2. a signed form token the page fetches on load (`issueContactFormToken`),
 *      good for **one** message and two hours: missing, forged, expired or
 *      already used → 400 `form_expired` (the browser fetches a new one and
 *      sends again by itself); sent within 3 s of being handed out → dropped
 *      (the browser waits that out itself). Spent token ids are recorded in
 *      `ops_alert_log` (see `claimFormToken`) — the one key table we have, so
 *      single use needs no migration;
 *   3. a per-sender cap (`CONTACT_PER_HOUR` / `CONTACT_PER_DAY`) on the keyed
 *      hash of the address (an IPv6 sender by its /48), counted under a lock;
 *   4. a site-wide hourly ceiling (`CONTACT_GLOBAL_PER_HOUR`), so a botnet that
 *      gets past all three still can't fill the database.
 * A dropped or spam-filed message answers exactly like a stored one, so a bot
 * learns nothing. Telegram is told about each message only up to a point: past
 * `CONTACT_ALERTS_PER_HOUR` in an hour it gets one summary an hour instead
 * (`notifyContactMessage`).
 */

type Admin = { id: string; email: string | null };
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Per sender (address hash), any rolling hour. */
export const CONTACT_PER_HOUR = 5;
/** Per sender, per UTC day. */
export const CONTACT_PER_DAY = 20;
/** Everyone together, any rolling hour (spam-filed messages not counted). */
export const CONTACT_GLOBAL_PER_HOUR = 100;
/** Honeypot-tripped messages stored as spam, everyone together, any rolling hour; past it they're dropped. */
export const CONTACT_SPAM_PER_HOUR = 100;
/** Messages older than this are deleted by the daily sweep. */
export const CONTACT_RETENTION_DAYS = 730;
/** `ip_hash` is only for the caps above; the sweep clears it after this. */
export const CONTACT_IP_HASH_DAYS = 2;

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/** How much of a message the admin's list shows. */
const PREVIEW_CHARS = 200;
/**
 * Advisory-lock namespace for one sender's contact messages (the others are
 * listed beside `BUDGET_ADD_LOCK_NAMESPACE` in `entitlements.ts` and
 * `FEEDBACK_LOCK_NAMESPACE` in `feedback.ts`): the caps are counted under it, so
 * a burst of parallel posts can't all slip in.
 */
const CONTACT_LOCK_NAMESPACE = 97;
/** Used only where no server secret exists at all — tests and a bare `next dev`. */
const DEV_SECRET = "spendchat-contact-form-dev-secret";

let warnedNoSecret = false;

/**
 * The key for the form token and the sender hash. `CONTACT_FORM_SECRET` when
 * it's set; otherwise the first server-only secret every deployment already
 * has. It's only ever an HMAC key, under labels of its own ("contact-form:v1",
 * "contact-sender:v1"), so neither the credential nor anything derived from it
 * leaves the server. Changing it just resets today's counts and asks a form
 * left open to fetch a new token.
 */
function contactSecret(): string {
  const found = [
    process.env.CONTACT_FORM_SECRET,
    process.env.ZEPTOMAIL_TOKEN,
    process.env.R2_SECRET_ACCESS_KEY,
    process.env.NEON_POSTGRES_DATABASE_URL,
  ].find((v): v is string => typeof v === "string" && v.length >= 16);
  if (found) return found;
  if (process.env.NODE_ENV === "production" && !warnedNoSecret) {
    warnedNoSecret = true;
    logger.warn("The contact form has no server secret to sign with, so its spam guards are weaker", {
      event: "contact.secret_missing",
    });
  }
  return DEV_SECRET;
}

/** A fresh form token for the contact page (`GET /api/contact`). */
export function issueContactFormToken(now: number = Date.now()): Promise<string> {
  return signFormToken(contactSecret(), now);
}

export type ContactSubmitContext = {
  /** The request's address (`senderIp`), or null when there's none. */
  ip: string | null;
  /** The signed-in sender, if any — never required. */
  userId: string | null;
  now?: Date;
};

export type ContactSubmitResult =
  | { status: "stored"; id: string }
  /** The honeypot was filled, but the token and fields were good: kept, as spam, with no alert. */
  | { status: "spam"; id: string }
  | { status: "dropped"; reason: "honeypot" | "too_fast" };

function formExpired(): ApiError {
  return new ApiError(400, "form_expired", "This form has expired. Reload the page and try again.");
}

/** The `ops_alert_log` key a spent form token is recorded under. */
const TOKEN_KEY_PREFIX = "contact-form:";

/**
 * Spend a form token: record its id, unless it's already recorded. Inside the
 * transaction that stores the message, so a refused message (a cap) leaves the
 * token unspent, and two posts of the same token can't both pass — the second
 * waits on the key's unique index and then finds it taken.
 *
 * `ops_alert_log` (key → timestamp) is borrowed for this rather than given a
 * table of its own: a spent id only has to outlive the token's two hours, and
 * the daily sweep (`purgeOldContactMessages`) deletes them after that. Keys
 * can't meet the alert keys (`error:` / `issue:` / `contact:`).
 */
async function claimFormToken(tx: Tx, tokenId: string, now: Date): Promise<boolean> {
  const claimed = await tx
    .insert(opsAlertLog)
    .values({ key: `${TOKEN_KEY_PREFIX}${tokenId}`, lastSentAt: now, suppressed: 0 })
    .onConflictDoNothing()
    .returning({ key: opsAlertLog.key });
  return claimed.length > 0;
}

type StoreOutcome =
  | { ok: true; id: string }
  | { ok: false; reason: "sender_cap" | "global_cap" | "token_used" };

/**
 * Count the caps and, if the message fits, spend the token and insert it — in
 * one transaction under the sender's lock. Nothing is written unless all of it
 * passes. A spam-filed message counts toward the sender's caps (they're the
 * same sender) and toward the spam ceiling, never the site-wide one: a bot
 * tripping the honeypot mustn't crowd out real messages.
 */
async function storeMessage(
  data: ContactFields,
  opts: { spam: boolean; tokenId: string; userId: string | null; now: Date; today: string; yesterday: string },
): Promise<StoreOutcome> {
  const { now, today, yesterday } = opts;
  const hourAgo = new Date(now.getTime() - HOUR_MS);
  return getDb().transaction(async (tx): Promise<StoreOutcome> => {
    await tx.execute(sql`select pg_advisory_xact_lock(${CONTACT_LOCK_NAMESPACE}, hashtext(${today}))`);
    // One connection inside a transaction: these run one after another anyway.
    const [day] = await tx.select({ n: count() }).from(contactMessages).where(eq(contactMessages.ipHash, today));
    const [hour] = await tx
      .select({ n: count() })
      .from(contactMessages)
      .where(and(inArray(contactMessages.ipHash, [today, yesterday]), gte(contactMessages.createdAt, hourAgo)));
    if ((day?.n ?? 0) >= CONTACT_PER_DAY || (hour?.n ?? 0) >= CONTACT_PER_HOUR) return { ok: false, reason: "sender_cap" };
    const [all] = await tx
      .select({ n: count() })
      .from(contactMessages)
      .where(
        and(
          gte(contactMessages.createdAt, hourAgo),
          opts.spam ? eq(contactMessages.status, "spam") : ne(contactMessages.status, "spam"),
        ),
      );
    if ((all?.n ?? 0) >= (opts.spam ? CONTACT_SPAM_PER_HOUR : CONTACT_GLOBAL_PER_HOUR)) {
      return { ok: false, reason: "global_cap" };
    }
    if (!(await claimFormToken(tx, opts.tokenId, now))) return { ok: false, reason: "token_used" };
    const [row] = await tx
      .insert(contactMessages)
      .values({
        name: data.name,
        email: data.email,
        company: data.company,
        reason: data.reason,
        subject: data.subject,
        message: data.message,
        userId: opts.userId,
        ipHash: today,
        status: opts.spam ? "spam" : "new",
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: contactMessages.id });
    return { ok: true, id: row!.id };
  });
}

/**
 * Store one message from the contact form and send the team its summary.
 * `input` is the posted JSON: the fields, the honeypot and `formToken`.
 */
export async function submitContactMessage(input: unknown, ctx: ContactSubmitContext): Promise<ContactSubmitResult> {
  const now = ctx.now ?? new Date();
  const body = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;

  const trap = body[CONTACT_HONEYPOT_FIELD];
  const trapped = typeof trap === "string" ? trap.trim() !== "" : trap != null;
  // Debug, not info: a bot hammering the form must not become a wall of log lines.
  const dropHoneypot = (): ContactSubmitResult => {
    logger.debug("A contact form submission was dropped by the honeypot", { event: "contact.dropped", reason: "honeypot" });
    return { status: "dropped", reason: "honeypot" };
  };

  const secret = contactSecret();
  const token = await checkFormToken(secret, body.formToken, now.getTime());
  const tokenId = formTokenId(body.formToken);
  if (token === "invalid" || token === "expired" || !tokenId) {
    // A filled honeypot is answered like a stored message, whatever the token.
    if (trapped) return dropHoneypot();
    throw formExpired();
  }
  if (token === "too_fast") {
    logger.debug("A contact form submission was dropped for being sent too fast", { event: "contact.dropped", reason: "too_fast" });
    return { status: "dropped", reason: "too_fast" };
  }

  let data: ContactFields;
  if (trapped) {
    // Only a message a person could have written is worth keeping as spam.
    const parsed = contactFieldsSchema.safeParse(body);
    if (!parsed.success) return dropHoneypot();
    data = parsed.data;
  } else {
    data = parseOrThrow(contactFieldsSchema, body);
  }

  // Today's and yesterday's hash: the hourly window crosses midnight UTC, when the hash changes.
  const key = senderKey(ctx.ip);
  const [today, yesterday] = await Promise.all([
    hashSender(secret, key, utcDay(now)),
    hashSender(secret, key, utcDay(now.getTime() - DAY_MS)),
  ]);

  const outcome = await storeMessage(data, { spam: trapped, tokenId, userId: ctx.userId, now, today, yesterday });

  if (trapped) {
    if (!outcome.ok) return dropHoneypot();
    logger.info(`Contact message filed as spam by the honeypot (${data.reason})`, {
      event: "contact.spam_filed",
      contactMessageId: outcome.id,
      reason: data.reason,
    });
    return { status: "spam", id: outcome.id };
  }

  if (!outcome.ok) {
    if (outcome.reason === "token_used") {
      logger.debug("A contact form token was sent a second time", { event: "contact.dropped", reason: "token_used" });
      throw formExpired();
    }
    if (outcome.reason === "sender_cap") {
      logger.info("A contact form sender reached the message cap", { event: "contact.capped", scope: "sender" });
      throw tooManyRequests(
        "You've sent several messages in a short time. Please wait a while before sending another — we'll reply to the ones we have.",
      );
    }
    logger.warn(`The contact form reached its site-wide ceiling of ${CONTACT_GLOBAL_PER_HOUR} messages an hour`, {
      event: "contact.capped",
      scope: "global",
    });
    throw tooManyRequests(
      `We're receiving an unusual number of messages right now. Please try again in a little while, or email ${siteConfig.supportEmail}.`,
    );
  }

  const id = outcome.id;
  logger.info(`Contact message received (${data.reason}${ctx.userId ? ", signed in" : ""})`, {
    event: "contact.received",
    contactMessageId: id,
    reason: data.reason,
    signedIn: ctx.userId != null,
  });
  notifyContactMessage({
    id,
    reason: data.reason,
    subject: data.subject,
    email: data.email,
    signedIn: ctx.userId != null,
  });
  return { status: "stored", id };
}

/* ------------------------------------------------------------------------ */
/* The admin's inbox                                                         */
/* ------------------------------------------------------------------------ */

export type AdminContactRow = {
  id: string;
  name: string;
  email: string;
  company: string | null;
  reason: ContactReason;
  subject: string;
  /** The first `PREVIEW_CHARS` characters of the message. */
  preview: string;
  status: ContactStatus;
  userId: string | null;
  createdAt: string;
};

export type AdminContactMessage = Omit<AdminContactRow, "preview"> & { message: string; updatedAt: string };

export type ContactInboxPage = AdminPage<AdminContactRow> & {
  /** Messages per status across the whole inbox (ignoring the filters), for the chips. */
  counts: Record<ContactStatus, number>;
};

export type ListContactInput = {
  status?: ContactStatus | "all";
  reason?: ContactReason | "all";
  page?: number;
};

const uuidSchema = z.string().uuid();
const listSchema = z.object({
  status: z.enum([...CONTACT_STATUSES, "all"]).default("all"),
  reason: z.enum([...CONTACT_REASONS, "all"]).default("all"),
  page: z.number().int().min(1).max(10_000).default(1),
});
const statusSchema = z.enum(CONTACT_STATUSES, { error: "Unknown status" });

/** Newest first, 50 a page, filtered by status and topic. */
export async function listContactMessages(admin: Admin, input: ListContactInput): Promise<ContactInboxPage> {
  assertAdmin(admin);
  const q = parseOrThrow(listSchema, input);
  const db = getDb();

  const where: SQL[] = [];
  if (q.status !== "all") where.push(eq(contactMessages.status, q.status));
  if (q.reason !== "all") where.push(eq(contactMessages.reason, q.reason));
  const cond = where.length > 0 ? and(...where) : undefined;

  const [rows, [total], byStatus] = await Promise.all([
    db
      .select({
        id: contactMessages.id,
        name: contactMessages.name,
        email: contactMessages.email,
        company: contactMessages.company,
        reason: contactMessages.reason,
        subject: contactMessages.subject,
        preview: sql<string>`left(${contactMessages.message}, ${PREVIEW_CHARS})`,
        status: contactMessages.status,
        userId: contactMessages.userId,
        createdAt: contactMessages.createdAt,
      })
      .from(contactMessages)
      .where(cond)
      .orderBy(desc(contactMessages.createdAt), desc(contactMessages.id))
      .limit(ADMIN_PAGE_SIZE)
      .offset((q.page - 1) * ADMIN_PAGE_SIZE),
    db.select({ n: count() }).from(contactMessages).where(cond),
    db
      .select({ status: contactMessages.status, n: count() })
      .from(contactMessages)
      .groupBy(contactMessages.status),
  ]);

  const counts = Object.fromEntries(CONTACT_STATUSES.map((s) => [s, 0])) as Record<ContactStatus, number>;
  for (const r of byStatus) counts[r.status] = r.n;

  return {
    rows: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
    total: total?.n ?? 0,
    page: q.page,
    pageSize: ADMIN_PAGE_SIZE,
    counts,
  };
}

/** One message in full, or null for an unknown or malformed id. */
export async function getContactMessage(admin: Admin, id: string): Promise<AdminContactMessage | null> {
  assertAdmin(admin);
  if (!uuidSchema.safeParse(id).success) return null;
  const [row] = await getDb()
    .select({
      id: contactMessages.id,
      name: contactMessages.name,
      email: contactMessages.email,
      company: contactMessages.company,
      reason: contactMessages.reason,
      subject: contactMessages.subject,
      message: contactMessages.message,
      status: contactMessages.status,
      userId: contactMessages.userId,
      createdAt: contactMessages.createdAt,
      updatedAt: contactMessages.updatedAt,
    })
    .from(contactMessages)
    .where(eq(contactMessages.id, id));
  if (!row) return null;
  return { ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
}

/** New, replied, closed or spam. 404 for an unknown id. */
export async function setContactStatus(admin: Admin, id: string, status: ContactStatus): Promise<void> {
  assertAdmin(admin);
  if (!uuidSchema.safeParse(id).success) throw notFound();
  const next = parseOrThrow(statusSchema, status);
  const updated = await getDb()
    .update(contactMessages)
    .set({ status: next, updatedAt: new Date() })
    .where(eq(contactMessages.id, id))
    .returning({ id: contactMessages.id });
  if (updated.length === 0) throw notFound();
  logger.info(`Site admin marked a contact message as ${next}`, {
    event: "contact.status_set",
    contactMessageId: id,
    status: next,
  });
}

/** Delete a message for good, recorded in the admin activity log (by id and topic only). */
export async function deleteContactMessage(admin: Admin, id: string): Promise<void> {
  assertAdmin(admin);
  if (!uuidSchema.safeParse(id).success) throw notFound();
  await getDb().transaction(async (tx) => {
    const [row] = await tx
      .delete(contactMessages)
      .where(eq(contactMessages.id, id))
      .returning({ userId: contactMessages.userId, reason: contactMessages.reason, status: contactMessages.status });
    if (!row) throw notFound();
    await audit(tx, admin, "delete_contact_message", { targetUserId: row.userId }, {
      contactMessageId: id,
      reason: row.reason,
      status: row.status,
    });
  });
}

/* ------------------------------------------------------------------------ */
/* Retention and erasure                                                     */
/* ------------------------------------------------------------------------ */

/**
 * The daily sweep's half for contact messages: delete those older than
 * `CONTACT_RETENTION_DAYS`, clear the sender hash on those older than
 * `CONTACT_IP_HASH_DAYS` (the caps never look that far back), and forget
 * spent form-token ids whose tokens have expired.
 */
export async function purgeOldContactMessages(now: Date = new Date()): Promise<{ deleted: number; hashesCleared: number }> {
  const db = getDb();
  // Spent form-token ids (`claimFormToken`): once the token itself has expired, its record is no use.
  await db
    .delete(opsAlertLog)
    .where(
      and(
        like(opsAlertLog.key, `${TOKEN_KEY_PREFIX}%`),
        lt(opsAlertLog.lastSentAt, new Date(now.getTime() - FORM_TOKEN_TTL_MS - CLOCK_SKEW_MS)),
      ),
    );
  const deleted = await db
    .delete(contactMessages)
    .where(lt(contactMessages.createdAt, new Date(now.getTime() - CONTACT_RETENTION_DAYS * DAY_MS)))
    .returning({ id: contactMessages.id });
  const cleared = await db
    .update(contactMessages)
    .set({ ipHash: null })
    .where(
      and(
        isNotNull(contactMessages.ipHash),
        lt(contactMessages.createdAt, new Date(now.getTime() - CONTACT_IP_HASH_DAYS * DAY_MS)),
      ),
    )
    .returning({ id: contactMessages.id });
  if (deleted.length > 0 || cleared.length > 0) {
    logger.info(
      `Contact retention deleted ${deleted.length} message(s) and cleared ${cleared.length} sender hash(es)`,
      { event: "contact.retention", deleted: deleted.length, hashesCleared: cleared.length },
    );
  }
  return { deleted: deleted.length, hashesCleared: cleared.length };
}

/**
 * `deleteAccount`: unlink the person's contact messages from the account. The
 * messages stay (no FK — they're correspondence, kept for
 * `CONTACT_RETENTION_DAYS` like anyone else's), with no account behind them.
 */
export async function forgetContactSender(tx: Tx | Db, userId: string): Promise<void> {
  await tx.update(contactMessages).set({ userId: null }).where(eq(contactMessages.userId, userId));
}
