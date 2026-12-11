import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAdminPage } from "@/lib/admin";
import { adminViewParam, adminViewRedirect } from "@/lib/admin-view";
import { shortId } from "@/lib/privacy-mask";
import { listFeedback, type FeedbackKind, type FeedbackStatus } from "@/services/feedback";
import {
  AdminChipLinks,
  AdminEmpty,
  AdminPageHeader,
  AdminPagination,
  adminHref,
  formatCount,
  pageParam,
} from "@/components/admin/admin-ui";
import { AdminDetailPanel } from "@/components/admin/detail-panel";
import { FeedbackList } from "@/components/admin/feedback-list";
import { AdminViewLink } from "@/components/admin/view-link";

export const metadata: Metadata = { title: "Feedback" };

const PATH = "/admin/feedback";

type StatusFilter = FeedbackStatus | "all";
type KindFilter = FeedbackKind | "all";

const STATUSES: { key: StatusFilter; label: string }[] = [
  { key: "new", label: "New" },
  { key: "seen", label: "Seen" },
  { key: "resolved", label: "Resolved" },
  { key: "all", label: "All" },
];

const KINDS: { key: KindFilter; label: string }[] = [
  { key: "all", label: "Any kind" },
  { key: "bug", label: "Bugs" },
  { key: "idea", label: "Ideas" },
  { key: "other", label: "Other" },
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function one(raw: string | string[] | undefined): string {
  return typeof raw === "string" ? raw : "";
}

function pick<T extends string>(raw: string, options: { key: T }[], fallback: T): T {
  return options.some((o) => o.key === raw) ? (raw as T) : fallback;
}

/**
 * What people sent from "Send feedback", newest first. Opens on **New** — the
 * inbox: marking a message seen or resolved moves it out of this view. The
 * sender is shown by email and name, opening their side panel; the message is
 * shown as the plain text they typed (never rendered as HTML or Markdown), and
 * a card opens in the side panel too. `?id=<id>` (the link in a Telegram
 * feedback alert) redirects to the inbox with that message in the panel,
 * whatever its status. `?user=<id>` (the Feedback tile on a person's panel)
 * opens on **All** instead — everything that one person sent, not just what's
 * still new.
 */
export default async function AdminFeedbackPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const admin = await requireAdminPage();
  const sp = await searchParams;
  const idRaw = one(sp.id).trim();
  if (idRaw !== "") redirect(adminViewRedirect("feedback", idRaw) ?? PATH);
  const userRaw = one(sp.user).trim();
  const userId = UUID_RE.test(userRaw) ? userRaw.toLowerCase() : undefined;
  const badUser = userRaw !== "" && !userId;
  // The inbox opens on New; narrowed to one person, on All, so nothing they
  // sent hides behind a status.
  const defaultStatus: StatusFilter = userRaw !== "" ? "all" : "new";
  const status = pick(one(sp.status), STATUSES, defaultStatus);
  const kind = pick(one(sp.kind), KINDS, "all");
  const page = pageParam(sp.page);

  // What every link on the page keeps — the open side panel too; defaults are left out of the URL.
  const params = {
    status: status === defaultStatus ? undefined : status,
    kind: kind === "all" ? undefined : kind,
    user: userId,
    view: adminViewParam(sp.view),
  };

  const result = badUser ? null : await listFeedback(admin, { status, kind, userId, page });

  return (
    <>
      <div className="space-y-5">
        <AdminPageHeader
          title="Feedback"
          description={
            result ? (
              <>
                {formatCount(result.total)} {result.total === 1 ? "message" : "messages"}
                {status === "all" && kind === "all" && !userId ? "" : " in this view"}.
              </>
            ) : (
              "Messages people send from the account menu."
            )
          }
        />

        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <AdminChipLinks
            label="Status"
            items={STATUSES.map((s) => ({
              key: s.key,
              label: s.label,
              href: adminHref(PATH, params, { status: s.key === defaultStatus ? undefined : s.key, page: undefined }),
              active: status === s.key,
            }))}
          />
          <AdminChipLinks
            label="Kind"
            items={KINDS.map((k) => ({
              key: k.key,
              label: k.label,
              href: adminHref(PATH, params, { kind: k.key === "all" ? undefined : k.key, page: undefined }),
              active: kind === k.key,
            }))}
          />
        </div>

        {userId || badUser ? (
          <p className="text-sm text-muted-foreground">
            {userId ? (
              <>
                From one account only (
                <AdminViewLink
                  kind="user"
                  id={userId}
                  title="Open this account"
                  className="font-mono text-xs text-foreground underline-offset-4 hover:underline"
                >
                  {shortId(userId)}
                </AdminViewLink>
                ).{" "}
              </>
            ) : (
              "That user id isn't valid. "
            )}
            <Link
              // Keeps the status in view: the unscoped list's own default is New.
              href={adminHref(PATH, params, { user: undefined, status: status === "new" ? undefined : status, page: undefined })}
              className="font-medium text-foreground underline-offset-4 hover:underline"
            >
              Show everyone&apos;s
            </Link>
          </p>
        ) : null}

        {!result ? null : result.rows.length === 0 ? (
          <AdminEmpty>
            {result.total > 0
              ? "Nothing on this page."
              : status === "new" && kind === "all" && !userId
                ? "No new feedback — you're all caught up."
                : "Nothing here."}
          </AdminEmpty>
        ) : (
          <FeedbackList rows={result.rows} />
        )}
        {/* Outside the list, so a page past the end still offers the way back. */}
        {result ? (
          <AdminPagination path={PATH} params={params} page={result.page} pageSize={result.pageSize} total={result.total} />
        ) : null}
      </div>
      <AdminDetailPanel admin={admin} view={sp.view} />
    </>
  );
}
