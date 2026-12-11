import { describe, expect, it, vi } from "vitest";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/app",
}));
vi.mock("@/actions/transactions", () => ({
  addBulkTransactions: vi.fn(),
  parseTransactionsWithAI: vi.fn(),
  transcribeVoiceNoteAction: vi.fn(),
}));

import { VoiceMicButton, VoiceMicUpsell, VoiceUpsellCard } from "@/components/app/voice-mic";
import { AiTransactionInput, footerPressFocusesNote } from "@/components/app/ai-transaction-input";
import { PlanProvider } from "@/components/app/upgrade-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { PersonalPlan } from "@/lib/plans";

/**
 * The composer's mic is on every plan. With voice entry it records on a hold;
 * without it a press opens an upsell card instead. Rendered on the server (no
 * DOM here), so these pin what's on the page and what a press is wired to.
 */

const LOCKED_LABEL = "Voice entry — available on Pro";

/** Every element in a rendered tree, depth first. */
function elements(node: React.ReactNode): React.ReactElement<Record<string, unknown>>[] {
  if (!React.isValidElement(node)) {
    return Array.isArray(node) ? node.flatMap(elements) : [];
  }
  const el = node as React.ReactElement<Record<string, unknown>>;
  return [el, ...elements(el.props.children as React.ReactNode)];
}

function textOf(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (React.isValidElement(node)) {
    return textOf((node.props as { children?: React.ReactNode }).children);
  }
  return "";
}

describe("VoiceMicUpsell", () => {
  it("is a labelled popover trigger, not a recorder", () => {
    const html = renderToStaticMarkup(
      React.createElement(VoiceMicUpsell, { planName: "Pro", onUpgrade: () => {} }),
    );
    expect(html).toContain(`aria-label="${LOCKED_LABEL}"`);
    // Radix's popover trigger: a press opens the card.
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-expanded="false"');
    // The recorder's toggle state and the tour's "hold the mic" stop are the
    // real mic's alone.
    expect(html).not.toContain("aria-pressed");
    expect(html).not.toContain('data-tour="voice"');
    expect(html).not.toContain("Hold to record");
  });

  it("can be disabled like the real mic (a parse in flight)", () => {
    const html = renderToStaticMarkup(
      React.createElement(VoiceMicUpsell, { planName: "Pro", onUpgrade: () => {}, disabled: true }),
    );
    expect(html).toMatch(/<button[^>]*disabled=""/);
  });

  it("differs from the recording mic, which holds to record", () => {
    const html = renderToStaticMarkup(
      React.createElement(VoiceMicButton, {
        state: "idle",
        level: 0,
        onStart: () => {},
        onStop: () => {},
      }),
    );
    expect(html).toContain("Hold to record a voice note");
    expect(html).toContain('aria-pressed="false"');
    expect(html).not.toContain("aria-haspopup");
  });
});

describe("VoiceUpsellCard", () => {
  it("names the plan, says what voice entry does, and offers the upgrade", () => {
    const html = renderToStaticMarkup(
      React.createElement(VoiceUpsellCard, { planName: "Pro", onUpgrade: () => {} }),
    );
    expect(html).toContain("Voice entry is on Pro");
    expect(html).toContain("say what you spent");
    expect(html).toMatch(/<button[^>]*>Upgrade<\/button>/);
  });

  it("calls onUpgrade from its Upgrade button", () => {
    const onUpgrade = vi.fn();
    const tree = VoiceUpsellCard({ planName: "Pro", onUpgrade });
    const upgrade = elements(tree).find(
      (el) => typeof el.props.onClick === "function" && textOf(el) === "Upgrade",
    );
    expect(upgrade).toBeDefined();
    (upgrade!.props.onClick as () => void)();
    expect(onUpgrade).toHaveBeenCalledTimes(1);
  });
});

