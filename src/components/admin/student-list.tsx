import type { AdminStudentApplication } from "@/services/student-applications";
import { STUDENT_PROOF_LABEL, studentPhotoExpiresAt } from "@/lib/students";
import { formatDateTime, formatRelative, personEmail } from "./admin-ui";
import { ClickableRow } from "./clickable-row";
import { AdminViewLink } from "./view-link";
import { STUDENT_PERIOD_LABEL, StudentStatusBadge } from "./student-badges";

/**
 * Student discount applications as table rows; a row opens in the side panel
 * (`?view=student:<id>`), the account's email opens theirs. Shows what the
 * student sent us — their name, college and the address they confirmed —
 * never the photo, which only the panel loads.
 */
export function StudentList({ rows }: { rows: AdminStudentApplication[] }) {
  return (
    <div className="overflow-x-auto rounded-xl border">
      <table className="w-full text-sm">
        <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 py-2 font-medium">Student</th>
            <th scope="col" className="px-3 py-2 font-medium">College</th>
            <th scope="col" className="px-3 py-2 font-medium">Proof</th>
            <th scope="col" className="px-3 py-2 font-medium">Status</th>
            <th scope="col" className="px-3 py-2 font-medium">Account</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Sent</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <ClickableRow key={r.id} view={{ kind: "student", id: r.id }} className="border-t">
              <td className="px-3 py-2.5">
                <AdminViewLink kind="student" id={r.id} className="font-medium underline-offset-4 hover:underline">
                  {r.name}
                </AdminViewLink>
                <span className="block break-all text-xs text-muted-foreground">{r.email}</span>
              </td>
              <td className="max-w-56 px-3 py-2.5">
                <span className="line-clamp-2">{r.institution}</span>
              </td>
              <td className="px-3 py-2.5 whitespace-nowrap">
                {STUDENT_PROOF_LABEL[r.proof]}
                <span className="block text-xs text-muted-foreground">{STUDENT_PERIOD_LABEL[r.period]}</span>
              </td>
              <td className="px-3 py-2.5">
                <StudentStatusBadge status={r.status} automatic={r.automatic} />
                {r.status === "in_review" && r.hasPhoto ? (
                  <span className="mt-1 block text-xs text-muted-foreground">
                    Decide by {formatDateTime(studentPhotoExpiresAt(r.createdAt).toISOString())}
                  </span>
                ) : null}
              </td>
              <td className="px-3 py-2.5">
                <AdminViewLink kind="user" id={r.userId} className="break-all underline-offset-4 hover:underline" title="Open this account">
                  {personEmail(r.userEmail)}
                </AdminViewLink>
              </td>
              <td className="px-3 py-2.5 text-right text-xs whitespace-nowrap text-muted-foreground tabular-nums" title={formatDateTime(r.createdAt)}>
                <time dateTime={r.createdAt} suppressHydrationWarning>
                  {formatRelative(r.createdAt)}
                </time>
              </td>
            </ClickableRow>
          ))}
        </tbody>
      </table>
    </div>
  );
}

