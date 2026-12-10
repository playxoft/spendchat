import type { NextRequest } from "next/server";
import { getCurrentWorkspace, getSessionState } from "@/lib/auth";
import { getBestPlanForUser } from "@/lib/entitlements";
import { ApiError, accountSuspended } from "@/lib/errors";
import { sniffImageType } from "@/lib/image-sniff";
import { setLogContext } from "@/lib/log-context";
import { describeError, logger } from "@/lib/logger";
import { rateLimitedResponse } from "@/lib/rate-limit";
import { withRequestContext } from "@/lib/request-context";
import { assertUploadBodySize } from "@/lib/upload-form";
import {
  FEEDBACK_SCREENSHOT_MAX_BYTES,
  FEEDBACK_SCREENSHOT_TYPES,
  submitFeedback,
  type FeedbackScreenshot,
} from "@/services/feedback";

export const dynamic = "force-dynamic";

/** Room for the text fields and multipart framing beside a full-size screenshot. */
const FIELDS_SLACK_BYTES = 64 * 1024;

/**
 * CSRF guard, identical to the avatar / attachments / vault upload routes: a
 * mutation authenticated by the ambient session cookie must reject cross-site
 * callers (server actions get this for free; route handlers don't).
 */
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

function json(body: { error: string; code?: string } | { id: string }, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function fail(err: unknown): Response {
  if (err instanceof ApiError) {
    // Validation is a 400 on this route (the service's 422 `validation_error`).
    return json({ error: err.message, code: err.code }, err.status === 422 ? 400 : err.status);
  }
  logger.error(`Saving feedback failed: ${describeError(err)}`, {
    event: "feedback.submit_failed",
    error: err instanceof Error ? err : String(err),
  });
  return json({ error: "Couldn't send your feedback. Please try again." }, 500);
}

function field(form: FormData, name: string): string | undefined {
  const v = form.get(name);
  return typeof v === "string" ? v : undefined;
}

/**
 * "Send feedback" from the account menu. Not part of the versioned mobile API
 * (`/api/v1`), so it carries no OpenAPI/changelog contract.
 *
 * POST — multipart: `kind` (bug | idea | other), `message` (1–2000 chars),
 * `pagePath` (`location.pathname`; anything after `?`/`#` is dropped),
 * `client` (a coarse "Chrome 131 · macOS · 1440×900"), and an optional
 * `screenshot` (PNG / JPEG / WebP, ≤ 3 MB — the type is read from the bytes,
 * not the part's header). At most `FEEDBACK_PER_DAY` per person per UTC day.
 *
 * 200 `{ id }`; otherwise `{ error, code? }` — 400 a bad field, 401 signed out,
 * 403 cross-site or a suspended account, 413 too large, 415 not an image we
 * take, 429 over the daily cap or the per-person rate limit.
 */
export async function POST(request: NextRequest) {
  return withRequestContext("web", async () => {
    if (isCrossSite(request)) return json({ error: "Cross-site request rejected" }, 403);

    // A suspended account (`users.banned_at`) is a 403 `account_suspended`, not
    // a 401: it's signed in, just not let in — the same answer the API gives.
    const session = await getSessionState();
    if (session.status === "suspended") return fail(accountSuspended());
    if (session.status !== "active") return json({ error: "Authentication required", code: "unauthorized" }, 401);
    setLogContext({ userId: session.user.id });
    const userId = session.user.id;

    // Per-person rate limit (C8), before the body is read. Feedback belongs to the account.
    const limited = await rateLimitedResponse(userId, "create", () => getBestPlanForUser(userId));
    if (limited) return limited;

    try {
      assertUploadBodySize(request, { maxFiles: 1, maxBytes: FEEDBACK_SCREENSHOT_MAX_BYTES + FIELDS_SLACK_BYTES });
    } catch (err) {
      return fail(err);
    }

    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return json({ error: "That request couldn't be read.", code: "bad_request" }, 400);
    }

    let screenshot: FeedbackScreenshot | null = null;
    const file = form.get("screenshot");
    if (file instanceof File && file.size > 0) {
      if (file.size > FEEDBACK_SCREENSHOT_MAX_BYTES) {
        return json({ error: "The screenshot must be 3 MB or smaller.", code: "payload_too_large" }, 413);
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const type = sniffImageType(bytes);
      const allowed = FEEDBACK_SCREENSHOT_TYPES.find((t) => t === type);
      if (!allowed) {
        return json(
          { error: "The screenshot must be a PNG, JPEG or WebP image.", code: "unsupported_media_type" },
          415,
        );
      }
      screenshot = { bytes, contentType: allowed };
    }

    // The workspace they were in, for context only; none is fine.
    let workspaceId: string | null = null;
    try {
      workspaceId = (await getCurrentWorkspace(userId))?.id ?? null;
    } catch (err) {
      logger.warn(`Couldn't read the current workspace for feedback: ${describeError(err)}`, {
        event: "feedback.workspace_lookup_failed",
        error: err,
      });
    }
    if (workspaceId) setLogContext({ workspaceId });

    try {
      const { id } = await submitFeedback(
        userId,
        workspaceId,
        {
          kind: field(form, "kind") || undefined,
          message: field(form, "message"),
          pagePath: field(form, "pagePath") ?? null,
          client: field(form, "client") ?? null,
        },
        screenshot,
      );
      return json({ id });
    } catch (err) {
      return fail(err);
    }
  });
}
