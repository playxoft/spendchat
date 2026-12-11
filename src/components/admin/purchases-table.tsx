import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PlanBadge } from "@/components/app/plan-badge";
import type { PurchaseState } from "@/lib/admin-monitor-rules";
import { PLAN_NAMES } from "@/lib/plans";
import type { Period } from "@/lib/pricing";
import { shortId } from "@/lib/privacy-mask";
import { cn } from "@/lib/utils";
import type { AdminGivenPlanRow, AdminPerson, AdminPurchaseRow } from "@/services/admin-monitor";
import { ClickableRow } from "./clickable-row";
import { CopyId } from "./copy-id";
import { formatCount, formatDate, personEmail, personName } from "./admin-ui";
import { AdminViewLink } from "./view-link";

/**
 * Plans → Purchased and Plans → Given away. Server-rendered. A purchase is
 * its buyer (email and name — a row opens them in the side panel), its
 * workspace (short id — never its name; opens the workspace's panel), and the
 * subscription's plan, period, status, dates and how many charges went
 * through; a given plan is its workspace (a row opens its panel), plan, source
 * and dates.
 * Nothing here is an amount: the service never sends one.
 */

const num = "text-right tabular-nums";
/** Columns that matter less on a phone; the table scrolls sideways for the rest. */
const wide = "hidden md:table-cell";
const tag = "h-4.5 px-1.5 text-[11px] leading-none";
/** Something to look at, not a verdict — the console's amber, as on the people list. */
const signal = `${tag} border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400`;
const link = "underline-offset-4 outline-none hover:underline focus-visible:underline";
const sub = "text-[11px] text-muted-foreground";

const PERIOD_NAME: Record<Period, string> = { monthly: "Monthly", quarterly: "Every 3 months", yearly: "Yearly" };

const STATE: Record<PurchaseState, { label: string; className: string; variant: "outline" | "secondary" | "destructive" }> = {
  active: { label: "Active", variant: "secondary", className: tag },
  trialing: { label: "Trialing", variant: "outline", className: tag },
  cancelling: { label: "Cancelling", variant: "outline", className: signal },
  failing: { label: "Payment failing", variant: "outline", className: signal },
  on_hold: { label: "On hold", variant: "destructive", className: tag },
  pending: { label: "Pending payment", variant: "outline", className: cn(tag, "text-muted-foreground") },
  paused: { label: "Paused", variant: "outline", className: cn(tag, "text-muted-foreground") },
  ended: { label: "Ended", variant: "outline", className: cn(tag, "text-muted-foreground") },
  void: { label: "Void", variant: "outline", className: cn(tag, "text-muted-foreground") },
};

/**
 * Every `void_reason` billing writes: the webhook (`billing-webhook.ts` —
 * duplicate, unearned_trial, workspace_gone, buyer_gone) and a new checkout
 * replacing a stale one (`billing.ts` — stale_pending).
 */
const VOID_REASON: Record<string, string> = {
  duplicate: "Duplicate",
  unearned_trial: "Trial nobody granted",
  stale_pending: "Replaced unpaid checkout",
  workspace_gone: "Paid after its workspace was deleted",
  buyer_gone: "Paid after its buyer's account was deleted",
};

