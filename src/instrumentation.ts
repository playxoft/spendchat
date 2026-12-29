/**
 * Next.js instrumentation.
 *
 * `onRequestError` is the framework's catch-all for server-side errors —
 * uncaught throws in Server Components, route handlers, and server actions all
 * funnel here. It's the safety net for anything the narrower wrappers
 * (`runAction` / `handleApiError`) didn't already catch, including module
 * evaluation errors during render. The logger is imported lazily so this hook
 * stays cheap when nothing throws.
 */
export async function onRequestError(
  error: unknown,
  request: { path: string; method: string; headers: Record<string, string> },
  context: {
    routerKind: string;
    routePath: string;
    routeType: string;
    renderSource?: string;
    revalidateReason?: string;
  },
): Promise<void> {
  const { logger, describeError } = await import("@/lib/logger");
  const { runWithLogContext, seedFromHeaders } = await import("@/lib/log-context");
  const { scrubTokens } = await import("@/lib/ops-alert-messages");
  // This catch-all fires outside the `handle()` / `runAction()` seams, so seed a
  // context from the request itself — at least requestId + platform are recorded
  // (an unhandled throw generally means auth never resolved a user/workspace).
  const path = pathOnly(request.path);
  const fallbackPlatform = path.startsWith("/api/v1") ? "api" : path.startsWith("/mcp") || path.startsWith("/api/mcp") ? "mcp" : "web";
  // What's logged is the route, never the real path: a path can carry a
  // credential (`/share/<token>`, `/invite/<token>`, `/appeal/v1.<payload>.<sig>`)
  // and the query after it anything at all. Next's route pattern
  // (`/share/[token]`) when it gives one, else the path without its query and
  // with token-like runs scrubbed.
  const route = routeOf(context.routePath) ?? scrubTokens(path);
  const get = (name: string) => request.headers[name.toLowerCase()] ?? null;
  runWithLogContext(seedFromHeaders(get, fallbackPlatform), () => {
    // The browser hung up mid-render (a refresh, a click away, a closed tab,
    // a dev reload). Nothing broke on our side, so it's an info line, not an
    // error that pages the owner on Telegram.
    if (isClientDisconnect(error)) {
      logger.info(`Browser left ${request.method} ${route} before the page finished`, {
        event: "request.aborted",
        path: route,
        method: request.method,
        routeType: context.routeType,
      });
      return;
    }
    logger.error(
      `Unhandled error in ${request.method} ${route}: ${describeError(error)}`,
      {
        event: "request.error",
        // Stringify non-Error throws so raw objects never ship to the log vendor.
        error: error instanceof Error ? error : String(error),
        path: route,
        method: request.method,
        routeType: context.routeType,
        routePath: context.routePath,
        renderSource: context.renderSource,
      },
    );
  });
}

/**
 * React's server renderer, when the response stream it's writing to errors
 * or closes before the page is done: that's the client going away, never a
 * fault in the page. The texts are React's own (`createCancelHandler`
 * in `react-server-dom-*`), matched exactly so a real error never hides here.
 */
const CLIENT_DISCONNECT_MESSAGES = new Set([
  "The destination stream errored while writing data.",
  "The destination stream closed early.",
]);

function isClientDisconnect(error: unknown): boolean {
  return error instanceof Error && CLIENT_DISCONNECT_MESSAGES.has(error.message);
}

/** `request.path` up to its `?` or `#` — Next hands the hook the URL's path *and* query. */
function pathOnly(path: string): string {
  const cut = path.search(/[?#]/);
  return cut === -1 ? path : path.slice(0, cut);
}

/**
 * Next's `routePath` as a URL pattern: the source page (`/(marketing)/share/[token]/page`,
 * `/api/v1/files/[id]/route`) without route groups, parallel-route slots and its
 * `page`/`route` file name. Null when Next didn't give one, or it isn't a path.
 */
function routeOf(routePath: string | undefined): string | null {
  if (!routePath || !routePath.startsWith("/")) return null;
  const segments = routePath
    .split("/")
    .filter((seg) => seg && !/^\(.*\)$/.test(seg) && !seg.startsWith("@"));
  if (segments.length > 0 && /^(?:page|route)$/.test(segments[segments.length - 1]!)) segments.pop();
  return `/${segments.join("/")}`;
}
