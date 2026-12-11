import Link from "next/link";
import { Search } from "lucide-react";
import { adminSearch } from "@/actions/admin-search";
import type { AdminSearchPath } from "@/lib/admin-monitor-rules";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/**
 * The console's search box. It posts to the `adminSearch` server action, not
 * `GET ?q=`, so anything with an "@" — a whole email address or part of one —
 * goes in the request body and comes back as an account's id, an "@"-free part
 * of it, or no match — never sitting in the URL, the history or a log. Part
 * of an email or a name with no "@" comes back as typed, in `?q=`. `keep`
 * (filter, sort, plan, tab) rides along in hidden fields.
 */
export function AdminSearchForm({
  path,
  q,
  keep = {},
  placeholder,
  label,
  clearHref,
}: {
  path: AdminSearchPath;
  q: string;
  keep?: Record<string, string | undefined>;
  placeholder: string;
  label: string;
  /** Shown as a "Clear" link while there's a search. */
  clearHref: string | null;
}) {
  return (
    <form action={adminSearch} role="search" className="flex max-w-xl gap-2">
      <input type="hidden" name="path" value={path} />
      {Object.entries(keep).map(([k, v]) => (v ? <input key={k} type="hidden" name={k} value={v} /> : null))}
      <Input
        type="search"
        name="q"
        defaultValue={q}
        placeholder={placeholder}
        aria-label={label}
        autoComplete="off"
        spellCheck={false}
        className="min-w-0 flex-1"
      />
      <Button type="submit" variant="secondary">
        <Search aria-hidden className="size-4" /> Find
      </Button>
      {clearHref ? (
        <Link href={clearHref} className={buttonVariants({ variant: "ghost" })}>
          Clear
        </Link>
      ) : null}
    </form>
  );
}
