import { UserRound } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PLAN_NAMES, type PersonalPlan } from "@/lib/plans";
import { PERIOD_LABEL, type Period } from "@/lib/pricing";
import { shortId } from "@/lib/privacy-mask";
import { GrantList, GrantPlanButton, type GrantView } from "@/components/admin/grant-controls";
import { AdminViewLink } from "@/components/admin/view-link";
import { PlanBadge } from "../plan-badge";
import { personEmail, personName } from "@/components/admin/admin-ui";
import { shortDate } from "./admin-format";

/**
 * Plans → search results: each account (email, name, id) with its workspaces
 * (short id), their plans, what they pay for and what was given to them. The
 * shape `searchAccounts` returns, kept structural — services are server-only.
 * No workspace names or amounts: the service doesn't send them.
 */
type Workspace = {
  id: string;
  plan: PersonalPlan;
  role: "owner" | "admin" | "editor" | "viewer";
  ownerId: string;
  ownerEmail: string | null;
  ownerName: string | null;
  subscription: { plan: PersonalPlan; period: Period; status: string } | null;
  grants: GrantView[];
};
type Account = { id: string; email: string | null; name: string | null; createdAt: string; workspaces: Workspace[] };

const link = "underline-offset-4 hover:underline";

export function AdminAccounts({ accounts }: { accounts: Account[] }) {
  if (accounts.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No account matches. Search takes part of an email or a name (at least 2 characters), a whole email address, or
        a full account or workspace id.
      </p>
    );
  }
  return (
    <div className="space-y-4">
      {accounts.map((a) => (
        <Card key={a.id}>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2 text-base">
              <UserRound aria-hidden className="size-4" />
              <AdminViewLink kind="user" id={a.id} className={`break-all ${link}`}>
                {personEmail(a.email)}
              </AdminViewLink>
            </CardTitle>
            <CardDescription>
              {personName(a.name)} · Joined {shortDate(a.createdAt)} ·{" "}
              <span className="font-mono text-xs break-all">{a.id}</span>
            </CardDescription>
          </CardHeader>
          <CardContent>
            {a.workspaces.length === 0 ? (
              <p className="text-sm text-muted-foreground">Not in any workspace.</p>
            ) : (
              <ul className="divide-y rounded-lg border">
                {a.workspaces.map((w) => (
                  <WorkspaceRow key={w.id} w={w} />
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function WorkspaceRow({ w }: { w: Workspace }) {
  return (
    <li className="space-y-2 px-3 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <AdminViewLink kind="workspace" id={w.id} className={`font-mono font-medium ${link}`} title={w.id}>
          {shortId(w.id)}
        </AdminViewLink>
        <PlanBadge plan={w.plan} />
        <Badge variant="outline" className="h-4.5 px-1.5 text-[11px] leading-none">
          {w.role}
        </Badge>
        <span className="ml-auto">
          <GrantPlanButton
            workspace={{ id: w.id, grants: w.grants, subscriptionPlan: w.subscription?.plan ?? null }}
          />
        </span>
      </div>
      <p className="text-muted-foreground">
        {w.role === "owner" ? (
          "Their own workspace"
        ) : (
          <>
            Owned by{" "}
            <AdminViewLink kind="user" id={w.ownerId} className={`break-all ${link}`}>
              {personEmail(w.ownerEmail)}
            </AdminViewLink>
            {w.ownerName ? ` (${personName(w.ownerName)})` : ""}
          </>
        )}
        {" · "}
        {w.subscription
          ? `Pays for ${PLAN_NAMES[w.subscription.plan]} · ${PERIOD_LABEL[w.subscription.period].toggle} (${w.subscription.status})`
          : "Pays for nothing"}
      </p>
      <GrantList workspaceId={w.id} grants={w.grants} />
    </li>
  );
}
