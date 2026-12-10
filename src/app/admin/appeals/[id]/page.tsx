import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { APPEAL_RESOLUTION_LABELS, banGroundLabel } from "@/lib/account-notices";
import { requireAdminPage } from "@/lib/admin";
import { shortId } from "@/lib/privacy-mask";
import { getAppeal } from "@/services/appeals";
import { Badge } from "@/components/ui/badge";
import { formatDateTime, formatRelative, personEmail, personName } from "@/components/admin/admin-ui";
import { AppealStatusBadge } from "@/components/admin/appeal-list";
import { AppealReply } from "@/components/admin/appeal-reply";

export const metadata: Metadata = { title: "Appeal" };

/**
 * One appeal: what they wrote (plain text — React escapes it, nothing is
 * parsed), the suspension notice it answers (as sent, before the server filled
 * in their name), the account's email and name with a link to its page, and
 * the reply — the composer while it's open, what we sent once it's answered.
 */
export default async function AdminAppealPage({ params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdminPage();
  const { id } = await params;
  const a = await getAppeal(admin, id);
  if (!a) notFound();

  const suspended = a.account.bannedAt !== null;

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <Link
          href="/admin/appeals"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft aria-hidden className="size-4" /> Appeals
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <AppealStatusBadge status={a.status} resolution={a.resolution} className="h-5 px-2 text-xs" />
          <time dateTime={a.createdAt} title={formatDateTime(a.createdAt)} className="text-xs text-muted-foreground">
            {formatRelative(a.createdAt)}
          </time>
        </div>
        <h1 className="break-words text-xl font-semibold tracking-tight">Appeal from {personEmail(a.account.email)}</h1>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="min-w-0 space-y-6">
          <article aria-label="What they wrote" className="rounded-xl border bg-card p-5">
            <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{a.message}</p>
          </article>

          {a.status === "open" ? (
            <AppealReply appealId={a.id} suspended={suspended} />
          ) : (
            <section aria-labelledby="answer-heading" className="space-y-3 rounded-xl border bg-card p-4">
              <h2 id="answer-heading" className="text-sm font-semibold">
                {a.status === "answered" ? "Our reply" : "Closed without a reply"}
              </h2>
              <p className="text-sm text-muted-foreground">
                {a.resolution ? APPEAL_RESOLUTION_LABELS[a.resolution] : "—"}
                {a.repliedAt ? ` · ${formatDateTime(a.repliedAt)}` : ""}
                {a.repliedByEmail ? ` · by ${a.repliedByEmail}` : ""}
              </p>
              {a.status === "closed" ? (
                <p className="text-sm text-muted-foreground">
                  The account was restored from its own page while this appeal was open.
                </p>
              ) : null}
              {a.reply ? (
                <div className="space-y-1.5">
                  <p className="text-sm font-medium">{a.reply.subject}</p>
                  <p className="whitespace-pre-wrap break-words rounded-lg border bg-muted/30 p-3 text-xs leading-relaxed">
                    {a.reply.body}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {a.reply.emailStatus === "sent" ? "Emailed" : a.reply.emailStatus === "failed" ? "Email failed" : "Not emailed"}
                  </p>
                </div>
              ) : null}
            </section>
          )}
        </div>

        <aside className="space-y-6">
          <section aria-labelledby="account-heading" className="rounded-xl border bg-card p-4">
            <h2 id="account-heading" className="text-sm font-semibold">
              Account
            </h2>
            <dl className="mt-3 space-y-2.5 text-sm">
              <Detail label="Email">{personEmail(a.account.email)}</Detail>
              <Detail label="Name">{personName(a.account.name)}</Detail>
              <Detail label="User">
                <Link href={`/admin/users/${a.account.id}`} className="font-mono text-xs underline-offset-4 hover:underline">
                  {shortId(a.account.id)}
                </Link>
              </Detail>
              <Detail label="Status">
                {suspended ? (
                  <Badge variant="destructive" className="h-4.5 px-1.5 text-[11px] leading-none">
                    Banned
                  </Badge>
                ) : (
                  <Badge variant="outline" className="h-4.5 px-1.5 text-[11px] leading-none">
                    Active
                  </Badge>
                )}
              </Detail>
              {suspended ? <Detail label="Since">{formatDateTime(a.account.bannedAt)}</Detail> : null}
              {suspended ? (
                <Detail label="Ground">{banGroundLabel(a.account.ground) ?? <span className="text-muted-foreground">—</span>}</Detail>
              ) : null}
              <Detail label="Received">{formatDateTime(a.createdAt)}</Detail>
            </dl>
          </section>

          <section aria-labelledby="notice-heading" className="rounded-xl border bg-card p-4">
            <h2 id="notice-heading" className="text-sm font-semibold">
              The suspension notice
            </h2>
            {a.notice ? (
              <div className="mt-3 space-y-2 text-sm">
                <p className="text-xs text-muted-foreground">
                  {formatDateTime(a.notice.createdAt)}
                  {a.notice.ground ? ` · ${banGroundLabel(a.notice.ground) ?? a.notice.ground}` : ""}
                </p>
                <p className="font-medium">{a.notice.subject}</p>
                <details className="group">
                  <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
                    Show what we sent
                  </summary>
                  <p className="mt-2 whitespace-pre-wrap break-words rounded-lg border bg-muted/30 p-3 text-xs leading-relaxed">
                    {a.notice.body}
                  </p>
                </details>
              </div>
            ) : (
              <p className="mt-3 text-sm text-muted-foreground">Not found.</p>
            )}
          </section>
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
