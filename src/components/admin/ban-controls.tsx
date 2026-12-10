"use client";

import * as React from "react";
import { AlertTriangle, Ban, Loader2, MailWarning, RefreshCw, Send, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import {
  adminBanUser,
  adminResendSuspensionNotice,
  adminSyncFirebaseBan,
  adminUnbanUser,
  adminWarnUser,
} from "@/actions/admin";
import type { ActionResult } from "@/lib/action-result";
import {
  banGroundLabel,
  isBanGround,
  restoreTemplates,
  suspensionTemplates,
  warningTemplates,
  type BanGround,
  type NoticeKind,
} from "@/lib/account-notices";
import type { NoticeDelivery, NoticeEmailStatus } from "@/services/account-notices";
import type { BanResult, FirebaseBanState } from "@/services/admin-bans";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { formatDateTime } from "./admin-ui";
import { GroundSelect, NoticeComposer, noticeError, templateValue, type NoticeValue } from "./notice-composer";

/**
 * Ban / unban / warn one account, and push the ban to Firebase again when that
 * half didn't take. The database is the source of truth (it commits first);
 * the Firebase line shows what Firebase says *now* — read live by the page —
 * so a mismatch is visible and fixable here. The page re-renders after each
 * action (the actions revalidate `/admin`), which re-reads both.
 *
 * A suspension always carries a notice to the person (Terms §11): a ground, a
 * template, the admin's edits, emailed by the server — which fills in their
 * name at send, so the stored notice keeps the words the admin wrote. A
 * warning is a notice; a restore may carry one. When the email didn't go
 * (no address, mail not set up, a failure) the notice is still on the record,
 * the toast says which, and "Resend notice" sends this suspension's notice
 * again.
 */

export type FirebaseView = FirebaseBanState | "unknown";

const REASON_MAX = 500;

const FIREBASE_TEXT: Record<FirebaseView, string> = {
  disabled: "Disabled — can't sign in",
  enabled: "Enabled — can sign in",
  not_configured: "Not set up on this server — the SpendChat ban holds on its own",
  no_account: "No Firebase account for this person",
  failed: "Couldn't reach Firebase",
  unknown: "Unknown — couldn't be read",
};

/** Does Firebase need the ban pushed again? */
function firebaseOutOfStep(banned: boolean, firebase: FirebaseView): boolean {
  if (firebase === "failed") return true;
  return banned ? firebase === "enabled" : firebase === "disabled";
}

type Kind = "ban" | "change" | "unban" | "sync" | "warn" | "resend";

/** "Notice emailed." — or why it wasn't (it's recorded either way). Empty with no notice. */
function noticeText(delivery: NoticeDelivery | null, resendable = false): { text: string; bad: boolean } {
  switch (delivery) {
    case "sent":
      return { text: "Notice emailed.", bad: false };
    case "no_address":
      return { text: "Notice recorded, but not emailed: the account has no email address.", bad: true };
    case "mail_off":
      return { text: "Notice recorded, but not emailed: mail isn't set up on this server.", bad: true };
    case "failed":
      return {
        text: `Notice recorded, but the email couldn't be sent.${resendable ? " Try Resend notice." : ""}`,
        bad: true,
      };
    default:
      return { text: "", bad: false };
  }
}

const join = (...parts: string[]) => parts.filter(Boolean).join(" ");

/** The toast for an action's outcome, worded by what Firebase and the email did. */
function report(kind: Exclude<Kind, "warn" | "resend">, res: ActionResult<BanResult>): void {
  if (!res.ok) {
    toast.error(res.error);
    return;
  }
  const banned = res.bannedAt !== null;
  const done =
    kind === "ban"
      ? "Banned"
      : kind === "change"
        ? "Saved"
        : kind === "unban"
          ? "Restored"
          : banned
            ? "Ban re-applied"
            : "Unban re-applied";
  const mail = noticeText(res.notice, kind === "ban" || kind === "change");
  const say = (ok: boolean, text: string) => (ok && !mail.bad ? toast.success : toast.warning)(join(text, mail.text));
  if (res.firebase === "unchanged") {
    toast.info("This account isn't banned — nothing changed.");
    return;
  }
  if (res.concurrentChange) {
    say(
      false,
      `${done} — but another admin changed this account's ban at the same moment. Firebase follows the newest change; check the status here.`,
    );
    return;
  }
  switch (res.firebase) {
    case "disabled":
      if (banned) say(true, `${done}. Signed out everywhere and blocked in Firebase.`);
      else say(false, `${done} in SpendChat, but Firebase still blocks sign-in. Retry Firebase.`);
      return;
    case "enabled":
      if (!banned) say(true, `${done}. They can sign in again.`);
      else say(false, `${done} in SpendChat, but Firebase still lets them sign in. Retry Firebase.`);
      return;
    case "not_configured":
      say(true, `${done} in SpendChat; Firebase isn't set up on this server.`);
      return;
    case "no_account":
      say(true, `${done} in SpendChat; there's no Firebase account to change.`);
      return;
    case "failed":
      say(false, `${done} in SpendChat, but Firebase didn't update. Retry Firebase.`);
      return;
  }
}

/** The newest suspension notice of the current ban, as the page knows it. */
export type SuspensionNoticeView = { emailStatus: NoticeEmailStatus; createdAt: string };

const NOTICE_STATUS_TEXT: Record<NoticeEmailStatus, string> = {
  sent: "Emailed",
  skipped: "Recorded, not emailed (no address, or mail isn't set up)",
  failed: "Recorded, but the email failed",
};

export function BanControls({
  userId,
  bannedAt,
  banReason,
  banGround,
  isSiteAdmin,
  isSelf,
  hasEmail,
  suspensionNotice,
  firebase,
}: {
  userId: string;
  bannedAt: string | null;
  banReason: string | null;
  /** The ground the person was told (null when not banned, or a ban from before grounds). */
  banGround: string | null;
  isSiteAdmin: boolean;
  /** The admin looking at their own account. */
  isSelf: boolean;
  /** The account has an email address to send notices to. */
  hasEmail: boolean;
  /** The newest suspension notice of the current ban; null when there's none (or no ban). */
  suspensionNotice: SuspensionNoticeView | null;
  firebase: FirebaseView;
}) {
  const [open, setOpen] = React.useState<"ban" | "unban" | "warn" | "resend" | null>(null);
  const [pending, setPending] = React.useState<Kind | null>(null);
  const banned = bannedAt !== null;
  const outOfStep = firebaseOutOfStep(banned, firebase);
  const cantAct = isSiteAdmin || isSelf;

  async function run<T extends object>(
    kind: Kind,
    call: () => Promise<ActionResult<T>>,
    show: (res: ActionResult<T>) => void,
  ): Promise<boolean> {
    setPending(kind);
    try {
      const res = await call();
      show(res);
      return res.ok;
    } catch {
      toast.error("Something went wrong. Try again.");
      return false;
    } finally {
      setPending(null);
    }
  }

  const close = (o: boolean) => {
    if (!o && pending === null) setOpen(null);
  };

  return (
    <div className="space-y-4 rounded-xl border bg-card p-4">
      <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[8rem_1fr]">
        <dt className="text-muted-foreground">SpendChat</dt>
        <dd className="flex flex-wrap items-center gap-2">
          {banned ? (
            <>
              <Badge variant="destructive" className="h-4.5 px-1.5 text-[11px] leading-none">
                Banned
              </Badge>
              <span className="text-muted-foreground">since {formatDateTime(bannedAt)}</span>
            </>
          ) : (
            <Badge variant="outline" className="h-4.5 px-1.5 text-[11px] leading-none">
              Active
            </Badge>
          )}
        </dd>

        {banned ? (
          <>
            <dt className="text-muted-foreground">Ground</dt>
            <dd>
              {banGroundLabel(banGround) ?? <span className="text-muted-foreground">None recorded</span>}
              <span className="mt-0.5 block text-xs text-muted-foreground">What they were told.</span>
            </dd>
            <dt className="text-muted-foreground">Private note</dt>
            <dd className="whitespace-pre-wrap break-words">
              {banReason || <span className="text-muted-foreground">—</span>}
              <span className="mt-0.5 block text-xs text-muted-foreground">Only site admins see this.</span>
            </dd>
            <dt className="text-muted-foreground">Notice</dt>
            <dd className="space-y-1">
              {suspensionNotice ? (
                <span>
                  {NOTICE_STATUS_TEXT[suspensionNotice.emailStatus]} · {formatDateTime(suspensionNotice.createdAt)}
                </span>
              ) : (
                <span className="text-muted-foreground">None sent for this suspension</span>
              )}
              {!suspensionNotice || suspensionNotice.emailStatus !== "sent" ? (
                <p className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400">
                  <AlertTriangle aria-hidden className="mt-px size-3.5 shrink-0" />
                  {suspensionNotice
                    ? "They may not know why they can't sign in. Resend the notice, or write a new one."
                    : "They haven't been told why. Write a notice with “Change ground or note”."}
                </p>
              ) : null}
            </dd>
          </>
        ) : null}

        <dt className="text-muted-foreground">Firebase</dt>
        <dd className="space-y-1">
          <span>{FIREBASE_TEXT[firebase]}</span>
          {outOfStep && firebase !== "failed" ? (
            <p className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400">
              <AlertTriangle aria-hidden className="mt-px size-3.5 shrink-0" />
              {banned
                ? "Banned here, but Firebase still lets them sign in."
                : "Not banned here, but Firebase still blocks their sign-in."}
            </p>
          ) : null}
        </dd>
      </dl>

      <div className="flex flex-wrap items-center gap-2 border-t pt-4">
        {banned ? (
          <>
            <Button variant="outline" onClick={() => setOpen("unban")} disabled={pending !== null}>
              {pending === "unban" ? (
                <Loader2 aria-hidden className="size-4 animate-spin" />
              ) : (
                <ShieldCheck aria-hidden className="size-4" />
              )}
              Unban
            </Button>
            {suspensionNotice ? (
              <Button variant="outline" onClick={() => setOpen("resend")} disabled={pending !== null}>
                {pending === "resend" ? (
                  <Loader2 aria-hidden className="size-4 animate-spin" />
                ) : (
                  <Send aria-hidden className="size-4" />
                )}
                Resend notice
              </Button>
            ) : null}
            <Button variant="ghost" onClick={() => setOpen("ban")} disabled={pending !== null || cantAct}>
              Change ground or note
            </Button>
          </>
        ) : (
          <>
            <Button variant="destructive" onClick={() => setOpen("ban")} disabled={pending !== null || cantAct}>
              <Ban aria-hidden className="size-4" /> Ban account
            </Button>
            <Button variant="outline" onClick={() => setOpen("warn")} disabled={pending !== null || cantAct}>
              <MailWarning aria-hidden className="size-4" /> Send warning
            </Button>
          </>
        )}
        {outOfStep ? (
          <Button
            variant="outline"
            onClick={() => void run("sync", () => adminSyncFirebaseBan(userId), (res) => report("sync", res))}
            disabled={pending !== null}
          >
            {pending === "sync" ? (
              <Loader2 aria-hidden className="size-4 animate-spin" />
            ) : (
              <RefreshCw aria-hidden className="size-4" />
            )}
            Retry Firebase
          </Button>
        ) : null}
        {cantAct && !banned ? (
          <p className="text-xs text-muted-foreground">
            {isSelf
              ? "You can't ban or warn your own account."
              : "Site admins can't be banned or warned — take them off ADMIN_EMAILS first."}
          </p>
        ) : null}
      </div>

      <BanDialog
        open={open === "ban"}
        onOpenChange={close}
        changing={banned}
        initialGround={isBanGround(banGround) ? banGround : ""}
        initialReason={banned ? (banReason ?? "") : ""}
        hasEmail={hasEmail}
        pending={pending === "ban" || pending === "change"}
        onSubmit={async (input) => {
          const kind = banned ? "change" : "ban";
          const ok = await run(kind, () => adminBanUser({ userId, ...input }), (res) => report(kind, res));
          if (ok) setOpen(null);
        }}
      />

      <ResendDialog
        open={open === "resend"}
        onOpenChange={close}
        hasEmail={hasEmail}
        pending={pending === "resend"}
        onConfirm={async () => {
          const ok = await run(
            "resend",
            () => adminResendSuspensionNotice(userId),
            (res) => {
              if (!res.ok) return void toast.error(res.error);
              const mail = noticeText(res.notice);
              (mail.bad ? toast.warning : toast.success)(mail.text);
            },
          );
          if (ok) setOpen(null);
        }}
      />

      <UnbanDialog
        open={open === "unban"}
        onOpenChange={close}
        hasEmail={hasEmail}
        pending={pending === "unban"}
        onSubmit={async (input) => {
          const ok = await run("unban", () => adminUnbanUser({ userId, ...input }), (res) => report("unban", res));
          if (ok) setOpen(null);
        }}
      />

      <WarnDialog
        open={open === "warn"}
        onOpenChange={close}
        hasEmail={hasEmail}
        pending={pending === "warn"}
        onSubmit={async (input) => {
          const ok = await run(
            "warn",
            () => adminWarnUser({ userId, ...input }),
            (res) => {
              if (!res.ok) return void toast.error(res.error);
              const mail = noticeText(res.notice);
              (mail.bad ? toast.warning : toast.success)(join("Warning recorded.", mail.text));
            },
          );
          if (ok) setOpen(null);
        }}
      />
    </div>
  );
}

/** Opening a dialog starts it fresh: `reset` runs on each open. */
function useFreshOnOpen(open: boolean, reset: () => void) {
  const [wasOpen, setWasOpen] = React.useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) reset();
  }
}

