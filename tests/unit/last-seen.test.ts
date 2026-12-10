import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The in-isolate half of the "last seen" throttle (`noteLastSeen`): most
 * requests must schedule nothing, so the REST API's auth seam costs no query.
 * The UPDATE's own WHERE (the other half) is exercised against PGlite in
 * `tests/integration/last-seen.test.ts`.
 */

const h = vi.hoisted(() => ({
  afterResponse: vi.fn(),
  where: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("@/lib/defer", () => ({ afterResponse: h.afterResponse }));

vi.mock("@/db", () => ({
  getDb: () => ({
    update: () => ({ set: () => ({ where: h.where }) }),
  }),
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: h.warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() },
  describeError: (err: unknown) => (err instanceof Error ? err.message : String(err)),
}));

const { LAST_SEEN_EVERY_MS, noteLastSeen, resetLastSeenThrottle, stampLastSeen } = await import(
  "@/lib/last-seen"
);

const A = "00000000-0000-7000-8000-00000000000a";
const B = "00000000-0000-7000-8000-00000000000b";

beforeEach(() => {
  resetLastSeenThrottle();
  h.afterResponse.mockReset();
  h.where.mockReset().mockResolvedValue(undefined);
  h.warn.mockReset();
});

describe("noteLastSeen", () => {
  it("is ten minutes", () => {
    expect(LAST_SEEN_EVERY_MS).toBe(10 * 60 * 1000);
  });

  it("schedules one stamp per person per window, after the response", async () => {
    const t0 = 1_000_000;
    noteLastSeen(A, t0);
    noteLastSeen(A, t0 + 1_000);
    noteLastSeen(A, t0 + LAST_SEEN_EVERY_MS - 1);
    expect(h.afterResponse).toHaveBeenCalledTimes(1);
    expect(h.where).not.toHaveBeenCalled(); // nothing runs until the response is gone

    // The scheduled task is the stamp itself.
    const [, task] = h.afterResponse.mock.calls[0] as [string, () => Promise<void>];
    await task();
    expect(h.where).toHaveBeenCalledTimes(1);

    noteLastSeen(A, t0 + LAST_SEEN_EVERY_MS);
    expect(h.afterResponse).toHaveBeenCalledTimes(2);
  });

  it("throttles each person on their own", () => {
    noteLastSeen(A, 0);
    noteLastSeen(B, 0);
    noteLastSeen(A, 5);
    noteLastSeen(B, 5);
    expect(h.afterResponse).toHaveBeenCalledTimes(2);
  });
});

describe("stampLastSeen", () => {
  it("logs and swallows a failed write", async () => {
    h.where.mockRejectedValue(new Error("connection reset"));
    await expect(stampLastSeen(A)).resolves.toBeUndefined();
    expect(h.warn).toHaveBeenCalledWith(
      expect.stringContaining("connection reset"),
      expect.objectContaining({ event: "last_seen.failed" }),
    );
  });
});
