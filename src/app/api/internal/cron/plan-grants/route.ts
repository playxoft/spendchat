import { CRON_TOKEN_HEADER, isValidCronToken } from "@/lib/cron-token";
import { describeError, logger } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import { settleEndedGrants } from "@/services/workspace-plan";

/**
 * POST /api/internal/cron/plan-grants — the daily sweep that puts a workspace
 * back on what it pays for once a plan it was given (an admin grant, a promo
 * code) has run out. Reached only by the Worker's own cron, in-process
 * (`lib/cron-dispatch.ts`); like the trash purge it answers **404 to
 * everything** without the token of a cron run in flight in this isolate.
 */
export const dynamic = "force-dynamic";

function notFound(): Response {
  return new Response("Not Found", { status: 404 });
}

export async function POST(request: Request): Promise<Response> {
  if (!isValidCronToken(request.headers.get(CRON_TOKEN_HEADER))) return notFound();
  return withRequestContext("cron", async () => {
    try {
      const report = await settleEndedGrants();
      return Response.json({ ok: true, ...report });
    } catch (err) {
      logger.error(`Plan grant sweep failed: ${describeError(err)}`, {
        event: "plan.grant_sweep_failed",
        error: err,
      });
      return Response.json({ ok: false }, { status: 500 });
    }
  });
}

// Every other method looks exactly like a missing route.
export const GET = notFound;
export const HEAD = notFound;
export const PUT = notFound;
export const PATCH = notFound;
export const DELETE = notFound;
export const OPTIONS = notFound;
