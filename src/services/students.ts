import "server-only";
import { desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { studentVerifications, users, type StudentVerificationRow } from "@/db/schema";
import { assertAdmin } from "@/lib/admin";
import { STUDENT_RECORD_YEARS, normalizeStudentEmail, type StudentProof } from "@/lib/students";
import type { Tx } from "@/services/workspace-plan";

/**
 * The record of every student discount given (`student_verifications`), which
 * keeps it **one per person, ever** — the owner's rule. Written when a
 * student's code is made: by the form (`services/student-applications.ts` —
 * on its own for a recognised college email, or when a site admin approves a
 * photo) or by hand (`createDiscount` in `services/admin.ts`, the Student
 * preset). A second code for an address already here, as either the proof
 * email or the account email, is refused.
 */

type Admin = Parameters<typeof assertAdmin>[0];

/** The earliest record for any of these addresses (proof or account email), or null. */
export async function findStudentRecord(emails: string[]): Promise<StudentVerificationRow | null> {
  const list = [...new Set(emails.map(normalizeStudentEmail).filter(Boolean))];
  if (list.length === 0) return null;
  const [row] = await getDb()
    .select()
    .from(studentVerifications)
    .where(
      or(
        inArray(sql`lower(${studentVerifications.email})`, list),
        inArray(sql`lower(${studentVerifications.accountEmail})`, list),
      ),
    )
    .orderBy(studentVerifications.createdAt)
    .limit(1);
  return row ?? null;
}

/** Record a student's discount, linking the account when its email is known. Inside the caller's transaction. */
export async function recordStudent(
  tx: Tx,
  input: {
    email: string;
    accountEmail: string | null;
    proof: StudentProof;
    percent: number;
    discountId: string | null;
    /** The admin who checked it; null when it was approved on its own (a recognised college email). */
    verifiedBy: string | null;
  },
): Promise<string> {
  const email = normalizeStudentEmail(input.email);
  const accountEmail = input.accountEmail ? normalizeStudentEmail(input.accountEmail) : null;
  const [account] = await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(sql`lower(${users.email})`, accountEmail ?? email))
    .limit(1);
  const [row] = await tx
    .insert(studentVerifications)
    .values({
      email,
      accountEmail: accountEmail && accountEmail !== email ? accountEmail : null,
      userId: account?.id ?? null,
      proof: input.proof,
      percent: input.percent,
      discountId: input.discountId,
      verifiedBy: input.verifiedBy,
    })
    .returning({ id: studentVerifications.id });
  return row!.id;
}

export type StudentRecord = {
  id: string;
  email: string;
  accountEmail: string | null;
  proof: StudentProof;
  percent: number;
  /** The account is still there (null after it's deleted). */
  linked: boolean;
  createdAt: string;
};

const RECORDS_SHOWN = 50;

/** The latest student records, for the admin discounts page. */
export async function listStudentRecords(admin: Admin): Promise<StudentRecord[]> {
  assertAdmin(admin);
  const rows = await getDb()
    .select()
    .from(studentVerifications)
    .orderBy(desc(studentVerifications.createdAt))
    .limit(RECORDS_SHOWN);
  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    accountEmail: r.accountEmail,
    proof: r.proof,
    percent: r.percent,
    linked: r.userId !== null,
    createdAt: r.createdAt.toISOString(),
  }));
}

/** Drop records older than `STUDENT_RECORD_YEARS` — the daily message-retention sweep. */
export async function purgeStudentRecords(now = new Date()): Promise<number> {
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - STUDENT_RECORD_YEARS);
  const gone = await getDb()
    .delete(studentVerifications)
    .where(lt(studentVerifications.createdAt, cutoff))
    .returning({ id: studentVerifications.id });
  return gone.length;
}
