"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check, Copy, Loader2, Ticket } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { adminCreatePromoCode, adminDisablePromoCode } from "@/actions/admin";
import { PLAN_NAMES, type PersonalPlan } from "@/lib/plans";
import type { PaidPersonalPlan } from "@/lib/pricing";
import { DURATION_PRESETS, durationDays, durationText, shortDate } from "./admin-format";

/** The shape `listPromoCodes` returns. */
type Code = {
  id: string;
  hint: string;
  plan: PersonalPlan;
  durationDays: number | null;
  maxRedemptions: number;
  redemptions: number;
  expiresAt: string | null;
  note: string | null;
  state: "active" | "disabled" | "expired" | "used_up";
  createdAt: string;
};

const STATE_LABEL: Record<Code["state"], string> = {
  active: "Active",
  disabled: "Disabled",
  expired: "Expired",
  used_up: "Used up",
};

/**
 * Promo codes: redeemed in Settings → Billing → "Have a code?", they give the
 * redeemer's workspace a plan for a while — no card, no payment provider. Only
 * a hash is stored, so a new code is shown once, right after it's made.
 */
export function AdminCodes({ codes }: { codes: Code[] }) {
  return (
    <div className="space-y-6">
      <CreateCode />
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Codes</CardTitle>
          <CardDescription>Disabling a code stops new redemptions; plans it already gave run on.</CardDescription>
        </CardHeader>
        <CardContent>
          {codes.length === 0 ? (
            <p className="text-sm text-muted-foreground">No codes yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-muted-foreground">
                  <tr className="border-b">
                    <th className="py-2 pr-3 font-medium">Code</th>
                    <th className="py-2 pr-3 font-medium">Gives</th>
                    <th className="py-2 pr-3 font-medium">Used</th>
                    <th className="py-2 pr-3 font-medium">Redeem by</th>
                    <th className="py-2 pr-3 font-medium">Status</th>
                    <th className="py-2 pr-3 font-medium">Note</th>
                    <th className="py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {codes.map((c) => (
                    <CodeRow key={c.id} c={c} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function CodeRow({ c }: { c: Code }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  function disable() {
    startTransition(async () => {
      const res = await adminDisablePromoCode(c.id);
      if (!res.ok) return void toast.error(res.error);
      toast.success(`${c.hint} is disabled`);
      router.refresh();
    });
  }
  return (
    <tr className="align-top">
      <td className="py-2 pr-3 font-mono">{c.hint}</td>
      <td className="whitespace-nowrap py-2 pr-3">
        {PLAN_NAMES[c.plan]} · {durationText(c.durationDays)}
      </td>
      <td className="whitespace-nowrap py-2 pr-3 tabular-nums">
        {c.redemptions.toLocaleString("en-US")} / {c.maxRedemptions.toLocaleString("en-US")}
      </td>
      <td className="whitespace-nowrap py-2 pr-3">{c.expiresAt ? shortDate(new Date(new Date(c.expiresAt).getTime() - 1).toISOString()) : "—"}</td>
      <td className="py-2 pr-3">
        <Badge variant="outline" className={c.state === "active" ? "border-emerald-600/30 text-emerald-700 dark:text-emerald-400" : ""}>
          {STATE_LABEL[c.state]}
        </Badge>
      </td>
      <td className="max-w-56 py-2 pr-3 text-muted-foreground">{c.note ?? ""}</td>
      <td className="py-2 text-right">
        {c.state === "active" ? (
          <Button size="sm" variant="ghost" className="h-7" disabled={pending} onClick={disable}>
            Disable
          </Button>
        ) : null}
      </td>
    </tr>
  );
}

function CreateCode() {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [code, setCode] = React.useState("");
  const [plan, setPlan] = React.useState<PaidPersonalPlan>("plus");
  const [preset, setPreset] = React.useState<string>("90");
  const [custom, setCustom] = React.useState("60");
  const [uses, setUses] = React.useState("100");
  const [lastDay, setLastDay] = React.useState("");
  const [note, setNote] = React.useState("");
  const [made, setMade] = React.useState<string | null>(null);
  const [copied, setCopied] = React.useState(false);
  const days = durationDays(preset, custom);
  const maxRedemptions = Number.parseInt(uses, 10);
  const invalid =
    (days !== null && (!Number.isInteger(days) || days < 1 || days > 3650)) ||
    !Number.isInteger(maxRedemptions) ||
    maxRedemptions < 1;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const res = await adminCreatePromoCode({
        code: code.trim() || undefined,
        plan,
        durationDays: days,
        maxRedemptions,
        lastDay: lastDay || null,
        note,
      });
      if (!res.ok) return void toast.error(res.error);
      setMade(res.code);
      setCopied(false);
      setCode("");
      setNote("");
      router.refresh();
    });
  }

  async function copy() {
    if (!made) return;
    try {
      await navigator.clipboard.writeText(made);
      setCopied(true);
    } catch {
      toast.error("Couldn't copy — select the code and copy it by hand.");
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Ticket aria-hidden className="size-4" /> New promo code
        </CardTitle>
        <CardDescription>
          No card needed to redeem. One use per workspace and per person; only a workspace admin can redeem, and not for a
          workspace that already pays.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {made ? (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-emerald-600/30 bg-emerald-600/5 px-3 py-2.5">
            <span className="font-mono text-base tracking-wide">{made}</span>
            <Button size="sm" variant="secondary" onClick={copy}>
              {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
              {copied ? "Copied" : "Copy"}
            </Button>
            <span className="text-xs text-muted-foreground">
              Copy it now — it&apos;s stored only as a hash, so this is the last time it&apos;s shown.
            </span>
          </div>
        ) : null}
        <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="code-text">Code</Label>
            <Input
              id="code-text"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="Leave empty for a random one"
              maxLength={40}
              autoComplete="off"
              spellCheck={false}
              className="font-mono uppercase placeholder:font-sans placeholder:normal-case"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="code-plan">Plan</Label>
            <Select value={plan} onValueChange={(v) => setPlan(v as PaidPersonalPlan)}>
              <SelectTrigger id="code-plan" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="plus">Plus</SelectItem>
                <SelectItem value="pro">Pro</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="code-for">Plan runs for</Label>
            <Select value={preset} onValueChange={setPreset}>
              <SelectTrigger id="code-for" className="w-full">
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
          {preset === "custom" ? (
            <div className="space-y-1.5">
              <Label htmlFor="code-days">Days</Label>
              <Input
                id="code-days"
                type="number"
                min={1}
                max={3650}
                inputMode="numeric"
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
              />
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="code-uses">Uses allowed</Label>
            <Input
              id="code-uses"
              type="number"
              min={1}
              max={100000}
              inputMode="numeric"
              value={uses}
              onChange={(e) => setUses(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="code-last-day">Redeem by (optional, UTC)</Label>
            <Input id="code-last-day" type="date" value={lastDay} onChange={(e) => setLastDay(e.target.value)} />
          </div>
          <div className="space-y-1.5 sm:col-span-2 lg:col-span-3">
            <Label htmlFor="code-note">Note (only admins see it)</Label>
            <Input
              id="code-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={500}
              placeholder="Product Hunt launch, a partner, a newsletter…"
            />
          </div>
          <div className="sm:col-span-2 lg:col-span-3">
            <Button type="submit" disabled={pending || invalid}>
              {pending ? <Loader2 className="size-4 animate-spin" /> : null}
              Make code
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
