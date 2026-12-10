import "server-only";
import { after } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { getLogContext, runWithLogContext } from "@/lib/log-context";
import { describeError, logger } from "@/lib/logger";
import { runWithRequestCache } from "@/lib/request-cache";

/**
 * Run follow-up work **after the response has gone** — side effects a write
 * triggers but must never wait for (today: the budget alert check).
 *
 * In a request this is Next's `after()`. On Cloudflare Workers, OpenNext hands
 * Next the request's `ctx.waitUntil` (`@next/request-context`), and Next binds
 * the callback to the async context `after()` was called in
 * (`AsyncLocalStorage.bind`). So the callback still sees the request's
 * Cloudflare context, and `getDb()` returns the same request's Hyperdrive pool;
 * I/O inside `waitUntil` belongs to the same request, which Workers allow.
 * It runs after the action or route handler has finished, so any database
 * transaction the write used has already committed.
 *
 * Three things are added around the task:
 *  - The log context is replayed, as `sendEmail` does, so the task's logs keep
 *    the request identity.
 *  - A **fresh** request-cache scope: reads memoized before the write (the
 *    plan, the accessible profiles) must not stand in for reads after it.
 *  - If the request had a Cloudflare context and the task doesn't, the task is
 *    skipped with a warning. Without one, `getDb()` would build a long-lived
 *    pool that the next request can't use ("Cannot perform I/O on behalf of a
 *    different request").
 *
 * Every error is caught and logged — the write it follows has already
 * succeeded and must stay that way.
 *
 * When `after()` isn't available — it throws outside Next's request scope,
 * and Next calls `onRequestError` (the catch-all that logs, and so alerts,
 * every unhandled route error) after that scope is gone — the task is never
 * dropped and never queued somewhere nobody drains:
 *  - on a Worker it's handed to the request's own `ctx.waitUntil`, so it
 *    belongs to the same request (and its Hyperdrive pool) and the runtime
 *    keeps it alive past the response;
 *  - anywhere else (a script, `next dev` outside a request) it's started at
 *    once and not awaited, the way `logger.ship()` sends a log line.
 * The one exception is the test runner (`VITEST`, and no Cloudflare context),
 * where it queues and runs when `settleDeferred()` is called; the integration
 * suite drains the queue after every test. None of this ever throws.
 */

const queue: (() => Promise<void>)[] = [];

function hasCloudflareContext(): boolean {
  try {
    getCloudflareContext();
    return true;
  } catch {
    return false;
  }
}

/** `name` labels the task in logs ("budget check"). */
export function afterResponse(name: string, task: () => Promise<void>): void {
  const logContext = getLogContext();
  const hadCloudflare = hasCloudflareContext();
  const run = async (): Promise<void> => {
    if (hadCloudflare && !hasCloudflareContext()) {
      logger.warn(`The ${name} was skipped because the request's Cloudflare context was gone after the response`, {
        event: "defer.context_lost",
        task: name,
      });
      return;
    }
    try {
      await runWithLogContext(logContext, () => runWithRequestCache(task));
    } catch (err) {
      logger.error(`The ${name} failed after the response: ${describeError(err)}`, {
        event: "defer.failed",
        task: name,
        error: err,
      });
    }
  };
  try {
    after(run);
    return;
  } catch {
    // Outside Next's request scope — handled below.
  }
  if (process.env.VITEST && !hadCloudflare) {
    queue.push(run);
    return;
  }
  if (hadCloudflare && waitUntil(run)) return;
  // `run` catches everything itself; this only keeps a rejection from going unhandled.
  void run().catch(() => {});
}

/**
 * Start `task` under the current Worker request's `ctx.waitUntil`. False when
 * there's no such context or it has no `waitUntil` — nothing was started then.
 */
function waitUntil(task: () => Promise<void>): boolean {
  let ctx: { waitUntil?: (promise: Promise<unknown>) => void } | undefined;
  try {
    ctx = getCloudflareContext().ctx as typeof ctx;
  } catch {
    return false;
  }
  if (typeof ctx?.waitUntil !== "function") return false;
  const started = task().catch(() => {});
  try {
    ctx.waitUntil(started);
  } catch {
    // A context whose request has fully ended refuses new work; the task is
    // already running, so it carries on unowned rather than starting twice.
  }
  return true;
}

/** Run every task queued outside a request, in order — the test runner only. */
export async function settleDeferred(): Promise<void> {
  while (queue.length > 0) {
    await queue.shift()!();
  }
}
