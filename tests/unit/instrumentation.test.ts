import { describe, expect, it, vi } from "vitest";

const error = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/logger")>();
  return { ...actual, logger: { ...actual.logger, error } };
});

import { onRequestError } from "@/instrumentation";
import { getLogContext } from "@/lib/log-context";

/** The catch-all error hook logs the path, never the query string after it. */

const context = { routerKind: "App Router", routePath: "/admin/users", routeType: "render" };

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
    await onRequestError(new Error("x"), { path: "/api/v1/transactions?cursor=abc", method: "POST", headers: {} }, context);
    expect(error.mock.calls[0]![0]).toBe("Unhandled error in POST /api/v1/transactions: x");
    expect(error.mock.calls[0]![1]).toMatchObject({ path: "/api/v1/transactions" });
    expect(platform).toBe("api");
  });
});
