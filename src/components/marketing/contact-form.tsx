"use client";

import * as React from "react";
import Link from "next/link";
import { AlertCircle, CheckCircle2, ChevronDown, Loader2, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  CONTACT_HONEYPOT_FIELD,
  CONTACT_LIMITS,
  CONTACT_MIN_FILL_MS,
  CONTACT_REASON_LABELS,
  CONTACT_REASON_OPTIONS,
  contactErrorMessage,
  contactFieldErrors,
  contactFieldsSchema,
  parseContactReason,
  serverFieldErrors,
  type ContactField,
  type ContactReason,
} from "@/lib/contact";
import { siteConfig } from "@/lib/site";
import { cn } from "@/lib/utils";

/**
 * The public contact form (`/contact`). Inline checks run on the same Zod
 * schema the server validates with (`lib/contact.ts`), so what the form
 * accepts the server accepts. Anti-spam needs nothing from the person: a
 * signed form token fetched on mount (good for one message; sent back with
 * it — the browser waits out the 3-second floor itself, so a fast paste never
 * fails, and swaps an expired or used token for a fresh one by itself) and a
 * honeypot field nobody can see. The form itself sets no cookie and loads no
 * third-party script; the marketing layout may load analytics once the
 * visitor consents (Clarity), so the whole form is masked from session
 * recording (`data-clarity-mask`). `?reason=enterprise` (any topic key)
 * preselects the topic.
 */

type Values = {
  name: string;
  email: string;
  company: string;
  subject: string;
  message: string;
};

const EMPTY: Values = { name: "", email: "", company: "", subject: "", message: "" };

/** Where focus goes first when a send is refused for a field. */
const FIELD_ORDER: ContactField[] = ["name", "email", "company", "reason", "subject", "message"];

/** Past nine tenths of the cap the counter turns amber, as the feedback dialog's does. */
const COUNT_WARN_AT = 0.9;

const REASON_HINTS: Partial<Record<ContactReason, React.ReactNode>> = {
  billing: "Include your workspace's name and the date of the charge. Never send a full card number.",
  enterprise: "Tell us roughly how many people and workspaces you have in mind, and how you'd like to be billed.",
  privacy: "Write from the email on your account and say what you'd like: a copy of your data, a correction, or deletion.",
  security: (
    <>
      Please don&apos;t include exploit details here. Report vulnerabilities privately through{" "}
      <a
        href={`${siteConfig.links.github}/security/advisories/new`}
        target="_blank"
        rel="noreferrer"
        className="font-medium text-foreground underline underline-offset-4"
      >
        GitHub&apos;s private reporting
      </a>
      , or send a short note here and we&apos;ll follow up.
    </>
  ),
};

/** `?reason=` from the address bar, read without an effect (and as null on the server). */
const noSubscribe = () => () => {};
function useReasonParam(): ContactReason | null {
  return React.useSyncExternalStore(
    noSubscribe,
    () => parseContactReason(new URLSearchParams(window.location.search).get("reason")),
    () => null,
  );
}

/**
 * The server drops a form sent within `CONTACT_MIN_FILL_MS` of its token as a
 * bot's; wait out whatever's left of that (plus a margin) before posting.
 */
function waitOutFillTime(issuedAt: number): Promise<void> {
  const wait = CONTACT_MIN_FILL_MS + 250 - (Date.now() - issuedAt);
  return wait > 0 ? new Promise((resolve) => setTimeout(resolve, wait)) : Promise.resolve();
}

type Sent = { status: number; body: unknown };

