"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Gift, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { adminGrantPlan, adminRevokeGrant } from "@/actions/admin";
import { PLAN_NAMES, type PersonalPlan } from "@/lib/plans";
import type { PaidPersonalPlan } from "@/lib/pricing";
import { shortId } from "@/lib/privacy-mask";
import { DURATION_PRESETS, durationDays, durationText, shortDate } from "@/components/app/admin/admin-format";

/**
 * Giving a workspace a plan and taking it back — shared by Plans (the account
 * search) and a workspace's side panel. A workspace is named by its short id,
 * never its name (a default one is "<name>'s Workspace").
 */

/** A `plan_grants` row as `services/admin.ts` returns it (structural — services are server-only). */
export type GrantView = {
  id: string;
  plan: PersonalPlan;
  source: "admin" | "code";
  note: string | null;
  endsAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  active: boolean;
};

/** What the grant dialog needs to know about the workspace. */
export type GrantTarget = {
  id: string;
  grants: GrantView[];
  /** The plan its live subscription pays for, if any — it keeps billing beside a grant. */
  subscriptionPlan: PersonalPlan | null;
};

function workspaceLabel(id: string): string {
  return `Workspace ${shortId(id)}`;
}

/** "Give a plan" and its dialog. */
export function GrantPlanButton({ workspace, size = "sm" }: { workspace: GrantTarget; size?: "sm" | "default" }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button size={size} variant="secondary" onClick={() => setOpen(true)}>
        <Gift className="size-4" /> Give a plan
      </Button>
      <GrantDialog open={open} onOpenChange={setOpen} workspace={workspace} />
    </>
  );
}

/** A workspace's running grants (each with Revoke), then the ended ones folded away. */
export function GrantList({ workspaceId, grants }: { workspaceId: string; grants: GrantView[] }) {
  const active = grants.filter((g) => g.active);
  const past = grants.filter((g) => !g.active);
  if (grants.length === 0) return null;
  return (
    <div className="space-y-2 text-sm">
      {active.length > 0 ? (
        <ul className="space-y-1">
          {active.map((g) => (
            <GrantLine key={g.id} g={g} workspaceId={workspaceId} />
          ))}
        </ul>
      ) : null}
      {past.length > 0 ? (
        <details className="text-muted-foreground">
          <summary className="cursor-pointer select-none text-xs">Earlier grants ({past.length})</summary>
          <ul className="mt-1 space-y-1 text-xs">
            {past.map((g) => (
              <li key={g.id}>
                {PLAN_NAMES[g.plan]} · {g.source === "code" ? "promo code" : "admin"} · {shortDate(g.createdAt)} →{" "}
                {g.revokedAt ? `revoked ${shortDate(g.revokedAt)}` : `ended ${shortDate(g.endsAt)}`}
                {g.note ? ` · ${g.note}` : ""}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function GrantLine({ g, workspaceId }: { g: GrantView; workspaceId: string }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [confirm, setConfirm] = React.useState(false);
  const label = workspaceLabel(workspaceId);
  function revoke() {
    startTransition(async () => {
      const res = await adminRevokeGrant(g.id);
      setConfirm(false);
      if (!res.ok) return void toast.error(res.error);
      toast.success(`${label} is on ${PLAN_NAMES[res.plan]} now`);
      router.refresh();
    });
  }
  return (
    <li className="flex flex-wrap items-center gap-2 rounded-md bg-muted/50 px-2 py-1.5">
      <Gift aria-hidden className="size-3.5 text-muted-foreground" />
      <span>
        <span className="font-medium">{PLAN_NAMES[g.plan]}</span> · {g.source === "code" ? "promo code" : "given by an admin"} ·{" "}
        {g.endsAt ? `until ${shortDate(g.endsAt)}` : "no end"}
        {g.note ? <span className="text-muted-foreground"> · {g.note}</span> : null}
      </span>
      <Button size="sm" variant="ghost" className="ml-auto h-7" disabled={pending} onClick={() => setConfirm(true)}>
        Revoke
      </Button>
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Revoke {PLAN_NAMES[g.plan]} for {label}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              The plan ends now. The workspace goes back to what it pays for (or Free). Nothing in it is deleted — over a
              limit, they just can&apos;t add more.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Keep it</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              onClick={(e) => {
                e.preventDefault();
                revoke();
              }}
            >
              {pending ? <Loader2 className="size-4 animate-spin" /> : null}
              Revoke
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}

function GrantDialog({
  open,
  onOpenChange,
  workspace,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspace: GrantTarget;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [plan, setPlan] = React.useState<PaidPersonalPlan>("pro");
  const [preset, setPreset] = React.useState<string>("365");
  const [custom, setCustom] = React.useState("60");
  const [note, setNote] = React.useState("");
  const days = durationDays(preset, custom);
  const invalid = days !== null && (!Number.isInteger(days) || days < 1 || days > 3650);
  const replaces = workspace.grants.find((g) => g.active && g.source === "admin");
  const label = workspaceLabel(workspace.id);

  function submit() {
    startTransition(async () => {
      const res = await adminGrantPlan({ workspaceId: workspace.id, plan, durationDays: days, note });
      if (!res.ok) return void toast.error(res.error);
      toast.success(`${label} has ${PLAN_NAMES[plan]}${res.endsAt ? ` until ${shortDate(res.endsAt)}` : " with no end"}`);
      setNote("");
      onOpenChange(false);
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Give {label} a plan</DialogTitle>
          <DialogDescription>
            Free, no card. Everyone in the workspace gets the plan&apos;s limits until it ends; then it goes back to what
            it pays for, and nothing is deleted.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor={`grant-plan-${workspace.id}`}>Plan</Label>
              <Select value={plan} onValueChange={(v) => setPlan(v as PaidPersonalPlan)}>
                <SelectTrigger id={`grant-plan-${workspace.id}`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="plus">Plus</SelectItem>
                  <SelectItem value="pro">Pro</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`grant-for-${workspace.id}`}>For</Label>
              <Select value={preset} onValueChange={setPreset}>
                <SelectTrigger id={`grant-for-${workspace.id}`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DURATION_PRESETS.map((p) => (
                    <SelectItem key={p.value} value={p.value}>
                      {p.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          {preset === "custom" ? (
            <div className="space-y-1.5">
              <Label htmlFor={`grant-days-${workspace.id}`}>Days</Label>
              <Input
                id={`grant-days-${workspace.id}`}
                type="number"
                min={1}
                max={3650}
                inputMode="numeric"
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                aria-invalid={invalid}
              />
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor={`grant-note-${workspace.id}`}>Note (only admins see it)</Label>
            <Textarea
              id={`grant-note-${workspace.id}`}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={500}
              rows={2}
              placeholder="Beta tester, support credit, partner…"
            />
          </div>
          <p className="rounded-lg bg-muted/50 px-3 py-2 text-muted-foreground text-sm">
            {PLAN_NAMES[plan]} · {durationText(invalid ? 0 : days)}
            {replaces ? ` — replaces the ${PLAN_NAMES[replaces.plan]} an admin gave earlier.` : "."}
            {workspace.subscriptionPlan
              ? ` They also pay for ${PLAN_NAMES[workspace.subscriptionPlan]}; that keeps billing — the workspace gets whichever plan is higher.`
              : ""}
          </p>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={pending || invalid}>
            {pending ? <Loader2 className="size-4 animate-spin" /> : null}
            Give {PLAN_NAMES[plan]}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
