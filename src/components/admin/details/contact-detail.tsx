import { CONTACT_REASON_LABELS, replyMailto } from "@/lib/contact";
import { shortId } from "@/lib/privacy-mask";
import { siteConfig } from "@/lib/site";
import { getContactMessage } from "@/services/contact";
import { Badge } from "@/components/ui/badge";
import { AdminDetailRows, formatDate, formatDateTime, formatRelative } from "../admin-ui";
import { ContactMessageActions } from "../contact-actions";
import { ContactStatusBadge } from "../contact-list";
import { AdminViewLink } from "../view-link";
import { DetailNotFound, PlainText, type PanelAdmin } from "./parts";

/**
 * One contact message in the side panel, in full. The sender's name and email
 * are shown, because the point is to write back. The message is plain text
 * with its line breaks (React escapes it; nothing here parses HTML or Markdown).
 */
export async function ContactDetail({ admin, id }: { admin: PanelAdmin; id: string }) {
  const m = await getContactMessage(admin, id);
  if (!m) return <DetailNotFound what="message" />;

  const mailto = replyMailto({
    email: m.email,
    name: m.name,
    subject: m.subject,
    message: m.message,
    sentOn: formatDate(m.createdAt),
  });

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary">{CONTACT_REASON_LABELS[m.reason]}</Badge>
          <ContactStatusBadge status={m.status} className="h-5 px-2 text-xs" />
          <time dateTime={m.createdAt} title={formatDateTime(m.createdAt)} className="text-xs text-muted-foreground">
            {formatRelative(m.createdAt)}
          </time>
        </div>
        <h2 className="break-words text-lg font-semibold tracking-tight">{m.subject}</h2>
      </div>

      <section aria-label="Message">
        <PlainText>{m.message}</PlainText>
      </section>

      <section aria-labelledby="contact-sender-heading" className="space-y-3 rounded-xl border bg-card p-4">
        <h3 id="contact-sender-heading" className="text-sm font-semibold">
          From
        </h3>
        <AdminDetailRows
          rows={[
            { label: "Name", value: m.name },
            {
              label: "Email",
              value: (
                <a
                  href={`mailto:${encodeURIComponent(m.email).replace(/%40/g, "@")}`}
                  className="break-all underline-offset-4 hover:underline"
                >
                  {m.email}
                </a>
              ),
            },
            { label: "Company", value: m.company ?? <span className="text-muted-foreground">—</span> },
            {
              label: "Account",
              value: m.userId ? (
                <AdminViewLink
                  kind="user"
                  id={m.userId}
                  title={m.userId}
                  className="font-mono text-xs underline-offset-4 hover:underline"
                >
                  {shortId(m.userId)}
                </AdminViewLink>
              ) : (
                <span className="text-muted-foreground">Not signed in</span>
              ),
            },
            { label: "Received", value: formatDateTime(m.createdAt) },
            ...(m.updatedAt !== m.createdAt ? [{ label: "Updated", value: formatDateTime(m.updatedAt) }] : []),
          ]}
        />
      </section>

      <ContactMessageActions id={m.id} status={m.status} mailto={mailto} supportEmail={siteConfig.supportEmail} />
    </div>
  );
}
