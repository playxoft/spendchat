import { Badge } from "@/components/ui/badge";
import { PlanBadge } from "@/components/app/plan-badge";
import type { PlanSource } from "@/lib/admin-monitor-rules";
import type { PersonalPlan } from "@/lib/plans";
import { cn } from "@/lib/utils";

/**
 * A workspace's plan at a glance in the admin console: the plan, where it
 * comes from (paid / given — nothing for plain Free) and a billing hold.
 * Neutral badges; only the hold borrows the destructive tone.
 */

const SOURCE_LABEL = { subscription: "Paid", grant: "Given", manual: "Set by hand" } as const;

const small = "h-4.5 px-1.5 text-[11px] leading-none";

export function WorkspacePlanBadges({
  plan,
  planSource,
  billingHold,
  className,
}: {
  plan: PersonalPlan;
  planSource: PlanSource;
  billingHold: boolean;
  className?: string;
}) {
  return (
    <span className={cn("inline-flex flex-wrap items-center gap-1", className)}>
      <PlanBadge plan={plan} />
      {planSource !== "free" ? (
        <Badge variant="outline" className={cn(small, "text-muted-foreground")}>
          {SOURCE_LABEL[planSource]}
        </Badge>
      ) : null}
      {billingHold ? (
        <Badge variant="destructive" className={small}>
          On hold
        </Badge>
      ) : null}
    </span>
  );
}
