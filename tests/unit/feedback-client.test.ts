import { describe, expect, it } from "vitest";
import { FEEDBACK_KINDS as SCHEMA_KINDS } from "@/db/schema";
import {
  FEEDBACK_MESSAGE_MAX as SERVER_MESSAGE_MAX,
  FEEDBACK_SCREENSHOT_MAX_BYTES as SERVER_SCREENSHOT_MAX_BYTES,
  FEEDBACK_SCREENSHOT_TYPES,
} from "@/services/feedback";
import {
  FEEDBACK_KINDS,
  FEEDBACK_MESSAGE_MAX,
  FEEDBACK_SCREENSHOT_MAX_BYTES,
  SCREENSHOT_ENCODE_STEPS,
  SCREENSHOT_MAX_SIDE_PX,
  captureScale,
  clientSummary,
  feedbackErrorMessage,
  isFeedbackKind,
  isSendShortcut,
  safeClientSummary,
  safePagePath,
  screenshotFileName,
} from "@/lib/feedback-client";

const UA = {
  chromeMac:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  edgeWindows:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.86",
  operaWindows:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 OPR/115.0.0.0",
  safariMac:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  safariIphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  chromeIphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
  firefoxIpad:
    "Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/132.0 Mobile/15E148 Safari/605.1.15",
  firefoxLinux: "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
  firefoxWindows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
  chromeAndroid:
    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  samsungAndroid:
    "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36",
  chromeOs:
    "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
};

describe("the limits mirror the server's", () => {
  it("restates the kinds, the message cap and the screenshot cap exactly", () => {
    expect([...FEEDBACK_KINDS]).toEqual([...SCHEMA_KINDS]);
    expect(FEEDBACK_MESSAGE_MAX).toBe(SERVER_MESSAGE_MAX);
    expect(FEEDBACK_SCREENSHOT_MAX_BYTES).toBe(SERVER_SCREENSHOT_MAX_BYTES);
  });

  it("only ever uploads a type the server accepts", () => {
    for (const type of ["image/webp", "image/jpeg", "image/png"]) {
      expect(FEEDBACK_SCREENSHOT_TYPES as readonly string[]).toContain(type);
    }
  });
});

