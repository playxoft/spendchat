import "server-only";
import { and, count, desc, eq, gte, inArray, isNotNull, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { getDb } from "@/db";
import { studentApplications, studentVerifications, users, type StudentApplicationRow } from "@/db/schema";
import { classifyStudentEmail } from "@/lib/academic-domains";
import { assertAdmin } from "@/lib/admin";
import { parseOrThrow } from "@/lib/api-response";
import { requireBillingConfig } from "@/lib/billing-config";
import { discountRequest, endOfDay, parseDiscount } from "@/lib/discounts";
import * as dodo from "@/lib/dodo";
import { redactEmail, sendEmail } from "@/lib/email";
import { siteUrl, studentCodeEmail, studentConfirmEmail, studentRejectedEmail } from "@/lib/email-templates";
import { ApiError, badRequest, conflict, isUniqueViolation, notFound, tooManyRequests } from "@/lib/errors";
import { sniffImageType, type SniffedImageType } from "@/lib/image-sniff";
import { describeError, logger } from "@/lib/logger";
import { maskEmail } from "@/lib/privacy-mask";
import {
  PERIOD_LABEL,
  PERIODS,
  STUDENT_DISCOUNT,
  STUDENT_DISCOUNT_MONTHS,
  studentDiscountCycles,
  studentOffer,
  type Period,
} from "@/lib/pricing";
import { deleteObjects, deleteObjectsUnderPrefix, isR2Configured, readObject, uploadObject } from "@/lib/r2";
import { seal, sealBytes, unseal, unsealBytes } from "@/lib/secret-box";
import {
  STUDENT_ADMIN_REJECT_REASONS,
  STUDENT_APPLICATIONS_PER_DAY,
  STUDENT_CODE_RETRIES_PER_RUN,
  STUDENT_EMAILS_PER_INBOX_PER_DAY,
  STUDENT_APPLICATION_KEEP_DAYS,
  STUDENT_APPLY_PATH,
  STUDENT_CODE_VALID_DAYS,
  STUDENT_CONFIRM_HOURS,
  STUDENT_EMAILS_PER_ADDRESS_PER_DAY,
  STUDENT_INSTITUTION_MAX,
  STUDENT_MIN_AGE,
  STUDENT_NAME_MAX,
  STUDENT_PHOTO_MAX_BYTES,
  STUDENT_PHOTO_MAX_DAYS,
  STUDENT_REJECT_NOTE_MAX,
  STUDENT_REJECT_REASONS,
  STUDENT_REPLY_WORKING_DAYS,
  normalizeStudentEmail,
  type StudentApplicationStatus,
  type StudentProof,
  type StudentRejectReason,
} from "@/lib/students";
import { audit } from "@/services/admin";
import { reserveBillingCall } from "@/services/billing";
import { notifyStudentApplication } from "@/services/ops-alerts";
import { findStudentRecord, recordStudent } from "@/services/students";

/**
 * The student discount's form (`/app/student`), end to end — the owner's
 * design, 2026-12-29: a signed-in student fills it in, we email a link to the
 * address they gave, and clicking it proves they read that inbox. A college
 * email the open lists recognise (`lib/academic-domains`) is then **approved
 * on its own** — the code is made at the provider and recorded at once —
 * while anything else waits, with a student ID photo, for a site admin on
 * /admin/students (approve makes the code; reject says why).
 *
 * The photo is encrypted before it's stored (`sealBytes`, under the server's
 * key) in R2 under `student-ids/`, never given a URL of its own (an admin
 * opens it through `/admin/students/photo/<id>`, `readStudentPhoto`), and
 * deleted the moment the application is decided, replaced or expires — and
 * by the daily sweep at the latest, within `STUDENT_PHOTO_MAX_DAYS` of being
 * sent. Once per person stays `student_verifications`' job (`services/students.ts`).
 */

type Admin = Parameters<typeof assertAdmin>[0] & { id: string };
type Reader = Pick<ReturnType<typeof getDb>, "select">;

const DAY_MS = 86_400_000;
/** Advisory-lock namespace for a person's applications (90/91 are billing's, 97 the contact form's). */
const LOCK_NAMESPACE = 92;
const PHOTO_PREFIX = "student-ids/";
const PHOTO_PURPOSE = "student-id-photo";
const CODE_PURPOSE = "student-code";
const DEV_SECRET = "spendchat-student-dev-secret";

const TOKEN_PREFIX = "scs_";
const TOKEN_RE = /^scs_[A-Za-z0-9_-]{43}$/;

/** The key photos and codes are sealed under: the first server-only secret every deployment has. */
function studentSealSecret(): string {
  const found = [
    process.env.PROMO_CODE_SECRET,
    process.env.ZEPTOMAIL_TOKEN,
    process.env.R2_SECRET_ACCESS_KEY,
    process.env.NEON_POSTGRES_DATABASE_URL,
  ].find((v): v is string => typeof v === "string" && v.length >= 16);
  if (found) return found;
  if (process.env.NODE_ENV === "production") throw new Error("Student applications need a server secret to seal with");
  return DEV_SECRET;
}

function base64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function newConfirmToken(): string {
  return TOKEN_PREFIX + base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** `YYYY-MM-DD`, `days` from `now` (UTC) — the code's last day. */
function dayAfter(now: Date, days: number): string {
  return new Date(now.getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

const LONG_DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

const oneLine = (max: number, empty: string) =>
  z
    .string()
    .transform((v) => v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim())
    .pipe(z.string().min(2, empty).max(max, `Keep it under ${max} characters`));

const applySchema = z.object({
  email: z.string().trim().toLowerCase().max(254).email("Enter an email address you can read"),
  name: oneLine(STUDENT_NAME_MAX, "Enter your name as it is on your student ID"),
  institution: oneLine(STUDENT_INSTITUTION_MAX, "Enter your college or university"),
  period: z.enum(PERIODS as readonly [Period, ...Period[]], { error: "Pick how you'll pay" }),
  adult: z.literal(true, { error: `The student discount is for people ${STUDENT_MIN_AGE} or older` }),
});
export type StudentApplyInput = z.input<typeof applySchema>;

export type StudentPhoto = { bytes: Uint8Array; contentType: SniffedImageType };

export const STUDENT_PHOTO_TYPES: readonly SniffedImageType[] = ["image/png", "image/jpeg", "image/webp"];

// ── What the person sees ───────────────────────────────────────────────────

export type MyStudentApplication = {
  id: string;
  status: StudentApplicationStatus;
  email: string;
  institution: string;
  period: Period;
  proof: StudentProof;
  createdAt: string;
  /** The email link was clicked. */
  confirmed: boolean;
  decidedAt: string | null;
  /** When the confirmation link stops working, while it's waiting for it. */
  linkExpiresAt: string | null;
  /** Waiting for a link that has already run out (the daily clean-up hasn't deleted it yet). */
  linkExpired: boolean;
  rejectReason: StudentRejectReason | null;
  /** The admin's note, when they wrote one. */
  rejectNote: string | null;
  /** The code, once approved (null if it can't be unsealed — it's in their email). */
  code: string | null;
};

export type StudentStatus = {
  /** They've had the discount (from this form or by hand), and when. */
  verifiedAt: string | null;
  /** Their latest application, whatever its state. */
  application: MyStudentApplication | null;
  /** They told us they're under 18 (`users.age_group`). */
  underAge: boolean;
  accountEmail: string | null;
  name: string | null;
};

async function accountOf(userId: string) {
  const [row] = await getDb()
    .select({ email: users.email, name: users.name, ageGroup: users.ageGroup })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row ?? null;
}

/** The student record for this person — by account, or by their account email as either address. */
async function recordOf(userId: string, accountEmail: string | null) {
  const byEmail = accountEmail ? normalizeStudentEmail(accountEmail) : null;
  const [row] = await getDb()
    .select({ createdAt: studentVerifications.createdAt })
    .from(studentVerifications)
    .where(
      byEmail
        ? or(
            eq(studentVerifications.userId, userId),
            eq(sql`lower(${studentVerifications.email})`, byEmail),
            eq(sql`lower(${studentVerifications.accountEmail})`, byEmail),
          )
        : eq(studentVerifications.userId, userId),
    )
    .orderBy(studentVerifications.createdAt)
    .limit(1);
  return row ?? null;
}

async function toMine(row: StudentApplicationRow): Promise<MyStudentApplication> {
  return {
    id: row.id,
    status: row.status,
    email: row.email,
    institution: row.institution,
    period: row.period,
    proof: row.proof,
    createdAt: row.createdAt.toISOString(),
    confirmed: row.confirmedAt !== null,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    linkExpiresAt: row.status === "awaiting_email" ? (row.tokenExpiresAt?.toISOString() ?? null) : null,
    linkExpired: row.status === "awaiting_email" && (!row.tokenExpiresAt || row.tokenExpiresAt <= new Date()),
    rejectReason: (row.rejectReason as StudentRejectReason | null) ?? null,
    rejectNote: row.rejectNote,
    code: row.status === "approved" ? await unseal(row.codeSealed, CODE_PURPOSE, studentSealSecret()) : null,
  };
}

/** Everything `/app/student` shows: whether they've had it, their latest application, and whether they may apply. */
export async function getStudentStatus(userId: string): Promise<StudentStatus> {
  const account = await accountOf(userId);
  const [record, [latest]] = await Promise.all([
    recordOf(userId, account?.email ?? null),
    getDb()
      .select()
      .from(studentApplications)
      .where(eq(studentApplications.userId, userId))
      .orderBy(desc(studentApplications.createdAt))
      .limit(1),
  ]);
  return {
    verifiedAt: record?.createdAt.toISOString() ?? null,
    application: latest ? await toMine(latest) : null,
    underAge: account?.ageGroup === "minor",
    accountEmail: account?.email ?? null,
    name: account?.name ?? null,
  };
}

// ── Applying ───────────────────────────────────────────────────────────────

function photoRequired(): ApiError {
  return new ApiError(
    400,
    "student_photo_required",
    "We don't recognise that as a college email, so add a photo of your student ID — or use your college email instead.",
  );
}

async function sentSince(tx: Reader, where: SQL): Promise<number> {
  const [row] = await tx.select({ n: count() }).from(studentApplications).where(where);
  return row?.n ?? 0;
}

/**
 * Send an application: checks, the photo (encrypted) to storage, the row, and
 * the confirmation email to the address given. A newer application replaces
 * one still waiting for its link; one already being checked blocks a new one.
 * The address a code was already given to isn't checked here — only once it's
 * confirmed, so this can't be used to learn who had the discount.
 */
export async function submitStudentApplication(
  userId: string,
  input: unknown,
  photo: StudentPhoto | null,
  now: Date = new Date(),
): Promise<StudentStatus> {
  const data = parseOrThrow(applySchema, input);
  const account = await accountOf(userId);
  if (!account) throw notFound("Account not found");
  if (account.ageGroup === "minor") {
    throw new ApiError(403, "student_age_restricted", `The student discount is for people ${STUDENT_MIN_AGE} or older.`);
  }
  if (await recordOf(userId, account.email)) {
    throw new ApiError(409, "student_already_verified", "You've already had the student discount — it's once per person.");
  }

  const check = classifyStudentEmail(data.email);
  if (check.kind === "invalid") throw badRequest("Enter an email address you can read");
  if (check.kind === "disposable") {
    throw badRequest("That looks like a throwaway inbox. Use your college email, or an address you'll keep.");
  }
  const proof: StudentProof = check.kind === "college" ? "college_email" : "student_id";
  // A recognised college email needs no photo, and we don't keep what we don't need.
  const keptPhoto = proof === "student_id" ? photo : null;
  if (proof === "student_id" && !keptPhoto) throw photoRequired();

  let photoKey: string | null = null;
  if (keptPhoto) {
    const type = sniffImageType(keptPhoto.bytes);
    if (!type || type !== keptPhoto.contentType) {
      throw new ApiError(415, "unsupported_media_type", "Your ID photo can be a JPEG, PNG or WebP image.");
    }
    if (keptPhoto.bytes.byteLength === 0 || keptPhoto.bytes.byteLength > STUDENT_PHOTO_MAX_BYTES) {
      throw new ApiError(413, "payload_too_large", "Your ID photo must be 5 MB or smaller.");
    }
    if (!isR2Configured()) {
      throw new ApiError(
        503,
        "student_uploads_unavailable",
        "ID photo uploads aren't available right now. Try again later, or use your college email.",
      );
    }
  }

  const db = getDb();
  const since = new Date(now.getTime() - DAY_MS);
  const sameAddress = eq(sql`lower(${studentApplications.email})`, data.email);
  // Cheap early refusals before anything is uploaded; re-checked under the lock below.
  // Only ever about this person's own sends: what other accounts did with an
  // address is never the reason for a refusal (see the inbox cap below).
  const overCaps = async (tx: Reader) => {
    const mine = eq(studentApplications.userId, userId);
    if ((await sentSince(tx, and(mine, gte(studentApplications.createdAt, since))!)) >= STUDENT_APPLICATIONS_PER_DAY) {
      throw tooManyRequests(`You've sent ${STUDENT_APPLICATIONS_PER_DAY} applications today. Try again tomorrow.`);
    }
    if (
      (await sentSince(tx, and(mine, sameAddress, gte(studentApplications.createdAt, since))!)) >=
      STUDENT_EMAILS_PER_ADDRESS_PER_DAY
    ) {
      throw tooManyRequests("You've asked for a few emails to that address today. Check your spam folder, or try again tomorrow.");
    }
    const [open] = await tx
      .select({ id: studentApplications.id })
      .from(studentApplications)
      .where(and(mine, eq(studentApplications.status, "in_review")))
      .limit(1);
    if (open) {
      throw new ApiError(
        409,
        "student_application_open",
        "We're still checking your last application. Withdraw it on this page if you'd like to send a new one.",
      );
    }
  };
  await overCaps(db);

  if (keptPhoto) {
    // Dated folders, so the daily sweep can also clear anything a failed delete left behind.
    const key = `${PHOTO_PREFIX}${now.toISOString().slice(0, 10)}/${crypto.randomUUID()}`;
    const sealed = await sealBytes(keptPhoto.bytes, PHOTO_PURPOSE, studentSealSecret());
    // Stored as opaque bytes: without the server's key it isn't an image at all.
    await uploadObject(key, sealed.buffer, "application/octet-stream");
    photoKey = key;
  }

  const token = newConfirmToken();
  const tokenHash = await sha256Hex(token);
  let replacedKeys: (string | null)[] = [];
  let inboxFull = false;
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${LOCK_NAMESPACE}, hashtext(${userId}))`);
      await overCaps(tx);
      // Every account together: past the cap the application is saved, but this
      // inbox gets no more emails today — and nobody is told why.
      inboxFull =
        (await sentSince(tx, and(sameAddress, gte(studentApplications.createdAt, since))!)) >=
        STUDENT_EMAILS_PER_INBOX_PER_DAY;
      // One still waiting for its link is replaced (a typo fixed, a lost email).
      const waiting = await tx
        .select({ id: studentApplications.id, photoKey: studentApplications.photoKey })
        .from(studentApplications)
        .where(and(eq(studentApplications.userId, userId), eq(studentApplications.status, "awaiting_email")));
      if (waiting.length > 0) {
        await tx
          .update(studentApplications)
          .set({ status: "withdrawn", tokenHash: null, tokenExpiresAt: null, photoKey: null, photoType: null, photoBytes: null, updatedAt: now })
          .where(inArray(studentApplications.id, waiting.map((w) => w.id)));
        replacedKeys = waiting.map((w) => w.photoKey);
      }
      await tx.insert(studentApplications).values({
        userId,
        email: data.email,
        name: data.name,
        institution: data.institution,
        period: data.period,
        proof,
        status: "awaiting_email",
        photoKey,
        photoType: photoKey ? keptPhoto!.contentType : null,
        photoBytes: photoKey ? keptPhoto!.bytes.byteLength : null,
        tokenHash,
        tokenExpiresAt: new Date(now.getTime() + STUDENT_CONFIRM_HOURS * 3_600_000),
        createdAt: now,
        updatedAt: now,
      });
    });
  } catch (err) {
    if (photoKey) await deleteObjects([photoKey]);
    if (isUniqueViolation(err)) throw conflict("You sent another application just now — reload to see it.");
    throw err;
  }
  await deleteObjects(replacedKeys);

  if (inboxFull) {
    logger.warn("A student application's confirmation email was held back: that inbox had enough today", {
      event: "student.confirm_email_held",
      to: redactEmail(data.email),
    });
  } else {
    // Nothing the applicant typed goes to an address nobody has confirmed yet —
    // only our words, and which account (masked) is asking.
    sendEmail({
      to: data.email,
      ...studentConfirmEmail({
        accountHint: maskEmail(account.email),
        confirmUrl: siteUrl(`/student/confirm/${token}`),
        hours: STUDENT_CONFIRM_HOURS,
        needsReview: proof === "student_id",
        reviewWorkingDays: STUDENT_REPLY_WORKING_DAYS,
        recipientEmail: data.email,
      }),
    });
  }
  logger.info(`Student discount application sent (${proof === "college_email" ? "college email" : "ID photo"})`, {
    event: "student.applied",
    proof,
    period: data.period,
    to: redactEmail(data.email),
  });
  return getStudentStatus(userId);
}

// ── Confirming ─────────────────────────────────────────────────────────────

export type StudentLinkState =
  /** `account`: the SpendChat account asking, masked — so nobody confirms their address for someone else's account. */
  | { status: "ok"; email: string; account: string; proof: StudentProof }
  | { status: "expired" | "invalid" };

/** What the confirm page shows before the click — reads, never confirms (a mail scanner may open it). */
export async function getStudentLinkState(token: string, now: Date = new Date()): Promise<StudentLinkState> {
  if (!TOKEN_RE.test(token)) return { status: "invalid" };
  const [row] = await getDb()
    .select()
    .from(studentApplications)
    .where(eq(studentApplications.tokenHash, await sha256Hex(token)))
    .limit(1);
  if (!row || row.status !== "awaiting_email") return { status: "invalid" };
  if (!row.tokenExpiresAt || row.tokenExpiresAt <= now) return { status: "expired" };
  const account = await accountOf(row.userId);
  return { status: "ok", email: row.email, account: maskEmail(account?.email), proof: row.proof };
}

export type StudentConfirmResult =
  | { outcome: "approved"; code: string; billed: string; validUntil: string }
  | { outcome: "review"; workingDays: number }
  | { outcome: "rejected"; reason: StudentRejectReason; message: string }
  | { outcome: "expired" | "invalid" };

/**
 * The click on the confirm page. Claims the application exactly once (the
 * token is cleared in the same UPDATE), then: an address that already had the
 * discount is turned down; a recognised college email gets its code now; a
 * photo goes to the admins. If making the code fails (the provider down,
 * billing not set up), the application waits for an admin instead of being lost.
 */
export async function confirmStudentApplication(token: string, now: Date = new Date()): Promise<StudentConfirmResult> {
  if (!TOKEN_RE.test(token)) return { outcome: "invalid" };
  const hash = await sha256Hex(token);
  const db = getDb();
  const [row] = await db
    .update(studentApplications)
    .set({ status: "in_review", confirmedAt: now, tokenHash: null, tokenExpiresAt: null, updatedAt: now })
    .where(
      and(
        eq(studentApplications.tokenHash, hash),
        eq(studentApplications.status, "awaiting_email"),
        sql`${studentApplications.tokenExpiresAt} > ${now}`,
      ),
    )
    .returning();
  if (!row) {
    const [lapsed] = await db
      .select({ id: studentApplications.id })
      .from(studentApplications)
      .where(and(eq(studentApplications.tokenHash, hash), eq(studentApplications.status, "awaiting_email")))
      .limit(1);
    return { outcome: lapsed ? "expired" : "invalid" };
  }

  const account = await accountOf(row.userId);
  if (await findStudentRecord([row.email, account?.email ?? ""])) {
    if (!(await closeAsAlreadyUsed(row, now))) return { outcome: "invalid" }; // withdrawn in the meantime
    return { outcome: "rejected", reason: "already_used", message: STUDENT_REJECT_REASONS.already_used };
  }

  if (row.proof === "college_email") {
    try {
      const issued = await issueStudentCode(row, null, now);
      return {
        outcome: "approved",
        code: issued.code,
        billed: PERIOD_LABEL[row.period].billed,
        validUntil: LONG_DATE.format(endOfDay(issued.lastDay).getTime() - 1),
      };
    } catch (err) {
      if (isAlreadyVerified(err)) {
        // Another account got there first with this address: say so, don't leave it waiting forever.
        if (!(await closeAsAlreadyUsed(row, now))) return { outcome: "invalid" };
        return { outcome: "rejected", reason: "already_used", message: STUDENT_REJECT_REASONS.already_used };
      }
      logger.warn(`A student's college email was confirmed but the code couldn't be made, so it waits for an admin: ${describeError(err)}`, {
        event: "student.auto_approve_failed",
        applicationId: row.id,
        error: err,
      });
    }
  }
  // Withdrawn in another tab the instant after the click: nothing to wait for.
  const [still] = await db
    .select({ status: studentApplications.status })
    .from(studentApplications)
    .where(eq(studentApplications.id, row.id))
    .limit(1);
  if (still?.status !== "in_review") return { outcome: "invalid" };
  notifyStudentApplication(row.id);
  return { outcome: "review", workingDays: STUDENT_REPLY_WORKING_DAYS };
}

function isAlreadyVerified(err: unknown): boolean {
  return err instanceof ApiError && err.code === "student_already_verified";
}

/**
 * Close a waiting application whose address (or account) already had the
 * discount — once per person. Only from `in_review`, so a withdrawal that got
 * in first stands. False when it wasn't waiting any more.
 */
async function closeAsAlreadyUsed(row: Pick<StudentApplicationRow, "id" | "photoKey">, now: Date): Promise<boolean> {
  const done = await getDb()
    .update(studentApplications)
    .set({ status: "rejected", rejectReason: "already_used", decidedAt: now, photoKey: null, photoType: null, photoBytes: null, updatedAt: now })
    .where(and(eq(studentApplications.id, row.id), eq(studentApplications.status, "in_review")))
    .returning({ id: studentApplications.id });
  if (done.length > 0) await deleteObjects([row.photoKey]);
  return done.length > 0;
}

// ── Making the code ────────────────────────────────────────────────────────

type BillingConfig = ReturnType<typeof requireBillingConfig>;

/** One student code at the provider: 40%, a year of `period` bills on Plus and Pro, one use, until `lastDay`. */
async function makeStudentDiscount(config: BillingConfig, period: Period, lastDay: string, createdBy: string) {
  const raw = await dodo.createDiscount(
    config,
    discountRequest(
      {
        code: null,
        percent: Math.round(STUDENT_DISCOUNT * 100),
        cycles: studentDiscountCycles(period),
        plans: ["plus", "pro"],
        periods: [period],
        usageLimit: 1,
        lastDay,
        name: "Student",
        // Switching between Plus and Pro keeps the 40% (both are covered, for their period).
        preserveOnPlanChange: true,
      },
      config.products,
      createdBy,
    ),
  );
  const discount = parseDiscount(raw, config.products);
  if (!discount) throw new Error("The payment provider made a student code but sent back something unreadable");
  return { discount, codeSealed: await seal(discount.code, CODE_PURPOSE, studentSealSecret()) };
}

/** Retire a code nothing points at any more. Best effort: a stray one-use code harms nobody. */
async function retireDiscount(config: BillingConfig, discountId: string): Promise<void> {
  await dodo.deleteDiscount(config, discountId).catch((e: unknown) =>
    logger.warn(`Couldn't retire a student code at the provider: ${describeError(e)}`, {
      event: "student.code_retire_failed",
      discountId,
      error: e,
    }),
  );
}

