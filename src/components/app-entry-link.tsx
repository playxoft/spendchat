import Link from "next/link";
import type { ComponentProps } from "react";
import { isAppPath } from "@/lib/app-entry";

/**
 * `<Link>` for a page outside the app that may link into it: a plain `<a>`
 * (a full page load) when `href` is in the app, so the app's own
 * Permissions-Policy applies there — see `lib/app-entry.ts`. Anything else is
 * an ordinary `<Link>`. Works under `Button asChild`.
 */
export function AppEntryLink({ href, prefetch, ...props }: ComponentProps<typeof Link> & { href: string }) {
  if (isAppPath(href)) return <a href={href} {...props} />;
  return <Link href={href} prefetch={prefetch} {...props} />;
}
