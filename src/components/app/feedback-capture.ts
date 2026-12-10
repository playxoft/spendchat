import {
  FEEDBACK_SCREENSHOT_MAX_BYTES,
  SCREENSHOT_CAPTURE_TIMEOUT_MS,
  SCREENSHOT_ENCODE_STEPS,
  captureScale,
  clientSummary,
  type UserAgentDataLike,
} from "@/lib/feedback-client";

/**
 * The screenshot behind "Send feedback": a picture of what's in the window
 * right now, drawn from the DOM with `modern-screenshot` (SVG foreignObject, so
 * the browser paints Tailwind's oklch colours itself — html2canvas re-parses
 * CSS and can't read them). The library is loaded on first use, not with the
 * app.
 *
 * Browser-only; nothing here runs on the server.
 */

/**
 * Put on the feedback dialog's content. A capture runs while the dialog is
 * already open, so the dialog's layer (its backdrop holds the box — see
 * `ui/dialog.tsx`) is left out of the picture by this mark.
 */
export const FEEDBACK_DIALOG_ATTR = "data-feedback-dialog";

/** Where the window was when the person asked: what the picture has to match. */
export type ViewportSnapshot = {
  /** The visible area, in CSS pixels (without classic scrollbars). */
  width: number;
  height: number;
  /** Where <body> sits relative to the window — minus the page's scroll. */
  bodyLeft: number;
  bodyTop: number;
  bodyWidth: number;
  bodyHeight: number;
  scale: number;
  /** The page's own background, as an sRGB colour a canvas can fill with. */
  background: string;
};

/** What a feedback report says about where it was sent from. */
export type FeedbackOrigin = {
  /** `location.pathname` — never the query, which can carry filters and ids. */
  pagePath: string;
  /** "Chrome 131 · macOS · 1440×900" (`clientSummary`). */
  client: string;
  view: ViewportSnapshot;
};

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/**
 * Resolve once no dropdown menu is on screen — including one still playing
 * its closing animation (Radix keeps it mounted until that ends) — so the
 * account menu the person just clicked isn't in the shot, and the dialog
 * doesn't open while the menu still holds the page's focus and scroll lock.
 */
export async function waitForMenusToClose(maxMs = 700): Promise<void> {
  const started = performance.now();
  await nextFrame();
  while (
    document.querySelector("[data-slot='dropdown-menu-content']") &&
    performance.now() - started < maxMs
  ) {
    await nextFrame();
  }
  await nextFrame();
}

/** Read the window as it is now — call before the dialog opens and locks the page's scroll. */
export function snapshotOrigin(): FeedbackOrigin {
  const root = document.documentElement;
  const width = root.clientWidth || window.innerWidth;
  const height = root.clientHeight || window.innerHeight;
  const body = document.body.getBoundingClientRect();
  const nav = navigator as Navigator & { userAgentData?: UserAgentDataLike };
  return {
    pagePath: window.location.pathname,
    client: clientSummary({
      userAgent: navigator.userAgent,
      userAgentData: nav.userAgentData ?? null,
      width: window.innerWidth,
      height: window.innerHeight,
    }),
    view: {
      width,
      height,
      bodyLeft: body.left,
      bodyTop: body.top,
      bodyWidth: body.width,
      bodyHeight: body.height,
      scale: captureScale(window.devicePixelRatio, width, height),
      background: pageBackground(),
    },
  };
}

/**
 * The screenshot, or null if it failed or took longer than
 * `SCREENSHOT_CAPTURE_TIMEOUT_MS`. A capture that's given up on keeps running
 * — the library can't be stopped — and its result is dropped.
 */
