"use client";

import { useIsMac } from "@/hooks/use-shortcut";
import { describeShortcut, formatShortcutKeys } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

/**
 * Render a keyboard-shortcut hint, localized to the platform (⌘ on macOS,
 * Ctrl on Windows/Linux).
 *
 * The chips themselves are decorative and hidden from assistive tech — the
 * glyphs are for the eye, and a screen reader announcing "up arrowhead" helps
 * nobody (see `formatShortcutKeys`). That's the right default beside a control
 * that already has an accessible name.
 *
 * **It is the wrong default in running prose.** "Press ⌘↵ to send" read aloud
 * becomes "Press to send" — the sentence loses its subject. Pass `describe`
 * there and the chip is followed by a visually-hidden "Cmd + Enter", so the
 * spoken sentence says what the visible one does.
 */
export function Kbd({
  combo,
  className,
  describe = false,
  size = "default",
}: {
  combo: string;
  className?: string;
  /** Also emit the combo in words, `sr-only`. Use wherever the chip is part of a sentence. */
  describe?: boolean;
  /** `sm` is the sidebar's: 20px, one step down, so its rows read as names first. */
  size?: "default" | "sm";
}) {
  const sm = size === "sm";
  const isMac = useIsMac();
  const keys = formatShortcutKeys(combo, isMac);
  if (keys.length === 0) return null;

  return (
    <>
      {/* `data-slot="kbd"` is what `TooltipContent` styles against when a hint
          carries a shortcut chip (it tightens its right padding to suit). */}
      {/* One chip for the whole combo — "⇧1", not "⇧" and "1" side by side:
          half the width in the sidebar's tight rows, and it reads as one
          shortcut rather than two keys. */}
      <kbd
        data-slot="kbd"
        className={cn(
          "inline-flex items-center justify-center gap-0.5 rounded border border-foreground/30 bg-muted leading-none font-semibold text-foreground shadow-[0_1px_0_var(--border)]",
          sm ? "h-5 min-w-5 px-1" : "h-[22px] min-w-[22px] px-1.5",
          className,
        )}
        aria-hidden="true"
      >
        {keys.map((k, i) => {
          // Symbol glyphs (⇧ ⌘ ⌥ ⌃ ↵ `) render visually tiny next to letters, so
          // give them a noticeably larger font than alphanumeric keys.
          const isSymbol = /^[^A-Za-z0-9]$/.test(k);
          return (
            <span
              key={`${k}-${i}`}
              className={isSymbol ? (sm ? "text-sm" : "text-base") : sm ? "text-[11px]" : "text-xs"}
            >
              {k}
            </span>
          );
        })}
      </kbd>
      {describe ? <span className="sr-only">{describeShortcut(combo, isMac)}</span> : null}
    </>
  );
}