/** The code, to the account's own address (the owner's choice, 2026-12-29). */
function emailStudentCode(to: string | null, name: string | null, code: string, period: Period, lastDay: string): void {
  if (!to) return;
  sendEmail({
    to,
    ...studentCodeEmail({
      name,
      code,
      billed: PERIOD_LABEL[period].billed,
      offer: studentOffer(),
      months: STUDENT_DISCOUNT_MONTHS,
      validUntil: LONG_DATE.format(endOfDay(lastDay).getTime() - 1),
      recipientEmail: to,
    }),
  });
}

/**
 * Make the student's code at the provider — 40%, a year of billing periods on
 * Plus and Pro for the period they chose, one use, usable for
 * `STUDENT_CODE_VALID_DAYS`, kept when they switch between Plus and Pro —
 * then record them (once per person) and mark the
 * application approved, in one transaction. If that can't be written, the code
 * is retired at the provider again. The photo is deleted, and the code emailed
 * to their account address.
 */
async function issueStudentCode(
  row: StudentApplicationRow,
  admin: Admin | null,
  now: Date = new Date(),
): Promise<{ code: string; lastDay: string }> {
  const account = await accountOf(row.userId);
  const accountEmail = account?.email ?? null;
  if (await findStudentRecord([row.email, accountEmail ?? ""])) {
    throw new ApiError(409, "student_already_verified", "This student already had the discount — it's once per person.");
  }
  const config = requireBillingConfig();
  await reserveBillingCall(admin?.id ?? row.userId, "createDiscount");
  const percent = Math.round(STUDENT_DISCOUNT * 100);
  const lastDay = dayAfter(now, STUDENT_CODE_VALID_DAYS);
  const { discount, codeSealed } = await makeStudentDiscount(config, row.period, lastDay, admin?.id ?? "student-form");

  try {
    await getDb().transaction(async (tx) => {
      const verificationId = await recordStudent(tx, {
        email: row.email,
        accountEmail,
        proof: row.proof,
        percent,
        discountId: discount.id,
        verifiedBy: admin?.id ?? null,
      });
      const done = await tx
        .update(studentApplications)
        .set({
          status: "approved",
          decidedAt: now,
          decidedBy: admin?.id ?? null,
          discountId: discount.id,
          codeSealed,
          verificationId,
          photoKey: null,
          photoType: null,
          photoBytes: null,
          updatedAt: now,
        })
        .where(and(eq(studentApplications.id, row.id), eq(studentApplications.status, "in_review")))
        .returning({ id: studentApplications.id });
      if (done.length === 0) throw conflict("This application was just decided by someone else.");
      if (admin) {
        // Addresses stay out of the log; the application id traces it.
        await audit(tx, admin, "student.approve", { targetUserId: row.userId }, {
          applicationId: row.id,
          discountId: discount.id,
          period: row.period,
          proof: row.proof,
        });
      }
    });
  } catch (err) {
    await retireDiscount(config, discount.id);
    if (isUniqueViolation(err)) {
      throw new ApiError(409, "student_already_verified", "This student already had the discount — it's once per person.");
    }
    throw err;
  }

  await deleteObjects([row.photoKey]);
  emailStudentCode(accountEmail, account?.name ?? row.name, discount.code, row.period, lastDay);
  logger.info(`Student discount approved ${admin ? "by a site admin" : "on its own (recognised college email)"}`, {
    event: "student.approved",
    applicationId: row.id,
    discountId: discount.id,
    automatic: !admin,
  });
  return { code: discount.code, lastDay };
}

