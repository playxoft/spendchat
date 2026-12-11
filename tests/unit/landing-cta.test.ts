import { describe, expect, it } from "vitest";
import {
  CTA_KEYS,
  SIGNED_IN_LABEL,
  isCtaShortcut,
  primaryCta,
  type CtaKeyEvent,
} from "@/lib/landing-cta";

/**
 * `s` and `o` press the marketing site's primary CTA from anywhere on the page.
 * A bare letter bound site-wide is only safe if it never fires while someone is
 * typing, chording, or using a widget that already took the key — a false
 * positive navigates them off the page mid-sentence.
 */

function key(overrides: Partial<CtaKeyEvent> = {}): CtaKeyEvent {
  return {
    key: "s",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    target: null,
    ...overrides,
  };
}

/** Enough of an element for `isTypingTarget`, which reads `tagName` and `isContentEditable`. */
function el(tagName: string, isContentEditable = false): EventTarget {
  return { tagName, isContentEditable } as unknown as EventTarget;
}

describe("primaryCta", () => {
  it("offers sign-up to a stranger, under `s`", () => {
    expect(primaryCta(false)).toMatchObject({ href: "/sign-up", label: "Get started", key: "s" });
  });

  it("offers the app to a signed-in visitor, under `o`", () => {
    expect(primaryCta(true)).toMatchObject({ href: "/app", label: SIGNED_IN_LABEL, key: "o" });
    expect(SIGNED_IN_LABEL).toBe("Open app");
  });

  it("tells the two states apart in analytics", () => {
    expect(primaryCta(true).trackLabel).not.toBe(primaryCta(false).trackLabel);
  });

  it("puts both chips' letters among the keys that press it", () => {
    expect(CTA_KEYS).toContain(primaryCta(false).key);
    expect(CTA_KEYS).toContain(primaryCta(true).key);
  });
});

describe("isCtaShortcut", () => {
  it("accepts a bare s or o, whichever label is showing", () => {
    expect(isCtaShortcut(key({ key: "s" }))).toBe(true);
    expect(isCtaShortcut(key({ key: "o" }))).toBe(true);
  });

  it("accepts the key with Caps Lock on (a capital with no Shift)", () => {
    expect(isCtaShortcut(key({ key: "S" }))).toBe(true);
    expect(isCtaShortcut(key({ key: "O" }))).toBe(true);
  });

  it("ignores every other key", () => {
    for (const k of ["a", "g", "/", "Enter", " ", "Escape", "0"]) {
      expect(isCtaShortcut(key({ key: k })), k).toBe(false);
    }
  });

  it("ignores any modifier — including Ctrl on a Mac, which a bare-key combo match lets through", () => {
    for (const mod of ["ctrlKey", "metaKey", "altKey", "shiftKey"] as const) {
      expect(isCtaShortcut(key({ key: "s", [mod]: true })), mod).toBe(false);
      expect(isCtaShortcut(key({ key: "o", [mod]: true })), mod).toBe(false);
    }
  });

  it("ignores keys typed into a field", () => {
    for (const tag of ["INPUT", "TEXTAREA", "SELECT"]) {
      expect(isCtaShortcut(key({ target: el(tag) })), tag).toBe(false);
    }
    expect(isCtaShortcut(key({ target: el("DIV", true) })), "contenteditable").toBe(false);
  });

  it("still fires from an ordinary element with focus", () => {
    expect(isCtaShortcut(key({ target: el("BUTTON") }))).toBe(true);
    expect(isCtaShortcut(key({ target: el("BODY") }))).toBe(true);
  });

  it("ignores auto-repeat and IME composition", () => {
    expect(isCtaShortcut(key({ repeat: true }))).toBe(false);
    expect(isCtaShortcut(key({ isComposing: true }))).toBe(false);
  });

  it("leaves a key alone that something nearer the target already claimed", () => {
    expect(isCtaShortcut(key({ defaultPrevented: true }))).toBe(false);
  });

  it("survives a keydown with no key (Chrome's autofill sends those)", () => {
    expect(isCtaShortcut(key({ key: undefined }))).toBe(false);
  });
});
