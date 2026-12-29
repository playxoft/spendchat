/**
 * The student discount's rules that aren't prices (those are in
 * `lib/pricing.ts`): who qualifies, how they prove it, and what we keep —
 * shared by the /student page, the policy pages, the admin form and the
 * record (`services/students.ts`), so they can't disagree.
 */

/** Students must be 18 or older (the owner's rule, 2026-12-29 — the AI features are 18+). */
export const STUDENT_MIN_AGE = 18;

/**
 * How long a verified student's record (their email addresses, how they proved
 * it, when) is kept — after account deletion too — so the discount stays one
 * per person. Swept daily by the message-retention cron.
 */
export const STUDENT_RECORD_YEARS = 5;

/**
 * A student ID photo is deleted the moment it's checked, and never kept longer
 * than this (the owner's rule, 2026-12-29): the daily sweep expires an
 * application still waiting after `STUDENT_PHOTO_MAX_DAYS - 1` days, so a
 * once-a-day run keeps the promise.
 */
export const STUDENT_PHOTO_MAX_DAYS = 7;

/** When the daily sweep expires a photo application nobody checked: `STUDENT_PHOTO_MAX_DAYS - 1` days after it was sent. */
export function studentPhotoExpiresAt(sentAt: string | Date): Date {
  return new Date(new Date(sentAt).getTime() + (STUDENT_PHOTO_MAX_DAYS - 1) * 86_400_000);
}

/** We check a student ID photo within this many working days (the owner's promise, 2026-12-29). */
export const STUDENT_REPLY_WORKING_DAYS = 3;

/** The confirmation link in the email works for this long; unconfirmed applications (and photos) go after it. */
export const STUDENT_CONFIRM_HOURS = 48;

/** A decided, expired or withdrawn application is deleted this long after it ended (the record outlives it). */
export const STUDENT_APPLICATION_KEEP_DAYS = 90;

/** A student's code must be used at checkout within this many days. */
export const STUDENT_CODE_VALID_DAYS = 90;

/** Applications one person may send in 24 hours — each sends a confirmation email. Generous on purpose. */
export const STUDENT_APPLICATIONS_PER_DAY = 5;

/** Confirmation emails one person may ask for to the same address in 24 hours (a filtered first email gets resends). */
export const STUDENT_EMAILS_PER_ADDRESS_PER_DAY = 3;

/**
 * Confirmation emails one inbox gets in 24 hours from every account together.
 * Past it the application is still saved but no email goes — the answer never
 * says why, so it can't tell anyone that someone else used that address.
 */
export const STUDENT_EMAILS_PER_INBOX_PER_DAY = 5;

/** The daily job retries a confirmed college email whose code couldn't be made, this many at a time. */
export const STUDENT_CODE_RETRIES_PER_RUN = 25;

/** The largest ID photo the form takes. */
export const STUDENT_PHOTO_MAX_BYTES = 5 * 1024 * 1024;

/** Longest name and college, as stored. */
export const STUDENT_NAME_MAX = 100;
export const STUDENT_INSTITUTION_MAX = 150;
export const STUDENT_REJECT_NOTE_MAX = 500;

export const STUDENT_PROOFS = ["college_email", "student_id"] as const;
export type StudentProof = (typeof STUDENT_PROOFS)[number];

export const STUDENT_PROOF_LABEL: Record<StudentProof, string> = {
  college_email: "College email",
  student_id: "Student ID",
};

/**
 * Where an application is. `awaiting_email` until its link is clicked; then
 * `approved` at once for a recognised college email, else `in_review` until a
 * site admin decides. `expired`: the link ran out, or nobody decided within
 * `STUDENT_PHOTO_MAX_DAYS`. `withdrawn`: replaced by a newer application.
 */
export const STUDENT_APPLICATION_STATUSES = [
  "awaiting_email",
  "in_review",
  "approved",
  "rejected",
  "expired",
  "withdrawn",
] as const;
export type StudentApplicationStatus = (typeof STUDENT_APPLICATION_STATUSES)[number];

/** Why an application was turned down — what the person is told. `already_used` is set by the server, never by an admin. */
export const STUDENT_REJECT_REASONS = {
  unreadable: "We couldn't read the photo clearly.",
  not_current: "The ID doesn't show you're studying now — we need a date that's still valid.",
  name_mismatch: "The name on the ID doesn't match the name in your application.",
  not_student_id: "It isn't a student ID from a college or university.",
  already_used: "This email address has already had the SpendChat student discount. It's once per person.",
  other: "We couldn't verify it from what you sent.",
} as const;
export type StudentRejectReason = keyof typeof STUDENT_REJECT_REASONS;
/** The reasons an admin can pick. */
export const STUDENT_ADMIN_REJECT_REASONS = ["unreadable", "not_current", "name_mismatch", "not_student_id", "other"] as const satisfies readonly StudentRejectReason[];

/** Emails are compared lowercased and trimmed, like account emails. */
export function normalizeStudentEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Where a signed-in student applies; the public page links through sign-in to it. */
export const STUDENT_APPLY_PATH = "/app/student";

/** The public page's way in: signs in (or up) first, then lands on the form. A full page load, into the app. */
export const STUDENT_APPLY_HREF = `/sign-in?next=${encodeURIComponent(STUDENT_APPLY_PATH)}`;
