"use server";

/**
 * Site-admin feedback actions (`/admin/feedback`). Submitting feedback is not
 * here: it's `POST /api/feedback` (multipart, for the screenshot). Each service
 * checks the caller is a site admin itself (`assertAdmin` — anyone else gets
 * 404 `not_found`); these only authenticate, log and refresh the page.
 */

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { runAction, type ActionResult } from "@/lib/action-result";
import * as feedback from "@/services/feedback";
import type { FeedbackStatus } from "@/services/feedback";

const FEEDBACK_PATH = "/admin/feedback";

/** Mark seen, resolve, or reopen (`new`). */
export async function adminSetFeedbackStatus(
  feedbackId: string,
  status: FeedbackStatus,
): Promise<ActionResult> {
  const user = await requireUser();
  return runAction(
    "adminSetFeedbackStatus",
    async () => {
      await feedback.setFeedbackStatus(user, feedbackId, status);
      revalidatePath(FEEDBACK_PATH);
      return {};
    },
    { userId: user.id },
  );
}

/** Delete a message and its screenshot (audited). */
export async function adminDeleteFeedback(feedbackId: string): Promise<ActionResult> {
  const user = await requireUser();
  return runAction(
    "adminDeleteFeedback",
    async () => {
      await feedback.deleteFeedback(user, feedbackId);
      revalidatePath(FEEDBACK_PATH);
      return {};
    },
    { userId: user.id },
  );
}
