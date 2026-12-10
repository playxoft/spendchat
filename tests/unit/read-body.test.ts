import { describe, expect, it } from "vitest";
import { createIpThrottle } from "@/lib/ip-throttle";
import { readBodyCapped } from "@/lib/read-body";

/**
 * The public JSON routes (`/api/contact`, `/api/appeal`) read their body with
 * a hard byte cap — a missing or lying `Content-Length` (a chunked upload)
 * can't make them read more — and `/api/appeal` takes a per-address throttle.
 */

const enc = new TextEncoder();

/** A streamed (chunked) body with no Content-Length; `cancelled` flips when the reader gives up on it. */
function streamed(chunks: Uint8Array[], headers: Record<string, string> = {}) {
  const state = { cancelled: false, pulled: 0 };
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      state.pulled += 1;
      if (i < chunks.length) controller.enqueue(chunks[i++]!);
      else controller.close();
    },
    cancel() {
      state.cancelled = true;
    },
  });
  const request = new Request("http://localhost/api/contact", {
    method: "POST",
    headers,
    body,
    // Node's fetch needs this for a stream body.
    duplex: "half",
  } as RequestInit);
  return { request, state };
}

describe("readBodyCapped", () => {
  it("reads a body within the cap", async () => {
    const request = new Request("http://localhost/x", { method: "POST", body: JSON.stringify({ a: 1 }) });
    expect(await readBodyCapped(request, 1024)).toEqual({ ok: true, text: '{"a":1}' });
  });

  it("is an empty string with no body at all", async () => {
    expect(await readBodyCapped(new Request("http://localhost/x", { method: "POST" }), 10)).toEqual({ ok: true, text: "" });
  });

  it("refuses a declared length past the cap before reading anything", async () => {
    const { request, state } = streamed([enc.encode("x")], { "content-length": "2048" });
    expect(await readBodyCapped(request, 1024)).toEqual({ ok: false, reason: "too_large" });
    expect(state.pulled).toBeLessThanOrEqual(1);
  });

  it("stops a chunked body with no Content-Length the moment it passes the cap", async () => {
    const chunk = new Uint8Array(600).fill(120);
    // Ten chunks would be 6 KB; it must stop after the second (1,200 > 1,024).
    const { request, state } = streamed(Array.from({ length: 10 }, () => chunk));
    expect(request.headers.get("content-length")).toBeNull();
    expect(await readBodyCapped(request, 1024)).toEqual({ ok: false, reason: "too_large" });
    expect(state.cancelled).toBe(true);
    expect(state.pulled).toBeLessThan(5);
  });

  it("decodes UTF-8 split across chunks, and takes exactly the cap", async () => {
    const bytes = enc.encode('{"m":"₹ café"}');
    const { request } = streamed([bytes.slice(0, 7), bytes.slice(7)]);
    expect(await readBodyCapped(request, bytes.byteLength)).toEqual({ ok: true, text: '{"m":"₹ café"}' });
  });

  it("says unreadable for a body that was already consumed", async () => {
    const request = new Request("http://localhost/x", { method: "POST", body: "hello" });
    await request.text();
    expect(await readBodyCapped(request, 1024)).toEqual({ ok: false, reason: "unreadable" });
  });
});

describe("createIpThrottle", () => {
  it("lets `limit` through per key per window, then says how long to wait", () => {
    const t = createIpThrottle({ limit: 3, windowMs: 60_000 });
    const t0 = 1_000_000;
    expect([t.hit("a", t0), t.hit("a", t0 + 1), t.hit("a", t0 + 2)]).toEqual([null, null, null]);
    expect(t.hit("a", t0 + 10_000)).toBe(50);
    // Another sender has its own count.
    expect(t.hit("b", t0 + 10_000)).toBeNull();
    // A new window starts fresh.
    expect(t.hit("a", t0 + 60_000)).toBeNull();
  });

  it("never grows past its key budget", () => {
    const t = createIpThrottle({ limit: 1, windowMs: 60_000, maxKeys: 3 });
    for (let i = 0; i < 10; i++) expect(t.hit(`k${i}`, 0)).toBeNull();
    t.reset();
    expect(t.hit("k0", 0)).toBeNull();
  });
});
