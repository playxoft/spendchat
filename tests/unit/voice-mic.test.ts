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

import { VoiceMicButton } from "@/components/app/voice-mic";
import { AiTransactionInput, footerPressFocusesNote } from "@/components/app/ai-transaction-input";
import { NoteCharCount } from "@/components/app/note-char-count";
import { PlanProvider } from "@/components/app/upgrade-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PERSONAL_PLANS, type PersonalPlan } from "@/lib/plans";

/**
 * Voice entry is on every plan: the composer's mic records on a hold whatever
 * the workspace's plan. Rendered on the server (no DOM here), so these pin
 * what's on the page.
 */

describe("VoiceMicButton", () => {
  it("holds to record", () => {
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
    expect(html).toContain('data-tour="voice"');
    expect(html).not.toContain("aria-haspopup");
  });
});

describe("the AI composer's mic", () => {
  function renderComposer(plan: PersonalPlan, density: "normal" | "compact" = "normal") {
    const pane = React.createElement(AiTransactionInput, {
      mode: "ai",
      onModeChange: () => {},
      categories: [],
      tags: [],
      currency: "USD",
      today: "2026-12-14",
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
        { plan, readOnly: false, profileLevelAccess: false },
        React.createElement(TooltipProvider, null, pane),
      ),
    );
  }

  for (const plan of PERSONAL_PLANS) {
    it.each(["normal", "compact"] as const)(`records on ${plan} (%s)`, (density) => {
      const html = renderComposer(plan, density);
      expect(html).toContain("Hold to record a voice note");
      expect(html).not.toMatch(/available on|Voice entry is on|Upgrade/);
    });
  }

  it("teaches the hold on every plan", () => {
    expect(renderComposer("free")).toMatch(/Type or hold.*to speak/);
  });

  it("keeps the character count out of the note's way", () => {
    const html = renderComposer("free");
    // The count still describes the note.
    const describedBy = html.match(/<textarea[^>]*aria-describedby="([^"]+)"/)?.[1];
    expect(describedBy).toBeTruthy();
    const count = html.match(new RegExp(`<p id="${describedBy}"[^>]*>`))?.[0];
    expect(count).toBeTruthy();
    // In the footer row, not laid over the textarea — an overlay is what let
    // scrolled text run underneath it.
    expect(count).not.toMatch(/\babsolute\b/);
    const textarea = html.match(/<textarea[^>]*>/)?.[0] ?? "";
    expect(textarea).not.toMatch(/\bpb-10\b|\bpr-(11|12|20|24)\b/);
    // A typed note on Free is capped at Free's length.
    expect(textarea).toContain('maxLength="1000"');
  });
});

describe("NoteCharCount", () => {
  const render = (props: { length: number; plan: PersonalPlan; source?: "typed" | "voice" }) =>
    renderToStaticMarkup(React.createElement(NoteCharCount, { id: "c", ...props }));

  it("counts a typed note against the plan's cap and names the roomier plan when full", () => {
    const html = render({ length: 1000, plan: "free" });
    expect(html).toContain("1,000 / 1,000");
    expect(html).toContain("Plus allows 2,000");
  });

  it("counts a dictated note against the dictated cap, on any plan, with no upgrade to name", () => {
    expect(render({ length: 1800, plan: "free", source: "voice" })).toContain("1,800 / 3,000");
    const full = render({ length: 3000, plan: "free", source: "voice" });
    expect(full).toContain("3,000 / 3,000");
    expect(full).not.toContain("allows");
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

  it("ignores a press React bubbled up from a portal", () => {
    expect(footerPressFocusesNote(footer, node({ inFooter: false, inButton: false }) as unknown as EventTarget)).toBe(false);
    expect(footerPressFocusesNote(footer, null)).toBe(false);
  });
});
