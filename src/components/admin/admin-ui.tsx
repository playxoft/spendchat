import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Small building blocks shared by every `/admin` page, so the console reads as
 * one thing: a page header, stat tiles, empty states, pagination that keeps
 * the other search params, and number/date formatting. Server-safe (no hooks).
 * Neutral by design (AGENTS.md: no gradients); the admin never shows money, so
 * nothing here formats an amount. People are shown by email and name
 * (`personEmail` / `personName`) — the console's contract, `services/admin-monitor.ts`.
 */

export function AdminPageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {description ? <p className="mt-1 text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function StatTile({
  label,
  value,
  hint,
  href,
  size = "default",
  className,
}: {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  /** Makes the whole tile a link (e.g. to the list the number counts). */
  href?: string;
  /** `sm`: the side panel's tighter tile. */
  size?: "default" | "sm";
  className?: string;
}) {
  const sm = size === "sm";
  const body = (
    <>
      <div className="text-xs font-medium text-muted-foreground">{label}</div>
      <div className={cn("font-semibold tabular-nums tracking-tight", sm ? "mt-0.5 text-lg leading-tight" : "mt-1 text-2xl")}>
        {value}
      </div>
      {hint ? <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div> : null}
    </>
  );
  const box = cn("rounded-xl border bg-card", sm ? "px-3 py-2" : "px-4 py-3");
  return href ? (
    <Link
      href={href}
      className={cn(
        box,
        "block outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/50",
        className,
      )}
    >
      {body}
    </Link>
  ) : (
    <div className={cn(box, className)}>{body}</div>
  );
}

