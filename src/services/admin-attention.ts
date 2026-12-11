import "server-only";
import { assertAdmin } from "@/lib/admin";
import { countFrom, type AdminTabCounts, type SeenStamps } from "@/lib/admin-attention";
import type { SessionUser } from "@/lib/auth";
import { countArrivals, countWaiting } from "@/services/attention-counts";

/**
 * The admin console's tab badges (`lib/admin-attention.ts` has the rules):
 * what's waiting in Feedback, Contact and Appeals, and what's new in Users,
 * Workspaces and Plans since this browser last opened them. Counts only —
 * nothing the privacy contract in `admin-monitor.ts` keeps out can reach
 * them. Site admins only (404 otherwise), checked here like every admin
 * service.
 */
export async function getAdminTabCounts(
  admin: Pick<SessionUser, "email">,
  seen: SeenStamps,
  now: number = Date.now(),
): Promise<AdminTabCounts> {
  assertAdmin(admin);
  const [waiting, arrivals] = await Promise.all([
    countWaiting(),
    countArrivals({
      users: countFrom(seen.users, now),
      workspaces: countFrom(seen.workspaces, now),
      plans: countFrom(seen.plans, now),
    }),
  ]);
  return { ...arrivals, ...waiting };
}
