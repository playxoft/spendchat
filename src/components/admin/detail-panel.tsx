import { Suspense } from "react";
import { formatAdminView, parseAdminView, type AdminView, type AdminViewKind } from "@/lib/admin-view";
import { AppealDetail } from "./details/appeal-detail";
import { ContactDetail } from "./details/contact-detail";
import { FeedbackDetail } from "./details/feedback-detail";
import { StudentDetail } from "./details/student-detail";
import { DetailSkeleton, type PanelAdmin } from "./details/parts";
import { UserDetail } from "./details/user-detail";
import { WorkspaceDetail } from "./details/workspace-detail";
import { AdminPanelFrame } from "./panel-frame";

const LABEL: Record<AdminViewKind, string> = {
  user: "Account",
  workspace: "Workspace",
  appeal: "Appeal",
  contact: "Contact message",
  feedback: "Feedback",
  student: "Student discount",
};

/**
 * The console's side panel, as every `/admin` page renders it from its own
 * `?view=` (`lib/admin-view.ts`) — nothing without one, or with one that isn't
 * a view. Each body reads through the services, which assert the caller is a
 * site admin; the page has already checked (`requireAdminPage`). A new item
 * remounts the frame (its key), so the panel starts at the top and shows a
 * skeleton while the body loads; a refresh after a change from inside it
 * (ban, grant, reply, status) keeps it in place.
 */
export function AdminDetailPanel({ admin, view: raw }: { admin: PanelAdmin; view: unknown }) {
  const view = parseAdminView(raw);
  if (!view) return null;
  return (
    <AdminPanelFrame key={formatAdminView(view)} label={LABEL[view.kind]}>
      <Suspense fallback={<DetailSkeleton />}>
        <DetailBody admin={admin} view={view} />
      </Suspense>
    </AdminPanelFrame>
  );
}

function DetailBody({ admin, view }: { admin: PanelAdmin; view: AdminView }) {
  switch (view.kind) {
    case "user":
      return <UserDetail admin={admin} id={view.id} />;
    case "workspace":
      return <WorkspaceDetail admin={admin} id={view.id} />;
    case "appeal":
      return <AppealDetail admin={admin} id={view.id} />;
    case "contact":
      return <ContactDetail admin={admin} id={view.id} />;
    case "feedback":
      return <FeedbackDetail admin={admin} id={view.id} />;
    case "student":
      return <StudentDetail admin={admin} id={view.id} />;
  }
}