// ── Changing your mind ─────────────────────────────────────────────────────

/**
 * Withdraw the application that's waiting — for its link or for a check — so
 * the student can send a new one (their college email after all, a clearer
 * photo). Its photo is deleted. Nothing waiting is a no-op.
 */
export async function withdrawStudentApplication(userId: string, now: Date = new Date()): Promise<StudentStatus> {
  const gone = await getDb().transaction(async (tx) => {
    const rows = await tx
      .select({ id: studentApplications.id, photoKey: studentApplications.photoKey })
      .from(studentApplications)
      .where(
        and(
          eq(studentApplications.userId, userId),
          inArray(studentApplications.status, ["awaiting_email", "in_review"]),
        ),
      )
      .for("update");
    if (rows.length > 0) {
      await tx
        .update(studentApplications)
        .set({ status: "withdrawn", tokenHash: null, tokenExpiresAt: null, photoKey: null, photoType: null, photoBytes: null, updatedAt: now })
        .where(inArray(studentApplications.id, rows.map((r) => r.id)));
    }
    return rows;
  });
  await deleteObjects(gone.map((r) => r.photoKey));
  if (gone.length > 0) {
    logger.info("A student withdrew their discount application", { event: "student.withdrawn", applicationId: gone[0]!.id });
  }
  return getStudentStatus(userId);
}

