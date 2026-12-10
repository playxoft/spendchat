import type { NextRequest } from "next/server";
import { ApiError } from "@/lib/errors";
import { describeError, logger } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import { submitAppeal } from "@/services/appeals";

export const dynamic = "force-dynamic";

/** Far above a full appeal (5,000 characters plus the token) in JSON. */
const MAX_BODY_BYTES = 32 * 1024;

const NO_STORE = { "Cache-Control": "no-store" } as const;

type Body = { ok: true } | { error: string; code?: string };

function json(body: Body, status = 200): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

/** Same CSRF guard as the contact route: only the appeal page itself posts here. */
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
 * An appeal against a suspension, from `/appeal/<token>`. No session: the
 * person can't sign in, so the signed token in the body is what names the
 * account (`services/appeals.ts`), and what caps it — one open appeal, three a
 * day. Not part of the versioned mobile API (`/api/v1`).
 *
 * POST — JSON `{ token, message }`. 200 `{ ok: true }`; otherwise
 * `{ error, code }` with a sentence the page shows as it is: 400 a message out
 * of bounds (`validation_error`) or an unreadable body, 403 cross-site, 404 a
 * link that isn't ours (`appeal_link_invalid`), 409 nothing to appeal or an
 * appeal already waiting/answered, 410 an expired link, 413 too large, 429
 * past the daily cap (`rate_limited`).
 */
export async function POST(request: NextRequest): Promise<Response> {
  return withRequestContext("web", async () => {
    if (isCrossSite(request)) return json({ error: "Cross-site request rejected", code: "forbidden" }, 403);

    const declared = Number(request.headers.get("content-length") ?? "0");
    if (declared > MAX_BODY_BYTES) return tooLarge();
    let input: unknown;
    try {
      const text = await request.text();
      if (text.length > MAX_BODY_BYTES) return tooLarge();
      input = JSON.parse(text);
    } catch {
      return json({ error: "That request couldn't be read.", code: "bad_request" }, 400);
    }

    try {
      await submitAppeal(input);
      return json({ ok: true });
    } catch (err) {
      return fail(err);
    }
  });
}

function tooLarge(): Response {
  return json({ error: "That appeal is too long to send.", code: "payload_too_large" }, 413);
}

function fail(err: unknown): Response {
  if (err instanceof ApiError) {
    if (err.code === "validation_error") return json({ error: err.message, code: err.code }, 400);
    return json({ error: err.message, code: err.code }, err.status);
  }
  logger.error(`Saving an appeal failed: ${describeError(err)}`, {
    event: "appeal.submit_failed",
    error: err instanceof Error ? err : String(err),
  });
  return json({ error: "We couldn't send your appeal just now. Please try again in a moment." }, 500);
}

// Everything else is a 405 (Next's default for an unexported method).
