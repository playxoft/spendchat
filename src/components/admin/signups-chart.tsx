"use client";

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

/**
 * Signups per UTC day over the last 30 days, each column split into the people
 * who went on to enter a transaction (activated) and those who haven't yet.
 * Activated is a part of signups, so the two stack: the column's height is the
 * day's signups. One neutral ink at two strengths — no hue to mean anything —
 * so it reads the same in light and dark. Hover-only; the table under it on
 * the page is the accessible version.
 */

export type SignupDay = { day: string; signups: number; activated: number };

function dayLabel(day: string, withWeekday = false): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", {
    ...(withWeekday ? { weekday: "short" as const } : {}),
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function SignupsLegend() {
  return (
    <div className="flex items-center gap-x-3 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden className="size-2.5 rounded-sm bg-foreground/75" /> Activated
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden className="size-2.5 rounded-sm bg-foreground/20" /> Not yet
      </span>
    </div>
  );
}

export function SignupsChart({ days }: { days: SignupDay[] }) {
  const data = days.map((d) => ({ ...d, pending: Math.max(0, d.signups - d.activated) }));
  // A tick a week, counted back from today so the latest day is always labelled.
  const ticks = data.filter((_, i) => (data.length - 1 - i) % 7 === 0).map((d) => d.day);
  return (
    <div className="h-48 w-full text-foreground" aria-hidden>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart
          data={data}
          accessibilityLayer={false}
          barCategoryGap="22%"
          margin={{ top: 6, right: 4, bottom: 0, left: 0 }}
        >
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis
            dataKey="day"
            ticks={ticks}
            interval={0}
            tickFormatter={(d: string) => dayLabel(d)}
            tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
            tickLine={false}
            axisLine={{ stroke: "var(--border)" }}
          />
          <YAxis
            allowDecimals={false}
            tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
            tickLine={false}
            axisLine={false}
            width={32}
          />
          <Tooltip
            cursor={{ fill: "var(--muted)", fillOpacity: 0.5 }}
            isAnimationActive={false}
            content={({ active, payload }) => {
              const p = payload?.[0]?.payload as (SignupDay & { pending: number }) | undefined;
              if (!active || !p) return null;
              const rate = p.signups > 0 ? Math.round((p.activated / p.signups) * 100) : null;
              return (
                <div className="rounded-md border bg-popover px-2.5 py-1.5 text-xs shadow-sm">
                  <p className="mb-0.5 font-medium">{dayLabel(p.day, true)}</p>
                  <p className="flex justify-between gap-4 tabular-nums">
                    <span className="text-muted-foreground">Signups</span>
                    {p.signups}
                  </p>
                  <p className="flex justify-between gap-4 tabular-nums">
                    <span className="text-muted-foreground">Activated</span>
                    {p.activated}
                    {rate !== null ? ` (${rate}%)` : ""}
                  </p>
                </div>
              );
            }}
          />
          {/* The 1px card-coloured stroke leaves a 2px gap between the two parts of a column. */}
          <Bar
            dataKey="activated"
            stackId="day"
            fill="currentColor"
            fillOpacity={0.75}
            stroke="var(--card)"
            strokeWidth={1}
            radius={[2, 2, 0, 0]}
            maxBarSize={24}
            isAnimationActive={false}
          />
          <Bar
            dataKey="pending"
            stackId="day"
            fill="currentColor"
            fillOpacity={0.2}
            stroke="var(--card)"
            strokeWidth={1}
            radius={[3, 3, 0, 0]}
            maxBarSize={24}
            isAnimationActive={false}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
