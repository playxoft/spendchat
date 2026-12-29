import type { NextRequest } from "next/server";
import { getSessionState } from "@/lib/auth";
import { getBestPlanForUser } from "@/lib/entitlements";
import { ApiError, accountSuspended } from "@/lib/errors";
import { sniffImageType } from "@/lib/image-sniff";
import { setLogContext } from "@/lib/log-context";
import { describeError, logger } from "@/lib/logger";
import { rateLimitedResponse } from "@/lib/rate-limit";
import { readBytesCapped } from "@/lib/read-body";
import { withRequestContext } from "@/lib/request-context";
import { STUDENT_PHOTO_MAX_BYTES } from "@/lib/students";
import {
  STUDENT_PHOTO_TYPES,
  submitStudentApplication,
  type StudentPhoto,
  type StudentStatus,
} from "@/services/student-applications";

export const dynamic = "force-dynamic";

/** Room for the text fields and multipart framing beside a full-size photo. */
const FIELDS_SLACK_BYTES = 64 * 1024;

/** Same CSRF guard as the other cookie-session upload routes (feedback, avatar, vault). */
function isCrossSite(request: NextRequest): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site) return site !== "same-origin" && site !== "none";
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host !== request.headers.get("host");
  } catch {
    return true;
  }
}

function json(body: { error: string; code?: string } | { status: StudentStatus }, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function fail(err: unknown): Response {
  if (err instanceof ApiError) {
    return json({ error: err.message, code: err.code }, err.status === 422 ? 400 : err.status);
  }
  logger.error(`A student discount application failed: ${describeError(err)}`, {
    event: "student.apply_failed",
    error: err instanceof Error ? err : String(err),
  });
  return json({ error: "Couldn't send your application. Please try again." }, 500);
}

function field(form: FormData, name: string): string | undefined {
  const v = form.get(name);
  return typeof v === "string" ? v : undefined;
}

/**
 * The student discount form on `/app/student`. Not part of the versioned
 * mobile API (`/api/v1`), so it carries no OpenAPI contract.
 *
 * POST — multipart: `email`, `name` (as on the student ID), `institution`,
 * `period` (monthly | quarterly | yearly), `adult` ("true"), and `photo` — a
 * JPEG, PNG or WebP of a current student ID, ≤ 5 MB, required only when the
 * email isn't a recognised college one (the type is read from the bytes).
 * The body is read with a hard ceiling before it's parsed.
 *
 * 200 `{ status }` (what the page shows next); otherwise `{ error, code? }` —
 * 400 a bad field or `student_photo_required`, 401 signed out, 403 cross-site,
 * suspended or `student_age_restricted`, 409 `student_already_verified` /
 * `student_application_open`, 413 too large, 415 not an image we take, 429
 * over a cap, 503 `student_uploads_unavailable`.
 */
export async function POST(request: NextRequest) {
  return withRequestContext("web", async () => {
    if (isCrossSite(request)) return json({ error: "Cross-site request rejected" }, 403);

    const session = await getSessionState();
    if (session.status === "suspended") return fail(accountSuspended());
    if (session.status !== "active") return json({ error: "Authentication required", code: "unauthorized" }, 401);
    setLogContext({ userId: session.user.id });
    const userId = session.user.id;

    const limited = await rateLimitedResponse(userId, "create", () => getBestPlanForUser(userId));
    if (limited) return limited;

    const contentType = request.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
      return json({ error: "That request couldn't be read.", code: "bad_request" }, 400);
    }
    const body = await readBytesCapped(request, STUDENT_PHOTO_MAX_BYTES + FIELDS_SLACK_BYTES);
    if (!body.ok) {
      return body.reason === "too_large"
        ? json({ error: "Your ID photo must be 5 MB or smaller.", code: "payload_too_large" }, 413)
        : json({ error: "That request couldn't be read.", code: "bad_request" }, 400);
    }
    let form: FormData;
    try {
      form = await new Response(body.bytes, { headers: { "content-type": contentType } }).formData();
    } catch {
      return json({ error: "That request couldn't be read.", code: "bad_request" }, 400);
    }

    let photo: StudentPhoto | null = null;
    const file = form.get("photo");
    if (file instanceof File && file.size > 0) {
      if (file.size > STUDENT_PHOTO_MAX_BYTES) {
        return json({ error: "Your ID photo must be 5 MB or smaller.", code: "payload_too_large" }, 413);
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const type = sniffImageType(bytes);
      const allowed = STUDENT_PHOTO_TYPES.find((t) => t === type);
      if (!allowed) {
        return json({ error: "Your ID photo can be a JPEG, PNG or WebP image.", code: "unsupported_media_type" }, 415);
      }
      photo = { bytes, contentType: allowed };
    }

    try {
      const status = await submitStudentApplication(
        userId,
        {
          email: field(form, "email") ?? "",
          name: field(form, "name") ?? "",
          institution: field(form, "institution") ?? "",
          period: field(form, "period") ?? "",
          adult: field(form, "adult") === "true",
        },
        photo,
      );
      return json({ status });
    } catch (err) {
      return fail(err);
    }
  });
}