/** A void reason's label; one we don't know yet reads as itself, made readable. */
function voidReasonLabel(reason: string | null): string {
  if (!reason) return "Void";
  if (Object.hasOwn(VOID_REASON, reason)) return VOID_REASON[reason]!;
  const words = reason.replace(/[_-]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Void";
}

const LIVE_STATES: ReadonlySet<PurchaseState> = new Set(["active", "trialing", "cancelling", "failing", "on_hold", "pending", "paused"]);

/** The line under a state: the date that matters for it. */
function stateDetail(r: AdminPurchaseRow): string | null {
  switch (r.state) {
    case "trialing":
      return `Trial ends ${formatDate(r.trialEndsAt)}`;
    case "cancelling":
      return `Ends ${formatDate(r.nextBillingDate)}`;
    case "failing":
    case "on_hold":
      return r.paymentFailedAt ? `Since ${formatDate(r.paymentFailedAt)}` : null;
    case "pending":
      return "Not paid yet";
    case "ended":
      return r.endedAt ? `${r.status} · ${formatDate(r.endedAt)}` : r.status;
    case "void":
      return `${voidReasonLabel(r.voidReason)} · ${formatDate(r.voidedAt)}`;
    default:
      return null;
  }
}

function PurchaseStatus({ r }: { r: AdminPurchaseRow }) {
  const s = STATE[r.state];
  const detail = stateDetail(r);
  const live = LIVE_STATES.has(r.state);
  return (
    <>
      <span className="inline-flex flex-wrap items-center gap-1">
        <Badge variant={s.variant} className={s.className} title={`The provider's status: ${r.status}`}>
          {s.label}
        </Badge>
        {/* Void, but not cancelled at the provider yet — it can still charge, and what it took is refunded by hand. */}
        {r.voidStillLive ? (
          <Badge
            variant="outline"
            className={signal}
            title="Our cancellation hasn't gone through yet — check it in the provider's dashboard and refund by hand"
          >
            Still {r.status.replace(/_/g, " ")} at provider
          </Badge>
        ) : null}
        {/* What the one-word state doesn't already say. */}
        {r.inTrial && r.state !== "trialing" ? (
          <Badge variant="outline" className={tag} title={`Trial ends ${formatDate(r.trialEndsAt)}`}>
            Trial
          </Badge>
        ) : null}
        {live && r.cancelAtPeriodEnd && r.state !== "cancelling" ? (
          <Badge variant="outline" className={signal} title={`Ends ${formatDate(r.nextBillingDate)}`}>
            Won&apos;t renew
          </Badge>
        ) : null}
      </span>
      {detail ? <div className={sub}>{detail}</div> : null}
    </>
  );
}

function BannedBadge({ bannedAt }: { bannedAt: string | null }) {
  return bannedAt ? (
    <Badge variant="destructive" className={tag} title={`Banned ${formatDate(bannedAt)}`}>
      Banned
    </Badge>
  ) : null;
}

/** A person's email (opening their side panel), a banned badge, and their name · short id below. */
function PersonCell({ p, gone = "Deleted account" }: { p: AdminPerson | null; gone?: string }) {
  if (!p) return <span className="text-muted-foreground italic">{gone}</span>;
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        <AdminViewLink kind="user" id={p.id} className={`break-all font-medium ${link}`}>
          {personEmail(p.email)}
        </AdminViewLink>
        <BannedBadge bannedAt={p.bannedAt} />
      </div>
      <div className={sub}>
        <span>{personName(p.name)}</span>
        <span aria-hidden> · </span>
        <span className="font-mono" title={p.id}>
          {shortId(p.id)}
        </span>
      </div>
    </>
  );
}

function WorkspaceLink({ id, exists = true }: { id: string; exists?: boolean }) {
  return exists ? (
    <AdminViewLink kind="workspace" id={id} className={`font-mono font-medium ${link}`} title={id}>
      {shortId(id)}
    </AdminViewLink>
  ) : (
    <span className="font-mono text-muted-foreground" title={`${id} — deleted`}>
      {shortId(id)} <span className="font-sans text-[11px] italic">deleted</span>
    </span>
  );
}

