"use client";

import { useRouter } from "next/navigation";
import { sameAdminView, type AdminView } from "@/lib/admin-view";
import { cn } from "@/lib/utils";
import { useAdminView, useAdminViewHref } from "./view-link";

/**
 * A table row that opens `view` in the console's side panel when clicked
 * anywhere that isn't already a link or a control (⌘/Ctrl-click opens the same
 * page, panel open, in a new tab). The row the panel shows is marked selected.
 * The row's first cell should still carry a real `<AdminViewLink>` to the same
 * place — that's the keyboard and screen-reader path; this only widens the
 * mouse target.
 */
export function ClickableRow({
  view,
  as: Tag = "tr",
  className,
  children,
}: {
  view: AdminView;
  /** `li` for the side panel's compact lists. */
  as?: "tr" | "li";
  className?: string;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const href = useAdminViewHref(view);
  const selected = sameAdminView(useAdminView(), view);
  return (
    <Tag
      data-selected={selected || undefined}
      className={cn(
        "cursor-pointer transition-colors hover:bg-muted/50 data-[selected]:bg-muted data-[selected]:hover:bg-muted",
        className,
      )}
      onClick={(e: React.MouseEvent<HTMLElement>) => {
        // A click in a dialog opened from the row is portalled out of it, but React still bubbles it here.
        if (!e.currentTarget.contains(e.target as Node)) return;
        if ((e.target as HTMLElement).closest("a,button,input,select,textarea,summary,label")) return;
        // Selecting text in a cell isn't a click on the row.
        if (window.getSelection()?.toString()) return;
        if (e.metaKey || e.ctrlKey) window.open(href, "_blank", "noopener");
        else router.push(href, { scroll: false });
      }}
    >
      {children}
    </Tag>
  );
}