describe("clientSummary", () => {
  const size = { width: 1440, height: 900 };

  it("reads Chromium's brands, preferring the product over the engine and skipping GREASE", () => {
    expect(
      clientSummary({
        userAgent: UA.chromeMac,
        userAgentData: {
          brands: [
            { brand: "Chromium", version: "131" },
            { brand: "Google Chrome", version: "131" },
            { brand: "Not_A Brand", version: "24" },
          ],
          platform: "macOS",
          mobile: false,
        },
        ...size,
      }),
    ).toBe("Chrome 131 · macOS · 1440×900");

    expect(
      clientSummary({
        userAgent: UA.edgeWindows,
        userAgentData: {
          brands: [
            { brand: "Not A(Brand", version: "99" },
            { brand: "Microsoft Edge", version: "131" },
            { brand: "Chromium", version: "131" },
          ],
          platform: "Windows",
        },
        ...size,
      }),
    ).toBe("Edge 131 · Windows · 1440×900");
  });

  it("falls back to Chromium, then to the UA string, when the brands say nothing useful", () => {
    expect(
      clientSummary({
        userAgent: UA.chromeMac,
        userAgentData: {
          brands: [
            { brand: "Not/A)Brand", version: "8" },
            { brand: "Chromium", version: "126" },
          ],
          platform: "Linux",
        },
        ...size,
      }),
    ).toBe("Chromium 126 · Linux · 1440×900");

    expect(
      clientSummary({
        userAgent: UA.chromeMac,
        userAgentData: { brands: [{ brand: "Not)A;Brand", version: "99" }], platform: "" },
        ...size,
      }),
    ).toBe("Chrome 131 · macOS · 1440×900");
  });

  it("takes only the major version from a full version list, and names ChromeOS plainly", () => {
    expect(
      clientSummary({
        userAgent: UA.chromeOs,
        userAgentData: { brands: [{ brand: "Google Chrome", version: "131.0.6778.86" }], platform: "Chrome OS" },
        width: 1366,
        height: 768,
      }),
    ).toBe("Chrome 131 · ChromeOS · 1366×768");
  });

  it("never writes a brand or platform name it doesn't know — that's \"Other\"", () => {
    expect(
      clientSummary({
        userAgent: UA.chromeMac,
        userAgentData: { brands: [{ brand: "Arc<script>", version: "1" }], platform: "macOS" },
        ...size,
      }),
    ).toBe("Other browser 1 · macOS · 1440×900");
    expect(
      clientSummary({
        userAgent: UA.chromeMac,
        userAgentData: { brands: [{ brand: "Google Chrome", version: "131" }], platform: "Priya's Laptop" },
        ...size,
      }),
    ).toBe("Chrome 131 · Other OS · 1440×900");
  });

  it.each([
    [UA.chromeMac, "Chrome 131 · macOS"],
    [UA.edgeWindows, "Edge 131 · Windows"],
    [UA.operaWindows, "Opera 115 · Windows"],
    [UA.safariMac, "Safari 18 · macOS"],
    [UA.safariIphone, "Safari 18 · iOS"],
    [UA.chromeIphone, "Chrome 131 · iOS"],
    [UA.firefoxIpad, "Firefox 132 · iPadOS"],
    [UA.firefoxLinux, "Firefox 133 · Linux"],
    [UA.firefoxWindows, "Firefox 133 · Windows"],
    [UA.chromeAndroid, "Chrome 131 · Android"],
    [UA.samsungAndroid, "Samsung Internet 27 · Android"],
    [UA.chromeOs, "Chrome 131 · ChromeOS"],
  ])("reads %s from the UA string alone", (userAgent, expected) => {
    expect(clientSummary({ userAgent, ...size })).toBe(`${expected} · 1440×900`);
  });

  it("never echoes the raw UA — no build numbers, device models or OS versions", () => {
    const summary = clientSummary({ userAgent: UA.samsungAndroid, width: 412, height: 915 });
    expect(summary).toBe("Samsung Internet 27 · Android · 412×915");
    expect(summary).not.toMatch(/SM-S918B|125\.0|Android 14|Mozilla/);
  });

  it("says so when it can't tell, and rounds or drops the size", () => {
    expect(clientSummary({ userAgent: "", width: 1439.6, height: 899.4 })).toBe(
      "Unknown browser · Unknown OS · 1440×899",
    );
    expect(clientSummary({ userAgent: UA.firefoxLinux, width: 0, height: 900 })).toBe("Firefox 133 · Linux");
    expect(clientSummary({ userAgent: UA.firefoxLinux, width: Number.NaN, height: 900 })).toBe(
      "Firefox 133 · Linux",
    );
  });
});

describe("what the server keeps", () => {
  const size = { width: 1440, height: 900 };

  it("accepts every summary clientSummary writes", () => {
    for (const userAgent of Object.values(UA)) {
      const summary = clientSummary({ userAgent, ...size });
      expect(safeClientSummary(summary)).toBe(summary);
      expect(safeClientSummary(clientSummary({ userAgent, width: 0, height: 0 }))).not.toBeNull();
    }
    expect(safeClientSummary(clientSummary({ userAgent: "", width: 800, height: 600 }))).toBe(
      "Unknown browser · Unknown OS · 800×600",
    );
    expect(
      safeClientSummary(
        clientSummary({ userAgent: "", userAgentData: { brands: [{ brand: "Nope", version: "9" }], platform: "Nope" }, ...size }),
      ),
    ).toBe("Other browser 9 · Other OS · 1440×900");
  });

  it("refuses anything else a script could post as `client`", () => {
    for (const bad of [
      "Priya Raman · macOS · 1440×900",
      "Chrome 131 · macOS · 1440×900 · priya@example.com",
      "Chrome 131 · macOS · wide",
      "Chrome 131 · Windows 11 · 1440×900",
      "Chrome 131\nOpen: https://evil.example",
      "Chrome 131 · macOS · 1440x900",
      "Chrome 13100 · macOS",
      "",
      42,
      null,
    ]) {
      expect(safeClientSummary(bad)).toBeNull();
    }
  });

  it("keeps a page path only as a plain path, without its query", () => {
    expect(safePagePath("/app/settings")).toBe("/app/settings");
    expect(safePagePath("/app/files?token=abc#x")).toBe("/app/files");
    expect(safePagePath("/")).toBe("/");
    expect(safePagePath("/tools/emi-calculator.v2/a_b-c")).toBe("/tools/emi-calculator.v2/a_b-c");
    expect(safePagePath(`/${"a".repeat(299)}`)).toHaveLength(300);
    for (const bad of [
      `/${"a".repeat(300)}`,
      "app/settings",
      "/app/settings with my notes",
      "/app/%E2%82%B9",
      "/app/<b>hi</b>",
      "https://evil.example/app",
      "",
      42,
      null,
    ]) {
      expect(safePagePath(bad)).toBeNull();
    }
  });
});

