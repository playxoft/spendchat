/** Small formatting helpers shared by the admin console's tabs. */

export function shortDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export function dateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short",
  });
}

/** How long a plan runs, from a day count: "30 days", "1 year", "No end". */
export function durationText(days: number | null): string {
  if (days == null) return "No end";
  if (days % 365 === 0) return days === 365 ? "1 year" : `${days / 365} years`;
  return days === 1 ? "1 day" : `${days} days`;
}

/** The duration choices the forms offer; "custom" opens a day count. */
export const DURATION_PRESETS = [
  { value: "30", label: "1 month (30 days)" },
  { value: "90", label: "3 months (90 days)" },
  { value: "180", label: "6 months (180 days)" },
  { value: "365", label: "1 year" },
  { value: "forever", label: "No end" },
  { value: "custom", label: "Custom…" },
] as const;

/** The day count a duration choice means: null = no end, NaN = an invalid custom value. */
export function durationDays(preset: string, custom: string): number | null {
  if (preset === "forever") return null;
  if (preset === "custom") return Number.parseInt(custom, 10);
  return Number(preset);
}