const WIDE = "sm:max-w-4xl";

function SubmitRow({
  pending,
  disabled,
  label,
  destructive,
  onCancel,
  problem,
}: {
  pending: boolean;
  disabled: boolean;
  label: string;
  destructive?: boolean;
  onCancel: () => void;
  problem: string | null;
}) {
  return (
    <DialogFooter className="items-center">
      {problem ? <p className="mr-auto text-xs text-muted-foreground">{problem}</p> : null}
      <Button type="button" variant="outline" onClick={onCancel} disabled={pending}>
        Cancel
      </Button>
      <Button type="submit" variant={destructive ? "destructive" : "default"} disabled={disabled || pending}>
        {pending ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}
        {label}
      </Button>
    </DialogFooter>
  );
}

/** Said before sending when the account has nowhere to email a notice to. */
function NoAddressNote({ show }: { show: boolean }) {
  if (!show) return null;
  return (
    <p className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400">
      <AlertTriangle aria-hidden className="mt-px size-3.5 shrink-0" />
      This account has no email address: the notice is recorded, but it can&apos;t be emailed.
    </p>
  );
}

function BanDialog({
  open,
  onOpenChange,
  changing,
  initialGround,
  initialReason,
  hasEmail,
  pending,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Already banned: this changes the ground or the note. */
  changing: boolean;
  initialGround: BanGround | "";
  initialReason: string;
  hasEmail: boolean;
  pending: boolean;
  onSubmit: (input: { ground: BanGround; reason: string; notice: NoticeValue | null }) => Promise<void>;
}) {
  const id = React.useId();
  const [ground, setGround] = React.useState<BanGround | "">(initialGround);
  const [reason, setReason] = React.useState(initialReason);
  // Changing a ban: whether to send a new notice for an unchanged ground.
  const [sendNew, setSendNew] = React.useState(false);
  const [notice, setNotice] = React.useState<NoticeValue | null>(null);

  function pickGround(g: BanGround) {
    setGround(g);
    setNotice(templateValue(suspensionTemplates(g)[0]!));
  }

  useFreshOnOpen(open, () => {
    setGround(initialGround);
    setReason(initialReason);
    setSendNew(false);
    setNotice(initialGround ? templateValue(suspensionTemplates(initialGround)[0]!) : null);
  });

  const trimmed = reason.trim();
  const groundChanged = changing && ground !== initialGround;
  // A suspension, and a new ground, always come with a notice (Terms §11); a reworded note only when asked.
  const withNotice = !changing || groundChanged || sendNew;
  const unchanged = changing && !groundChanged && !sendNew && trimmed === initialReason.trim();
  // The composer shows its own problems; this is the rest of the form's.
  const formProblem = !ground
    ? "Choose the ground first."
    : !trimmed
      ? "Add a private note."
      : unchanged
        ? "Change the ground or the note, or send a new notice."
        : null;
  const problem = formProblem ?? (withNotice ? (notice ? noticeError("suspension", notice) : "Write the notice.") : null);

  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className={WIDE}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (problem || pending || !ground) return;
            void onSubmit({ ground, reason: trimmed, notice: withNotice ? notice : null });
          }}
        >
          <DialogHeader>
            <DialogTitle>{changing ? "Change the ground or note" : "Ban this account?"}</DialogTitle>
            <DialogDescription>
              {changing
                ? "The ban stays as it is, and the change is logged. A new ground is always sent to them as a new notice; with only a new private note, sending one is up to you."
                : "Use this for abuse — it takes effect at once. They're always sent a notice saying what we did and why, with a link to appeal within 30 days."}
            </DialogDescription>
          </DialogHeader>

          {changing ? null : (
            <ul className="space-y-1.5 rounded-lg border bg-muted/40 px-3 py-2.5 text-sm">
              <li>They&apos;re signed out everywhere and can&apos;t sign in again until they&apos;re unbanned.</li>
              <li>Their data is kept — nothing in the account is deleted or changed.</li>
              <li>
                Plans they pay for <span className="font-medium">keep billing</span> — a ban doesn&apos;t cancel a
                subscription.
              </li>
            </ul>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-ground`}>Ground</Label>
              <GroundSelect id={`${id}-ground`} value={ground} onChange={pickGround} disabled={pending} />
              <p className="text-xs text-muted-foreground">Shown to them on the suspended page and in the notice.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-reason`}>Private note — only admins see this</Label>
              <Textarea
                id={`${id}-reason`}
                value={reason}
                onChange={(e) => setReason(e.target.value.slice(0, REASON_MAX))}
                maxLength={REASON_MAX}
                rows={3}
                required
                placeholder="What happened, for the other admins. Never sent to the person."
                disabled={pending}
              />
              <p className="text-right text-xs tabular-nums text-muted-foreground">
                {reason.length}/{REASON_MAX}
              </p>
            </div>
          </div>

          {changing ? (
            <EmailSwitch
              id={`${id}-send`}
              checked={withNotice}
              onChange={setSendNew}
              disabled={pending || !ground || groundChanged}
              label="Send a new notice"
              hint={
                groundChanged
                  ? "Needed for a new ground — it's what they're told."
                  : "With a fresh link to appeal within 30 days."
              }
            />
          ) : null}

          {withNotice && ground && notice ? (
            <>
              <NoAddressNote show={!hasEmail} />
              <NoticeComposer
                kind="suspension"
                templates={suspensionTemplates(ground)}
                value={notice}
                onChange={setNotice}
                disabled={pending}
              />
            </>
          ) : null}

          <SubmitRow
            pending={pending}
            disabled={problem !== null}
            label={changing ? (withNotice ? "Save and send notice" : "Save") : "Ban and send notice"}
            destructive={!changing}
            onCancel={() => onOpenChange(false)}
            problem={formProblem}
          />
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Confirm sending this suspension's notice again. */
function ResendDialog({
  open,
  onOpenChange,
  hasEmail,
  pending,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  hasEmail: boolean;
  pending: boolean;
  onConfirm: () => Promise<void>;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!pending) void onConfirm();
          }}
        >
          <DialogHeader>
            <DialogTitle>Send the suspension notice again?</DialogTitle>
            <DialogDescription>
              They get a copy of the latest notice about this suspension, with a fresh link to appeal within 30 days.
              It&apos;s added to the notices on this page.
            </DialogDescription>
          </DialogHeader>
          <NoAddressNote show={!hasEmail} />
          <SubmitRow pending={pending} disabled={false} label="Send again" onCancel={() => onOpenChange(false)} problem={null} />
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EmailSwitch({
  id,
  checked,
  onChange,
  disabled,
  label,
  hint,
}: {
  id: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  label: string;
  hint?: string;
}) {
  return (
    <div className="flex items-center gap-3 rounded-lg border px-3 py-2.5">
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} />
      <div className="min-w-0">
        <Label htmlFor={id}>{label}</Label>
        {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      </div>
    </div>
  );
}

