"use client";

import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";

/**
 * A table row that opens `href` when clicked anywhere that isn't already a
 * link or a control (⌘/Ctrl-click opens a new tab). The row's first cell
 * should still carry a real `<Link>` to the same place — that's the keyboard
 * and screen-reader path; this only widens the mouse target.
 */
export function ClickableRow({
  href,
  className,
  children,
}: {
  href: string;
  className?: string;
  children: React.ReactNode;
}) {
  const router = useRouter();
  return (
    <tr
      className={cn("cursor-pointer transition-colors hover:bg-muted/50", className)}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("a,button,input,select,textarea,summary,label")) return;
        // Selecting text in a cell isn't a click on the row.
        if (window.getSelection()?.toString()) return;
        if (e.metaKey || e.ctrlKey) window.open(href, "_blank", "noopener");
        else router.push(href);
      }}
    >
      {children}
    </tr>
  );
}
