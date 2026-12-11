import type { Metadata } from "next";
import { requireAdminPage } from "@/lib/admin";
import { PLAN_NAMES, type PersonalPlan } from "@/lib/plans";
import { getOverview } from "@/services/admin-monitor";
import {
  AdminPageHeader,
  AdminSection,
  StatTile,
  formatBytes,
  formatCount,
} from "@/components/admin/admin-ui";
import { SignupsChart, SignupsLegend } from "@/components/admin/signups-chart";

// The layout's title template doesn't reach a page in its own segment.
export const metadata: Metadata = { title: { absolute: "Overview · Admin" } };

const PLANS: PersonalPlan[] = ["free", "plus", "pro"];

function share(part: number, whole: number): string | undefined {
  if (whole <= 0) return undefined;
  return `${Math.round((part / whole) * 100)}% of all`;
}

function Grid({ children }: { children: React.ReactNode }) {
  return <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">{children}</div>;
}

/**
 * How SpendChat is doing, in counts: people, workspaces and plans, usage, and
 * feedback waiting to be read — plus 30 days of signups. Counts and dates
 * only; nothing here identifies anyone or says anything about their money.
 */
export default async function AdminOverviewPage() {
  const user = await requireAdminPage();
  const o = await getOverview(user);
  const { users: u, workspaces: w, usage, feedback } = o;

  const signups30 = o.signupsByDay.reduce((n, d) => n + d.signups, 0);
  const activated30 = o.signupsByDay.reduce((n, d) => n + d.activated, 0);

  return (
    <div className="space-y-8">
      <AdminPageHeader title="Overview" description="Counts and dates only — what people spend and record stays out of the console." />

      <AdminSection title="People">
        <Grid>
          <StatTile label="Accounts" value={formatCount(u.total)} />
          <StatTile label="New, 24 hours" value={formatCount(u.new24h)} />
          <StatTile label="New, 7 days" value={formatCount(u.new7d)} />
          <StatTile label="New, 30 days" value={formatCount(u.new30d)} />
          <StatTile label="Active, 7 days" value={formatCount(u.active7d)} hint={share(u.active7d, u.total)} />
          <StatTile label="Active, 30 days" value={formatCount(u.active30d)} hint={share(u.active30d, u.total)} />
          <StatTile label="Onboarded" value={formatCount(u.onboarded)} hint={share(u.onboarded, u.total)} />
          <StatTile
            label="Banned"
            value={formatCount(u.banned)}
            href={u.banned > 0 ? "/admin/users?filter=banned" : undefined}
          />
        </Grid>
      </AdminSection>

      <AdminSection title="Signups, last 30 days" actions={<SignupsLegend />}>
        <div className="space-y-3 rounded-xl border bg-card p-4">
          <p className="text-sm text-muted-foreground tabular-nums">
            <span className="font-medium text-foreground">{formatCount(signups30)}</span> signups ·{" "}
            <span className="font-medium text-foreground">{formatCount(activated30)}</span> activated
            {signups30 > 0 ? ` (${Math.round((activated30 / signups30) * 100)}%)` : ""} — activated means at least one
            transaction. UTC days.
          </p>
          <SignupsChart days={o.signupsByDay} />
          <details className="text-sm">
            <summary className="cursor-pointer select-none text-xs text-muted-foreground hover:text-foreground">
              Show as a table
            </summary>
            <div className="mt-2 max-h-72 overflow-y-auto rounded-lg border">
              <table className="w-full text-xs tabular-nums">
                <thead className="sticky top-0 bg-card text-muted-foreground">
                  <tr className="border-b">
                    <th scope="col" className="px-3 py-1.5 text-left font-medium">Day (UTC)</th>
                    <th scope="col" className="px-3 py-1.5 text-right font-medium">Signups</th>
                    <th scope="col" className="px-3 py-1.5 text-right font-medium">Activated</th>
                  </tr>
                </thead>
                <tbody>
                  {[...o.signupsByDay].reverse().map((d) => (
                    <tr key={d.day} className="border-b last:border-0">
                      <td className="px-3 py-1">{d.day}</td>
                      <td className="px-3 py-1 text-right">{formatCount(d.signups)}</td>
                      <td className="px-3 py-1 text-right">{formatCount(d.activated)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </div>
      </AdminSection>

      <AdminSection title="Workspaces">
        <Grid>
          <StatTile label="Workspaces" value={formatCount(w.total)} href="/admin/workspaces" />
          {PLANS.map((p) => (
            <StatTile
              key={p}
              label={`On ${PLAN_NAMES[p]}`}
              value={formatCount(w.byPlan[p] ?? 0)}
              hint={share(w.byPlan[p] ?? 0, w.total)}
              href={`/admin/workspaces?plan=${p}`}
            />
          ))}
          {/* Each counts the rows of the list it opens: paying subscriptions, and plans given away running now. */}
          <StatTile label="Subscribed" value={formatCount(w.subscribed)} hint="Paying subscriptions" href="/admin/plans" />
          <StatTile
            label="Given away"
            value={formatCount(w.granted)}
            hint="Admin or promo-code plans running now"
            href="/admin/plans?tab=given"
          />
          <StatTile label="On billing hold" value={formatCount(w.onHold)} hint="View-only now — not counting a grace still running" />
        </Grid>
      </AdminSection>

      <AdminSection title="Usage">
        <Grid>
          <StatTile
            label="Transactions"
            value={formatCount(usage.transactions)}
            hint={`${formatCount(usage.transactions7d)} in the last 7 days`}
          />
          <StatTile
            label="AI actions this month"
            value={formatCount(usage.aiActionsThisMonth)}
            hint="From monthly allowances, UTC month — top-ups not counted"
          />
          <StatTile label="Storage" value={formatBytes(usage.storageBytes)} hint="Files, attachments, invoices" />
          <StatTile label="Files" value={formatCount(usage.files)} />
          <StatTile label="Split groups" value={formatCount(usage.splitGroups)} />
          <StatTile label="Invoices" value={formatCount(usage.invoices)} />
        </Grid>
      </AdminSection>

      <AdminSection title="Feedback">
        <Grid>
          <StatTile
            label="New feedback"
            value={formatCount(feedback.new)}
            hint={`${formatCount(feedback.total)} in all`}
            href="/admin/feedback?status=new"
          />
        </Grid>
      </AdminSection>
    </div>
  );
}