export async function captureScreenshot(view: ViewportSnapshot): Promise<Blob | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), SCREENSHOT_CAPTURE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([captureViewport(view).catch(() => null), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function captureViewport(view: ViewportSnapshot): Promise<Blob> {
  const { domToCanvas } = await import("modern-screenshot");
  const canvas = await domToCanvas(document.body, {
    // The picture is the window, not the page: <body> is drawn at its full
    // size, moved by the page's scroll, and the window-sized frame cuts it.
    width: view.width,
    height: view.height,
    scale: view.scale,
    backgroundColor: view.background,
    // Moving <body> by its margin (not a transform) leaves `position: fixed`
    // things — the bottom nav, the account corner — where they are in the
    // window, and lets `sticky` ones (the sidebar, the phone top bar) stick
    // the way they do on screen.
    style: { marginLeft: `${view.bodyLeft}px`, marginTop: `${view.bodyTop}px` },
    onCloneNode: (clone) => {
      if (!(clone instanceof HTMLElement)) return;
      // `width`/`height` above size the frame, and the library also forces
      // them onto <body>; put back its real size, or its flex children would
      // be squeezed into the window's height.
      clone.style.setProperty("width", `${view.bodyWidth}px`, "important");
      clone.style.setProperty("height", `${view.bodyHeight}px`, "important");
      // The open dialog's scroll lock sets `overflow: hidden` on <body>. On
      // the page that passes to the window; on the copy it would make <body>
      // the scroll box that sticky things stick to — at the page's top, not
      // the window's — and the sidebar would scroll away with the content.
      clone.style.setProperty("overflow", "visible", "important");
    },
    // The page's own scroll areas (a feed, a table) drawn at their current scroll.
    features: { restoreScrollPosition: true },
    filter: keepInScreenshot,
    // Per image or font. Lazy images below the fold never load, so this is
    // also how long the library waits for them — keep it short.
    timeout: 2000,
  });
  return encode(canvas, view.background);
}

/** Leave out toasts, anything marked `data-feedback-exclude`, and the feedback dialog itself. */
function keepInScreenshot(node: Node): boolean {
  if (!(node instanceof Element)) return true;
  if (node.hasAttribute("data-feedback-exclude")) return false;
  if (node.hasAttribute("data-sonner-toaster") || node.hasAttribute("data-sonner-toast")) return false;
  // The library's own hidden sandbox iframe, appended to <body> mid-capture.
  if (node.id.startsWith("__SANDBOX__")) return false;
  // Next's dev-tools badge.
  if (node.localName === "nextjs-portal") return false;
  if (
    node.getAttribute("data-slot") === "dialog-overlay" &&
    node.querySelector(`[${FEEDBACK_DIALOG_ATTR}]`)
  ) {
    return false;
  }
  return true;
}

let webpSupport: boolean | undefined;
/** Safari can't encode WebP from a canvas (it quietly hands back a PNG); JPEG works everywhere. */
function canEncodeWebp(): boolean {
  if (webpSupport === undefined) {
    const probe = document.createElement("canvas");
    probe.width = probe.height = 1;
    webpSupport = probe.toDataURL("image/webp").startsWith("data:image/webp");
  }
  return webpSupport;
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

function shrink(canvas: HTMLCanvasElement, factor: number, background: string): HTMLCanvasElement {
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(canvas.width * factor));
  out.height = Math.max(1, Math.round(canvas.height * factor));
  const ctx = out.getContext("2d");
  if (!ctx) throw new Error("No 2D canvas");
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(canvas, 0, 0, out.width, out.height);
  return out;
}

/** WebP (else JPEG), stepping quality then size down until it fits under the server's cap. */
async function encode(canvas: HTMLCanvasElement, background: string): Promise<Blob> {
  const type = canEncodeWebp() ? "image/webp" : "image/jpeg";
  for (const step of SCREENSHOT_ENCODE_STEPS) {
    const source = step.scale === 1 ? canvas : shrink(canvas, step.scale, background);
    const blob = await toBlob(source, type, step.quality);
    if (blob && blob.type === type && blob.size <= FEEDBACK_SCREENSHOT_MAX_BYTES) return blob;
  }
  throw new Error("The screenshot didn't fit under the size cap");
}

function isTransparent(color: string): boolean {
  return (
    !color ||
    color === "transparent" ||
    /^rgba\(.*,\s*0(?:\.0+)?\)$/.test(color) ||
    /\/\s*0(?:\.0+)?%?\s*\)$/.test(color)
  );
}

/**
 * The colour behind the page — <body>'s, else <html>'s — run through a 1×1
 * canvas so it comes back as plain sRGB whatever the CSS wrote (oklch here),
 * which every canvas can fill with.
 */
function pageBackground(): string {
  let css = "#ffffff";
  for (const el of [document.body, document.documentElement]) {
    const color = getComputedStyle(el).backgroundColor;
    if (!isTransparent(color)) {
      css = color;
      break;
    }
  }
  try {
    const probe = document.createElement("canvas");
    probe.width = probe.height = 1;
    const ctx = probe.getContext("2d", { willReadFrequently: true });
    if (!ctx) return css;
    ctx.fillStyle = "#ffffff";
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return `rgb(${r}, ${g}, ${b})`;
  } catch {
    return css;
  }
}
