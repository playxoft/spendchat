/**
 * The browser half of "Send feedback" (account menu → `FeedbackDialog`): the
 * numbers the form and the screenshot work to, and the pure pieces of them —
 * a coarse summary of the browser, the capture scale, the error text. No DOM
 * here; the capture itself is `components/app/feedback-capture.ts`.
 *
 * The limits are the server's (`src/services/feedback.ts`), restated because
 * that module is server-only and can't be imported into the browser bundle.
 * `tests/unit/feedback-client.test.ts` fails if the two drift apart.
 */

/** Mirrors `FEEDBACK_KINDS` (`src/db/schema.ts`). */
export const FEEDBACK_KINDS = ["bug", "idea", "other"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];

/** Mirrors `FEEDBACK_MESSAGE_MAX` in `src/services/feedback.ts`. */
export const FEEDBACK_MESSAGE_MAX = 2000;

/** Mirrors `FEEDBACK_SCREENSHOT_MAX_BYTES` in `src/services/feedback.ts`: the cap after encoding. */
export const FEEDBACK_SCREENSHOT_MAX_BYTES = 3 * 1024 * 1024;

/** Past this the dialog stops waiting and says it couldn't take one. */
export const SCREENSHOT_CAPTURE_TIMEOUT_MS = 6000;

/** Sharp enough to read small print on a high-density screen, without a retina-sized upload. */
export const SCREENSHOT_MAX_SCALE = 1.5;
/** Longest side of the image, in pixels — only a very wide window reaches it. */
export const SCREENSHOT_MAX_SIDE_PX = 3840;

/**
 * Encoding attempts, in order, until one fits under the cap: the quality
 * first, then the size (a fraction of the captured image). A viewport-sized
 * UI shot is a few hundred KB at the first step; the later ones are for
 * photo-heavy screens on very large monitors.
 */
export const SCREENSHOT_ENCODE_STEPS: ReadonlyArray<{ quality: number; scale: number }> = [
  { quality: 0.8, scale: 1 },
  { quality: 0.65, scale: 1 },
  { quality: 0.65, scale: 0.75 },
  { quality: 0.6, scale: 0.5 },
];

export function isFeedbackKind(value: unknown): value is FeedbackKind {
  return typeof value === "string" && (FEEDBACK_KINDS as readonly string[]).includes(value);
}

/**
 * Image pixels per CSS pixel: the screen's density, capped at
 * `SCREENSHOT_MAX_SCALE` and never below 1 (a zoomed-out page reports less
 * than 1, and a picture smaller than the page's own pixels is harder to read
 * than what the person saw), then lowered if the image's longest side would
 * pass `SCREENSHOT_MAX_SIDE_PX`.
 */
export function captureScale(devicePixelRatio: number, width: number, height: number): number {
  const ratio = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  let scale = Math.min(Math.max(ratio, 1), SCREENSHOT_MAX_SCALE);
  const side = Math.max(width, height);
  if (Number.isFinite(side) && side > 0 && side * scale > SCREENSHOT_MAX_SIDE_PX) {
    scale = SCREENSHOT_MAX_SIDE_PX / side;
  }
  return scale;
}

/** The upload's file name, by the type the browser actually encoded. */
export function screenshotFileName(type: string): string {
  if (type === "image/webp") return "screenshot.webp";
  if (type === "image/png") return "screenshot.png";
  return "screenshot.jpg";
}

/** Cmd+Enter on a Mac, Ctrl+Enter elsewhere — either is accepted everywhere. */
export function isSendShortcut(event: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  isComposing?: boolean;
}): boolean {
  return event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.isComposing;
}

/** What to say when `POST /api/feedback` didn't answer 200: the server's words if it sent any. */
export function feedbackErrorMessage(status: number, body: unknown): string {
  if (body && typeof body === "object" && "error" in body) {
    const error = (body as { error: unknown }).error;
    if (typeof error === "string" && error.trim()) return error.trim().slice(0, 300);
  }
  if (status === 429) return "You've sent a lot of feedback today — try again tomorrow";
  if (status === 413) return "The screenshot is too big to send — turn it off and try again";
  if (status === 401) return "You've been signed out — sign in again to send feedback";
  return "Couldn't send your feedback — try again";
}