/**
 * Picked the wrong billing period? Swap an unused code for one on another
 * period (the owner's "generous and flexible", 2026-12-30): a provider code
 * has one period count, so a new one is made, the record and application point
 * at it, and the old one is retired. Refused once the code has been used, or
 * after its last day.
 */
export async function changeStudentCodePeriod(userId: string, input: unknown, now: Date = new Date()): Promise<StudentStatus> {
  const { period } = parseOrThrow(
    z.object({ period: z.enum(PERIODS as readonly [Period, ...Period[]], { error: "Pick a billing period" }) }),
    input,
  );
  const [row] = await getDb()
    .select()
    .from(studentApplications)
    .where(and(eq(studentApplications.userId, userId), eq(studentApplications.status, "approved")))
    .orderBy(desc(studentApplications.decidedAt))
    .limit(1);
  if (!row?.discountId || !row.decidedAt) throw notFound("You don't have a student code to change.");
  if (row.period === period) throw badRequest("Your code is already for that billing period.");
  const lastDay = dayAfter(row.decidedAt, STUDENT_CODE_VALID_DAYS);
  if (endOfDay(lastDay) <= now) {
    throw conflict("Your code's last day has passed. Write to us and we'll sort it out.");
  }

  const config = requireBillingConfig();
  // Every provider call counts against the person's hourly cap — the read too.
  await reserveBillingCall(userId, "createDiscount");
  const current = parseDiscount(await dodo.getDiscount(config, row.discountId), config.products);
  if (current && current.used > 0) {
    throw conflict("Your code has already been used, so its billing period can't change now.");
  }
  const { discount, codeSealed } = await makeStudentDiscount(config, period, lastDay, "student-form");
  try {
    await getDb().transaction(async (tx) => {
      const done = await tx
        .update(studentApplications)
        .set({ period, discountId: discount.id, codeSealed, updatedAt: now })
        .where(and(eq(studentApplications.id, row.id), eq(studentApplications.discountId, row.discountId!)))
        .returning({ id: studentApplications.id });
      if (done.length === 0) throw conflict("Your code just changed — reload to see it.");
      if (row.verificationId) {
        await tx
          .update(studentVerifications)
          .set({ discountId: discount.id })
          .where(eq(studentVerifications.id, row.verificationId));
      }
    });
  } catch (err) {
    await retireDiscount(config, discount.id);
    throw err;
  }
  await retireDiscount(config, row.discountId);
  const account = await accountOf(userId);
  emailStudentCode(account?.email ?? null, account?.name ?? row.name, discount.code, period, lastDay);
  logger.info(`A student switched their code to ${period} billing`, {
    event: "student.code_period_changed",
    applicationId: row.id,
    discountId: discount.id,
    period,
  });
  return getStudentStatus(userId);
}

