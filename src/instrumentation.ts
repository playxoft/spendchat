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
  // This catch-all fires outside the `handle()` / `runAction()` seams, so seed a
  // context from the request itself — at least requestId + platform are recorded
  // (an unhandled throw generally means auth never resolved a user/workspace).
  // The path without its query string: a query can carry what the logs must
  // never hold (an email typed into a search, a share token, an id list).
  const path = pathOnly(request.path);
  const fallbackPlatform = path.startsWith("/api/v1") ? "api" : "web";
  const get = (name: string) => request.headers[name.toLowerCase()] ?? null;
  runWithLogContext(seedFromHeaders(get, fallbackPlatform), () => {
    logger.error(
      `Unhandled error in ${request.method} ${path}: ${describeError(error)}`,
      {
        event: "request.error",
        // Stringify non-Error throws so raw objects never ship to the log vendor.
        error: error instanceof Error ? error : String(error),
        path,
        method: request.method,
        routeType: context.routeType,
        routePath: context.routePath,
        renderSource: context.renderSource,
      },
    );
  });
}

/** `request.path` up to its `?` or `#` — Next hands the hook the URL's path *and* query. */
function pathOnly(path: string): string {
  const cut = path.search(/[?#]/);
  return cut === -1 ? path : path.slice(0, cut);
}
