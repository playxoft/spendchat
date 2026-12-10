import { describe, expect, it, vi } from "vitest";

const error = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/logger")>();
  return { ...actual, logger: { ...actual.logger, error } };
});

import { onRequestError } from "@/instrumentation";
import { getLogContext } from "@/lib/log-context";

/**
 * The catch-all error hook logs the route — Next's pattern, or the path with
 * its query cut and token-like runs scrubbed — never a credential in the URL.
 */

const context = { routerKind: "App Router", routePath: "/admin/users/page", routeType: "render" };

describe("onRequestError", () => {
  it("drops the query string (and fragment) from the logged path", async () => {
    await onRequestError(
      new Error("boom"),
      { path: "/admin/users?q=someone%40example.com&page=2#top", method: "GET", headers: {} },
      context,
    );
    expect(error).toHaveBeenCalledTimes(1);
    const [message, meta] = error.mock.calls[0]!;
    expect(message).toBe("Unhandled error in GET /admin/users: boom");
    expect(meta).toMatchObject({ event: "request.error", path: "/admin/users", method: "GET" });
    expect(JSON.stringify(error.mock.calls)).not.toContain("example.com");
  });

  it("still tells the API from the web by the path", async () => {
    error.mockClear();
    let platform: string | null = null;
    error.mockImplementationOnce(() => {
      platform = getLogContext().platform;
    });
    await onRequestError(
      new Error("x"),
      { path: "/api/v1/transactions?cursor=abc", method: "POST", headers: {} },
      { routerKind: "App Router", routePath: "/api/v1/transactions/route", routeType: "route" },
    );
    expect(error.mock.calls[0]![0]).toBe("Unhandled error in POST /api/v1/transactions: x");
    expect(error.mock.calls[0]![1]).toMatchObject({ path: "/api/v1/transactions" });
    expect(platform).toBe("api");
  });

  it("logs the route pattern, not a path that carries a token", async () => {
    error.mockClear();
    const appeal = "v1.eyJ1IjoiMDE5NWYzYTItMjIyMi03MDAwIn0.q3Zx9_LkP0vT7mWb2NcY8rJdH4sFa6Ge1UoIiKl5Q-E";
    const share = "Zk3x9PqL0vT7mWb2NcY8rJdH4sFa6Ge1UoIiKl5QwE";
    await onRequestError(
      new Error("boom"),
      { path: `/appeal/${appeal}`, method: "GET", headers: {} },
      { routerKind: "App Router", routePath: "/(marketing)/appeal/[token]/page", routeType: "render" },
    );
    await onRequestError(
      new Error("boom"),
      { path: `/share/${share}?download=1`, method: "GET", headers: {} },
      { routerKind: "App Router", routePath: "/share/[token]/page", routeType: "render" },
    );
    expect(error.mock.calls[0]![0]).toBe("Unhandled error in GET /appeal/[token]: boom");
    expect(error.mock.calls[0]![1]).toMatchObject({ path: "/appeal/[token]" });
    expect(error.mock.calls[1]![1]).toMatchObject({ path: "/share/[token]" });
    const logged = JSON.stringify(error.mock.calls);
    expect(logged).not.toContain(share);
    expect(logged).not.toContain("q3Zx9_LkP0vT7mWb2NcY8rJdH4sFa6Ge1UoIiKl5Q-E");
  });

  it("scrubs tokens from the path when Next gives no route pattern", async () => {
    error.mockClear();
    const token = "Zk3x9PqL0vT7mWb2NcY8rJdH4sFa6Ge1UoIiKl5QwE";
    await onRequestError(
      new Error("boom"),
      { path: `/invite/${token}?from=mail`, method: "GET", headers: {} },
      { routerKind: "App Router", routePath: "", routeType: "render" },
    );
    expect(error.mock.calls[0]![0]).toBe("Unhandled error in GET /invite/<token>: boom");
    expect(JSON.stringify(error.mock.calls)).not.toContain(token);
  });
});
