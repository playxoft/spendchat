import "server-only";
import { and, count, desc, eq, gte, inArray, isNotNull, lt, or, sql, type SQL } from "drizzle-orm";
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
import {
  PERIOD_LABEL,
  PERIODS,
  STUDENT_DISCOUNT,
  STUDENT_DISCOUNT_MONTHS,
  studentDiscountCycles,
  studentOffer,
  type Period,
} from "@/lib/pricing";
import { deleteObjects, isR2Configured, readObject, uploadObject } from "@/lib/r2";
import { seal, sealBytes, unseal, unsealBytes } from "@/lib/secret-box";
import {
  STUDENT_ADMIN_REJECT_REASONS,
  STUDENT_APPLICATIONS_PER_DAY,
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
  // Cheap early refusals before anything is uploaded; re-checked under the lock below.
  const overCaps = async (tx: Reader) => {
    if (
      (await sentSince(tx, and(eq(studentApplications.userId, userId), gte(studentApplications.createdAt, since))!)) >=
      STUDENT_APPLICATIONS_PER_DAY
    ) {
      throw tooManyRequests(`You've sent ${STUDENT_APPLICATIONS_PER_DAY} applications today. Try again tomorrow.`);
    }
    if (
      (await sentSince(
        tx,
        and(eq(sql`lower(${studentApplications.email})`, data.email), gte(studentApplications.createdAt, since))!,
      )) >= STUDENT_EMAILS_PER_ADDRESS_PER_DAY
    ) {
      throw tooManyRequests("That address has had enough confirmation emails for today. Try again tomorrow.");
    }
    const [open] = await tx
      .select({ id: studentApplications.id })
      .from(studentApplications)
      .where(and(eq(studentApplications.userId, userId), eq(studentApplications.status, "in_review")))
      .limit(1);
    if (open) {
      throw new ApiError(
        409,
        "student_application_open",
        `We're still checking your last application — you'll hear from us within ${STUDENT_REPLY_WORKING_DAYS} working days.`,
      );
    }
  };
  await overCaps(db);

  if (keptPhoto) {
    const key = `${PHOTO_PREFIX}${crypto.randomUUID()}`;
    const sealed = await sealBytes(keptPhoto.bytes, PHOTO_PURPOSE, studentSealSecret());
    // Stored as opaque bytes: without the server's key it isn't an image at all.
    await uploadObject(key, sealed.buffer, "application/octet-stream");
    photoKey = key;
  }

  const token = newConfirmToken();
  const tokenHash = await sha256Hex(token);
  let replacedKeys: (string | null)[] = [];
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${LOCK_NAMESPACE}, hashtext(${userId}))`);
      await overCaps(tx);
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

  sendEmail({
    to: data.email,
    ...studentConfirmEmail({
      name: data.name,
      institution: data.institution,
      confirmUrl: siteUrl(`/student/confirm/${token}`),
      hours: STUDENT_CONFIRM_HOURS,
      needsReview: proof === "student_id",
      reviewWorkingDays: STUDENT_REPLY_WORKING_DAYS,
      recipientEmail: data.email,
    }),
  });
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
  | { status: "ok"; email: string; institution: string; proof: StudentProof }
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
  return { status: "ok", email: row.email, institution: row.institution, proof: row.proof };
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
    await db
      .update(studentApplications)
      .set({ status: "rejected", rejectReason: "already_used", decidedAt: now, photoKey: null, photoType: null, photoBytes: null, updatedAt: now })
      .where(eq(studentApplications.id, row.id));
    await deleteObjects([row.photoKey]);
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
      logger.warn(`A student's college email was confirmed but the code couldn't be made, so it waits for an admin: ${describeError(err)}`, {
        event: "student.auto_approve_failed",
        applicationId: row.id,
        error: err,
      });
    }
  }
  notifyStudentApplication(row.id);
  return { outcome: "review", workingDays: STUDENT_REPLY_WORKING_DAYS };
}

// ── Making the code ────────────────────────────────────────────────────────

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
  const raw = await dodo.createDiscount(
    config,
    discountRequest(
      {
        code: null,
        percent,
        cycles: studentDiscountCycles(row.period),
        plans: ["plus", "pro"],
        periods: [row.period],
        usageLimit: 1,
        lastDay,
        name: "Student",
        // Switching between Plus and Pro keeps the 40% (both are covered, for their period).
        preserveOnPlanChange: true,
      },
      config.products,
      admin?.id ?? "student-form",
    ),
  );
  const discount = parseDiscount(raw, config.products);
  if (!discount) throw new Error("The payment provider made a student code but sent back something unreadable");
  const codeSealed = await seal(discount.code, CODE_PURPOSE, studentSealSecret());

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
    await dodo.deleteDiscount(config, discount.id).catch((e: unknown) =>
      logger.warn(`Couldn't retire an unrecorded student code at the provider: ${describeError(e)}`, {
        event: "student.code_retire_failed",
        discountId: discount.id,
        error: e,
      }),
    );
    if (isUniqueViolation(err)) {
      throw new ApiError(409, "student_already_verified", "This student already had the discount — it's once per person.");
    }
    throw err;
  }

  await deleteObjects([row.photoKey]);
  // Decisions go to the account's own address (the owner's choice, 2026-12-29).
  if (accountEmail) {
    const to = accountEmail;
    sendEmail({
      to,
      ...studentCodeEmail({
        name: account?.name ?? row.name,
        code: discount.code,
        billed: PERIOD_LABEL[row.period].billed,
        offer: studentOffer(),
        months: STUDENT_DISCOUNT_MONTHS,
        validUntil: LONG_DATE.format(endOfDay(lastDay).getTime() - 1),
        recipientEmail: to,
      }),
    });
  }
  logger.info(`Student discount approved ${admin ? "by a site admin" : "on its own (recognised college email)"}`, {
    event: "student.approved",
    applicationId: row.id,
    discountId: discount.id,
    automatic: !admin,
  });
  return { code: discount.code, lastDay };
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