/** A row of link "chips" (filters, sort orders); the active one is filled. Wraps on narrow screens. */
export function AdminChipLinks({
  label,
  items,
  className,
}: {
  /** Names the group for screen readers ("Filter", "Sort by"). */
  label: string;
  items: { key: string; label: string; href: string; active: boolean }[];
  className?: string;
}) {
  return (
    <nav aria-label={label} className={cn("flex flex-wrap items-center gap-1.5", className)}>
      {items.map((item) => (
        <Link
          key={item.key}
          href={item.href}
          aria-current={item.active ? "true" : undefined}
          className={cn(
            "inline-flex h-7 items-center rounded-full border px-3 text-xs transition-colors",
            item.active
              ? "border-foreground bg-foreground font-medium text-background"
              : "text-muted-foreground hover:bg-accent hover:text-foreground",
          )}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}

/**
 * A page's own views (Plans: Purchased / Given away / Give a plan) as a
 * segmented row of links, the current one raised — set apart from the filter
 * chips under it. Scrolls sideways on a narrow screen rather than wrapping.
 */
export function AdminTabLinks({
  label,
  items,
  className,
}: {
  /** Names the group for screen readers ("Plans views"). */
  label: string;
  items: { key: string; label: React.ReactNode; href: string; active: boolean }[];
  className?: string;
}) {
  return (
    <nav aria-label={label} className={cn("no-scrollbar -mx-1 overflow-x-auto px-1 py-0.5", className)}>
      <div className="inline-flex gap-0.5 rounded-lg border bg-muted/40 p-0.5">
        {items.map((item) => (
          <Link
            key={item.key}
            href={item.href}
            aria-current={item.active ? "page" : undefined}
            className={cn(
              "inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
              item.active
                ? "bg-background font-medium text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {item.label}
          </Link>
        ))}
      </div>
    </nav>
  );
}

export function AdminEmpty({ children }: { children: React.ReactNode }) {
  return (
    <p className="rounded-xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">{children}</p>
  );
}

/**
 * Label → value rows for a side-panel card (a message's sender, an appeal's
 * account, a subscription): the label in a fixed column, the value wrapping
 * beside it.
 */
export function AdminDetailRows({ rows }: { rows: { label: string; value: React.ReactNode }[] }) {
  return (
    <dl className="space-y-2 text-sm">
      {rows.map((r) => (
        <div key={r.label} className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
          <dt className="text-muted-foreground">{r.label}</dt>
          <dd className="min-w-0 break-words">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A section card with a small heading — an `h3` in the side panel, under the item's own `h2`. */
export function AdminSection({
  title,
  actions,
  children,
  className,
  heading: Heading = "h2",
}: {
  title: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  heading?: "h2" | "h3";
}) {
  return (
    <section className={cn("space-y-3", className)}>
      <div className="flex items-center justify-between gap-2">
        <Heading className="text-sm font-semibold">{title}</Heading>
        {actions}
      </div>
      {children}
    </section>
  );
}

type Params = Record<string, string | undefined>;

/**
 * `href` for `path` with `params` merged over `base` (undefined/"" drop a key).
 * A colon stays readable (the side panel's `view=user:<id>`): it needs no
 * escaping in a query and decodes the same.
 */
export function adminHref(path: string, base: Params, params: Params = {}): string {
  const merged: Params = { ...base, ...params };
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(merged)) if (v) qs.set(k, v);
  const s = qs.toString().replace(/%3A/gi, ":");
  return s ? `${path}?${s}` : path;
}

/**
 * What the pagination line says for `page`: the 1-based range shown, or —
 * for a page past the last (an old link, a hand-typed `?page=`) — that it's
 * past the end and which page is the last, so the range never reads
 * "451–120 of 120".
 */
export function pageRange(
  page: number,
  pageSize: number,
  total: number,
): { last: number; past: boolean; from: number; to: number } {
  const last = Math.max(1, Math.ceil(total / pageSize));
  const past = page > last;
  if (past || total === 0) return { last, past, from: 0, to: 0 };
  return { last, past, from: (page - 1) * pageSize + 1, to: Math.min(total, page * pageSize) };
}

/** Prev / next links that keep every other search param. */
export function AdminPagination({
  path,
  params,
  page,
  pageSize,
  total,
}: {
  path: string;
  params: Params;
  page: number;
  pageSize: number;
  total: number;
}) {
  const { last, past, from, to } = pageRange(page, pageSize, total);
  if (last <= 1 && !past) return null;
  // Past the end, "Prev" leads back to the last page there is.
  const prev = past ? last : page - 1;
  const link = "inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-sm transition-colors hover:bg-accent";
  const off = "pointer-events-none opacity-40";
  return (
    <nav aria-label="Pages" className="flex items-center justify-between gap-2 text-sm">
      <span className="text-muted-foreground tabular-nums">
        {past
          ? `Page ${formatCount(page)} is past the end — ${formatCount(total)} in all`
          : `${formatCount(from)}–${formatCount(to)} of ${formatCount(total)}`}
      </span>
      <div className="flex gap-1.5">
        <Link
          href={adminHref(path, params, { page: prev > 1 ? String(prev) : undefined })}
          aria-disabled={page <= 1}
          className={cn(link, page <= 1 && off)}
        >
          <ChevronLeft className="size-4" /> Prev
        </Link>
        <Link
          href={adminHref(path, params, { page: String(page + 1) })}
          aria-disabled={page >= last}
          className={cn(link, page >= last && off)}
        >
          Next <ChevronRight className="size-4" />
        </Link>
      </div>
    </nav>
  );
}

/** Read a 1-based `page` search param. */
export function pageParam(raw: string | string[] | undefined): number {
  const n = Number.parseInt(typeof raw === "string" ? raw : "", 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 10_000) : 1;
}

export function formatCount(n: number): string {
  return new Intl.NumberFormat("en-US").format(n);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 10 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/** "Nov 25, 2026" in UTC, or "—". */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** "Nov 25, 2026, 02:15 PM UTC", or "—". */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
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

/** "just now", "5 min ago", "3 h ago", "12 d ago", then a date. `now` is injectable for tests. */
export function formatRelative(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 60 * 86_400) return `${Math.floor(s / 86_400)} d ago`;
  return formatDate(iso);
}

/** A person's name as the console shows it, or "—" without one. */
export function personName(name: string | null | undefined): string {
  const n = name?.trim();
  return n ? n : "—";
}

/** A person's email as the console shows it, or "—" for an account without one. */
export function personEmail(email: string | null | undefined): string {
  const e = email?.trim();
  return e ? e : "—";
}
