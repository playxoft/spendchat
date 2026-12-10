import "server-only";
import { notFound as notFoundPage } from "next/navigation";
import { getCurrentUser, type SessionUser } from "@/lib/auth";
import { notFound } from "@/lib/errors";

/**
 * Site admins — the people who run SpendChat, not a workspace's admins. They
 * reach the `/admin` console (monitoring, bans, feedback; give plans away,
 * make promo codes and provider discounts — the old `/app/admin` only
 * redirects there). Who they are is one Doppler value, `ADMIN_EMAILS`: a comma- or
 * space-separated list of addresses, matched case-insensitively against the
 * signed-in account's email. That email is always a *verified* one — every
 * session path refuses a token whose email isn't (`hasVerifiedEmail`) — so
 * signing up with someone's address doesn't make you them. Unset = nobody.
 *
 * To everyone else the admin area doesn't exist: pages 404, actions answer
 * 404 `not_found` — never a 403 that confirms there's something there.
 */

export function parseAdminEmails(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? "")
      .split(/[\s,]+/)
      .map((e) => e.trim().toLowerCase())
      .filter((e) => e.includes("@")),
  );
}

export function isAdminEmail(email: string | null | undefined, raw: string | undefined = process.env.ADMIN_EMAILS): boolean {
  if (!email) return false;
  return parseAdminEmails(raw).has(email.trim().toLowerCase());
}

/** Is the signed-in person a site admin? For showing the nav link. */
export async function viewerIsAdmin(): Promise<boolean> {
  const user = await getCurrentUser();
  return isAdminEmail(user?.email);
}

/** An admin page: the signed-in admin, or Next's 404 page. */
export async function requireAdminPage(): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user || !isAdminEmail(user.email)) notFoundPage();
  return user;
}

/** Inside an admin action or service: throws 404 `not_found` for anyone else. */
export function assertAdmin(user: Pick<SessionUser, "email">): void {
  if (!isAdminEmail(user.email)) throw notFound();
}
