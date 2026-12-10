import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * `afterResponse`: Next's `after()` in a request; outside Next's scope (as in
 * `onRequestError`) the Worker request's `ctx.waitUntil`, else started at once;
 * a queue in the test runner — and never an error that reaches the write it
 * follows.
 */

const state = vi.hoisted(() => ({
  afterThrows: true,
  scheduled: [] as (() => Promise<void>)[],
  cloudflare: [] as boolean[],
  /** The `ctx` a present Cloudflare context hands out. */
  ctx: {} as { waitUntil?: (p: Promise<unknown>) => void },
}));

vi.mock("next/server", () => ({
  after: (fn: () => Promise<void>) => {
    if (state.afterThrows) throw new Error("`after` was called outside a request scope");
    state.scheduled.push(fn);
  },
}));

vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: () => {
    // Each call takes the next answer; an empty list means "no context".
    if (!state.cloudflare.shift()) throw new Error("no context");
    return { env: {}, ctx: state.ctx };
  },
}));

const logged = vi.hoisted(() => ({ warn: [] as { message: string; event: unknown }[] }));
vi.mock("@/lib/logger", () => ({
  describeError: (err: unknown) => (err instanceof Error ? err.message : String(err)),
  logger: {
    warn: (message: string, meta: { event?: unknown }) => logged.warn.push({ message, event: meta.event }),
    error: () => {},
    info: () => {},
    debug: () => {},
  },
}));

const { afterResponse, settleDeferred } = await import("@/lib/defer");

beforeEach(() => {
  logged.warn = [];
  vi.unstubAllEnvs();
  state.afterThrows = true;
  state.scheduled = [];
  state.cloudflare = [];
  state.ctx = {};
});

describe("afterResponse", () => {
  it("queues outside a request and runs the queue in order when settled", async () => {
    const ran: string[] = [];
    afterResponse("first", async () => void ran.push("first"));
    afterResponse("second", async () => void ran.push("second"));
    expect(ran).toEqual([]);
    await settleDeferred();
    expect(ran).toEqual(["first", "second"]);
    await settleDeferred(); // nothing twice
    expect(ran).toEqual(["first", "second"]);
  });

  it("hands the task to after() inside a request, without running it", async () => {
    state.afterThrows = false;
    const task = vi.fn(async () => {});
    afterResponse("check", task);
    expect(task).not.toHaveBeenCalled();
    expect(state.scheduled).toHaveLength(1);
    await state.scheduled[0]!();
    expect(task).toHaveBeenCalledOnce();
  });

  it("hands the task to the Worker request's waitUntil when after() is out of scope (onRequestError)", async () => {
    const owned: Promise<unknown>[] = [];
    state.ctx = { waitUntil: (p) => void owned.push(p) };
    // Present when scheduled, when handed over, and when the task runs.
    state.cloudflare = [true, true, true];
    const task = vi.fn(async () => {});
    afterResponse("ops issue alert", task);
    expect(owned).toHaveLength(1);
    await Promise.all(owned);
    expect(task).toHaveBeenCalledOnce();
    // Never queued as well: it ran exactly once.
    await settleDeferred();
    expect(task).toHaveBeenCalledOnce();
    expect(logged.warn).toEqual([]);
  });

  it("starts the task once even if waitUntil refuses it", async () => {
    state.ctx = {
      waitUntil: () => {
        throw new Error("request already ended");
      },
    };
    state.cloudflare = [true, true, true];
    const task = vi.fn(async () => {});
    afterResponse("ops issue alert", task);
    await vi.waitFor(() => expect(task).toHaveBeenCalledOnce());
    await settleDeferred();
    expect(task).toHaveBeenCalledOnce();
  });

  it("starts the task at once outside the test runner, unawaited — never dropped, never queued", async () => {
    vi.stubEnv("VITEST", "");
    const task = vi.fn(async () => {});
    expect(() => afterResponse("budget check", task)).not.toThrow();
    vi.unstubAllEnvs();
    await vi.waitFor(() => expect(task).toHaveBeenCalledOnce());
    await settleDeferred();
    expect(task).toHaveBeenCalledOnce();
    expect(logged.warn).toEqual([]);
  });

  it("swallows a failing task started outside any scope", async () => {
    vi.stubEnv("VITEST", "");
    const failing = vi.fn(async () => {
      throw new Error("db down");
    });
    expect(() => afterResponse("boom", failing)).not.toThrow();
    vi.unstubAllEnvs();
    await vi.waitFor(() => expect(failing).toHaveBeenCalledOnce());
  });

  it("swallows a failing task — the write it follows already succeeded", async () => {
    afterResponse("boom", async () => {
      throw new Error("db down");
    });
    await expect(settleDeferred()).resolves.toBeUndefined();
  });

  it("skips the task when the request's Cloudflare context is gone after the response", async () => {
    state.afterThrows = false;
    state.cloudflare = [true]; // present when scheduled, absent when run
    const task = vi.fn(async () => {});
    afterResponse("check", task);
    await state.scheduled[0]!();
    expect(task).not.toHaveBeenCalled();

    state.cloudflare = [true, true]; // present both times
    afterResponse("check", task);
    await state.scheduled[1]!();
    expect(task).toHaveBeenCalledOnce();
  });
});
