"use client";

import * as React from "react";
import { Check, Copy } from "lucide-react";
import { trackEvent } from "@/lib/analytics";
import { cn } from "@/lib/utils";

/**
 * The address itself, shown beside a `mailto:` button for when that button
 * does nothing — a browser with no mail app set up (webmail users, most
 * Windows and Chromebook machines) ignores `mailto:` silently. The address is
 * plain, selectable text in the server HTML, and the button copies it.
 */
export function EmailFallback({
  email,
  location,
  className,
}: {
  email: string;
  /** Where on the page, for the copy event. */
  location: string;
  className?: string;
}) {
  const [copied, setCopied] = React.useState(false);

  React.useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(t);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(email);
      setCopied(true);
      trackEvent("copy_email", { location });
    } catch {
      // Clipboard blocked: the address is still there to select by hand.
    }
  }

  return (
    <p className={cn("flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-muted-foreground", className)}>
      <span>Email button not opening? Write to</span>
      <span className="inline-flex items-center gap-1">
        <a
          href={`mailto:${email}`}
          className="font-medium text-foreground underline-offset-4 select-all hover:underline"
        >
          {email}
        </a>
        <button
          type="button"
          onClick={copy}
          aria-label={copied ? "Email address copied" : "Copy email address"}
          className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          {copied ? <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="size-3.5" />}
        </button>
      </span>
    </p>
  );
}
