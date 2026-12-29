/**
 * The site admin console's side panel lives in the URL: `?view=<kind>:<id>` on
 * whichever console page is open (`/admin/users?filter=banned&view=user:<id>`).
 * Opening an item keeps every other param — filters, tab, search, page — so
 * the list stays as it was and only the panel changes; closing drops `view`.
 * An id is all that ever stands here: never an email or anything typed.
 */

export const ADMIN_VIEW_PARAM = "view";

export const ADMIN_VIEW_KINDS = ["user", "workspace", "appeal", "contact", "feedback", "student"] as const;
export type AdminViewKind = (typeof ADMIN_VIEW_KINDS)[number];

export type AdminView = { kind: AdminViewKind; id: string };

/**
 * The list each kind belongs to — where the old detail URLs (`/admin/users/<id>`,
 * `/admin/feedback?id=<id>`, …, still linked from Telegram alerts and bookmarks)
 * redirect, with the panel open.
 */
export const ADMIN_VIEW_HOME: Record<AdminViewKind, string> = {
  user: "/admin/users",
  workspace: "/admin/workspaces",
  appeal: "/admin/appeals",
  contact: "/admin/contact",
  feedback: "/admin/feedback",
  student: "/admin/students",
};

/** The console's id check (`isUuid` in `admin-monitor-rules.ts`), repeated so client links don't pull in billing rules. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isKind(value: string): value is AdminViewKind {
  return (ADMIN_VIEW_KINDS as readonly string[]).includes(value);
}

/** `user:<uuid>` (a search param, or the first of several) → the view; null for anything else. Ids come back lowercase. */
export function parseAdminView(raw: unknown): AdminView | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string") return null;
  const sep = value.indexOf(":");
  if (sep < 0) return null;
  const kind = value.slice(0, sep);
  const id = value.slice(sep + 1);
  if (!isKind(kind) || !UUID_RE.test(id)) return null;
  return { kind, id: id.toLowerCase() };
}

/** The `view` param's value: `user:<id>`. */
export function formatAdminView(view: AdminView): string {
  return `${view.kind}:${view.id}`;
}

export function sameAdminView(a: AdminView | null | undefined, b: AdminView | null | undefined): boolean {
  return Boolean(a && b && a.kind === b.kind && a.id.toLowerCase() === b.id.toLowerCase());
}

/** The `view` param as a page's links should carry it — re-formatted, or undefined when it isn't a valid view. */
export function adminViewParam(raw: unknown): string | undefined {
  const view = parseAdminView(raw);
  return view ? formatAdminView(view) : undefined;
}

type SearchInput = URLSearchParams | string | Record<string, string | string[] | undefined> | null | undefined;

function toSearchParams(search: SearchInput): URLSearchParams {
  if (!search) return new URLSearchParams();
  if (typeof search === "string") return new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  if (search instanceof URLSearchParams) return new URLSearchParams(search);
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(search)) {
    if (typeof v === "string") qs.append(k, v);
    else if (Array.isArray(v)) for (const one of v) qs.append(k, one);
  }
  return qs;
}

/**
 * `pathname` with `search` kept as it is, `view` replaced — set to `view`, or
 * dropped for null (closing the panel). The colon stays readable
 * (`view=user:…`): `:` needs no escaping in a query, and it decodes the same.
 */
export function adminViewHref(pathname: string, search: SearchInput, view: AdminView | null): string {
  const qs = toSearchParams(search);
  qs.delete(ADMIN_VIEW_PARAM);
  if (view) qs.set(ADMIN_VIEW_PARAM, formatAdminView(view));
  const s = qs.toString().replace(/%3A/gi, ":");
  return s ? `${pathname}?${s}` : pathname;
}

/** Where an old detail URL for `kind` + `id` goes now: its list with the panel open. Null for an id that isn't one. */
export function adminViewRedirect(kind: AdminViewKind, id: string): string | null {
  const view = parseAdminView(`${kind}:${id}`);
  return view ? adminViewHref(ADMIN_VIEW_HOME[kind], null, view) : null;
}