/**
 * The daily sweep's half for student applications:
 * - a link nobody clicked in `STUDENT_CONFIRM_HOURS` → expired;
 * - an application still waiting `STUDENT_PHOTO_MAX_DAYS - 1` days after it was
 *   sent → expired (a once-a-day run then never keeps a photo past
 *   `STUDENT_PHOTO_MAX_DAYS`);
 * - any photo still held by an application that ended → deleted;
 * - applications that ended over `STUDENT_APPLICATION_KEEP_DAYS` ago → deleted.
 * Rows first, objects after: storage has no rollback, and `deleteObjects` never throws.
 */
export async function sweepStudentApplications(now: Date = new Date()): Promise<{ expired: number; photos: number; deleted: number }> {
  const db = getDb();
  const reviewCutoff = new Date(now.getTime() - (STUDENT_PHOTO_MAX_DAYS - 1) * DAY_MS);
  const keepCutoff = new Date(now.getTime() - STUDENT_APPLICATION_KEEP_DAYS * DAY_MS);
  const ended = inArray(studentApplications.status, ["approved", "rejected", "expired", "withdrawn"]);
  const due = or(
    and(eq(studentApplications.status, "awaiting_email"), lt(studentApplications.tokenExpiresAt, now)),
    and(eq(studentApplications.status, "in_review"), lt(studentApplications.createdAt, reviewCutoff)),
  )!;

  const swept = await db.transaction(async (tx) => {
    const lapsing = await tx
      .select({ id: studentApplications.id, photoKey: studentApplications.photoKey })
      .from(studentApplications)
      .where(due)
      .for("update");
    if (lapsing.length > 0) {
      await tx
        .update(studentApplications)
        .set({ status: "expired", tokenHash: null, tokenExpiresAt: null, photoKey: null, photoType: null, photoBytes: null, updatedAt: now })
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
    const keys = [...lapsing, ...leftover].map((r) => r.photoKey).filter((k): k is string => Boolean(k));
    return { expired: lapsing.length, keys, deleted: gone.length };
  });
  // After the rows commit: if deleting an object fails, nothing points at it any more and it's logged.
  await deleteObjects(swept.keys);
  if (swept.expired + swept.keys.length + swept.deleted > 0) {
    logger.info(
      `Student applications sweep: ${swept.expired} expired, ${swept.keys.length} photo(s) deleted, ${swept.deleted} old application(s) deleted`,
      { event: "student.retention", expired: swept.expired, photos: swept.keys.length, deleted: swept.deleted },
    );
  }
  return { expired: swept.expired, photos: swept.keys.length, deleted: swept.deleted };
}

/** R2 keys of a person's ID photos, for `deleteAccount` (the rows cascade; the objects don't). */
export async function collectStudentPhotoKeys(userId: string, db: Reader = getDb()): Promise<string[]> {
  const rows = await db
    .select({ key: studentApplications.photoKey })
    .from(studentApplications)
    .where(and(eq(studentApplications.userId, userId), isNotNull(studentApplications.photoKey)));
  return rows.map((r) => r.key).filter((k): k is string => Boolean(k));
}
