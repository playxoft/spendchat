import type { Period } from "@/lib/pricing";
import type { StudentApplicationStatus } from "@/lib/students";
import { Badge } from "@/components/ui/badge";

export const STUDENT_PERIOD_LABEL: Record<Period, string> = {
  monthly: "Monthly",
  quarterly: "Every 3 months",
  yearly: "Yearly",
};

const STATUS: Record<StudentApplicationStatus, { label: string; variant: "default" | "secondary" | "outline" | "destructive" }> = {
  awaiting_email: { label: "Waiting for email", variant: "outline" },
  in_review: { label: "To check", variant: "default" },
  approved: { label: "Approved", variant: "secondary" },
  rejected: { label: "Turned down", variant: "destructive" },
  expired: { label: "Expired", variant: "outline" },
  withdrawn: { label: "Replaced", variant: "outline" },
};

/** An application's state; an approval with no admin says it was automatic. */
export function StudentStatusBadge({ status, automatic }: { status: StudentApplicationStatus; automatic?: boolean }) {
  const s = STATUS[status];
  return <Badge variant={s.variant}>{status === "approved" && automatic ? "Approved · automatic" : s.label}</Badge>;
}
