"use server";

import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { runAction, type ActionResult } from "@/lib/action-result";
import type { AdminTabCounts } from "@/lib/admin-attention";
import { getAdminTabCounts } from "@/services/admin-attention";

const Stamp = z.number().finite().positive().optional();
const SeenInput = z.object({ users: Stamp, workspaces: Stamp, plans: Stamp });

/**
 * The admin nav's tab badges. `seen` is this browser's last-opened stamps
 * (`lib/admin-attention.ts`); anything malformed counts as "never opened",
 * i.e. nothing new. Site admins only — the service answers 404 to anyone
 * else. A read, asked about once a minute while the console is open.
 */
export async function adminTabCounts(seen: unknown): Promise<ActionResult<{ counts: AdminTabCounts }>> {
  const user = await requireUser();
  return runAction(
    "adminTabCounts",
    async () => {
      const parsed = SeenInput.safeParse(seen);
      return { counts: await getAdminTabCounts(user, parsed.success ? parsed.data : {}) };
    },
    { userId: user.id, rateLimit: "read" },
  );
}
