/**
 * What each `admin_audit_log.action` reads as in the console — the one map
 * both audit views use (the Activity / workspace table and a person's list).
 * The keys are what the services write (`audit(…)` in `services/admin.ts`,
 * `admin-bans.ts`, `appeals.ts`, `feedback.ts`, `contact.ts`, `student-applications.ts`); an action
 * with no label here still shows, spelled out from its key (`auditActionLabel`).
 */
export const AUDIT_ACTION_LABEL: Readonly<Record<string, string>> = {
  grant_plan: "Gave a plan",
  revoke_grant: "Revoked a plan",
  create_promo_code: "Made a promo code",
  disable_promo_code: "Disabled a promo code",
  create_discount: "Made a discount code",
  delete_discount: "Deleted a discount code",
  "user.ban": "Suspended the account",
  "user.unban": "Restored the account",
  "user.warn": "Sent a warning",
  "user.notice_sent": "Sent a new suspension notice",
  "user.notice_resend": "Resent the suspension notice",
  "user.firebase_sync": "Re-synced the Firebase login",
  "appeal.reply": "Answered an appeal",
  delete_feedback: "Deleted feedback",
  delete_contact_message: "Deleted a contact message",
  "student.approve": "Approved a student discount",
  "student.reject": "Turned down a student discount",
};

/** The label for `action`, or — for one without — its key spelled out ("plan.grant" → "Plan grant"). */
export function auditActionLabel(action: string): string {
  if (Object.hasOwn(AUDIT_ACTION_LABEL, action)) return AUDIT_ACTION_LABEL[action]!;
  const words = action.replace(/[._]+/g, " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : action;
}
