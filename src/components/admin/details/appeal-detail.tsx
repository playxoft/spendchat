import { APPEAL_RESOLUTION_LABELS, banGroundLabel } from "@/lib/account-notices";
import { shortId } from "@/lib/privacy-mask";
import { getAppeal } from "@/services/appeals";
import { Badge } from "@/components/ui/badge";
import { AdminDetailRows, formatDateTime, formatRelative, personEmail, personName } from "../admin-ui";
import { AppealStatusBadge } from "../appeal-list";
import { AppealReply } from "../appeal-reply";
import { AdminViewLink } from "../view-link";
import { DetailNotFound, PlainText, type PanelAdmin } from "./parts";

const tag = "h-4.5 px-1.5 text-[11px] leading-none";
const card = "space-y-3 rounded-xl border bg-card p-4";

/**
 * One appeal in the side panel: what they wrote (plain text — React escapes
 * it, nothing is parsed), the account's email and name (opening its panel),
 * the suspension notice it answers (as sent, before the server filled in their
 * name), and the reply — the composer while it's open, what we sent once it's
 * answered.
 */
export async function AppealDetail({ admin, id }: { admin: PanelAdmin; id: string }) {
  const a = await getAppeal(admin, id);
  if (!a) return <DetailNotFound what="appeal" />;

  const suspended = a.account.bannedAt !== null;

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <AppealStatusBadge status={a.status} resolution={a.resolution} className="h-5 px-2 text-xs" />
          <time dateTime={a.createdAt} title={formatDateTime(a.createdAt)} className="text-xs text-muted-foreground">
            {formatRelative(a.createdAt)}
          </time>
        </div>
        <h2 className="break-words text-lg font-semibold tracking-tight">Appeal from {personEmail(a.account.email)}</h2>
      </div>

      <section aria-label="What they wrote">
        <PlainText>{a.message}</PlainText>
      </section>

      <section aria-labelledby="appeal-account-heading" className={card}>
        <h3 id="appeal-account-heading" className="text-sm font-semibold">
          Account
        </h3>
        <AdminDetailRows
          rows={[
            { label: "Email", value: personEmail(a.account.email) },
            { label: "Name", value: personName(a.account.name) },
            {
              label: "User",
              value: (
                <AdminViewLink
                  kind="user"
                  id={a.account.id}
                  title={a.account.id}
                  className="font-mono text-xs underline-offset-4 hover:underline"
                >
                  {shortId(a.account.id)}
                </AdminViewLink>
              ),
            },
            {
              label: "Status",
              value: suspended ? (
                <Badge variant="destructive" className={tag}>
                  Banned
                </Badge>
              ) : (
                <Badge variant="outline" className={tag}>
                  Active
                </Badge>
              ),
            },
            ...(suspended
              ? [
                  { label: "Since", value: formatDateTime(a.account.bannedAt) },
                  {
                    label: "Ground",
                    value: banGroundLabel(a.account.ground) ?? <span className="text-muted-foreground">—</span>,
                  },
                ]
              : []),
            { label: "Received", value: formatDateTime(a.createdAt) },
          ]}
        />
      </section>

      <section aria-labelledby="appeal-notice-heading" className={card}>
        <h3 id="appeal-notice-heading" className="text-sm font-semibold">
          The suspension notice
        </h3>
        {a.notice ? (
          <div className="space-y-2 text-sm">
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
          <p className="text-sm text-muted-foreground">Not found.</p>
        )}
      </section>

      {a.status === "open" ? (
        <AppealReply appealId={a.id} suspended={suspended} />
      ) : (
        <section aria-labelledby="appeal-answer-heading" className={card}>
          <h3 id="appeal-answer-heading" className="text-sm font-semibold">
            {a.status === "answered" ? "Our reply" : "Closed without a reply"}
          </h3>
          <p className="text-sm text-muted-foreground">
            {a.resolution ? APPEAL_RESOLUTION_LABELS[a.resolution] : "—"}
            {a.repliedAt ? ` · ${formatDateTime(a.repliedAt)}` : ""}
            {a.repliedByEmail ? ` · by ${a.repliedByEmail}` : ""}
          </p>
          {a.status === "closed" ? (
            <p className="text-sm text-muted-foreground">The account was restored from its own panel while this appeal was open.</p>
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
  );
}
