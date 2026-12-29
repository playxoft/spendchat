import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireAdminPage } from "@/lib/admin";
import { adminViewParam, adminViewRedirect } from "@/lib/admin-view";
import { STUDENT_PHOTO_MAX_DAYS, STUDENT_REPLY_WORKING_DAYS } from "@/lib/students";
import { listStudentApplications, type AdminStudentFilter } from "@/services/student-applications";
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
import { StudentList } from "@/components/admin/student-list";

export const metadata: Metadata = { title: "Students" };

const PATH = "/admin/students";

const FILTERS: { key: AdminStudentFilter; label: string }[] = [
  { key: "in_review", label: "To check" },
  { key: "approved", label: "Approved" },
  { key: "rejected", label: "Turned down" },
  { key: "ended", label: "Expired or unconfirmed" },
  { key: "all", label: "All" },
];

function one(raw: string | string[] | undefined): string {
  return typeof raw === "string" ? raw : "";
}

/**
 * Student discount applications (`services/student-applications.ts`). Opens
 * on **To check** — the queue, oldest first: confirmed applications with an
 * ID photo (or a college email whose code couldn't be made on its own).
 * Recognised college emails are approved without anyone here; they show under
 * Approved, marked automatic. `?id=<id>` (the link in a Telegram alert)
 * redirects here with that application in the side panel.
 */
export default async function AdminStudentsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const admin = await requireAdminPage();
  const sp = await searchParams;
  const idRaw = one(sp.id).trim();
  if (idRaw !== "") redirect(adminViewRedirect("student", idRaw) ?? PATH);
  const filterRaw = one(sp.status);
  const filter = FILTERS.some((f) => f.key === filterRaw) ? (filterRaw as AdminStudentFilter) : "in_review";
  const page = pageParam(sp.page);
  const params = { status: filter === "in_review" ? undefined : filter, view: adminViewParam(sp.view) };

  const result = await listStudentApplications(admin, { filter, page });

  return (
    <>
      <div className="space-y-5">
        <AdminPageHeader
          title="Students"
          description={
            <>
              {formatCount(result.total)} {result.total === 1 ? "application" : "applications"}
              {filter === "all" ? "" : " in this view"}. We promise a reply within {STUDENT_REPLY_WORKING_DAYS} working
              days; a photo not checked within {STUDENT_PHOTO_MAX_DAYS} days expires with it.
            </>
          }
        />
        <AdminChipLinks
          label="Status"
          items={FILTERS.map((f) => ({
            key: f.key,
            label: f.label,
            href: adminHref(PATH, params, { status: f.key === "in_review" ? undefined : f.key, page: undefined }),
            active: filter === f.key,
          }))}
        />
        {result.rows.length === 0 ? (
          <AdminEmpty>
            {result.total > 0 ? "Nothing on this page." : filter === "in_review" ? "Nothing to check — you're all caught up." : "Nothing here."}
          </AdminEmpty>
        ) : (
          <StudentList rows={result.rows} />
        )}
        <AdminPagination path={PATH} params={params} page={result.page} pageSize={result.pageSize} total={result.total} />
      </div>
      <AdminDetailPanel admin={admin} view={sp.view} />
    </>
  );
}
