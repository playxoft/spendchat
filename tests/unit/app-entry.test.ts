import { afterEach, describe, expect, it, vi } from "vitest";
import { enterApp, isAppPath } from "@/lib/app-entry";
import { MIC_RELOAD_GUARD_MS, documentBlocksMic, shouldReloadForMic } from "@/lib/mic-policy";

describe("isAppPath", () => {
  it("matches the app and everything under it", () => {
    for (const href of ["/app", "/app/", "/app/split", "/app?x=1", "/app#top", "/app/split/abc"]) {
      expect(isAppPath(href), href).toBe(true);
    }
  });

  it("doesn't match pages outside it, or look-alikes", () => {
    for (const href of ["/", "/sign-up", "/apps", "/application", "/pricing?next=/app", "https://x.test/app"]) {
      expect(isAppPath(href), href).toBe(false);
    }
  });
});

describe("enterApp", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubLocation() {
    const location = { assign: vi.fn(), replace: vi.fn() };
    vi.stubGlobal("window", { location });
    return location;
  }

  it("loads an app page in full, never through the router", () => {
    const location = stubLocation();
    const router = { push: vi.fn(), replace: vi.fn() };
    enterApp("/app", router);
    enterApp("/app/split/1", router, { replace: true });
    expect(location.assign).toHaveBeenCalledWith("/app");
    expect(location.replace).toHaveBeenCalledWith("/app/split/1");
    expect(router.push).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("uses the router for anything else", () => {
    const location = stubLocation();
    const router = { push: vi.fn(), replace: vi.fn() };
    enterApp("/verify-email", router);
    enterApp("/suspended", router, { replace: true });
    expect(router.push).toHaveBeenCalledWith("/verify-email");
    expect(router.replace).toHaveBeenCalledWith("/suspended");
    expect(location.assign).not.toHaveBeenCalled();
  });
});

describe("documentBlocksMic", () => {
  const doc = (policy: object | undefined, key = "permissionsPolicy") =>
    ({ [key]: policy }) as unknown as Document;

  it("reads Chromium's policy object, old or new name", () => {
    expect(documentBlocksMic(doc({ allowsFeature: () => false }))).toBe(true);
    expect(documentBlocksMic(doc({ allowsFeature: () => true }))).toBe(false);
    expect(documentBlocksMic(doc({ allowsFeature: () => false }, "featurePolicy"))).toBe(true);
  });

  it("answers 'not known to be blocked' when the browser can't say", () => {
    expect(documentBlocksMic(doc(undefined))).toBe(false);
    expect(documentBlocksMic(undefined)).toBe(false);
    expect(
      documentBlocksMic(
        doc({
          allowsFeature: () => {
            throw new Error("unknown feature");
          },
        }),
      ),
    ).toBe(false);
  });
});

describe("shouldReloadForMic", () => {
  const now = 1_000_000;

  it("reloads only when the page blocks the mic", () => {
    expect(shouldReloadForMic(false, null, now)).toBe(false);
    expect(shouldReloadForMic(true, null, now)).toBe(true);
  });

  it("never reloads twice in a row — a server that sends the closed policy can't loop it", () => {
    expect(shouldReloadForMic(true, now - 1_000, now)).toBe(false);
    expect(shouldReloadForMic(true, now - MIC_RELOAD_GUARD_MS, now)).toBe(true);
    // A stamp from the future (clock moved back) is stale, not a lock.
    expect(shouldReloadForMic(true, now + 5_000, now)).toBe(true);
  });
});
