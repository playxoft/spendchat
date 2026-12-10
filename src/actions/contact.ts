"use server";

/**
 * Site-admin contact-inbox actions (`/admin/contact`). Sending a message isn't
 * here: it's `POST /api/contact` (public, no account). Each service checks the
 * caller is a site admin itself (`assertAdmin` — anyone else gets 404
 * `not_found`); these only authenticate, log and refresh the pages.
 */

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { runAction, type ActionResult } from "@/lib/action-result";
import type { ContactStatus } from "@/lib/contact";
import * as contact from "@/services/contact";

/** The inbox and every message page under it. */
const INBOX_PATH = "/admin/contact";

/** New, replied, closed or spam. */
export async function adminSetContactStatus(id: string, status: ContactStatus): Promise<ActionResult> {
  const user = await requireUser();
  return runAction(
    "adminSetContactStatus",
    async () => {
      await contact.setContactStatus(user, id, status);
      revalidatePath(INBOX_PATH, "layout");
      return {};
    },
    { userId: user.id },
  );
}

/** Delete a message for good (audited). */
export async function adminDeleteContactMessage(id: string): Promise<ActionResult> {
  const user = await requireUser();
  return runAction(
    "adminDeleteContactMessage",
    async () => {
      await contact.deleteContactMessage(user, id);
      revalidatePath(INBOX_PATH, "layout");
      return {};
    },
    { userId: user.id },
  );
}
