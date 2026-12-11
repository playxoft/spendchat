"use client";

import Link from "next/link";
import { X } from "lucide-react";
import { useAdminViewHref } from "./view-link";

/**
 * The console's side panel: fixed to the right edge, full height, over the
 * sticky header (z-30) and under dialogs and popovers (z-50+), so a dialog
 * opened from the panel shows as it does anywhere else. It isn't a modal —
 * no overlay, no focus trap, and a click outside does nothing: the list beside
 * it stays usable, and clicking another row swaps what's in here. It overlays
 * the page rather than squeezing it, so the list keeps its width. Only the X
 * (a link that drops `?view=`) closes it. Full width on a phone.
 */
export function AdminPanelFrame({ label, children }: { label: string; children: React.ReactNode }) {
  const closeHref = useAdminViewHref(null);
  return (
    <aside
      aria-label={label}
      className="fixed inset-y-0 right-0 z-40 flex w-[min(32rem,100vw)] flex-col border-l bg-background shadow-2xl"
    >
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
        <span className="min-w-0 truncate text-xs font-medium uppercase tracking-wide text-muted-foreground">
          {label}
        </span>
        <Link
          href={closeHref}
          scroll={false}
          prefetch={false}
          aria-label="Close panel"
          title="Close"
          className="ml-auto inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <X aria-hidden className="size-4" />
        </Link>
      </div>
      <div className="@container min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">{children}</div>
    </aside>
  );
}
