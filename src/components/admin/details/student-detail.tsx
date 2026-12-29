import { classifyStudentEmail } from "@/lib/academic-domains";
import { shortId } from "@/lib/privacy-mask";
import { STUDENT_PROOF_LABEL, STUDENT_REJECT_REASONS, studentPhotoExpiresAt } from "@/lib/students";
import { getStudentApplication } from "@/services/student-applications";
import { AdminDetailRows, AdminSection, formatBytes, formatDateTime, personEmail, personName } from "../admin-ui";
import { CopyId } from "../copy-id";
import { StudentActions } from "../student-actions";
import { STUDENT_PERIOD_LABEL, StudentStatusBadge } from "../student-badges";
import { AdminViewLink } from "../view-link";
import { DetailNotFound, type PanelAdmin } from "./parts";

/**
 * One student discount application in the side panel: what they sent (name as
 * on the ID, college, the address they confirmed, how they'll pay), whose
 * account it is, where it stands — and, while it's waiting, the ID photo
 * (decrypted by `/admin/students/photo/<id>`, for site admins only) with
 * Approve / Turn down. Once decided the photo is gone.
 */
export async function StudentDetail({ admin, id }: { admin: PanelAdmin; id: string }) {
  const app = await getStudentApplication({ id: admin.id, email: admin.email }, id);
  if (!app) return <DetailNotFound what="application" />;
  const recognised = classifyStudentEmail(app.email).kind === "college";

  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <h2 className="break-words text-lg font-semibold tracking-tight">{app.name}</h2>
        <p className="text-xs text-muted-foreground">
          {personEmail(app.userEmail)} · {personName(app.userName)} · account{" "}
          <AdminViewLink kind="user" id={app.userId} title="Open this account" className="font-mono text-foreground underline-offset-4 hover:underline">
            {shortId(app.userId)}
          </AdminViewLink>
        </p>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <StudentStatusBadge status={app.status} automatic={app.automatic} />
          <CopyId id={app.id} label="Copy application id" />
        </div>
      </div>

      <AdminSection title="What they sent" heading="h3">
        <AdminDetailRows
          rows={[
            { label: "Name on ID", value: app.name },
            { label: "College", value: app.institution },
            {
              label: "Email",
              value: (
                <>
                  <span className="break-all">{app.email}</span>
                  <span className="block text-xs text-muted-foreground">
                    {app.confirmedAt ? "Confirmed by its link" : "Not confirmed"} ·{" "}
                    {recognised ? "a college email we recognise" : "not on the college lists"}
                  </span>
                </>
              ),
            },
            { label: "Proof", value: STUDENT_PROOF_LABEL[app.proof] },
            { label: "Billing", value: STUDENT_PERIOD_LABEL[app.period] },
            { label: "Sent", value: formatDateTime(app.createdAt) },
            ...(app.status === "in_review" && app.hasPhoto
              ? [{ label: "Decide by", value: `${formatDateTime(studentPhotoExpiresAt(app.createdAt).toISOString())} (then it expires)` }]
              : []),
            ...(app.confirmedAt ? [{ label: "Confirmed", value: formatDateTime(app.confirmedAt) }] : []),
            ...(app.decidedAt
              ? [
                  {
                    label: app.status === "approved" ? "Approved" : "Decided",
                    value: `${formatDateTime(app.decidedAt)}${app.automatic ? " · automatically" : app.decidedByEmail ? ` · by ${app.decidedByEmail}` : ""}`,
                  },
                ]
              : []),
            ...(app.rejectReason
              ? [{ label: "Reason", value: STUDENT_REJECT_REASONS[app.rejectReason] }]
              : []),
            ...(app.rejectNote ? [{ label: "Note sent", value: <span className="whitespace-pre-wrap">{app.rejectNote}</span> }] : []),
            ...(app.discountId ? [{ label: "Discount", value: <span className="font-mono text-xs">{app.discountId}</span> }] : []),
          ]}
        />
      </AdminSection>

      {app.hasPhoto ? (
        <AdminSection title="Student ID photo" heading="h3">
          <a href={`/admin/students/photo/${app.id}`} target="_blank" rel="noopener noreferrer" className="block overflow-hidden rounded-lg border bg-muted">
            {/* eslint-disable-next-line @next/next/no-img-element -- decrypted on the server for admins only; never cached or optimised */}
            <img
              src={`/admin/students/photo/${app.id}`}
              alt={`Student ID sent by ${app.name}`}
              referrerPolicy="no-referrer"
              className="max-h-[28rem] w-full object-contain"
            />
          </a>
          <p className="text-xs text-muted-foreground">
            {app.photoBytes != null ? `${formatBytes(app.photoBytes)} · ` : ""}Check it looks like a current student ID
            from a college or university. Be generous: the name only needs to be plausibly theirs. It&apos;s deleted when
            you decide, or on {formatDateTime(studentPhotoExpiresAt(app.createdAt).toISOString())} if nobody has.
          </p>
        </AdminSection>
      ) : app.status === "in_review" && app.proof === "student_id" ? (
        <p className="rounded-lg border border-dashed px-3 py-4 text-sm text-muted-foreground">The photo couldn&apos;t be found.</p>
      ) : null}

      {app.status === "in_review" ? <StudentActions id={app.id} proof={app.proof} /> : null}
    </div>
  );
}
