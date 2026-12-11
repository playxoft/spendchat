import { shortId } from "@/lib/privacy-mask";
import { getFeedback } from "@/services/feedback";
import { personEmail, personName } from "../admin-ui";
import { CopyId } from "../copy-id";
import { FeedbackCard } from "../feedback-list";
import { AdminViewLink } from "../view-link";
import { DetailNotFound, type PanelAdmin } from "./parts";

/**
 * One feedback message in the side panel — the same card as the list (the
 * text as typed, never parsed; the screenshot behind a dialog; where it was
 * sent from; mark seen, resolve, reopen, delete) under who sent it, by email
 * and name, opening their panel.
 */
export async function FeedbackDetail({ admin, id }: { admin: PanelAdmin; id: string }) {
  const row = await getFeedback(admin, id);
  if (!row) return <DetailNotFound what="feedback" />;

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h2 className="break-all text-lg font-semibold tracking-tight">Feedback from {personEmail(row.userEmail)}</h2>
        <p className="text-xs text-muted-foreground">
          {personName(row.userName)} · account{" "}
          <AdminViewLink
            kind="user"
            id={row.userId}
            title="Open this account"
            className="font-mono text-foreground underline-offset-4 hover:underline"
          >
            {shortId(row.userId)}
          </AdminViewLink>
        </p>
        <CopyId id={row.id} label="Copy feedback id" />
      </div>

      <FeedbackCard row={row} variant="panel" />
    </div>
  );
}
