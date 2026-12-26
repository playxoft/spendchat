import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { users } from "@/db/schema";
import { settleDeferred } from "@/lib/defer";
import { getTestDb } from "./helpers/test-db";

/**
 * A password change (or reset) ends every session from before it. The real
 * identity, session and API code run here; only Google is faked: a token is
 * its claims as JSON, and `validSince` is what Firebase would answer.
 */
vi.unmock("@/lib/identity");
vi.mock("@/lib/firebase-verify", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/firebase-verify")>()),
  verifyFirebaseIdToken: async (token: string) => JSON.parse(token),
}));
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: (n: string) => (jar.has(n) ? { value: jar.get(n) } : undefined) }),
}));

const now = Math.floor(Date.now() / 1000);
const token = (authTime: number | undefined, sub = "uid-1") =>
  JSON.stringify({ sub, email: `${sub}@x.com`, email_verified: true, auth_time: authTime });

let google: () => Response;
const validSince = (s: number) => () => Response.json({ users: [{ validSince: String(s) }] });
let fetchSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_FIREBASE_CONFIG", JSON.stringify({ apiKey: "k", projectId: "p" }));
  fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    // An old session's refresh token: Firebase revokes it on a password change.
    if (String(url).includes("securetoken")) {
      return Response.json({ error: { message: "TOKEN_EXPIRED" } }, { status: 400 });
    }
    return google();
  });
});
afterEach(() => {
  fetchSpy.mockRestore();
  vi.unstubAllEnvs();
  jar.clear();
});

async function post(idToken: string) {
  const { POST } = await import("@/app/api/auth/session/route");
  return POST(
    new Request("http://localhost/api/auth/session", {
      method: "POST",
      headers: { "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ idToken, refreshToken: "r" }),
    }) as NextRequest,
  );
}
async function web(idToken: string) {
  const { getSessionState } = await import("@/lib/auth");
  jar.set("__session", idToken);
  jar.set("__refresh", "old");
  return (await getSessionState()).status;
}
async function api(idToken: string) {
  const { requireApiUser } = await import("@/lib/api-auth");
  return requireApiUser(new Request("http://localhost/api/v1/me", { headers: { authorization: `Bearer ${idToken}` } }));
}
const cutoff = async () =>
  (await getTestDb().select({ at: users.sessionsValidFrom }).from(users).where(eq(users.firebaseUid, "uid-1")))[0]?.at;

describe("a password change ends earlier sessions", () => {
  const other = token(now - 300);
  const changed = token(now - 5);

  it("refuses the other browser at once, on the web and the API, and keeps the one that changed it", async () => {
    google = validSince(now - 1000);
    expect((await post(other)).status).toBe(200);
    expect(await web(other)).toBe("active");

    google = validSince(now - 5);
    expect((await post(changed)).status).toBe(200);

    expect(await web(other)).toBe("none");
    await expect(api(other)).rejects.toMatchObject({ status: 401, code: "unauthorized" });
    const refused = await post(other);
    expect(refused.status).toBe(401);
    expect(refused.headers.getSetCookie()).toEqual([]);

    expect(await web(changed)).toBe("active");
    expect((await api(changed)).email).toBe("uid-1@x.com");
  });

  it("leaves other accounts alone", async () => {
    google = validSince(now - 1000);
    await post(token(now - 300, "uid-2"));
    google = validSince(now - 5);
    await post(changed);
    expect(await web(token(now - 300, "uid-2"))).toBe("active");
  });

  it("refuses a token with no sign-in time once there is a cutoff", async () => {
    google = validSince(now - 5);
    await post(changed);
    expect(await web(token(undefined))).toBe("none");
  });

  it("never moves the cutoff back", async () => {
    google = validSince(now - 5);
    await post(changed);
    google = validSince(now - 1000);
    await post(token(now - 1));
    expect(await cutoff()).toEqual(new Date((now - 5) * 1000));
  });

  it("learns it from the API's first call after a sign-in, asking once", async () => {
    google = validSince(now - 1000);
    await post(other);
    google = validSince(now - 7);
    fetchSpy.mockClear();
    await api(token(now - 7));
    await api(token(now - 7));
    await settleDeferred();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(await web(other)).toBe("none");
  });
});

describe("when an answer is late, missing or already too late", () => {
  const revoked = () => Response.json({ error: { message: "TOKEN_EXPIRED" } }, { status: 400 });

  it("asks again after the response when a web sign-in got no answer", async () => {
    google = validSince(now - 1000);
    await post(token(now - 300));
    let calls = 0;
    google = () => (calls++ ? validSince(now - 6)() : new Response("no", { status: 500 }));
    expect((await post(token(now - 6))).status).toBe(200);
    await settleDeferred();
    expect(await web(token(now - 300))).toBe("none");
  });

  it("asks again on the API's next call when the first got no answer", async () => {
    google = () => new Response("no", { status: 500 });
    await api(token(now - 8));
    await settleDeferred();
    expect(await cutoff()).toBeNull();
    google = validSince(now - 8);
    await api(token(now - 8));
    await settleDeferred();
    expect(await cutoff()).toEqual(new Date((now - 8) * 1000));
  });

  it("ends a revoked sign-in for good, on the API and the web", async () => {
    google = revoked;
    await api(token(now - 9)); // answered before Firebase was asked
    await settleDeferred();
    await expect(api(token(now - 9))).rejects.toMatchObject({ status: 401 });
    expect(await web(token(now - 9))).toBe("none");
  });

  it("gives no cookies to a sign-in that another tab's password change ended meanwhile", async () => {
    google = validSince(now - 1000);
    await post(token(now - 300));
    fetchSpy.mockImplementation(async () => {
      await getTestDb().update(users).set({ sessionsValidFrom: new Date((now - 2) * 1000) });
      return validSince(now - 1000)();
    });
    const res = await post(token(now - 10));
    expect(res.status).toBe(401);
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it("doesn't relink the account to an ended sign-in's Firebase login", async () => {
    google = validSince(now - 5);
    await post(token(now - 5));
    const stale = JSON.stringify({ sub: "uid-old", email: "uid-1@x.com", email_verified: true, auth_time: now - 300 });
    await expect(api(stale)).rejects.toMatchObject({ status: 401 });
    expect(await cutoff()).toBeTruthy(); // still found by uid-1
  });
});

describe("asking Firebase", () => {
  it("doesn't for an older sign-in (page loads, hourly refreshes)", async () => {
    expect((await post(token(now - 3600))).status).toBe(200);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refuses a token Firebase says is revoked", async () => {
    google = () => Response.json({ error: { message: "TOKEN_EXPIRED" } }, { status: 400 });
    const res = await post(token(now - 5));
    expect(res.status).toBe(401);
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it.each([
    ["is down", () => new Response("no", { status: 500 })],
    ["answers nonsense", () => Response.json({})],
    ["is unreachable", () => { throw new Error("network"); }],
  ])("still signs the person in when Google %s", async (_, answer) => {
    google = answer;
    expect((await post(token(now - 5))).status).toBe(200);
    expect(await cutoff()).toBeNull();
  });
});