/* ------------------------------------------------------------------------- */
/* Client summary                                                            */
/* ------------------------------------------------------------------------- */

/** The low-entropy part of `navigator.userAgentData` (Chromium only). */
export type UserAgentDataLike = {
  brands?: ReadonlyArray<{ brand: string; version: string }> | null;
  platform?: string | null;
  mobile?: boolean | null;
};

/**
 * "Chrome 131 · macOS · 1440×900" — enough to reproduce a layout bug, and no
 * more: the browser's name and major version, the OS's name (no version), and
 * the window's size in CSS pixels. Never the raw user-agent string, which
 * carries build numbers and device models that only help fingerprinting.
 * Names come from fixed lists (`CLIENT_BROWSERS` / `CLIENT_OSES`); anything
 * else is "Other browser" / "Other OS", so the summary never carries text the
 * browser made up — the server accepts nothing else (`safeClientSummary`).
 *
 * Chromium's `userAgentData` is preferred where it exists (its brands name
 * Edge, Opera, Brave … directly); everything else is read from the UA string.
 */
export function clientSummary(input: {
  userAgent: string;
  userAgentData?: UserAgentDataLike | null;
  width: number;
  height: number;
}): string {
  const ua = input.userAgent ?? "";
  const browser = browserFromBrands(input.userAgentData?.brands) ?? browserFromUserAgent(ua);
  const os = osFromPlatform(input.userAgentData?.platform) ?? osFromUserAgent(ua);
  const size = windowSize(input.width, input.height);
  return [browser, os, size].filter(Boolean).join(" · ");
}

/** What a brand or platform outside the lists below is called — never its own (made-up) name. */
const OTHER_BROWSER = "Other browser";
const OTHER_OS = "Other OS";

/** Chromium's GREASE entries: "Not A(Brand", "Not/A)Brand", "Not_A Brand", … */
const GREASE_BRAND = /not.?a.?brand/i;

const BRAND_NAMES: Record<string, string> = {
  "google chrome": "Chrome",
  "microsoft edge": "Edge",
  opera: "Opera",
  "opera gx": "Opera GX",
  brave: "Brave",
  "samsung internet": "Samsung Internet",
  vivaldi: "Vivaldi",
  yandex: "Yandex",
  chromium: "Chromium",
};

function majorVersion(version: string | undefined): string | null {
  const match = /^\s*(\d{1,4})/.exec(version ?? "");
  return match ? match[1]! : null;
}

function browserFromBrands(brands: UserAgentDataLike["brands"]): string | null {
  if (!brands || brands.length === 0) return null;
  const real = brands.filter((b) => b && typeof b.brand === "string" && !GREASE_BRAND.test(b.brand));
  // The product over the engine: "Microsoft Edge" over "Chromium".
  const pick = real.find((b) => b.brand.toLowerCase() !== "chromium") ?? real[0];
  if (!pick) return null;
  const name = BRAND_NAMES[pick.brand.toLowerCase()] ?? OTHER_BROWSER;
  const major = majorVersion(pick.version);
  return major ? `${name} ${major}` : name;
}

/** Most specific first: Edge, Opera and Samsung all also say "Chrome", and every iOS browser says "Safari". */
const UA_BROWSERS: ReadonlyArray<[RegExp, string]> = [
  [/\bEdg(?:e|A|iOS)?\/(\d+)/, "Edge"],
  [/\b(?:OPR|OPX|OPT)\/(\d+)/, "Opera"],
  [/\bSamsungBrowser\/(\d+)/, "Samsung Internet"],
  [/\b(?:Firefox|FxiOS)\/(\d+)/, "Firefox"],
  [/\bCriOS\/(\d+)/, "Chrome"],
  [/\bChromium\/(\d+)/, "Chromium"],
  [/\bChrome\/(\d+)/, "Chrome"],
];

