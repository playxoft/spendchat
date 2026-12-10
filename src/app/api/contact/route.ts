import type { NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { senderIp } from "@/lib/contact-guard";
import { getBestPlanForUser } from "@/lib/entitlements";
import { ApiError } from "@/lib/errors";
import { setLogContext } from "@/lib/log-context";
import { describeError, logger } from "@/lib/logger";
import { rateLimitedResponse } from "@/lib/rate-limit";
import { readBodyCapped } from "@/lib/read-body";
import { withRequestContext } from "@/lib/request-context";
import { issueContactFormToken, submitContactMessage } from "@/services/contact";

export const dynamic = "force-dynamic";

/** Far above a full form (5,000-character message, every field at its cap) in JSON. */
const MAX_BODY_BYTES = 64 * 1024;

const NO_STORE = { "Cache-Control": "no-store" } as const;

type Body = { ok: true } | { token: string } | { error: string; code?: string; fields?: unknown };

function json(body: Body, status = 200, headers?: Record<string, string>): Response {
  return Response.json(body, { status, headers: { ...NO_STORE, ...headers } });
}

/**
 * CSRF guard, the same as the avatar / feedback routes: a browser always sends
 * `Sec-Fetch-Site` (or at least `Origin`) on a POST, so a cross-site form can't
 * post here on a signed-in visitor's cookie — which would attach their account
 * to a message they never wrote.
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

/**
 * The contact form (`/contact`). Public: no account needed. Not part of the
 * versioned mobile API (`/api/v1`), so it carries no OpenAPI/changelog contract.
 *
 * GET — `{ token }`: a signed form token for the page to send back. The page
 * is static, so it fetches one when the form mounts.
 *
 * POST — JSON `{ name, email, company?, reason, subject, message, <honeypot>,
 * formToken }` (the honeypot is `CONTACT_HONEYPOT_FIELD` and must be empty).
 * 200 `{ ok: true }` — also for a message the spam guards dropped or filed as
 * spam, so a bot can't tell; otherwise `{ error, code?, fields? }`: 400 a bad
 * field (`validation_error`, with `fields`) or a missing, forged, expired or
 * already-used token (`form_expired` — fetch a new one; a token is good for
 * one message), 403 cross-site, 413 too large (the body is read with a hard
 * cap, whatever `Content-Length` says), 429 over a cap (`rate_limited`).
 */
export async function GET(): Promise<Response> {
  return json({ token: await issueContactFormToken() });
}

export async function POST(request: NextRequest): Promise<Response> {
  return withRequestContext("web", async () => {
    if (isCrossSite(request)) return json({ error: "Cross-site request rejected", code: "forbidden" }, 403);

    // A hard cap on the bytes read, whatever `Content-Length` says (or doesn't).
    const body = await readBodyCapped(request, MAX_BODY_BYTES);
    if (!body.ok && body.reason === "too_large") return tooLarge();
    let input: unknown;
    try {
      if (!body.ok) throw new Error("unreadable");
      input = JSON.parse(body.text);
    } catch {
      return json({ error: "That request couldn't be read.", code: "bad_request" }, 400);
    }

    // Signed in is never required; it only links the message to the account.
    let userId: string | null = null;
    try {
      userId = (await getCurrentUser())?.id ?? null;
    } catch (err) {
      logger.warn(`Couldn't read the session for a contact message, sending it as signed out: ${describeError(err)}`, {
        event: "contact.session_failed",
        error: err,
      });
    }
    if (userId) {
      setLogContext({ userId });
      const id = userId;
      // Per-person rate limit (C8) for a signed-in sender, on top of the form's own caps.
      const limited = await rateLimitedResponse(id, "create", () => getBestPlanForUser(id));
      if (limited) return limited;
    }

    try {
      await submitContactMessage(input, { ip: senderIp(request.headers), userId });
      return json({ ok: true });
    } catch (err) {
      return fail(err);
    }
  });
}

function tooLarge(): Response {
  return json({ error: "That message is too long to send.", code: "payload_too_large" }, 413);
}

function fail(err: unknown): Response {
  if (err instanceof ApiError) {
    // Validation is a 400 on this route (the service's 422 `validation_error`).
    if (err.code === "validation_error") {
      return json({ error: err.message, code: err.code, fields: err.details }, 400);
    }
    return json({ error: err.message, code: err.code }, err.status);
  }
  logger.error(`Saving a contact message failed: ${describeError(err)}`, {
    event: "contact.submit_failed",
    error: err instanceof Error ? err : String(err),
  });
  return json({ error: "We couldn't send your message just now. Please try again in a moment." }, 500);
}

// Everything else is a 405 (Next's default for an unexported method).