export function ContactForm() {
  const ids = React.useId();
  const id = (field: string) => `${ids}-${field}`;

  const reasonParam = useReasonParam();
  const [values, setValues] = React.useState<Values>(EMPTY);
  const [reasonChoice, setReasonChoice] = React.useState<ContactReason | null>(null);
  const reason = reasonChoice ?? reasonParam ?? "general";

  const [touched, setTouched] = React.useState<Partial<Record<ContactField, boolean>>>({});
  const [attempted, setAttempted] = React.useState(false);
  const [serverErrors, setServerErrors] = React.useState<Partial<Record<ContactField, string>>>({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [sending, setSending] = React.useState(false);
  const [sentTo, setSentTo] = React.useState<string | null>(null);

  const formRef = React.useRef<HTMLFormElement>(null);
  const honeypotRef = React.useRef<HTMLInputElement>(null);
  const successRef = React.useRef<HTMLHeadingElement>(null);
  const token = React.useRef<{ value: string; at: number } | null>(null);

  const fetchToken = React.useCallback(async (): Promise<void> => {
    try {
      const res = await fetch("/api/contact", { cache: "no-store" });
      const body: unknown = await res.json().catch(() => null);
      const value = body && typeof body === "object" ? (body as { token?: unknown }).token : null;
      if (res.ok && typeof value === "string") token.current = { value, at: Date.now() };
    } catch {
      // Offline or blocked: the send fetches one again.
    }
  }, []);

  React.useEffect(() => {
    void fetchToken();
  }, [fetchToken]);

  React.useEffect(() => {
    if (sentTo) successRef.current?.focus();
  }, [sentTo]);

  const payload = { ...values, company: values.company || null, reason };
  const check = contactFieldsSchema.safeParse(payload);
  const clientErrors = check.success ? {} : contactFieldErrors(check.error);

  function errorFor(field: ContactField): string | undefined {
    return serverErrors[field] ?? (attempted || touched[field] ? clientErrors[field] : undefined);
  }

  function update(field: keyof Values, value: string) {
    setValues((v) => ({ ...v, [field]: value }));
    if (serverErrors[field]) {
      setServerErrors((errors) => {
        const next = { ...errors };
        delete next[field];
        return next;
      });
    }
  }

  function blur(field: ContactField) {
    setTouched((t) => (t[field] ? t : { ...t, [field]: true }));
  }

  function focusField(field: ContactField) {
    formRef.current?.querySelector<HTMLElement>(`[name="${field}"]`)?.focus();
  }

  async function post(): Promise<Sent | null> {
    if (!token.current) await fetchToken();
    const t = token.current;
    if (!t) return null;
    await waitOutFillTime(t.at);
    const res = await fetch("/api/contact", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...payload,
        [CONTACT_HONEYPOT_FIELD]: honeypotRef.current?.value ?? "",
        formToken: t.value,
      }),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending) return;
    setAttempted(true);
    setFormError(null);
    if (!check.success) {
      const first = FIELD_ORDER.find((f) => clientErrors[f]);
      if (first) focusField(first);
      return;
    }

    setSending(true);
    try {
      let sent = await post();
      const code = (r: Sent | null) => (r?.body && typeof r.body === "object" ? (r.body as { code?: unknown }).code : null);
      if (sent && sent.status === 400 && code(sent) === "form_expired") {
        // Left open for hours, already used, or the server's key changed: take a fresh token and send once more.
        token.current = null;
        sent = await post();
      }
      if (!sent) {
        setFormError("We couldn't reach the server. Check your connection and try again.");
        return;
      }
      if (sent.status >= 200 && sent.status < 300) {
        setSentTo(check.data.email);
        return;
      }
      const fields = serverFieldErrors(sent.body);
      setServerErrors(fields);
      setFormError(contactErrorMessage(sent.status, sent.body));
      const first = FIELD_ORDER.find((f) => fields[f]);
      if (first) focusField(first);
    } catch {
      setFormError("We couldn't reach the server. Check your connection and try again.");
    } finally {
      setSending(false);
    }
  }

  function reset() {
    setValues(EMPTY);
    setReasonChoice(null);
    setTouched({});
    setAttempted(false);
    setServerErrors({});
    setFormError(null);
    setSentTo(null);
    // A token is good for one message; the next one needs its own.
    token.current = null;
    void fetchToken();
  }

  if (sentTo) {
    return (
      <div role="status" className="flex flex-col items-center px-2 py-10 text-center sm:py-14">
        <span className="flex size-12 items-center justify-center rounded-full border bg-background">
          <CheckCircle2 aria-hidden className="size-6 text-emerald-600 dark:text-emerald-400" />
        </span>
        <h2 ref={successRef} tabIndex={-1} className="mt-5 text-xl font-semibold tracking-tight outline-none">
          Message sent
        </h2>
        <p className="mt-2 max-w-md text-pretty text-muted-foreground">
          Thanks — we&apos;ll reply to <span className="font-medium break-all text-foreground">{sentTo}</span>, usually
          within two business days.
        </p>
        <Button type="button" variant="outline" className="mt-6" onClick={reset}>
          Send another message
        </Button>
      </div>
    );
  }

  const messageLength = values.message.length;
  const hint = REASON_HINTS[reason];

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={onSubmit}
      aria-busy={sending || undefined}
      // What people type here never goes into a session recording, if analytics is on.
      data-clarity-mask="true"
      className="space-y-5"
    >
      <div className="grid gap-5 sm:grid-cols-2">
        <Field id={id("name")} label="Your name" error={errorFor("name")}>
          <Input
            id={id("name")}
            name="name"
            autoComplete="name"
            maxLength={CONTACT_LIMITS.nameMax}
            value={values.name}
            onChange={(e) => update("name", e.target.value)}
            onBlur={() => blur("name")}
            aria-required
            {...invalidProps(id("name"), errorFor("name"))}
            className="h-10 px-3"
          />
        </Field>
        <Field id={id("email")} label="Email" error={errorFor("email")} hint="We'll reply to this address.">
          <Input
            id={id("email")}
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={CONTACT_LIMITS.emailMax}
            value={values.email}
            onChange={(e) => update("email", e.target.value)}
            onBlur={() => blur("email")}
            aria-required
            {...invalidProps(id("email"), errorFor("email"), true)}
            className="h-10 px-3"
          />
        </Field>
        <Field id={id("company")} label="Company" optional error={errorFor("company")}>
          <Input
            id={id("company")}
            name="company"
            autoComplete="organization"
            maxLength={CONTACT_LIMITS.companyMax}
            value={values.company}
            onChange={(e) => update("company", e.target.value)}
            onBlur={() => blur("company")}
            {...invalidProps(id("company"), errorFor("company"))}
            className="h-10 px-3"
          />
        </Field>
        <Field id={id("reason")} label="Topic" error={errorFor("reason")}>
          <div className="relative">
            <select
              id={id("reason")}
              name="reason"
              value={reason}
              onChange={(e) => setReasonChoice(parseContactReason(e.target.value) ?? "general")}
              {...invalidProps(id("reason"), errorFor("reason"), Boolean(hint))}
              className="h-10 w-full appearance-none rounded-lg border border-input bg-background py-1 pr-9 pl-3 text-base transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive md:text-sm dark:bg-input/30"
            >
              {CONTACT_REASON_OPTIONS.map((r) => (
                <option key={r} value={r}>
                  {CONTACT_REASON_LABELS[r]}
                </option>
              ))}
            </select>
            <ChevronDown
              aria-hidden
              className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground"
            />
          </div>
        </Field>
      </div>

      {hint ? (
        <p id={`${id("reason")}-hint`} className="-mt-1 rounded-lg border bg-muted/40 px-3 py-2.5 text-sm text-muted-foreground">
          {hint}
        </p>
      ) : null}

      <Field id={id("subject")} label="Subject" error={errorFor("subject")}>
        <Input
          id={id("subject")}
          name="subject"
          maxLength={CONTACT_LIMITS.subjectMax}
          value={values.subject}
          onChange={(e) => update("subject", e.target.value)}
          onBlur={() => blur("subject")}
          aria-required
          {...invalidProps(id("subject"), errorFor("subject"))}
          className="h-10 px-3"
        />
      </Field>

      <Field
        id={id("message")}
        label="Message"
        error={errorFor("message")}
        hint={
          <span className="flex items-center justify-between gap-3">
            <span>
              {messageLength < CONTACT_LIMITS.messageMin
                ? `At least ${CONTACT_LIMITS.messageMin} characters.`
                : "The more detail, the faster we can help."}
            </span>
            <span
              className={cn(
                "shrink-0 tabular-nums",
                messageLength >= CONTACT_LIMITS.messageMax * COUNT_WARN_AT && "text-amber-600 dark:text-amber-400",
              )}
            >
              {messageLength.toLocaleString("en-US")} / {CONTACT_LIMITS.messageMax.toLocaleString("en-US")}
            </span>
          </span>
        }
      >
        <Textarea
          id={id("message")}
          name="message"
          rows={7}
          maxLength={CONTACT_LIMITS.messageMax}
          value={values.message}
          onChange={(e) => update("message", e.target.value)}
          onBlur={() => blur("message")}
          aria-required
          {...invalidProps(id("message"), errorFor("message"), true)}
          className="min-h-40 max-h-[28rem] px-3 py-2.5"
        />
      </Field>

      {/* Honeypot: invisible to people and screen readers, out of the tab order; bots fill it.
          Its name and label mean nothing, so no autofill mistakes it for a field it knows. */}
      <div aria-hidden="true" className="absolute -left-[10000px] top-auto h-px w-px overflow-hidden">
        <label htmlFor={id(CONTACT_HONEYPOT_FIELD)}>Leave this empty</label>
        <input
          ref={honeypotRef}
          id={id(CONTACT_HONEYPOT_FIELD)}
          name={CONTACT_HONEYPOT_FIELD}
          type="text"
          tabIndex={-1}
          autoComplete="off"
          defaultValue=""
        />
      </div>

      {formError ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive"
        >
          <AlertCircle aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>{formError}</span>
        </div>
      ) : null}

      <div className="space-y-3">
        <Button type="submit" disabled={sending} className="h-11 w-full gap-2 rounded-xl px-6 text-base sm:w-auto">
          {sending ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <Send aria-hidden className="size-4" />}
          {sending ? "Sending…" : "Send message"}
        </Button>
        <p className="text-xs text-muted-foreground">
          We use these details only to reply to you. See our{" "}
          <Link href="/privacy" className="font-medium text-foreground underline-offset-4 hover:underline">
            Privacy Policy
          </Link>
          .
        </p>
      </div>
    </form>
  );
}

/** `aria-invalid` + `aria-describedby` (the error, then the hint) for a control. */
function invalidProps(controlId: string, error: string | undefined, hasHint = false) {
  const describedBy = [error ? `${controlId}-error` : null, hasHint ? `${controlId}-hint` : null].filter(Boolean);
  return {
    "aria-invalid": error ? true : undefined,
    "aria-describedby": describedBy.length > 0 ? describedBy.join(" ") : undefined,
  } as const;
}

function Field({
  id,
  label,
  optional,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  optional?: boolean;
  hint?: React.ReactNode;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>
        {label}
        {optional ? <span className="font-normal text-muted-foreground">(optional)</span> : null}
      </Label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="flex items-center gap-1.5 text-sm text-destructive">
          <AlertCircle aria-hidden className="size-3.5 shrink-0" />
          {error}
        </p>
      ) : null}
      {hint ? (
        <div id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </div>
      ) : null}
    </div>
  );
}