function browserFromUserAgent(ua: string): string {
  // A version past four digits isn't a real one; the name stands alone.
  const named = (name: string, version: string | undefined) =>
    version && version.length <= 4 ? `${name} ${version}` : name;
  for (const [pattern, name] of UA_BROWSERS) {
    const match = pattern.exec(ua);
    if (match) return named(name, match[1]);
  }
  if (/\bSafari\//.test(ua)) {
    return named("Safari", /\bVersion\/(\d+)/.exec(ua)?.[1]);
  }
  return "Unknown browser";
}

function osFromPlatform(platform: string | null | undefined): string | null {
  const value = (platform ?? "").trim();
  if (!value || value.toLowerCase() === "unknown") return null;
  switch (value.toLowerCase()) {
    case "macos":
      return "macOS";
    case "windows":
      return "Windows";
    case "linux":
      return "Linux";
    case "android":
      return "Android";
    case "ios":
      return "iOS";
    case "chrome os":
    case "chromeos":
    case "chromium os":
      return "ChromeOS";
    default:
      return OTHER_OS;
  }
}

function osFromUserAgent(ua: string): string {
  if (/\bWindows\b/.test(ua)) return "Windows";
  if (/\biPad\b/.test(ua)) return "iPadOS";
  if (/\b(?:iPhone|iPod)\b/.test(ua)) return "iOS";
  if (/\bAndroid\b/.test(ua)) return "Android";
  if (/\bCrOS\b/.test(ua)) return "ChromeOS";
  if (/\bMacintosh\b|\bMac OS X\b/.test(ua)) return "macOS";
  if (/\bLinux\b|\bX11\b/.test(ua)) return "Linux";
  return "Unknown OS";
}

function windowSize(width: number, height: number): string | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const w = Math.round(width);
  const h = Math.round(height);
  // Five digits is past any real window; a made-up one is left out.
  return w < 100_000 && h < 100_000 ? `${w}×${h}` : null;
}

/* ------------------------------------------------------------------------- */
/* What the server accepts                                                    */
/* ------------------------------------------------------------------------- */

/** Every browser name `clientSummary` can write. */
export const CLIENT_BROWSERS: readonly string[] = [
  ...new Set([
    ...Object.values(BRAND_NAMES),
    ...UA_BROWSERS.map(([, name]) => name),
    "Safari",
    "Unknown browser",
    OTHER_BROWSER,
  ]),
];

/** Every OS name `clientSummary` can write. */
export const CLIENT_OSES: readonly string[] = [
  "macOS",
  "Windows",
  "Linux",
  "Android",
  "iOS",
  "iPadOS",
  "ChromeOS",
  "Unknown OS",
  OTHER_OS,
];

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const alternatives = (names: readonly string[]) =>
  [...names].sort((a, b) => b.length - a.length).map(escapeRe).join("|");

/** "<browser>[ <major>] · <OS>[ · <W>×<H>]" — and nothing else. */
const CLIENT_SUMMARY_RE = new RegExp(
  `^(?:${alternatives(CLIENT_BROWSERS)})(?: \\d{1,4})? · (?:${alternatives(CLIENT_OSES)})(?: · \\d{1,5}×\\d{1,5})?$`,
);

/**
 * The browser-sent `client`, if it is exactly what `clientSummary` writes —
 * names from the fixed lists, a numeric version and window size — else null.
 * It reaches the admin console and the ops chat, so anything a browser (or a
 * script posting to the route) made up is dropped, not shown.
 */
export function safeClientSummary(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  return value.length <= 80 && CLIENT_SUMMARY_RE.test(value) ? value : null;
}

/** Longest `pagePath` kept. */
export const FEEDBACK_PAGE_PATH_MAX = 300;

/**
 * The page feedback was sent from: `location.pathname` up to its `?` or `#`
 * (a query can carry tokens or ids), kept only if it's a plain path — a
 * slash, then letters, digits and `/ _ . -` — of at most
 * `FEEDBACK_PAGE_PATH_MAX` characters. Anything else (spaces, percent-escapes,
 * text a script made up) is null: it's context, never worth showing raw.
 */
export function safePagePath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cut = raw.search(/[?#]/);
  const path = (cut === -1 ? raw : raw.slice(0, cut)).trim();
  return path.length <= FEEDBACK_PAGE_PATH_MAX && /^\/[A-Za-z0-9/_.-]*$/.test(path) ? path : null;
}
