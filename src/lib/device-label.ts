/**
 * A coarse "what device" label for the ops chat (`services/ops-alerts.ts`):
 * the form factor and the OS family — "Mobile · Android", "Desktop · macOS",
 * "Tablet · iPadOS", "App · iOS". Never a browser version, a model or a build:
 * nothing that narrows a person down. Pure.
 *
 * Sources, best first: the Flutter app's own `X-Client-Platform` (normalised
 * into the log context), Chromium's `Sec-CH-UA-Mobile` / `Sec-CH-UA-Platform`
 * client hints, then the user agent. A UA nobody recognises gives null, not a
 * guess — "unknown" in a message is better than a wrong "Desktop".
 */

export type DeviceHints = {
  userAgent?: string | null;
  /** `Sec-CH-UA-Mobile`: `?1` on a phone, `?0` elsewhere. */
  mobileHint?: string | null;
  /** `Sec-CH-UA-Platform`: a quoted name, e.g. `"Android"`. */
  platformHint?: string | null;
  /** The request's normalised client platform: "web", "android", "ios", or "api". */
  clientPlatform?: string | null;
};

type Os = "Android" | "iOS" | "iPadOS" | "macOS" | "Windows" | "ChromeOS" | "Linux";

const HINT_OS: Record<string, Os> = {
  android: "Android",
  ios: "iOS",
  macos: "macOS",
  windows: "Windows",
  "chrome os": "ChromeOS",
  chromeos: "ChromeOS",
  linux: "Linux",
};

function osFromUserAgent(ua: string): Os | null {
  if (/Android/i.test(ua)) return "Android";
  if (/iPad/.test(ua)) return "iPadOS";
  if (/iPhone|iPod/.test(ua)) return "iOS";
  if (/CrOS/.test(ua)) return "ChromeOS";
  if (/Windows/.test(ua)) return "Windows";
  // iPads on iPadOS 13+ send a desktop Safari UA — indistinguishable here.
  if (/Macintosh|Mac OS X/.test(ua)) return "macOS";
  if (/Linux|X11/.test(ua)) return "Linux";
  return null;
}

export function deviceLabel(hints: DeviceHints): string | null {
  const app = hints.clientPlatform?.trim().toLowerCase();
  if (app === "android") return "App · Android";
  if (app === "ios") return "App · iOS";

  const ua = hints.userAgent ?? "";
  const hinted = hints.platformHint?.replace(/"/g, "").trim().toLowerCase();
  const os: Os | null = (hinted ? HINT_OS[hinted] : undefined) ?? osFromUserAgent(ua);
  if (!os) return null;

  let form: "Mobile" | "Tablet" | "Desktop";
  const mobile = hints.mobileHint?.trim();
  if (os === "iPadOS" || (os === "Android" && ua && !/Mobile/i.test(ua) && mobile !== "?1")) form = "Tablet";
  else if (mobile === "?1") form = "Mobile";
  else if (mobile === "?0") form = os === "Android" || os === "iOS" ? "Mobile" : "Desktop";
  else form = os === "Android" || os === "iOS" || /Mobi/i.test(ua) ? "Mobile" : "Desktop";
  return `${form} · ${os}`;
}
