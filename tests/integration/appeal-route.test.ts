import { describe, expect, it } from "vitest";
import type { NextRequest } from "next/server";
import { POST } from "@/app/api/appeal/route";

/**
 * `/api/appeal` is public (a suspended person can't sign in), so the route
 * itself bounds what one connection can make it do: a hard cap on the bytes it
 * reads, whatever `Content-Length` says, and a per-address throttle before the
 * body is read at all. (What an appeal *is* — the signed link, the per-account
 * caps — is `account-notices.test.ts`.)
 */

const base = { "sec-fetch-site": "same-origin", "content-type": "application/json" };

function post(ip: string, body: BodyInit, extra: Record<string, string> = {}): Promise<Response> {
  return POST(
    new Request("http://localhost/api/appeal", {
      method: "POST",
      headers: { ...base, "x-forwarded-for": ip, ...extra },
      body,
      duplex: "half",
    } as RequestInit) as NextRequest,
  );
}

const notOurs = JSON.stringify({ token: "v1.not.ours", message: "Please look again — I didn't do this." });

describe("/api/appeal", () => {
  it("answers a link that isn't ours with 404, reading nothing else", async () => {
    const res = await post("198.51.100.60", notOurs);
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("throttles one address after ten posts, before reading the body; other addresses carry on", async () => {
    for (let i = 0; i < 10; i++) expect((await post("198.51.100.61", notOurs)).status).toBe(404);
    const refused = await post("198.51.100.61", notOurs);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ code: "rate_limited", error: expect.any(String) });
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    // An IPv6 sender is its /48: another /64 inside it is the same sender.
    for (let i = 0; i < 10; i++) await post(`2001:db8:61:${i}::1`, notOurs);
    expect((await post("2001:db8:61:ffff::1", notOurs)).status).toBe(429);
    expect((await post("198.51.100.62", notOurs)).status).toBe(404);
  });

  it("refuses a chunked body past the cap without reading it all, and a cross-site post outright", async () => {
    const chunk = new TextEncoder().encode("x".repeat(8 * 1024));
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled > 128) controller.close(); // a megabyte, if it read it all
        else controller.enqueue(chunk);
      },
    });
    const res = await post("198.51.100.63", stream);
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ code: "payload_too_large" });
    expect(pulled).toBeLessThan(10);

    expect((await post("198.51.100.63", "{not json")).status).toBe(400);
    expect((await post("198.51.100.63", notOurs, { "sec-fetch-site": "cross-site" })).status).toBe(403);
  });
});
