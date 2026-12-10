import { AsyncLocalStorage } from "node:async_hooks";
import { describe, expect, it, vi } from "vitest";

const error = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/logger")>();
  return { ...actual, logger: { ...actual.logger, error } };
});

// Next's server bootstrap provides this global, and its work store is built on
// it when the module loads — so it's set first, and Next imported after.
(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= AsyncLocalStorage;
const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external");
const { handleApiError } = await import("@/lib/api-response");

/**
 * Every API 500 is one `api.error` log — and one ops alert per key. With no
 * route on it, the first failing route hid every other for the window, and the
 * alert said "Where: —". It carries Next's route *pattern*: where, without an
 * id or a token.
 */

describe("handleApiError", () => {
  it("names the route pattern Next is serving in the api.error log", async () => {
    error.mockClear();
    const store = { route: "/api/v1/split/groups/[id]/expenses" } as unknown as Parameters<typeof workAsyncStorage.run>[0];
    const res = workAsyncStorage.run(store, () => handleApiError(new Error("connection reset")));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: { code: "internal_error", message: "Something went wrong" } });
    const [message, meta] = error.mock.calls[0]!;
    expect(message).toBe("API request failed in /api/v1/split/groups/[id]/expenses: connection reset");
    expect(meta).toMatchObject({ event: "api.error", status: 500, path: "/api/v1/split/groups/[id]/expenses" });
  });

  it("still logs, without a route, outside one", () => {
    error.mockClear();
    handleApiError("boom");
    const [message, meta] = error.mock.calls[0]!;
    expect(message).toBe("API request failed: boom");
    expect(meta).toMatchObject({ event: "api.error", path: null });
  });
});
