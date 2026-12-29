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

/** Proof photos and ID numbers are deleted from the support inbox within this many days of being checked. */
export const STUDENT_PROOF_DELETE_DAYS = 30;

/** We answer a student discount request within this many working days (the owner's promise, 2026-12-29). */
export const STUDENT_REPLY_WORKING_DAYS = 3;

export const STUDENT_PROOFS = ["college_email", "student_id"] as const;
export type StudentProof = (typeof STUDENT_PROOFS)[number];

export const STUDENT_PROOF_LABEL: Record<StudentProof, string> = {
  college_email: "College email",
  student_id: "Student ID",
};

/** Emails are compared lowercased and trimmed, like account emails. */
export function normalizeStudentEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** What a student's request email should say — prefilled by the /student page's button. */
export function studentRequestMailto(supportEmail: string): string {
  const subject = "Student discount";
  const body = [
    "Hi SpendChat team,",
    "",
    "I'd like the student discount.",
    "",
    "Email on my SpendChat account: ",
    "College or university: ",
    "Course and expected finish year: ",
    "",
    "I'm sending this from my college email / I've attached a photo of my current student ID (cover your ID number if you like).",
    `I'm ${STUDENT_MIN_AGE} or older.`,
  ].join("\n");
  return `mailto:${supportEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