/**
 * A confirmed college email whose code couldn't be made at confirmation (the
 * provider down, the billing-call cap) waits as `in_review` with no photo. The
 * daily job tries again, so a genuine student isn't left waiting on our
 * outage; a site admin can still approve it by hand.
 */
export async function retryWaitingStudentCodes(now: Date = new Date()): Promise<{ tried: number; approved: number }> {
  // Least recently tried first: a failure bumps `updated_at`, so the queue rotates.
  const waiting = await getDb()
    .select()
    .from(studentApplications)
    .where(and(eq(studentApplications.status, "in_review"), eq(studentApplications.proof, "college_email")))
    .orderBy(studentApplications.updatedAt)
    .limit(STUDENT_CODE_RETRIES_PER_RUN);
  let approved = 0;
  for (const row of waiting) {
    try {
      await issueStudentCode(row, null, now);
      approved++;
    } catch (err) {
      if (isAlreadyVerified(err)) {
        // It can never succeed: once per person. Close it instead of trying daily forever.
        await closeAsAlreadyUsed(row, now);
        continue;
      }
      await getDb()
        .update(studentApplications)
        .set({ updatedAt: now })
        .where(and(eq(studentApplications.id, row.id), eq(studentApplications.status, "in_review")));
      logger.warn(`Retrying a student's code failed again; it stays with the admins: ${describeError(err)}`, {
        event: "student.code_retry_failed",
        applicationId: row.id,
        error: err,
      });
    }
  }
  return { tried: waiting.length, approved };
}

