/**
 * The marketing site's primary call to action, in its two states, and the keys
 * that press it.
 *
 * A stranger is offered "Get started" (`/sign-up`); someone this browser says is
 * signed in is offered "Open app" (`/app`). "Says" is the session-hint cookie read on
 * the client (`lib/app-redirect.ts`) — the marketing pages are statically
 * rendered, so the server always renders the signed-out state and the label
 * swaps after hydration. It's a hint for the UI only: `/app` does the real check
 * on arrival, and `/sign-up` forwards a signed-in visitor there anyway.
 *
 * Pure and dependency-light (no React) so the key filter can be unit-tested
 * under Node, and so the landing page — a Server Component — can import
 * `LANDING_HERO_ID` as a plain string rather than a client reference.
 */

import { isTypingTarget } from "@/lib/shortcuts";

/**
 * The landing page's hero section. `AppHandoff` watches it: the "You're signed
 * in" card belongs to the hero and leaves once the visitor scrolls past it.
 */
export const LANDING_HERO_ID = "hero";

/**
 * Either key presses the CTA, whichever label it's wearing: `s` for "start",
 * `o` for "open". Both always work, so a returning visitor's muscle memory from
 * the signed-out page still lands them in the app, and the chip on the button
 * shows the letter that matches the word on it.
 *
 * Deliberately not in `src/lib/shortcuts.ts` — that registry is the *app's*
 * keyboard (see `SiteNav`'s header comment).
 */
export const CTA_KEYS = ["s", "o"] as const;
export type CtaKey = (typeof CTA_KEYS)[number];

export type PrimaryCta = {
  href: "/app" | "/sign-up";
  /** The nav's label. Pages with a longer signed-out label keep theirs and only swap in `SIGNED_IN_LABEL`. */
  label: string;
  /** The letter the button's chip shows — the one that matches its word. */
  key: CtaKey;
  /** The `label` param on `cta_click`, so the two states are told apart in analytics. */
  trackLabel: string;
};

/** What every primary CTA says to a signed-in visitor. */
export const SIGNED_IN_LABEL = "Open app";

const SIGNED_OUT: PrimaryCta = {
  href: "/sign-up",
  label: "Get started",
  key: "s",
  trackLabel: "get_started",
};

const SIGNED_IN: PrimaryCta = {
  href: "/app",
  label: SIGNED_IN_LABEL,
  key: "o",
  trackLabel: "open_app",
};

/**
 * The CTA for this visitor. Falling back to `/sign-up` while the hint is absent
 * is the safe direction: that page can send a signed-in visitor onwards,
 * whereas `/app` would bounce a stranger to sign-in.
 */
export function primaryCta(signedIn: boolean): PrimaryCta {
  return signedIn ? SIGNED_IN : SIGNED_OUT;
}

/** The parts of a `KeyboardEvent` the filter reads — a plain object in tests. */
export type CtaKeyEvent = {
  /** Optional: Chrome's autofill dispatches `keydown` with no `key` at all. */
  key?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
  target?: EventTarget | null;
};

/**
 * Should this keystroke press the CTA? Only a bare `s` or `o`:
 *
 * - **No modifier at all** — not even the one `matchesCombo` leaves unchecked
 *   for a bare key (Ctrl on a Mac, the Windows key elsewhere), so Ctrl+S, ⌘O
 *   and friends stay the browser's. Shift is out too: it's how a capital is
 *   typed, and a letter typed is never a command. Caps Lock alone is fine —
 *   `key` arrives as "S" with no Shift, and is still just the key.
 * - **Not while typing** — in an input, a textarea, a select or anything
 *   `contenteditable` (`isTypingTarget`), nor mid-composition in an IME.
 * - **Not held** — auto-repeat would push the same route over and over.
 * - **Not already claimed** — something nearer the target that handled the
 *   key and called `preventDefault()` (a demo panel, a menu) keeps it.
 *
 * What it can't see from the event — an open dialog or menu, focus inside a
 * widget that answers letters itself — the caller checks against the DOM.
 */
export function isCtaShortcut(e: CtaKeyEvent): boolean {
  if (typeof e.key !== "string") return false;
  if (e.defaultPrevented || e.repeat || e.isComposing) return false;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
  if (isTypingTarget(e.target ?? null)) return false;
  return (CTA_KEYS as readonly string[]).includes(e.key.toLowerCase());
}
