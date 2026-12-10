import { beforeEach, describe, expect, it, vi } from "vitest";
import { FIREBASE_USER_DISABLED_CODE } from "@/lib/auth-errors";
import { ApiError, accountSuspended, unauthorized } from "@/lib/errors";
import { REFRESH_COOKIE, SESSION_COOKIE } from "@/lib/session-cookie";

/**
 * The web session's suspended path (`getSessionState` in `lib/auth.ts`): a
 * banned account is told apart from "signed out", is sent to `/suspended`
 * rather than sign-in, and never falls through to the refresh token — which
 * would only resolve the same banned account again. A refresh Firebase refuses
 * because the ban disabled the login is suspended too, not signed out. The
 * suspended state carries whose session it was, for `/suspended`.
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
  verifyFirebaseIdToken: (token: string, options?: unknown) => h.verify(token, options),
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
const account = { firebaseUid: "fb-a", email: "a@example.com" };
const disabled = () => new ApiError(401, FIREBASE_USER_DISABLED_CODE, "The Firebase account is disabled");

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

    expect(await getSessionState()).toEqual({ status: "suspended", account });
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

    expect(await getSessionState()).toEqual({ status: "suspended", account });
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });

  it("reports suspended when the refresh is refused because the ban disabled the Firebase login", async () => {
    h.jar.set(SESSION_COOKIE, "expired-token");
    h.jar.set(REFRESH_COOKIE, "refresh-token");
    h.verify.mockImplementation(async (token: string, options?: { expiredGraceSeconds?: number }) => {
      // The expired token is read only with the grace — to tell whose it was, never to let anyone in.
      if (token === "expired-token" && !options?.expiredGraceSeconds) throw unauthorized("Invalid or expired token: exp");
      return { sub: "fb-a", email: user.email, email_verified: true };
    });
    h.refresh.mockRejectedValue(disabled());

    expect(await getSessionState()).toEqual({ status: "suspended", account });
    expect(h.resolveUser).not.toHaveBeenCalled();
    expect(await getCurrentUser()).toBeNull();
  });

  it("is still suspended, with no account, when there's no session token left to read", async () => {
    h.jar.set(REFRESH_COOKIE, "refresh-token");
    h.refresh.mockRejectedValue(disabled());
    expect(await getSessionState()).toEqual({ status: "suspended", account: null });
    await expect(requireUser()).rejects.toMatchObject({ url: "/suspended" });
  });

  it("is signed out, not suspended, for any other refused refresh", async () => {
    h.jar.set(REFRESH_COOKIE, "refresh-token");
    h.refresh.mockRejectedValue(unauthorized("refresh token rejected"));
    expect(await getSessionState()).toEqual({ status: "none" });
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
