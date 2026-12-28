"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { CreditCard, GraduationCap, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { adminCreateDiscount, adminDeleteDiscount } from "@/actions/admin";
import { describeSkus, type Discount } from "@/lib/discounts";
import { pct as formatPct, studentDiscount, studentDiscountCycles, type PaidPersonalPlan, type Period } from "@/lib/pricing";
import { shortDate } from "./admin-format";
import { STUDENT_PROOF_LABEL, STUDENT_RECORD_YEARS, type StudentProof } from "@/lib/students";
import type { StudentRecord } from "@/services/students";

const PLANS: { id: PaidPersonalPlan; label: string }[] = [
  { id: "plus", label: "Plus" },
  { id: "pro", label: "Pro" },
];
const PERIODS: { id: Period; label: string }[] = [
  { id: "monthly", label: "Monthly" },
  { id: "quarterly", label: "Every 3 months" },
  { id: "yearly", label: "Yearly" },
];

/**
 * Discount codes at the payment provider: typed on its checkout, they take a
 * percentage off a plan for some billing periods — **the card is still
 * taken**, and renewals bill full price once the periods run out. For a plan
 * with no card at all, use a promo code instead.
 */
export function AdminDiscounts({
  discounts,
  error,
  students = [],
}: {
  discounts: Discount[] | null;
  error: string | null;
  students?: StudentRecord[];
}) {
  return (
    <div className="space-y-6">
      <CreateDiscount />
      <StudentRecords students={students} />
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Our discount codes</CardTitle>
          <CardDescription>
            Read live from the payment provider. Deleting one stops new checkouts using it; plans already on it keep it.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {error ? (
            <p className="text-sm text-destructive">Couldn&apos;t load them: {error}</p>
          ) : !discounts || discounts.length === 0 ? (
            <p className="text-sm text-muted-foreground">No discount codes yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-muted-foreground">
                  <tr className="border-b">
                    <th className="py-2 pr-3 font-medium">Code</th>
                    <th className="py-2 pr-3 font-medium">Off</th>
                    <th className="py-2 pr-3 font-medium">Plans</th>
                    <th className="py-2 pr-3 font-medium">Used</th>
                    <th className="py-2 pr-3 font-medium">Expires</th>
                    <th className="py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {discounts.map((d) => (
                    <DiscountRow key={d.id} d={d} />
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

function DiscountRow({ d }: { d: Discount }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  function remove() {
    startTransition(async () => {
      const res = await adminDeleteDiscount(d.id);
      if (!res.ok) return void toast.error(res.error);
      toast.success(`${d.code} is deleted`);
      router.refresh();
    });
  }
  return (
    <tr className="align-top">
      <td className="py-2 pr-3">
        <span className="font-mono">{d.code}</span>
        {d.name ? <span className="block text-xs text-muted-foreground">{d.name}</span> : null}
      </td>
      <td className="whitespace-nowrap py-2 pr-3">
        {d.percent}% · {d.cycles == null ? "every renewal" : d.cycles === 1 ? "first period" : `first ${d.cycles} periods`}
      </td>
      <td className="py-2 pr-3 text-muted-foreground">{describeSkus(d.skus) || "—"}</td>
      <td className="whitespace-nowrap py-2 pr-3 tabular-nums">
        {d.used}
        {d.usageLimit != null ? ` / ${d.usageLimit}` : ""}
      </td>
      <td className="whitespace-nowrap py-2 pr-3">{shortDate(d.expiresAt)}</td>
      <td className="py-2 text-right">
        <Button size="sm" variant="ghost" className="h-7" disabled={pending} onClick={remove}>
          Delete
        </Button>
      </td>
    </tr>
  );
}

function CreateDiscount() {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [code, setCode] = React.useState("");
  const [name, setName] = React.useState("");
  const [percent, setPercent] = React.useState("100");
  const [cycles, setCycles] = React.useState("3");
  const [everyRenewal, setEveryRenewal] = React.useState(false);
  const [plans, setPlans] = React.useState<PaidPersonalPlan[]>(["plus", "pro"]);
  const [periods, setPeriods] = React.useState<Period[]>(["monthly"]);
  const [usageLimit, setUsageLimit] = React.useState("");
  const [lastDay, setLastDay] = React.useState("");
  // A student's code: who it's for, recorded so it stays one per person.
  const [student, setStudent] = React.useState<{ email: string; accountEmail: string; proof: StudentProof } | null>(null);
  const pct = Number.parseInt(percent, 10);
  const cyc = Number.parseInt(cycles, 10);
  const limit = usageLimit.trim() ? Number.parseInt(usageLimit, 10) : null;
  const invalid =
    !(pct >= 1 && pct <= 100) ||
    (!everyRenewal && !(cyc >= 1 && cyc <= 36)) ||
    plans.length === 0 ||
    periods.length === 0 ||
    (limit !== null && !(limit >= 1)) ||
    (student !== null && (!student.email.trim() || limit !== 1));

  function toggle<T>(list: T[], item: T, on: boolean): T[] {
    return on ? [...new Set([...list, item])] : list.filter((x) => x !== item);
  }

  /**
   * The student discount for one billing period: today's rate (40% from
   * 1 January 2027), one year of periods, Plus and Pro, one use. A provider
   * code has a single period count, so each length gets its own code.
   */
  function studentPreset(period: Period) {
    setPercent(String(Math.round(studentDiscount() * 100)));
    setCycles(String(studentDiscountCycles(period)));
    setEveryRenewal(false);
    setPlans(["plus", "pro"]);
    setPeriods([period]);
    setUsageLimit("1");
    setName("Student");
    setStudent((s) => s ?? { email: "", accountEmail: "", proof: "college_email" });
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const res = await adminCreateDiscount({
        code: code.trim() || undefined,
        name,
        percent: pct,
        cycles: everyRenewal ? null : cyc,
        plans,
        periods,
        usageLimit: limit,
        lastDay: lastDay || null,
        student: student
          ? { email: student.email, accountEmail: student.accountEmail || undefined, proof: student.proof }
          : undefined,
      });
      if (!res.ok) return void toast.error(res.error);
      toast.success(
        student
          ? `Student code ${res.discount.code} is ready and ${student.email.trim()} is recorded`
          : `Discount code ${res.discount.code} is ready`,
      );
      setCode("");
      setName("");
      setStudent(null);
      router.refresh();
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <CreditCard aria-hidden className="size-4" /> New discount code (card required)
        </CardTitle>
        <CardDescription>
          Made at the payment provider and typed on its checkout. 100% off for 3 monthly periods = 3 months free, then it
          bills the card. A period is a month on monthly, three on quarterly, a year on yearly.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed px-3 py-2.5">
          <GraduationCap aria-hidden className="size-4 text-muted-foreground" />
          <span className="text-sm">
            Student · {formatPct(studentDiscount())} off for a year, one use
          </span>
          <span className="text-xs text-muted-foreground">Fill the form for:</span>
          <div className="flex flex-wrap gap-1.5">
            {PERIODS.map((p) => (
              <Button key={p.id} type="button" size="sm" variant="outline" className="h-7" onClick={() => studentPreset(p.id)}>
                {p.label} · {studentDiscountCycles(p.id)}×
              </Button>
            ))}
          </div>
        </div>
        {student ? (
          <fieldset className="space-y-3 rounded-lg border bg-muted/30 p-3">
            <legend className="flex w-full items-center justify-between gap-2 px-1 text-sm font-medium">
              <span className="flex items-center gap-2">
                <GraduationCap aria-hidden className="size-4" /> Student (recorded, one per person)
              </span>
            </legend>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="stu-email">Email they proved it from</Label>
                <Input
                  id="stu-email"
                  type="email"
                  value={student.email}
                  onChange={(e) => setStudent({ ...student, email: e.target.value })}
                  placeholder="name@college.edu"
                  autoComplete="off"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="stu-account">SpendChat account email (if different)</Label>
                <Input
                  id="stu-account"
                  type="email"
                  value={student.accountEmail}
                  onChange={(e) => setStudent({ ...student, accountEmail: e.target.value })}
                  placeholder="Optional"
                  autoComplete="off"
                />
              </div>
              <fieldset className="space-y-1.5">
                <legend className="text-sm font-medium">Proof</legend>
                <div className="flex flex-wrap gap-4 pt-1">
                  {(Object.keys(STUDENT_PROOF_LABEL) as StudentProof[]).map((p) => (
                    <label key={p} className="flex items-center gap-2 text-sm">
                      <input
                        type="radio"
                        name="stu-proof"
                        checked={student.proof === p}
                        onChange={() => setStudent({ ...student, proof: p })}
                      />
                      {STUDENT_PROOF_LABEL[p]}
                    </label>
                  ))}
                </div>
              </fieldset>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>
                Refused if either address already got it. Delete their ID photo from the inbox once checked (within 30
                days); the record keeps only the addresses, for {STUDENT_RECORD_YEARS} years.
              </span>
              <Button type="button" size="sm" variant="ghost" className="h-7" onClick={() => setStudent(null)}>
                Not a student code
              </Button>
            </div>
          </fieldset>
        ) : null}
        <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="disc-code">Code</Label>
            <Input
              id="disc-code"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="Empty = random"
              maxLength={16}
              autoComplete="off"
              spellCheck={false}
              className="font-mono placeholder:font-sans"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="disc-percent">Percent off</Label>
            <Input
              id="disc-percent"
              type="number"
              min={1}
              max={100}
              inputMode="numeric"
              value={percent}
              onChange={(e) => setPercent(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="disc-cycles">For how many periods</Label>
            <div className="flex items-center gap-3">
              <Input
                id="disc-cycles"
                type="number"
                min={1}
                max={36}
                inputMode="numeric"
                value={cycles}
                disabled={everyRenewal}
                onChange={(e) => setCycles(e.target.value)}
                className="w-24"
              />
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={everyRenewal} onCheckedChange={(v) => setEveryRenewal(v === true)} />
                Every renewal
              </label>
            </div>
          </div>
          <fieldset className="space-y-1.5">
            <legend className="text-sm font-medium">Plans</legend>
            <div className="flex flex-wrap gap-4 pt-1">
              {PLANS.map((p) => (
                <label key={p.id} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={plans.includes(p.id)}
                    onCheckedChange={(v) => setPlans((l) => toggle(l, p.id, v === true))}
                  />
                  {p.label}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="space-y-1.5">
            <legend className="text-sm font-medium">Billing periods</legend>
            <div className="flex flex-wrap gap-4 pt-1">
              {PERIODS.map((p) => (
                <label key={p.id} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={periods.includes(p.id)}
                    onCheckedChange={(v) => setPeriods((l) => toggle(l, p.id, v === true))}
                  />
                  {p.label}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="space-y-1.5">
            <Label htmlFor="disc-limit">Uses allowed (optional)</Label>
            <Input
              id="disc-limit"
              type="number"
              min={1}
              inputMode="numeric"
              value={usageLimit}
              onChange={(e) => setUsageLimit(e.target.value)}
              placeholder="No limit"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="disc-last-day">Last day (optional, UTC)</Label>
            <Input id="disc-last-day" type="date" value={lastDay} onChange={(e) => setLastDay(e.target.value)} />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="disc-name">Name (optional)</Label>
            <Input id="disc-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} placeholder="Launch week" />
          </div>
          <div className="sm:col-span-2 lg:col-span-3">
            <Button type="submit" disabled={pending || invalid}>
              {pending ? <Loader2 className="size-4 animate-spin" /> : null}
              Make discount code
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

/** Every student discount given — what keeps it one per person (`student_verifications`). */
function StudentRecords({ students }: { students: StudentRecord[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <GraduationCap aria-hidden className="size-4" /> Students recorded
        </CardTitle>
        <CardDescription>
          Every student code made with the Student preset, newest first. A new code for either address is refused. Kept{" "}
          {STUDENT_RECORD_YEARS} years, even after the account is deleted.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {students.length === 0 ? (
          <p className="text-sm text-muted-foreground">No students recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr className="border-b">
                  <th className="py-2 pr-3 font-medium">Proved from</th>
                  <th className="py-2 pr-3 font-medium">Account email</th>
                  <th className="py-2 pr-3 font-medium">Proof</th>
                  <th className="py-2 pr-3 font-medium">Off</th>
                  <th className="py-2 pr-3 font-medium">Recorded</th>
                </tr>
              </thead>
              <tbody>
                {students.map((s) => (
                  <tr key={s.id} className="border-b last:border-0">
                    <td className="py-2 pr-3">{s.email}</td>
                    <td className="py-2 pr-3 text-muted-foreground">
                      {s.accountEmail ?? "Same"}
                      {s.linked ? "" : " · account gone"}
                    </td>
                    <td className="py-2 pr-3">{STUDENT_PROOF_LABEL[s.proof]}</td>
                    <td className="py-2 pr-3 tabular-nums">{s.percent}%</td>
                    <td className="whitespace-nowrap py-2 pr-3">{shortDate(s.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
