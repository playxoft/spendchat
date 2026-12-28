"use client";

import * as React from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Copy text that's still on its way (a connection URL the server unseals on
 * request). Safari only lets a page write the clipboard inside the click, so
 * where `ClipboardItem` takes a promise the write starts at once and fills in
 * when the text arrives; elsewhere it waits, then writes.
 */
export async function copyWhenReady(text: Promise<string | null>): Promise<boolean> {
  try {
    if (typeof ClipboardItem !== "undefined" && "write" in navigator.clipboard) {
      const blob = text.then((t) => {
        if (t === null) throw new Error("nothing to copy");
        return new Blob([t], { type: "text/plain" });
      });
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
      return true;
    }
    const value = await text;
    if (value === null) return false;
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

export function useCopied(): [boolean, () => void] {
  const [copied, setCopied] = React.useState(false);
  React.useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(t);
  }, [copied]);
  return [copied, () => setCopied(true)];
}

/** A block of text to paste somewhere (a URL, a command, a config file), with a copy button. */
export function CopyBlock({
  value,
  label,
  multiline = false,
  className,
}: {
  value: string;
  /** What the copy button says it copies, for screen readers ("Copy command"). */
  label: string;
  multiline?: boolean;
  className?: string;
}) {
  const [copied, markCopied] = useCopied();
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      markCopied();
    } catch {
      toast.error("Couldn't copy — select the text and copy it by hand.");
    }
  }
  return (
    <div className={cn("relative min-w-0 rounded-lg border bg-muted/40", className)}>
      {/* Long URLs and config lines wrap inside the box — never widen the dialog
          or need a sideways scroll. `multiline` only keeps the indentation. */}
      <pre
        className={cn(
          "px-3 py-2.5 pr-11 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]",
          multiline && "[tab-size:2]",
        )}
      >
        <code className="select-all">{value}</code>
      </pre>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={copy}
        aria-label={copied ? "Copied" : label}
        title={copied ? "Copied" : label}
        className="absolute top-1.5 right-1.5 text-muted-foreground hover:text-foreground"
      >
        {copied ? <Check aria-hidden className="text-emerald-600" /> : <Copy aria-hidden />}
      </Button>
    </div>
  );
}
