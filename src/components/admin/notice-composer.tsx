"use client";

import * as React from "react";
import { AlertTriangle, ChevronRight } from "lucide-react";
import {
  BAN_GROUNDS,
  BAN_GROUND_KEYS,
  NOTICE_BODY_MAX,
  NOTICE_KIND_LABELS,
  NOTICE_PLACEHOLDERS,
  NOTICE_SUBJECT_MAX,
  PLACEHOLDER_HINTS,
  banGroundLabel,
  getNoticeTemplate,
  noticeProblems,
  splitNotice,
  type BanGround,
  type NoticeKind,
  type NoticePlaceholder,
  type NoticeSegment,
  type NoticeTemplate,
} from "@/lib/account-notices";
import type { AdminNotice } from "@/services/account-notices";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { formatDateTime, personEmail } from "./admin-ui";

/**
 * The admin's notice editor: pick a template, edit the subject and the body,
 * and see what the person will get. The words are plain text; the
 * placeholders (`{{name}}` and the links) are filled in by the server when it
 * sends — the preview shows a chip where each one goes, so the record keeps
 * the words the admin wrote. Also the ground picker and the "Notices sent"
 * history, which share the same vocabulary.
 */

export type NoticeValue = { templateKey: string | null; subject: string; body: string };

export function templateValue(template: NoticeTemplate): NoticeValue {
  return { templateKey: template.key, subject: template.subject, body: template.body };
}

/** What's wrong with a notice before it can be sent, or null. */
export function noticeError(kind: NoticeKind, value: NoticeValue): string | null {
  if (!value.subject.trim()) return "Give the notice a subject.";
  if (!value.body.trim()) return "Write the notice.";
  if (value.subject.length > NOTICE_SUBJECT_MAX) return `Keep the subject under ${NOTICE_SUBJECT_MAX} characters.`;
  if (value.body.length > NOTICE_BODY_MAX) return `Keep the notice under ${NOTICE_BODY_MAX.toLocaleString("en-US")} characters.`;
  return noticeProblems(value.subject, { kind, field: "subject" }) ?? noticeProblems(value.body, { kind, field: "body" });
}

function placeholdersFor(kind: NoticeKind): readonly NoticePlaceholder[] {
  return kind === "suspension" ? NOTICE_PLACEHOLDERS : NOTICE_PLACEHOLDERS.filter((p) => p !== "appeal_link");
}

const CHIP_TEXT: Record<NoticePlaceholder, string> = {
  name: "their first name",
  appeal_link: "appeal link",
  terms_link: "Terms link",
  support_email: "support email",
};