describe("the AI composer's mic", () => {
  function renderComposer(voiceAllowed: boolean, density: "normal" | "compact" = "normal") {
    const plan: PersonalPlan = voiceAllowed ? "pro" : "free";
    const pane = React.createElement(AiTransactionInput, {
      mode: "ai",
      onModeChange: () => {},
      categories: [],
      tags: [],
      currency: "USD",
      today: "2026-12-11",
      profiles: [{ id: "p1", name: "Personal", icon: null }],
      activeProfileId: "p1",
      density,
      voiceLanguages: ["en"],
    });
    // The app layout's providers the pane reads: the plan, and the tooltips
    // compact density hangs its hints on.
    return renderToStaticMarkup(
      React.createElement(
        PlanProvider,
        { plan, readOnly: false, voiceAllowed, profileLevelAccess: false },
        React.createElement(TooltipProvider, null, pane),
      ),
    );
  }

  it.each(["normal", "compact"] as const)(
    "shows the locked mic without voice entry (%s)",
    (density) => {
      const html = renderComposer(false, density);
      expect(html).toContain(`aria-label="${LOCKED_LABEL}"`);
      expect(html).not.toContain("Hold to record a voice note");
    },
  );

  it.each(["normal", "compact"] as const)(
    "shows the recording mic with voice entry (%s)",
    (density) => {
      const html = renderComposer(true, density);
      expect(html).toContain("Hold to record a voice note");
      expect(html).not.toContain(LOCKED_LABEL);
    },
  );

  it("keeps the character count out of the note's way", () => {
    const html = renderComposer(false);
    // The count still describes the note.
    const describedBy = html.match(/<textarea[^>]*aria-describedby="([^"]+)"/)?.[1];
    expect(describedBy).toBeTruthy();
    const count = html.match(new RegExp(`<p id="${describedBy}"[^>]*>`))?.[0];
    expect(count).toBeTruthy();
    // In the footer row, not laid over the textarea — an overlay is what let
    // scrolled text run underneath it.
    expect(count).not.toMatch(/\babsolute\b/);
    // And the note reserves no overlay padding for it any more.
    const textarea = html.match(/<textarea[^>]*>/)?.[0] ?? "";
    expect(textarea).not.toMatch(/\bpb-10\b|\bpr-(11|12|20|24)\b/);
  });
});

describe("VoiceUpsellCard naming", () => {
  it("puts the ids the popover's aria-labelledby/-describedby point at on its title and text", () => {
    const html = renderToStaticMarkup(
      React.createElement(VoiceUpsellCard, {
        planName: "Pro",
        onUpgrade: () => {},
        titleId: "voice-title",
        descriptionId: "voice-desc",
      }),
    );
    expect(html).toMatch(/id="voice-title"[^>]*>Voice entry is on Pro</);
    expect(html).toMatch(/<p[^>]*id="voice-desc"/);
  });
});

describe("footerPressFocusesNote", () => {
  // Minimal stand-ins for DOM nodes: `contains` is the DOM tree, `closest`
  // finds an enclosing button. No DOM environment in this repo's unit tests.
  function node(opts: { inFooter: boolean; inButton: boolean }) {
    return { inFooter: opts.inFooter, closest: (sel: string) => (sel === "button" && opts.inButton ? {} : null) };
  }
  const footer = { contains: (n: unknown) => (n as { inFooter: boolean }).inFooter } as unknown as Node;

  it("focuses the note for a press on the footer's bare stretch", () => {
    expect(footerPressFocusesNote(footer, node({ inFooter: true, inButton: false }) as unknown as EventTarget)).toBe(true);
  });

  it("leaves the mic and send buttons their own clicks", () => {
    expect(footerPressFocusesNote(footer, node({ inFooter: true, inButton: true }) as unknown as EventTarget)).toBe(false);
  });

  it("ignores a press React bubbled up from a portal (the upsell card), so tapping the card doesn't close it", () => {
    expect(footerPressFocusesNote(footer, node({ inFooter: false, inButton: false }) as unknown as EventTarget)).toBe(false);
    expect(footerPressFocusesNote(footer, null)).toBe(false);
  });
});