export function PurchasesTable({ rows }: { rows: AdminPurchaseRow[] }) {
  return (
    <div className="rounded-xl border">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="pl-3">Buyer</TableHead>
            <TableHead title="The workspace it pays for, by id, and the plan it's on now">Workspace</TableHead>
            <TableHead>Plan</TableHead>
            <TableHead>Status</TableHead>
            <TableHead title="First paid for (or, if it never was, when it was opened)">Started</TableHead>
            <TableHead>Next renewal</TableHead>
            <TableHead className={wide} title="A downgrade waiting for the renewal">
              Scheduled
            </TableHead>
            <TableHead
              className={num}
              title="Charges that went through, renewals included — not a trial's $0 start or one refunded in full. A count, never an amount"
            >
              Paid charges
            </TableHead>
            <TableHead className={cn(wide, "pr-3")} title="The provider's subscription id — to look it up in its dashboard">
              Subscription id
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => {
            const cells = (
              <>
                <TableCell className="max-w-64 pl-3">
                  <PersonCell p={r.buyer} />
                </TableCell>
                <TableCell>
                  <WorkspaceLink id={r.workspaceId} exists={r.workspaceExists} />
                  {r.workspacePlan ? (
                    <div className="mt-0.5 flex flex-wrap items-center gap-1">
                      <span className={sub}>Now</span>
                      <PlanBadge plan={r.workspacePlan} />
                      {r.grantedPlan !== "free" ? (
                        <Badge
                          variant="outline"
                          className={cn(tag, "text-muted-foreground")}
                          title="It also has a plan given away (admin or promo code) — the workspace gets the higher of the two"
                        >
                          Given {PLAN_NAMES[r.grantedPlan]}
                        </Badge>
                      ) : null}
                      {r.billingHold ? (
                        <Badge
                          variant="destructive"
                          className={tag}
                          title={r.billingHold === "dispute" ? "View-only: a disputed payment" : "View-only: a renewal that finally failed"}
                        >
                          On hold
                        </Badge>
                      ) : null}
                    </div>
                  ) : null}
                </TableCell>
                <TableCell>
                  <PlanBadge plan={r.plan} />
                  <div className={sub}>{PERIOD_NAME[r.period]}</div>
                </TableCell>
                <TableCell className="min-w-36">
                  <PurchaseStatus r={r} />
                </TableCell>
                <TableCell className="tabular-nums whitespace-nowrap">
                  {formatDate(r.startedAt)}
                  {r.trialDays > 0 ? <div className={sub}>{formatCount(r.trialDays)}-day trial</div> : null}
                </TableCell>
                <TableCell className="tabular-nums whitespace-nowrap">
                  {!LIVE_STATES.has(r.state) ? (
                    <span className="text-muted-foreground">—</span>
                  ) : r.cancelAtPeriodEnd ? (
                    <span className="text-muted-foreground" title={`Ends ${formatDate(r.nextBillingDate)}`}>
                      Won&apos;t renew
                    </span>
                  ) : (
                    formatDate(r.nextBillingDate)
                  )}
                </TableCell>
                <TableCell className={cn(wide, "whitespace-nowrap")}>
                  {r.scheduled ? (
                    <>
                      <span className="inline-flex items-center gap-1">
                        <span aria-hidden className="text-muted-foreground">→</span>
                        <PlanBadge plan={r.scheduled.plan} />
                        {r.scheduled.period ? <span className={sub}>{PERIOD_NAME[r.scheduled.period]}</span> : null}
                      </span>
                      <div className={sub}>on {formatDate(r.scheduled.at)}</div>
                    </>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
                <TableCell className={num}>
                  <div>{formatCount(r.payments)}</div>
                  {r.disputed ? (
                    <Badge
                      variant="destructive"
                      className={tag}
                      title={r.disputeStatus ? `Dispute status: ${r.disputeStatus}` : "A payment was disputed"}
                    >
                      Disputed
                    </Badge>
                  ) : null}
                </TableCell>
                <TableCell className={cn(wide, "pr-3")}>
                  <CopyId id={r.subscriptionId} label="Copy the provider's subscription id" className="whitespace-nowrap" />
                </TableCell>
              </>
            );
            // A row opens the buyer in the side panel; with the account gone there's nothing to open.
            return r.buyer ? (
              <ClickableRow key={r.id} view={{ kind: "user", id: r.buyer.id }} className="border-b">
                {cells}
              </ClickableRow>
            ) : (
              <TableRow key={r.id}>{cells}</TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

export function GivenPlansTable({ rows }: { rows: AdminGivenPlanRow[] }) {
  return (
    <div className="rounded-xl border">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="pl-3" title="By id, with its owner">
              Workspace
            </TableHead>
            <TableHead>Plan</TableHead>
            <TableHead>Source</TableHead>
            <TableHead title="The site admin who gave it, or the person who redeemed the code">By</TableHead>
            <TableHead>Given</TableHead>
            <TableHead>Ends</TableHead>
            <TableHead className={cn(wide, "pr-3")} title="The admin's own note — only admins see it">
              Note
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((g) => {
            return (
              <ClickableRow key={g.id} view={{ kind: "workspace", id: g.workspaceId }} className="border-b">
                <TableCell className="max-w-64 pl-3">
                  <WorkspaceLink id={g.workspaceId} />
                  <div className={cn(sub, "break-all")}>
                    {g.owner ? (
                      <AdminViewLink kind="user" id={g.owner.id} className={link}>
                        {personEmail(g.owner.email)}
                      </AdminViewLink>
                    ) : (
                      "—"
                    )}
                  </div>
                </TableCell>
                <TableCell>
                  <PlanBadge plan={g.plan} />
                  {g.paidPlan !== "free" ? (
                    <div className={sub} title="It also pays for a plan — the workspace gets the higher of the two">
                      Also pays for {PLAN_NAMES[g.paidPlan]}
                    </div>
                  ) : null}
                </TableCell>
                <TableCell className="whitespace-nowrap">{g.source === "code" ? "Promo code" : "Admin"}</TableCell>
                <TableCell className="max-w-64">
                  {g.source === "code" ? (
                    <PersonCell p={g.redeemedBy} />
                  ) : g.grantedBy ? (
                    <AdminViewLink kind="user" id={g.grantedBy.id} className={`break-all ${link}`}>
                      {personEmail(g.grantedBy.email)}
                    </AdminViewLink>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
                <TableCell className="tabular-nums whitespace-nowrap">{formatDate(g.createdAt)}</TableCell>
                <TableCell className="tabular-nums whitespace-nowrap">
                  {g.endsAt ? formatDate(g.endsAt) : <span className="text-muted-foreground">No end</span>}
                </TableCell>
                <TableCell className={cn(wide, "max-w-56 pr-3")}>
                  {g.note ? (
                    <span className="block truncate text-muted-foreground" title={g.note}>
                      {g.note}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
              </ClickableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