describe("captureScale", () => {
  it("follows the screen's density up to 1.5, and never goes below 1", () => {
    expect(captureScale(1, 1440, 900)).toBe(1);
    expect(captureScale(1.25, 1440, 900)).toBe(1.25);
    expect(captureScale(2, 1440, 900)).toBe(1.5);
    expect(captureScale(3, 390, 844)).toBe(1.5);
    expect(captureScale(0.67, 1440, 900)).toBe(1);
    expect(captureScale(Number.NaN, 1440, 900)).toBe(1);
  });

  it("keeps the longest side within the pixel cap", () => {
    const scale = captureScale(2, 3440, 1440);
    expect(scale).toBeCloseTo(SCREENSHOT_MAX_SIDE_PX / 3440);
    expect(3440 * scale).toBeLessThanOrEqual(SCREENSHOT_MAX_SIDE_PX);
  });
});

describe("encode steps", () => {
  it("start at quality 0.8 and full size, and only ever get smaller", () => {
    expect(SCREENSHOT_ENCODE_STEPS[0]).toEqual({ quality: 0.8, scale: 1 });
    for (let i = 1; i < SCREENSHOT_ENCODE_STEPS.length; i++) {
      const prev = SCREENSHOT_ENCODE_STEPS[i - 1]!;
      const step = SCREENSHOT_ENCODE_STEPS[i]!;
      expect(step.quality * step.scale ** 2).toBeLessThan(prev.quality * prev.scale ** 2);
    }
  });
});

describe("small helpers", () => {
  it("names the upload after the type the browser produced", () => {
    expect(screenshotFileName("image/webp")).toBe("screenshot.webp");
    expect(screenshotFileName("image/jpeg")).toBe("screenshot.jpg");
    expect(screenshotFileName("image/png")).toBe("screenshot.png");
    expect(screenshotFileName("")).toBe("screenshot.jpg");
  });

  it("knows the kinds", () => {
    expect(isFeedbackKind("bug")).toBe(true);
    expect(isFeedbackKind("praise")).toBe(false);
    expect(isFeedbackKind(undefined)).toBe(false);
  });

  it("sends on Cmd+Enter or Ctrl+Enter, but not mid-composition or on a bare Enter", () => {
    expect(isSendShortcut({ key: "Enter", metaKey: true, ctrlKey: false })).toBe(true);
    expect(isSendShortcut({ key: "Enter", metaKey: false, ctrlKey: true })).toBe(true);
    expect(isSendShortcut({ key: "Enter", metaKey: false, ctrlKey: false })).toBe(false);
    expect(isSendShortcut({ key: "Enter", metaKey: true, ctrlKey: false, isComposing: true })).toBe(false);
    expect(isSendShortcut({ key: "s", metaKey: true, ctrlKey: false })).toBe(false);
  });
});

describe("feedbackErrorMessage", () => {
  it("shows the server's own words when it sent some", () => {
    expect(feedbackErrorMessage(400, { error: "Write a few words first", code: "invalid" })).toBe(
      "Write a few words first",
    );
    expect(feedbackErrorMessage(429, { error: "Slow down", code: "rate_limited" })).toBe("Slow down");
  });

  it("falls back by status when it didn't", () => {
    expect(feedbackErrorMessage(429, null)).toBe("You've sent a lot of feedback today — try again tomorrow");
    expect(feedbackErrorMessage(429, { error: "  " })).toBe(
      "You've sent a lot of feedback today — try again tomorrow",
    );
    expect(feedbackErrorMessage(413, {})).toMatch(/too big/);
    expect(feedbackErrorMessage(500, "<html>")).toBe("Couldn't send your feedback — try again");
  });

  it("caps an overlong server message", () => {
    expect(feedbackErrorMessage(400, { error: "x".repeat(1000) })).toHaveLength(300);
  });
});