// ── Site admins ────────────────────────────────────────────────────────────

export type AdminStudentFilter = "in_review" | "approved" | "rejected" | "ended" | "all";

export type AdminStudentApplication = {
  id: string;
  userId: string;
  userEmail: string | null;
  userName: string | null;
  email: string;
  name: string;
  institution: string;
  period: Period;
  proof: StudentProof;
  status: StudentApplicationStatus;
  hasPhoto: boolean;
  photoType: string | null;
  photoBytes: number | null;
  createdAt: string;
  confirmedAt: string | null;
  decidedAt: string | null;
  /** Approved with no admin: a recognised college email. */
  automatic: boolean;
  decidedByEmail: string | null;
  rejectReason: StudentRejectReason | null;
  rejectNote: string | null;
  discountId: string | null;
};

const PAGE_SIZE = 50;

function filterWhere(filter: AdminStudentFilter): SQL | undefined {
  switch (filter) {
    case "in_review":
    case "approved":
    case "rejected":
      return eq(studentApplications.status, filter);
    case "ended":
      return inArray(studentApplications.status, ["expired", "withdrawn", "awaiting_email"]);
    case "all":
      return undefined;
  }
}

const decider = alias(users, "student_decider");

function toAdmin(r: StudentApplicationRow & { userEmail: string | null; userName: string | null; decidedByEmail: string | null }): AdminStudentApplication {
  return {
    id: r.id,
    userId: r.userId,
    userEmail: r.userEmail,
    userName: r.userName,
    email: r.email,
    name: r.name,
    institution: r.institution,
    period: r.period,
    proof: r.proof,
    status: r.status,
    hasPhoto: r.photoKey !== null,
    photoType: r.photoType,
    photoBytes: r.photoBytes,
    createdAt: r.createdAt.toISOString(),
    confirmedAt: r.confirmedAt?.toISOString() ?? null,
    decidedAt: r.decidedAt?.toISOString() ?? null,
    automatic: r.status === "approved" && r.decidedBy === null,
    decidedByEmail: r.decidedByEmail,
    rejectReason: (r.rejectReason as StudentRejectReason | null) ?? null,
    rejectNote: r.rejectNote,
    discountId: r.discountId,
  };
}

