import { beforeEach, describe, expect, it, vi } from "vitest";
import { accountSuspended, unauthorized } from "@/lib/errors";
import { REFRESH_COOKIE, SESSION_COOKIE } from "@/lib/session-cookie";

/**
 * The web session's suspended path (`getSessionState` in `lib/auth.ts`): a
 * banned account is told apart from "signed out", is sent to `/suspended`
 * rather than sign-in, and never falls through to the refresh token — which
 * would only resolve the same banned account again.
 */

const h = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  verify: vi.fn(),
  refresh: vi.fn(),
  resolveUser: vi.fn(),
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (name: string) => (h.jar.has(name) ? { name, value: h.jar.get(name)! } : undefined),
  }),
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error(`NEXT_REDIRECT: ${url}`), { url });
  },
}));

vi.mock("@/lib/firebase-verify", () => ({
  verifyFirebaseIdToken: (token: string) => h.verify(token),
  refreshFirebaseIdToken: (token: string) => h.refresh(token),
  hasVerifiedEmail: () => true,
}));

vi.mock("@/lib/identity", () => ({
  resolveUser: (...args: unknown[]) => h.resolveUser(...args),
}));

vi.mock("@/db", () => ({
  getDb: () => {
    throw new Error("no database in unit tests");
  },
}));

const { getCurrentUser, getSessionState, requireUser } = await import("@/lib/auth");

const user = { id: "00000000-0000-7000-8000-000000000001", email: "a@example.com", name: "A" };

beforeEach(() => {
  h.jar.clear();
  h.verify.mockReset().mockResolvedValue({ sub: "fb-a", email: user.email, email_verified: true });
  h.refresh.mockReset().mockResolvedValue({ idToken: "fresh", refreshToken: "r2" });
  h.resolveUser.mockReset().mockResolvedValue(user);
});

describe("getSessionState — suspended accounts", () => {
  it("reports a banned account as suspended, without trying the refresh token", async () => {
    h.jar.set(SESSION_COOKIE, "id-token");
    h.jar.set(REFRESH_COOKIE, "refresh-token");
    h.resolveUser.mockRejectedValue(accountSuspended());

    expect(await getSessionState()).toEqual({ status: "suspended" });
    expect(h.refresh).not.toHaveBeenCalled();
    expect(await getCurrentUser()).toBeNull();
  });

  it("reports suspended when the account is found through the refresh token", async () => {
    h.jar.set(SESSION_COOKIE, "expired-token");
    h.jar.set(REFRESH_COOKIE, "refresh-token");
    h.verify.mockImplementation(async (token: string) => {
      if (token === "expired-token") throw unauthorized("Invalid or expired token: exp");
      return { sub: "fb-a", email: user.email, email_verified: true };
    });
    h.resolveUser.mockRejectedValue(accountSuspended());

    expect(await getSessionState()).toEqual({ status: "suspended" });
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });

  it("still falls through to the refresh token for an expired ID token", async () => {
    h.jar.set(SESSION_COOKIE, "expired-token");
    h.jar.set(REFRESH_COOKIE, "refresh-token");
    h.verify.mockImplementation(async (token: string) => {
      if (token === "expired-token") throw unauthorized("Invalid or expired token: exp");
      return { sub: "fb-a", email: user.email, email_verified: true };
    });

    expect(await getSessionState()).toEqual({ status: "active", user });
  });

  it("is none with no cookies", async () => {
    expect(await getSessionState()).toEqual({ status: "none" });
  });
});

describe("requireUser — where a refused session goes", () => {
  it("sends a suspended account to /suspended, not sign-in", async () => {
    h.jar.set(SESSION_COOKIE, "id-token");
    h.resolveUser.mockRejectedValue(accountSuspended());
    await expect(requireUser()).rejects.toMatchObject({ url: "/suspended" });
  });

  it("sends a signed-out browser to sign-in", async () => {
    await expect(requireUser()).rejects.toMatchObject({ url: "/sign-in" });
  });

  it("returns the user for a live session", async () => {
    h.jar.set(SESSION_COOKIE, "id-token");
    expect(await requireUser()).toEqual(user);
  });
});
