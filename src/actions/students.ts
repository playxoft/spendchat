"use server";

/**
 * Student discount actions. Sending an application isn't here: it's
 * `POST /api/student/apply` (multipart, for the ID photo), and confirming the
 * email is `POST /api/student/confirm` (public, from the link). The admin ones
 * are checked inside the service (`assertAdmin` — anyone else gets 404).
 */

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { classifyStudentEmail, type StudentEmailKind } from "@/lib/academic-domains";
import { runAction, type ActionResult } from "@/lib/action-result";
import {
  approveStudentApplication,
  changeStudentCodePeriod,
  rejectStudentApplication,
  withdrawStudentApplication,
} from "@/services/student-applications";

const ADMIN_PATH = "/admin/students";
const STUDENT_PATH = "/app/student";

/**
 * Is this a college email we recognise? For the form's hint as they type —
 * the lists live on the server (half a megabyte the browser shouldn't load),
 * and `submitStudentApplication` decides again for itself.
 */
export async function checkStudentEmail(email: string): Promise<ActionResult<{ kind: StudentEmailKind }>> {
  const user = await requireUser();
  return runAction(
    "checkStudentEmail",
    async () => ({ kind: typeof email === "string" ? classifyStudentEmail(email.slice(0, 254)).kind : "invalid" }),
    { userId: user.id, rateLimit: "read" },
  );
}

/** Withdraw the application that's waiting, so a new one can be sent; its photo is deleted. */
export async function withdrawStudentApplicationAction(): Promise<ActionResult> {
  const user = await requireUser();
  return runAction(
    "withdrawStudentApplication",
    async () => {
      await withdrawStudentApplication(user.id);
      revalidatePath(STUDENT_PATH);
      return {};
    },
    { userId: user.id },
  );
}

/** Swap an unused student code for one on another billing period. */
export async function changeStudentCodePeriodAction(period: string): Promise<ActionResult> {
  const user = await requireUser();
  return runAction(
    "changeStudentCodePeriod",
    async () => {
      await changeStudentCodePeriod(user.id, { period });
      revalidatePath(STUDENT_PATH);
      return {};
    },
    { userId: user.id },
  );
}

/** Approve a waiting application: the code is made and emailed (audited). */
export async function adminApproveStudent(applicationId: string): Promise<ActionResult> {
  const user = await requireUser();
  return runAction(
    "adminApproveStudent",
    async () => {
      await approveStudentApplication(user, applicationId);
      revalidatePath(ADMIN_PATH);
      return {};
    },
    { userId: user.id },
  );
}

/** Turn a waiting application down, saying why (audited); the photo is deleted. */
export async function adminRejectStudent(
  applicationId: string,
  input: { reason: string; note?: string },
): Promise<ActionResult> {
  const user = await requireUser();
  return runAction(
    "adminRejectStudent",
    async () => {
      await rejectStudentApplication(user, applicationId, input);
      revalidatePath(ADMIN_PATH);
      return {};
    },
    { userId: user.id },
  );
}