/** Ground picker — the labels are what the person is told. */
export function GroundSelect({
  id,
  value,
  onChange,
  disabled,
}: {
  id: string;
  value: BanGround | "";
  onChange: (ground: BanGround) => void;
  disabled?: boolean;
}) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as BanGround)} disabled={disabled}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue placeholder="Choose a ground" />
      </SelectTrigger>
      <SelectContent>
        {BAN_GROUND_KEYS.map((g) => (
          <SelectItem key={g} value={g}>
            {BAN_GROUNDS[g].label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function NoticeComposer({
  kind,
  templates,
  value,
  onChange,
  disabled,
}: {
  kind: NoticeKind;
  /** The templates on offer, best first. */
  templates: NoticeTemplate[];
  value: NoticeValue;
  onChange: (value: NoticeValue) => void;
  disabled?: boolean;
}) {
  const id = React.useId();
  const bodyRef = React.useRef<HTMLTextAreaElement>(null);
  const problem = noticeError(kind, value);
  const chips = placeholdersFor(kind);

  function insert(p: NoticePlaceholder) {
    const el = bodyRef.current;
    const token = `{{${p}}}`;
    const start = el?.selectionStart ?? value.body.length;
    const end = el?.selectionEnd ?? value.body.length;
    const body = `${value.body.slice(0, start)}${token}${value.body.slice(end)}`.slice(0, NOTICE_BODY_MAX);
    onChange({ ...value, body });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token.length, start + token.length);
    });
  }

  return (
    // Side by side when the composer itself is wide (a wide dialog), stacked in
    // the console's side panel — by its own width, not the window's.
    <div className="@container">
      <div className="grid gap-4 @3xl:grid-cols-2">
        <div className="min-w-0 space-y-3">
          {templates.length > 1 ? (
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-template`}>Template</Label>
              <Select
                value={value.templateKey ?? ""}
                onValueChange={(key) => {
                  const t = getNoticeTemplate(key);
                  if (t) onChange(templateValue(t));
                }}
                disabled={disabled}
              >
                <SelectTrigger id={`${id}-template`} className="w-full">
                  <SelectValue placeholder="Your own words" />
                </SelectTrigger>
                <SelectContent>
                  {templates.map((t) => (
                    <SelectItem key={t.key} value={t.key}>
                      {t.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor={`${id}-subject`}>Subject</Label>
            <Input
              id={`${id}-subject`}
              value={value.subject}
              onChange={(e) => onChange({ ...value, subject: e.target.value.slice(0, NOTICE_SUBJECT_MAX) })}
              maxLength={NOTICE_SUBJECT_MAX}
              disabled={disabled}
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <Label htmlFor={`${id}-body`}>Message</Label>
              <span className="text-xs tabular-nums text-muted-foreground">
                {value.body.length.toLocaleString("en-US")}/{NOTICE_BODY_MAX.toLocaleString("en-US")}
              </span>
            </div>
            <Textarea
              ref={bodyRef}
              id={`${id}-body`}
              value={value.body}
              onChange={(e) => onChange({ ...value, body: e.target.value.slice(0, NOTICE_BODY_MAX) })}
              maxLength={NOTICE_BODY_MAX}
              rows={14}
              className="font-mono text-xs leading-relaxed"
              disabled={disabled}
              aria-describedby={`${id}-hint`}
            />
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-muted-foreground">Insert:</span>
              {chips.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => insert(p)}
                  disabled={disabled}
                  title={PLACEHOLDER_HINTS[p]}
                  className="rounded-md border bg-muted/50 px-1.5 py-0.5 font-mono text-[11px] text-foreground transition-colors hover:bg-accent disabled:opacity-50"
                >
                  {`{{${p}}}`}
                </button>
              ))}
            </div>
            <p id={`${id}-hint`} className="text-xs text-muted-foreground">
              Placeholders are filled in when it&apos;s sent — the preview shows where each one goes. Blank lines start a
              new paragraph. Words in <span className="font-mono">[[…]]</span> are yours to write.
            </p>
            {problem ? (
              <p role="alert" className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400">
                <AlertTriangle aria-hidden className="mt-px size-3.5 shrink-0" />
                {problem}
              </p>
            ) : null}
          </div>
        </div>

        <div className="min-w-0 space-y-1.5">
          <p className="text-sm font-medium">Preview</p>
          <NoticePreview kind={kind} subject={value.subject} body={value.body} />
        </div>
      </div>
    </div>
  );
}

/** Notice text as the reader sees it, with a chip where each placeholder goes. */
function Segments({ text }: { text: string }) {
  let segments: NoticeSegment[];
  try {
    segments = splitNotice(text);
  } catch {
    // An unknown placeholder: show it as typed (the composer flags it).
    segments = [{ text }];
  }
  return (
    <>
      {segments.map((seg, i) =>
        "text" in seg ? (
          <React.Fragment key={i}>{seg.text}</React.Fragment>
        ) : (
          <span
            key={i}
            className="mx-0.5 inline-block rounded bg-muted px-1 font-mono text-[11px] leading-5 text-muted-foreground"
          >
            {CHIP_TEXT[seg.placeholder]}
          </span>
        ),
      )}
    </>
  );
}

export function NoticePreview({ kind, subject, body }: { kind: NoticeKind; subject: string; body: string }) {
  const paragraphs = body
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  return (
    <div className="max-h-[28rem] space-y-3 overflow-y-auto rounded-lg border bg-card p-4 text-sm">
      <p className="text-base font-semibold leading-snug">
        {subject.trim() ? <Segments text={subject} /> : <span className="text-muted-foreground">No subject</span>}
      </p>
      {paragraphs.map((p, i) => (
        <p key={i} className="whitespace-pre-wrap break-words leading-relaxed text-muted-foreground">
          <Segments text={p} />
        </p>
      ))}
      {kind === "suspension" ? (
        <span className="inline-flex rounded-md bg-foreground px-3 py-1.5 text-xs font-semibold text-background">
          Appeal this decision
        </span>
      ) : null}
      <p className="border-t pt-3 text-xs text-muted-foreground">
        Sent to their account&apos;s email from SpendChat; replies go to support.
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/* History                                                                    */
/* ------------------------------------------------------------------------- */

const EMAIL_STATUS: Record<AdminNotice["emailStatus"], { label: string; tone: "outline" | "secondary" | "destructive" }> = {
  sent: { label: "Emailed", tone: "secondary" },
  skipped: { label: "Not emailed", tone: "outline" },
  failed: { label: "Email failed", tone: "destructive" },
};

/** Every notice sent about the account, newest first; each body opens in place. */
export function NoticeHistory({ notices }: { notices: AdminNotice[] }) {
  if (notices.length === 0) {
    return (
      <p className="rounded-xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
        No notices sent to this account.
      </p>
    );
  }
  const tag = "h-4.5 px-1.5 text-[11px] leading-none";
  return (
    <ol className="divide-y rounded-xl border">
      {notices.map((n) => {
        const status = EMAIL_STATUS[n.emailStatus];
        const template = getNoticeTemplate(n.templateKey);
        return (
          <li key={n.id} className="px-4 py-3 text-sm">
            <details className="group">
              <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 outline-none [&::-webkit-details-marker]:hidden">
                <ChevronRight
                  aria-hidden
                  className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
                />
                <Badge variant={n.kind === "suspension" ? "destructive" : "secondary"} className={tag}>
                  {NOTICE_KIND_LABELS[n.kind]}
                </Badge>
                <span className="min-w-0 flex-1 truncate font-medium">{n.subject}</span>
                <Badge variant={status.tone} className={tag}>
                  {status.label}
                </Badge>
                <time dateTime={n.createdAt} className="text-xs tabular-nums text-muted-foreground">
                  {formatDateTime(n.createdAt)}
                </time>
              </summary>
              <div className="mt-2 space-y-2 pl-5">
                <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                  <span>by {personEmail(n.sentByEmail)}</span>
                  {n.ground ? <span>Ground: {banGroundLabel(n.ground) ?? n.ground}</span> : null}
                  <span>Template: {template?.label ?? (n.templateKey ? n.templateKey : "own words")}</span>
                </p>
                <p className={cn("whitespace-pre-wrap break-words rounded-lg border bg-muted/30 p-3 text-xs leading-relaxed")}>
                  {n.body}
                </p>
              </div>
            </details>
          </li>
        );
      })}
    </ol>
  );
}
