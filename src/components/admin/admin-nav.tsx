"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { adminTabCounts } from "@/actions/admin-attention";
import {
  ADMIN_SEEN_KEY,
  EMPTY_TAB_COUNTS,
  adminTabOf,
  badgeLabel,
  badgeText,
  parseSeenStamps,
  stampVisit,
  type AdminTabCounts,
  type AdminTabKey,
  type SeenStamps,
} from "@/lib/admin-attention";
import { cn } from "@/lib/utils";

/** The console's sections. Overview is exact-match; the rest also own their sub-pages. */
const ITEMS: readonly { href: string; label: string; badge?: AdminTabKey }[] = [
  { href: "/admin", label: "Overview" },
  { href: "/admin/users", label: "Users", badge: "users" },
  { href: "/admin/workspaces", label: "Workspaces", badge: "workspaces" },
  { href: "/admin/feedback", label: "Feedback", badge: "feedback" },
  { href: "/admin/contact", label: "Contact", badge: "contact" },
  { href: "/admin/appeals", label: "Appeals", badge: "appeals" },
  { href: "/admin/students", label: "Students", badge: "students" },
  { href: "/admin/plans", label: "Plans", badge: "plans" },
  { href: "/admin/codes", label: "Promo codes" },
  { href: "/admin/discounts", label: "Discount codes" },
  { href: "/admin/activity", label: "Activity" },
];

/** How often the badges ask again while the console is in view. */
const POLL_MS = 60_000;

function isActive(pathname: string, href: string): boolean {
  if (href === "/admin") return pathname === "/admin";
  return pathname === href || pathname.startsWith(`${href}/`);
}

function readStamps(): SeenStamps {
  try {
    return parseSeenStamps(window.localStorage.getItem(ADMIN_SEEN_KEY));
  } catch {
    return {};
  }
}

function writeStamps(stamps: SeenStamps): void {
  try {
    window.localStorage.setItem(ADMIN_SEEN_KEY, JSON.stringify(stamps));
  } catch {
    // Storage unavailable: the badges still count from "now" on each visit.
  }
}

/**
 * The admin console's tab row. One line that scrolls sideways on a phone; the
 * active tab is scrolled into view so a deep link to "Activity" doesn't leave
 * it off-screen.
 *
 * Tabs carry a count badge (`lib/admin-attention.ts`): what's waiting in
 * Feedback, Contact and Appeals, and what's new in Users, Workspaces and Plans
 * since this browser last opened them. Opening one of those clears its badge;
 * the waiting ones clear as items are handled. Asked on every tab change,
 * every minute while the page is in view, and when it comes back into view.
 */
export function AdminNav() {
  const pathname = usePathname();
  const activeRef = React.useRef<HTMLAnchorElement>(null);
  const [counts, setCounts] = React.useState<AdminTabCounts>(EMPTY_TAB_COUNTS);
  // Only the newest answer lands: a slow poll can't overwrite a fresher visit.
  const latest = React.useRef(0);

  const refresh = React.useCallback(async (visited: AdminTabKey | null) => {
    const stamps = stampVisit(readStamps(), visited, Date.now());
    writeStamps(stamps);
    const ticket = ++latest.current;
    const res = await adminTabCounts(stamps).catch(() => null);
    if (res?.ok && ticket === latest.current) setCounts(res.counts);
  }, []);

  React.useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [pathname]);

  React.useEffect(() => {
    void refresh(adminTabOf(pathname));
  }, [pathname, refresh]);

  React.useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") void refresh(null);
    };
    const timer = window.setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [refresh]);

  return (
    <nav aria-label="Admin sections" className="no-scrollbar -mx-4 flex gap-1 overflow-x-auto px-4">
      {ITEMS.map((item) => {
        const active = isActive(pathname, item.href);
        const n = item.badge ? counts[item.badge] : 0;
        const text = item.badge ? badgeText(n) : null;
        const spoken = item.badge ? badgeLabel(item.badge, n) : null;
        return (
          <Link
            key={item.href}
            ref={active ? activeRef : undefined}
            href={item.href}
            aria-current={active ? "page" : undefined}
            // Already on the tab: the path doesn't change, so mark it seen here.
            onClick={() => {
              if (active && item.badge) void refresh(item.badge);
            }}
            className={cn(
              "-mb-px inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm transition-colors outline-none focus-visible:bg-accent/60",
              active
                ? "border-foreground font-medium text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {item.label}
            {text && (
              <span
                aria-hidden
                className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] leading-none font-semibold text-primary-foreground tabular-nums"
              >
                {text}
              </span>
            )}
            {spoken && <span className="sr-only">, {spoken}</span>}
          </Link>
        );
      })}
    </nav>
  );
}
