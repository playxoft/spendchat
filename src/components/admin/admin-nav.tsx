"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

/** The console's sections. Overview is exact-match; the rest also own their sub-pages. */
const ITEMS = [
  { href: "/admin", label: "Overview" },
  { href: "/admin/users", label: "Users" },
  { href: "/admin/workspaces", label: "Workspaces" },
  { href: "/admin/feedback", label: "Feedback" },
  { href: "/admin/contact", label: "Contact" },
  { href: "/admin/appeals", label: "Appeals" },
  { href: "/admin/plans", label: "Plans" },
  { href: "/admin/codes", label: "Promo codes" },
  { href: "/admin/discounts", label: "Discount codes" },
  { href: "/admin/activity", label: "Activity" },
] as const;

function isActive(pathname: string, href: string): boolean {
  if (href === "/admin") return pathname === "/admin";
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * The admin console's tab row. One line that scrolls sideways on a phone; the
 * active tab is scrolled into view so a deep link to "Activity" doesn't leave
 * it off-screen.
 */
export function AdminNav() {
  const pathname = usePathname();
  const activeRef = React.useRef<HTMLAnchorElement>(null);

  React.useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [pathname]);

  return (
    <nav aria-label="Admin sections" className="no-scrollbar -mx-4 flex gap-1 overflow-x-auto px-4">
      {ITEMS.map((item) => {
        const active = isActive(pathname, item.href);
        return (
          <Link
            key={item.href}
            ref={active ? activeRef : undefined}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "-mb-px shrink-0 border-b-2 px-3 py-2.5 text-sm transition-colors outline-none focus-visible:bg-accent/60",
              active
                ? "border-foreground font-medium text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
