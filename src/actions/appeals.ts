"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { runAction, type ActionResult } from "@/lib/action-result";
import * as appeals from "@/services/appeals";
import type { AppealReplyResult, ReplyToAppealInput } from "@/services/appeals";

/**
 * The site admin's answer to an appeal (`/admin/appeals?view=appeal:<id>`): the reply is
 * emailed and, for a restore, the ban lifted (`services/appeals.ts`, which
 * checks the caller is a site admin — anyone else gets 404). Sending an appeal
 * isn't here: a suspended person has no session, so that's `POST /api/appeal`.
 */

/** Reply to an appeal: keep the suspension, restore the account, or restore it with a warning. */
export async function adminReplyToAppeal(input: ReplyToAppealInput): Promise<ActionResult<AppealReplyResult>> {
  const user = await requireUser();
  return runAction(
    "adminReplyToAppeal",
    async () => {
      const res = await appeals.replyToAppeal(user, input);
      // The appeal list and page, the account's page and the activity list all change.
      revalidatePath("/admin", "layout");
      return res;
    },
    { userId: user.id },
  );
}
