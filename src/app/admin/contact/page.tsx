import type { Metadata } from "next";
import { requireAdminPage } from "@/lib/admin";
import {
  CONTACT_REASON_LABELS,
  CONTACT_REASON_OPTIONS,
  CONTACT_STATUS_LABELS,
  CONTACT_STATUS_OPTIONS,
  type ContactReason,
  type ContactStatus,
} from "@/lib/contact";
import { adminViewParam } from "@/lib/admin-view";
import { listContactMessages } from "@/services/contact";
import { AdminDetailPanel } from "@/components/admin/detail-panel";
import {
  AdminChipLinks,
  AdminEmpty,
  AdminPageHeader,
  AdminPagination,
  adminHref,
  formatCount,
  pageParam,
} from "@/components/admin/admin-ui";
import { ContactList } from "@/components/admin/contact-list";

export const metadata: Metadata = { title: "Contact" };

const PATH = "/admin/contact";

type StatusFilter = ContactStatus | "all";
type ReasonFilter = ContactReason | "all";

const STATUSES: StatusFilter[] = [...CONTACT_STATUS_OPTIONS, "all"];
const REASONS: ReasonFilter[] = ["all", ...CONTACT_REASON_OPTIONS];

function one(raw: string | string[] | undefined): string {
  return typeof raw === "string" ? raw : "";
}

function pick<T extends string>(raw: string, options: readonly T[], fallback: T): T {
  return (options as readonly string[]).includes(raw) ? (raw as T) : fallback;
}

/**
 * Messages from the public contact form, newest first. Opens on **New** — the
 * inbox: marking one replied, closed or spam moves it out of this view. The
 * sender's name and email are shown (they wrote so that we'd reply — and the
 * console shows people by email and name anyway); the message is plain text.
 */
export default async function AdminContactPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const admin = await requireAdminPage();
  const sp = await searchParams;
  const status = pick<StatusFilter>(one(sp.status), STATUSES, "new");
  const reason = pick<ReasonFilter>(one(sp.reason), REASONS, "all");
  const page = pageParam(sp.page);

  // What every link on the page keeps — the open side panel too; defaults are left out of the URL.
  const params = {
    status: status === "new" ? undefined : status,
    reason: reason === "all" ? undefined : reason,
    view: adminViewParam(sp.view),
  };

  const result = await listContactMessages(admin, { status, reason, page });
  const everything = Object.values(result.counts).reduce((a, b) => a + b, 0);

  return (
    <>
      <div className="space-y-5">
        <AdminPageHeader
          title="Contact"
          description={
            <>
              {formatCount(result.total)} {result.total === 1 ? "message" : "messages"}
              {status === "all" && reason === "all" ? "" : " in this view"}. Senders&apos; names and emails are
              shown so you can reply — keep them out of screenshots and chats.
            </>
          }
        />

        <div className="space-y-2">
          <AdminChipLinks
            label="Status"
            items={STATUSES.map((s) => ({
              key: s,
              label: `${s === "all" ? "All" : CONTACT_STATUS_LABELS[s]} · ${formatCount(s === "all" ? everything : result.counts[s])}`,
              href: adminHref(PATH, params, { status: s === "new" ? undefined : s, page: undefined }),
              active: status === s,
            }))}
          />
          <AdminChipLinks
            label="Topic"
            items={REASONS.map((r) => ({
              key: r,
              label: r === "all" ? "Any topic" : CONTACT_REASON_LABELS[r],
              href: adminHref(PATH, params, { reason: r === "all" ? undefined : r, page: undefined }),
              active: reason === r,
            }))}
          />
        </div>

        {result.rows.length === 0 ? (
          <AdminEmpty>
            {status === "new" && reason === "all" ? "No new messages — you're all caught up." : "Nothing here."}
          </AdminEmpty>
        ) : (
          <>
            <ContactList rows={result.rows} />
            <AdminPagination
              path={PATH}
              params={params}
              page={result.page}
              pageSize={result.pageSize}
              total={result.total}
            />
          </>
        )}
      </div>
      <AdminDetailPanel admin={admin} view={sp.view} />
    </>
  );
}