function adminSelect() {
  return getDb()
    .select({
      app: studentApplications,
      userEmail: users.email,
      userName: users.name,
      decidedByEmail: decider.email,
    })
    .from(studentApplications)
    .innerJoin(users, eq(users.id, studentApplications.userId))
    .leftJoin(decider, eq(decider.id, studentApplications.decidedBy));
}

/** /admin/students: applications by state, newest first (waiting ones oldest first — the queue). */
export async function listStudentApplications(
  admin: Admin,
  opts: { filter: AdminStudentFilter; page: number },
): Promise<{ rows: AdminStudentApplication[]; total: number; page: number; pageSize: number }> {
  assertAdmin(admin);
  const where = filterWhere(opts.filter);
  const page = Math.max(1, Math.floor(opts.page) || 1);
  const [rows, [total]] = await Promise.all([
    adminSelect()
      .where(where)
      .orderBy(opts.filter === "in_review" ? studentApplications.createdAt : desc(studentApplications.createdAt))
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
    getDb().select({ n: count() }).from(studentApplications).where(where),
  ]);
  return {
    rows: rows.map((r) => toAdmin({ ...r.app, userEmail: r.userEmail, userName: r.userName, decidedByEmail: r.decidedByEmail })),
    total: total?.n ?? 0,
    page,
    pageSize: PAGE_SIZE,
  };
}

/** One application, for the side panel. */
export async function getStudentApplication(admin: Admin, id: string): Promise<AdminStudentApplication | null> {
  assertAdmin(admin);
  if (!z.uuid().safeParse(id).success) return null;
  const [r] = await adminSelect().where(eq(studentApplications.id, id)).limit(1);
  return r ? toAdmin({ ...r.app, userEmail: r.userEmail, userName: r.userName, decidedByEmail: r.decidedByEmail }) : null;
}

/** The ID photo, decrypted, for a site admin's eyes only — or null when there's none (decided, expired, unreadable). */
export async function readStudentPhoto(admin: Admin, id: string): Promise<{ bytes: Uint8Array<ArrayBuffer>; type: SniffedImageType } | null> {
  assertAdmin(admin);
  if (!z.uuid().safeParse(id).success) return null;
  const [row] = await getDb()
    .select({ photoKey: studentApplications.photoKey })
    .from(studentApplications)
    .where(eq(studentApplications.id, id))
    .limit(1);
  if (!row?.photoKey) return null;
  const sealed = await readObject(row.photoKey);
  if (!sealed) return null;
  const bytes = await unsealBytes(sealed, PHOTO_PURPOSE, studentSealSecret());
  const type = bytes ? sniffImageType(bytes) : null;
  return bytes && type ? { bytes, type } : null;
}

/** Approve a photo: make and send the code. Only a waiting application. */
export async function approveStudentApplication(admin: Admin, id: string): Promise<void> {
  assertAdmin(admin);
  if (!z.uuid().safeParse(id).success) throw notFound("Application not found");
  const [row] = await getDb().select().from(studentApplications).where(eq(studentApplications.id, id)).limit(1);
  if (!row) throw notFound("Application not found");
  if (row.status !== "in_review") throw conflict("Only an application waiting for a check can be approved.");
  await issueStudentCode(row, admin);
}

const rejectSchema = z.object({
  reason: z.enum(STUDENT_ADMIN_REJECT_REASONS, { error: "Pick a reason" }),
  note: z
    .string()
    .trim()
    .max(STUDENT_REJECT_NOTE_MAX, `Keep the note under ${STUDENT_REJECT_NOTE_MAX} characters`)
    .optional()
    .transform((v) => v || null),
});

/** Turn an application down: why (and an optional note), emailed to them; the photo is deleted. */
export async function rejectStudentApplication(admin: Admin, id: string, input: unknown, now: Date = new Date()): Promise<void> {
  assertAdmin(admin);
  const data = parseOrThrow(rejectSchema, input);
  if (!z.uuid().safeParse(id).success) throw notFound("Application not found");
  const db = getDb();
  const [before] = await db.select().from(studentApplications).where(eq(studentApplications.id, id)).limit(1);
  if (!before) throw notFound("Application not found");
  await db.transaction(async (tx) => {
    const done = await tx
      .update(studentApplications)
      .set({
        status: "rejected",
        rejectReason: data.reason,
        rejectNote: data.note,
        decidedAt: now,
        decidedBy: admin.id,
        photoKey: null,
        photoType: null,
        photoBytes: null,
        updatedAt: now,
      })
      .where(and(eq(studentApplications.id, id), eq(studentApplications.status, "in_review")))
      .returning({ id: studentApplications.id });
    if (done.length === 0) throw conflict("Only an application waiting for a check can be turned down.");
    await audit(tx, admin, "student.reject", { targetUserId: before.userId }, { applicationId: id, reason: data.reason });
  });
  await deleteObjects([before.photoKey]);
  const account = await accountOf(before.userId);
  if (account?.email) {
    const to = account.email;
    sendEmail({
      to,
      ...studentRejectedEmail({
        name: account?.name ?? before.name,
        reason: STUDENT_REJECT_REASONS[data.reason],
        note: data.note,
        hadPhoto: before.photoKey !== null,
        applyUrl: siteUrl(STUDENT_APPLY_PATH),
        recipientEmail: to,
      }),
    });
  }
}

