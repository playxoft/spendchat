import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { POST } from "@/app/api/auth/session/route";
import { GET as getMe } from "@/app/api/v1/me/route";
import { GET as listWorkspaces } from "@/app/api/v1/workspaces/route";
import { users } from "@/db/schema";
import { settleDeferred } from "@/lib/defer";
import { resetLastSeenThrottle } from "@/lib/last-seen";
import { REFRESH_COOKIE, SESSION_COOKIE, SESSION_HINT_COOKIE } from "@/lib/session-cookie";
import { signInAs } from "./helpers/session";
import { getTestDb } from "./helpers/test-db";
import { apiReq } from "./api/helpers";

// The real `resolveUser` / `syncUserProfile`, so the ban in `users.banned_at`
// is what refuses the session. The mocked token verifier (setup.ts) hands back
// `sub = <test user id>`, which the real lookup reads as the Firebase UID.
vi.unmock("@/lib/identity");

beforeEach(() => resetLastSeenThrottle());

/** A users row the real `resolveUser` finds by the test session's Firebase UID. */
async function seedAccount(alias: string, options: { banned?: boolean; firebaseUid?: string } = {}) {
  const session = signInAs(alias);
  await getTestDb()
    .insert(users)
    .values({
      firebaseUid: options.firebaseUid ?? session.id,
      email: session.email,
      name: session.name,
      bannedAt: options.banned ? new Date() : null,
      banReason: options.banned ? "the admin's private note" : null,
    });
  return session;
}

const lastSeenOf = async (firebaseUid: string) =>
  (
    await getTestDb()
      .select({ at: users.lastSeenAt })
      .from(users)
      .where(eq(users.firebaseUid, firebaseUid))
  )[0]?.at ?? null;

function sessionPost(body: Record<string, unknown> = {}): Promise<Response> {
  return POST(
    new Request("http://localhost/api/auth/session", {
      method: "POST",
      headers: { "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ idToken: "token", refreshToken: "refresh", ...body }),
    }) as NextRequest,
  );
}

function expectCookiesCleared(res: Response) {
  for (const name of [SESSION_COOKIE, REFRESH_COOKIE, SESSION_HINT_COOKIE]) {
    const line = res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
    expect(line, name).toMatch(new RegExp(`^${name}=;`));
    expect(line, name).toMatch(/Max-Age=0/i);
  }
}

describe("POST /api/auth/session — a suspended account", () => {
  it("is refused with 403 account_suspended and its cookies cleared", async () => {
    await seedAccount("ban", { banned: true });
    const res = await sessionPost();
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body).toMatchObject({ error: "account_suspended", code: "account_suspended" });
    expect(JSON.stringify(body)).not.toContain("private note");
    expectCookiesCleared(res);
  });

  it("is refused when reached by its verified email from a new sign-in method", async () => {
    await seedAccount("banlnk", { banned: true, firebaseUid: "fb-email-password" });
    const res = await sessionPost({ askTermsIfNew: true });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "account_suspended" });
    expectCookiesCleared(res);
  });

  it("gives a live account its session and notes it as seen after the response", async () => {
    const session = await seedAccount("live");
    const res = await sessionPost();
    expect(res.status).toBe(200);
    expect(await lastSeenOf(session.id)).toBeNull();
    await settleDeferred();
    expect(await lastSeenOf(session.id)).toBeInstanceOf(Date);
  });
});

describe("/api/v1 — a suspended account", () => {
  it("gets 403 account_suspended in the error envelope (workspace routes)", async () => {
    await seedAccount("banapi", { banned: true });
    const res = await getMe(apiReq("/api/v1/me"));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: { code: "account_suspended", message: "This account has been suspended." },
    });
  });

  it("gets it on the routes with no workspace too", async () => {
    await seedAccount("banws", { banned: true });
    const res = await listWorkspaces(apiReq("/api/v1/workspaces"));
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("account_suspended");
  });

  it("notes a live account as seen after the response", async () => {
    const session = await seedAccount("livapi");
    const res = await getMe(apiReq("/api/v1/me"));
    expect(res.status).toBe(200);
    await settleDeferred();
    expect(await lastSeenOf(session.id)).toBeInstanceOf(Date);
  });
});