type RestoreMode = "quiet" | "notice" | "warning";

const RESTORE_MODES: { key: RestoreMode; label: string; hint: string }[] = [
  { key: "quiet", label: "Restore quietly", hint: "No email." },
  { key: "notice", label: "Restore with a notice", hint: "Tell them they can sign in again." },
  { key: "warning", label: "Restore with a warning", hint: "Restore, and warn them about what must not happen again." },
];

function UnbanDialog({
  open,
  onOpenChange,
  hasEmail,
  pending,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  hasEmail: boolean;
  pending: boolean;
  onSubmit: (input: { notice: NoticeValue | null; warning: boolean }) => Promise<void>;
}) {
  const [mode, setMode] = React.useState<RestoreMode>("notice");
  const [notice, setNotice] = React.useState<NoticeValue>(templateValue(restoreTemplates(false)[0]!));

  function pick(next: RestoreMode) {
    setMode(next);
    if (next !== "quiet") setNotice(templateValue(restoreTemplates(next === "warning")[0]!));
  }
  useFreshOnOpen(open, () => pick("notice"));

  const kind: NoticeKind = mode === "warning" ? "warning" : "reinstatement";
  const problem = mode === "quiet" ? null : noticeError(kind, notice);

  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className={mode === "quiet" ? undefined : WIDE}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (problem || pending) return;
            void onSubmit({ notice: mode === "quiet" ? null : notice, warning: mode === "warning" });
          }}
        >
          <DialogHeader>
            <DialogTitle>Unban this account?</DialogTitle>
            <DialogDescription>
              They can sign in again straight away, and their Firebase account is re-enabled. The ground and the
              private note are cleared; the activity log keeps the ban and the unban.
            </DialogDescription>
          </DialogHeader>

          <div role="radiogroup" aria-label="How to restore" className="grid gap-2 sm:grid-cols-3">
            {RESTORE_MODES.map((m) => (
              <button
                key={m.key}
                type="button"
                role="radio"
                aria-checked={mode === m.key}
                onClick={() => pick(m.key)}
                disabled={pending}
                className={cn(
                  "rounded-lg border px-3 py-2 text-left text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                  mode === m.key ? "border-foreground bg-accent/60" : "hover:bg-accent/40",
                )}
              >
                <span className="block font-medium">{m.label}</span>
                <span className="block text-xs text-muted-foreground">{m.hint}</span>
              </button>
            ))}
          </div>

          {mode === "quiet" ? null : (
            <>
              <NoAddressNote show={!hasEmail} />
              <NoticeComposer
                key={mode}
                kind={kind}
                templates={restoreTemplates(mode === "warning")}
                value={notice}
                onChange={setNotice}
                disabled={pending}
              />
            </>
          )}

          <SubmitRow
            pending={pending}
            disabled={problem !== null}
            label={mode === "quiet" ? "Restore" : "Restore and send"}
            onCancel={() => onOpenChange(false)}
            problem={null}
          />
        </form>
      </DialogContent>
    </Dialog>
  );
}