/** Applications waiting for a site admin — the Students tab's badge. */
export async function countStudentApplicationsWaiting(): Promise<number> {
  const [row] = await getDb()
    .select({ n: count() })
    .from(studentApplications)
    .where(eq(studentApplications.status, "in_review"));
  return row?.n ?? 0;
}

// ── Sweeps ─────────────────────────────────────────────────────────────────

/** How many days back the folder backstop looks, past the first day it may clear. */
const ORPHAN_SWEEP_LOOKBACK_DAYS = 14;

/**
 * The daily sweep's half for student applications:
 * - an application never confirmed within `STUDENT_CONFIRM_HOURS` (its link
 *   ran out, or a newer one replaced it) → deleted, row and photo — the
 *   Privacy Policy promises this;
 * - a photo still waiting for a check `STUDENT_PHOTO_MAX_DAYS - 1` days after it
 *   was sent → expired (a once-a-day run then never keeps a photo past
 *   `STUDENT_PHOTO_MAX_DAYS`). A confirmed college email waiting for its code
 *   never expires — `retryWaitingStudentCodes` keeps trying;
 * - any photo still held by an application that ended → deleted;
 * - applications that ended over `STUDENT_APPLICATION_KEEP_DAYS` ago → deleted;
 * - and, as a backstop for an object a failed delete left behind, every dated
 *   photo folder (`student-ids/YYYY-MM-DD/`) from `STUDENT_PHOTO_MAX_DAYS` days
 *   ago and before — no live application holds a photo that old.
 * Rows first, objects after: storage has no rollback, and `deleteObjects` never throws.
 */
export async function sweepStudentApplications(now: Date = new Date()): Promise<{ expired: number; photos: number; deleted: number }> {
  const db = getDb();
  const linkCutoff = new Date(now.getTime() - STUDENT_CONFIRM_HOURS * 3_600_000);
  const reviewCutoff = new Date(now.getTime() - (STUDENT_PHOTO_MAX_DAYS - 1) * DAY_MS);
  const keepCutoff = new Date(now.getTime() - STUDENT_APPLICATION_KEEP_DAYS * DAY_MS);
  const ended = inArray(studentApplications.status, ["approved", "rejected", "expired", "withdrawn"]);

  const swept = await db.transaction(async (tx) => {
    const unconfirmed = await tx
      .delete(studentApplications)
      .where(and(isNull(studentApplications.confirmedAt), lt(studentApplications.createdAt, linkCutoff)))
      .returning({ photoKey: studentApplications.photoKey });
    const lapsing = await tx
      .select({ id: studentApplications.id, photoKey: studentApplications.photoKey })
      .from(studentApplications)
      .where(
        and(
          eq(studentApplications.status, "in_review"),
          eq(studentApplications.proof, "student_id"),
          lt(studentApplications.createdAt, reviewCutoff),
        ),
      )
      .for("update");
    if (lapsing.length > 0) {
      await tx
        .update(studentApplications)
        .set({ status: "expired", photoKey: null, photoType: null, photoBytes: null, updatedAt: now })
        .where(inArray(studentApplications.id, lapsing.map((r) => r.id)));
    }
    const leftover = await tx
      .select({ id: studentApplications.id, photoKey: studentApplications.photoKey })
      .from(studentApplications)
      .where(and(ended, isNotNull(studentApplications.photoKey)));
    if (leftover.length > 0) {
      await tx
        .update(studentApplications)
        .set({ photoKey: null, photoType: null, photoBytes: null })
        .where(inArray(studentApplications.id, leftover.map((r) => r.id)));
    }
    const gone = await tx
      .delete(studentApplications)
      .where(and(ended, lt(studentApplications.updatedAt, keepCutoff)))
      .returning({ id: studentApplications.id });
    const keys = [...unconfirmed, ...lapsing, ...leftover].map((r) => r.photoKey).filter((k): k is string => Boolean(k));
    return { expired: lapsing.length, keys, deleted: gone.length + unconfirmed.length };
  });
  // After the rows commit: if deleting an object fails, nothing points at it any more and it's logged.
  await deleteObjects(swept.keys);
  let orphans = 0;
  if (isR2Configured()) {
    for (let back = STUDENT_PHOTO_MAX_DAYS; back < STUDENT_PHOTO_MAX_DAYS + ORPHAN_SWEEP_LOOKBACK_DAYS; back++) {
      const day = new Date(now.getTime() - back * DAY_MS).toISOString().slice(0, 10);
      orphans += await deleteObjectsUnderPrefix(`${PHOTO_PREFIX}${day}/`);
    }
  }
  const photos = swept.keys.length + orphans;
  if (swept.expired + photos + swept.deleted > 0) {
    logger.info(
      `Student applications sweep: ${swept.expired} expired, ${photos} photo(s) deleted, ${swept.deleted} application(s) deleted`,
      { event: "student.retention", expired: swept.expired, photos, orphans, deleted: swept.deleted },
    );
  }
  return { expired: swept.expired, photos, deleted: swept.deleted };
}

/** R2 keys of a person's ID photos, for `deleteAccount` (the rows cascade; the objects don't). */
export async function collectStudentPhotoKeys(userId: string, db: Reader = getDb()): Promise<string[]> {
  const rows = await db
    .select({ key: studentApplications.photoKey })
    .from(studentApplications)
    .where(and(eq(studentApplications.userId, userId), isNotNull(studentApplications.photoKey)));
  return rows.map((r) => r.key).filter((k): k is string => Boolean(k));
}
