"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  ADMIN_VIEW_PARAM,
  adminViewHref,
  parseAdminView,
  sameAdminView,
  type AdminView,
  type AdminViewKind,
} from "@/lib/admin-view";

/**
 * Links that open an account, a workspace, an appeal, a contact message or a
 * feedback message in the console's side panel — on the page that's open, by
 * swapping `?view=` and keeping every other param (`lib/admin-view.ts`). A
 * soft navigation that doesn't scroll, so the list stays exactly where it was.
 */

/** The panel open now, from the URL; null when there's none. */
export function useAdminView(): AdminView | null {
  const params = useSearchParams();
  return parseAdminView(params?.get(ADMIN_VIEW_PARAM));
}

/** This page with `view` set to `view` — or, for null, with the panel closed. */
export function useAdminViewHref(view: AdminView | null): string {
  const pathname = usePathname() ?? "/admin";
  const params = useSearchParams();
  return adminViewHref(pathname, params?.toString() ?? "", view);
}

export function AdminViewLink({
  kind,
  id,
  className,
  title,
  children,
  "aria-label": ariaLabel,
}: {
  kind: AdminViewKind;
  id: string;
  className?: string;
  title?: string;
  children: React.ReactNode;
  "aria-label"?: string;
}) {
  const view = { kind, id };
  const href = useAdminViewHref(view);
  const current = sameAdminView(useAdminView(), view);
  return (
    <Link
      href={href}
      scroll={false}
      // The target is this same page; a prefetch would only re-run its queries.
      prefetch={false}
      aria-current={current ? "true" : undefined}
      aria-label={ariaLabel}
      title={title}
      className={className}
    >
      {children}
    </Link>
  );
}