function WarnDialog({
  open,
  onOpenChange,
  hasEmail,
  pending,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  hasEmail: boolean;
  pending: boolean;
  onSubmit: (input: { ground: BanGround; notice: NoticeValue }) => Promise<void>;
}) {
  const id = React.useId();
  const [ground, setGround] = React.useState<BanGround | "">("");
  const [notice, setNotice] = React.useState<NoticeValue | null>(null);

  useFreshOnOpen(open, () => {
    setGround("");
    setNotice(null);
  });

  function pickGround(g: BanGround) {
    setGround(g);
    setNotice(templateValue(warningTemplates(g)[0]!));
  }

  const problem = !ground || !notice ? "Choose the ground first." : noticeError("warning", notice);

  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className={WIDE}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (problem || pending || !ground || !notice) return;
            void onSubmit({ ground, notice });
          }}
        >
          <DialogHeader>
            <DialogTitle>Send a warning</DialogTitle>
            <DialogDescription>
              Nothing about the account changes — they can keep using SpendChat. The warning is emailed to them and
              kept on this page.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-1.5 sm:max-w-sm">
            <Label htmlFor={`${id}-ground`}>Ground</Label>
            <GroundSelect id={`${id}-ground`} value={ground} onChange={pickGround} disabled={pending} />
          </div>

          {ground && notice ? (
            <>
              <NoAddressNote show={!hasEmail} />
              <NoticeComposer
                kind="warning"
                templates={warningTemplates(ground)}
                value={notice}
                onChange={setNotice}
                disabled={pending}
              />
            </>
          ) : null}

          <SubmitRow
            pending={pending}
            disabled={problem !== null}
            label="Send warning"
            onCancel={() => onOpenChange(false)}
            problem={!ground ? problem : null}
          />
        </form>
      </DialogContent>
    </Dialog>
  );
}
