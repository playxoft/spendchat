import { CRON_TOKEN_HEADER, isValidCronToken } from "@/lib/cron-token";
import { describeError, logger } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import { purgeOldContactMessages } from "@/services/contact";
import { purgeOldFeedback } from "@/services/feedback";
import { purgeMcpRecords } from "@/services/mcp-runtime";
import { retryWaitingStudentCodes, sweepStudentApplications } from "@/services/student-applications";
import { purgeStudentRecords } from "@/services/students";

/**
 * POST /api/internal/cron/message-retention — the daily sweep that deletes
 * what people sent us once it's past its keeping time: contact messages after
 * `CONTACT_RETENTION_DAYS` (and their sender hash after `CONTACT_IP_HASH_DAYS`),
 * feedback and its screenshots after `FEEDBACK_RETENTION_DAYS` — and the MCP
 * records that only need keeping a while (`purgeMcpRecords`: activity after
 * `MCP_ACTIVITY_RETENTION_DAYS`, idle sessions, spent upload links, old daily
 * counters, connections revoked over a retention period ago), and student
 * discount applications (`sweepStudentApplications`: unclicked links, ID photos
 * nobody checked in time, applications that ended long ago) and records past
 * `STUDENT_RECORD_YEARS`. Reached only by
 * the Worker's own cron, in-process (`lib/cron-dispatch.ts`); like the trash
 * purge it answers **404 to everything** without the token of a cron run in
 * flight in this isolate. Each sweep runs even when another fails.
 */
export const dynamic = "force-dynamic";

function notFound(): Response {
  return new Response("Not Found", { status: 404 });
}

async function attempt<T>(what: string, run: () => Promise<T>): Promise<T | null> {
  try {
    return await run();
  } catch (err) {
    logger.error(`The ${what} retention sweep failed: ${describeError(err)}`, {
      event: "retention.sweep_failed",
      sweep: what,
      error: err,
    });
    return null;
  }
}

export async function POST(request: Request): Promise<Response> {
  if (!isValidCronToken(request.headers.get(CRON_TOKEN_HEADER))) return notFound();
  return withRequestContext("cron", async () => {
    const contact = await attempt("contact message", () => purgeOldContactMessages());
    const feedback = await attempt("feedback", () => purgeOldFeedback());
    const mcp = await attempt("MCP", () => purgeMcpRecords());
    // Student discount records past STUDENT_RECORD_YEARS (lib/students.ts).
    const students = await attempt("student", () => purgeStudentRecords());
    // Student applications: unconfirmed ones, unchecked photos (STUDENT_PHOTO_MAX_DAYS), old rows.
    const studentApplications = await attempt("student application", () => sweepStudentApplications());
    // Confirmed college emails whose code couldn't be made at the time: try again.
    const studentCodes = await attempt("student code retry", () => retryWaitingStudentCodes());
    const ok =
      contact !== null &&
      feedback !== null &&
      mcp !== null &&
      students !== null &&
      studentApplications !== null &&
      studentCodes !== null;
    return Response.json(
      { ok, contact, feedback, mcp, students, studentApplications, studentCodes },
      { status: ok ? 200 : 500 },
    );
  });
}

// Every other method looks exactly like a missing route.
export const GET = notFound;
export const HEAD = notFound;
export const PUT = notFound;
export const PATCH = notFound;
export const DELETE = notFound;
export const OPTIONS = notFound;
