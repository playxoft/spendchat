import { Skeleton } from "@/components/ui/skeleton";

/**
 * Pieces every side-panel body shares (`components/admin/details/*`). Server-safe.
 * A panel body is an `h2` and below — the page under it keeps its own `h1`.
 */

export type PanelAdmin = { id: string; email: string | null };

/** What the panel says for an id that isn't there (deleted since, or never was). */
export function DetailNotFound({ what }: { what: string }) {
  return (
    <p className="rounded-xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
      {`This ${what} isn't here — it may have been deleted. Close the panel or pick another.`}
    </p>
  );
}

/** While a panel body loads. */
export function DetailSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading" className="space-y-4">
      <Skeleton className="h-6 w-3/4" />
      <Skeleton className="h-4 w-1/2" />
      <div className="grid grid-cols-2 gap-2 @md:grid-cols-3">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-16 rounded-xl" />
        ))}
      </div>
      <Skeleton className="h-32 rounded-xl" />
      <Skeleton className="h-24 rounded-xl" />
    </div>
  );
}

/** The panel's compact grid of stat tiles: two across on a phone, three in the panel's full width. */
export function DetailTiles({ children }: { children: React.ReactNode }) {
  return <div className="grid grid-cols-2 gap-2 @md:grid-cols-3">{children}</div>;
}

/** A plain text block — what someone wrote, line breaks kept. React escapes it; nothing parses HTML or Markdown. */
export function PlainText({ children }: { children: string }) {
  return (
    <article className="rounded-xl border bg-card p-4">
      <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{children}</p>
    </article>
  );
}
