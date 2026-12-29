import type { NextRequest } from "next/server";
import { senderIp, senderKey } from "@/lib/contact-guard";
import { ApiError } from "@/lib/errors";
import { createIpThrottle } from "@/lib/ip-throttle";
import { describeError, logger } from "@/lib/logger";
import { readBodyCapped } from "@/lib/read-body";
import { withRequestContext } from "@/lib/request-context";
import { confirmStudentApplication, type StudentConfirmResult } from "@/services/student-applications";

export const dynamic = "force-dynamic";

/** A token in JSON is under 100 bytes; anything near this is not a confirmation. */
const MAX_BODY_BYTES = 2 * 1024;

/**
 * Tokens are 256-bit, so this only stops a script hammering the route — set
 * high, because a whole campus can share one address.
 */
const throttle = createIpThrottle({ limit: 120, windowMs: 10 * 60_000 });

const NO_STORE = { "Cache-Control": "no-store" } as const;

type Body = { result: StudentConfirmResult } | { error: string; code?: string };

function json(body: Body, status = 200, headers?: Record<string, string>): Response {
  return Response.json(body, { status, headers: { ...NO_STORE, ...headers } });
}

/** Only the confirm page itself posts here. */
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
 * POST /api/student/confirm — the "Confirm my email" button on
 * `/student/confirm/<token>`. Public: the link's secret is what says the
 * person reads that inbox, so no sign-in is needed (the email may be opened
 * on another device). A GET of the page never confirms; only this POST does,
 * so a mail scanner following the link can't. Body `{ token }`.
 *
 * 200 `{ result }` — approved (with the code), review, rejected (with why),
 * expired or invalid; 400 unreadable, 403 cross-site, 413 too large, 429 throttled.
 */
export async function POST(request: NextRequest): Promise<Response> {
  return withRequestContext("web", async () => {
    if (isCrossSite(request)) return json({ error: "Cross-site request rejected", code: "forbidden" }, 403);

    const wait = throttle.hit(senderKey(senderIp(request.headers)));
    if (wait !== null) {
      return json(
        { error: "Too many attempts from this connection. Please wait a few minutes and try again.", code: "rate_limited" },
        429,
        { "Retry-After": String(wait) },
      );
    }

    const body = await readBodyCapped(request, MAX_BODY_BYTES);
    if (!body.ok && body.reason === "too_large") {
      return json({ error: "That request is too large.", code: "payload_too_large" }, 413);
    }
    let token: unknown;
    try {
      if (!body.ok) throw new Error("unreadable");
      token = (JSON.parse(body.text) as { token?: unknown })?.token;
    } catch {
      return json({ error: "That request couldn't be read.", code: "bad_request" }, 400);
    }
    if (typeof token !== "string") return json({ error: "That request couldn't be read.", code: "bad_request" }, 400);

    try {
      return json({ result: await confirmStudentApplication(token) });
    } catch (err) {
      if (err instanceof ApiError) return json({ error: err.message, code: err.code }, err.status);
      logger.error(`Confirming a student's email failed: ${describeError(err)}`, {
        event: "student.confirm_failed",
        error: err instanceof Error ? err : String(err),
      });
      return json({ error: "Couldn't confirm right now. Please try again in a minute." }, 500);
    }
  });
}
