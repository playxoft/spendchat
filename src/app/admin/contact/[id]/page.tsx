import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireAdminPage } from "@/lib/admin";
import { CONTACT_REASON_LABELS, replyMailto } from "@/lib/contact";
import { shortId } from "@/lib/privacy-mask";
import { siteConfig } from "@/lib/site";
import { getContactMessage } from "@/services/contact";
import { Badge } from "@/components/ui/badge";
import { formatDate, formatDateTime, formatRelative } from "@/components/admin/admin-ui";
import { ContactMessageActions } from "@/components/admin/contact-actions";
import { ContactStatusBadge } from "@/components/admin/contact-list";

export const metadata: Metadata = { title: "Contact message" };

/**
 * One contact message in full. The sender's name and email are shown, because
 * the point is to write back. The message is plain text with its line breaks
 * (React escapes it; nothing here parses HTML or Markdown).
 */
export default async function AdminContactMessagePage({ params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdminPage();
  const { id } = await params;
  const m = await getContactMessage(admin, id);
  if (!m) notFound();

  const mailto = replyMailto({
    email: m.email,
    name: m.name,
    subject: m.subject,
    message: m.message,
    sentOn: formatDate(m.createdAt),
  });

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <Link
          href="/admin/contact"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft aria-hidden className="size-4" /> Contact inbox
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary">{CONTACT_REASON_LABELS[m.reason]}</Badge>
          <ContactStatusBadge status={m.status} className="h-5 px-2 text-xs" />
          <time dateTime={m.createdAt} title={formatDateTime(m.createdAt)} className="text-xs text-muted-foreground">
            {formatRelative(m.createdAt)}
          </time>
        </div>
        <h1 className="break-words text-xl font-semibold tracking-tight">{m.subject}</h1>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <article className="min-w-0 rounded-xl border bg-card p-5">
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{m.message}</p>
        </article>

        <aside className="space-y-6">
          <section aria-labelledby="sender-heading" className="rounded-xl border bg-card p-4">
            <h2 id="sender-heading" className="text-sm font-semibold">
              From
            </h2>
            <dl className="mt-3 space-y-2.5 text-sm">
              <Detail label="Name">{m.name}</Detail>
              <Detail label="Email">
                <a href={`mailto:${encodeURIComponent(m.email).replace(/%40/g, "@")}`} className="break-all underline-offset-4 hover:underline">
                  {m.email}
                </a>
              </Detail>
              <Detail label="Company">{m.company ?? <span className="text-muted-foreground">—</span>}</Detail>
              <Detail label="Account">
                {m.userId ? (
                  <Link href={`/admin/users/${m.userId}`} className="font-mono text-xs underline-offset-4 hover:underline">
                    {shortId(m.userId)}
                  </Link>
                ) : (
                  <span className="text-muted-foreground">Not signed in</span>
                )}
              </Detail>
              <Detail label="Received">{formatDateTime(m.createdAt)}</Detail>
              {m.updatedAt !== m.createdAt ? <Detail label="Updated">{formatDateTime(m.updatedAt)}</Detail> : null}
            </dl>
          </section>

          <ContactMessageActions id={m.id} status={m.status} mailto={mailto} supportEmail={siteConfig.supportEmail} />
        </aside>
      </div>
    </div>
  );
}

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}
