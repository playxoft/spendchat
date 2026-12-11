"use server";

import { notFound, redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { runAction } from "@/lib/action-result";
import { ADMIN_SEARCH_PATHS, adminSearchHref, oneOf } from "@/lib/admin-monitor-rules";
import { adminSearchView, resolveAdminSearch } from "@/services/admin-monitor";

/**
 * The params a search page keeps across a search (each validated again by its
 * page) — `tab` so a search on Plans → Give a plan, an empty one included,
 * lands back there.
 */
const KEEP = ["filter", "sort", "plan", "tab"] as const;

function field(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === "string" ? v : "";
}

/**
 * The site admin console's search box (Users, Workspaces, Plans). The form
 * posts here instead of `GET ?q=…`, so anything with an "@" — a whole email
 * address or part of one, however it was pasted (`Ana <ana@…>`, quoted, with
 * a trailing full stop) — travels in the POST body and never in a URL. It's
 * resolved on the server (`resolveAdminSearch`, which checks the caller is a
 * site admin — 404 for anyone else) and the page reloads at `?q=<id>`, at
 * `?q=<the part before or after the "@">` when several accounts match, or at
 * `?nomatch=1`. An id, or part of an email or a name with no "@", lands at
 * `?q=<as typed>`. A search that found an account or a workspace by id (or an
 * address that's one account's) also opens it in the side panel
 * (`&view=user:<id>`, `adminSearchView`). A read, so it counts against the
 * `read` bucket; the text itself is never logged.
 */
export async function adminSearch(form: FormData): Promise<void> {
  const user = await requireUser();
  const path = oneOf(field(form, "path"), ADMIN_SEARCH_PATHS, "/admin/users");
  const q = field(form, "q").slice(0, 400);
  const keep = Object.fromEntries(KEEP.map((k) => [k, field(form, k)]));
  const res = await runAction(
    "adminSearch",
    async () => {
      const target = await resolveAdminSearch(user, q);
      return { target, view: await adminSearchView(user, target) };
    },
    { userId: user.id, rateLimit: "read" },
  );
  if (!res.ok) {
    if (res.code === "not_found") notFound();
    throw new Error(res.error);
  }
  // Outside runAction: `redirect` throws, and runAction would log it as a failure.
  redirect(adminSearchHref(path, res.target, keep, res.view));
}
