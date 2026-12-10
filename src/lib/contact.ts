import { z } from "zod";
import type * as schema from "@/db/schema";

/**
 * The public contact form (`/contact`): the topics, the limits, how a field is
 * cleaned, and the one Zod schema both the browser's inline checks and the
 * server (`services/contact.ts`) validate with — so the two can't disagree.
 * Pure and client-safe: no `server-only`, no secrets, and only *types* from the
 * DB schema (the browser bundle never pulls in the table definitions).
 */

export type ContactReason = (typeof schema.CONTACT_REASONS)[number];
export type ContactStatus = (typeof schema.CONTACT_STATUSES)[number];

/**
 * Every topic and the label people pick it by, in the order the select lists
 * them. A `Record` over the schema's enum, so a reason added there is a type
 * error here until it has a label; `tests/unit/contact.test.ts` checks the order.
 */
export const CONTACT_REASON_LABELS: Record<ContactReason, string> = {
  general: "General question",
  support: "Help using SpendChat",
  billing: "Billing & payments",
  enterprise: "Enterprise & team billing",
  partnership: "Partnership & collaboration",
  contract: "Contracts & legal",
  privacy: "Privacy & data request",
  security: "Report a security issue",
  press: "Press & media",
  feedback: "Product feedback",
  other: "Something else",
};

export const CONTACT_REASON_OPTIONS = Object.keys(CONTACT_REASON_LABELS) as ContactReason[];

export const CONTACT_STATUS_LABELS: Record<ContactStatus, string> = {
  new: "New",
  replied: "Replied",
  closed: "Closed",
  spam: "Spam",
};

export const CONTACT_STATUS_OPTIONS = Object.keys(CONTACT_STATUS_LABELS) as ContactStatus[];

/** Column widths from the `contact_messages` table, and the floors the form asks for. */
export const CONTACT_LIMITS = {
  nameMax: 120,
  emailMax: 254,
  companyMax: 160,
  subjectMin: 3,
  subjectMax: 160,
  messageMin: 20,
  messageMax: 5000,
} as const;

/**
 * A form is refused as a bot's when it's sent sooner than this after the page
 * handed out its form token. The browser waits out the rest before posting, so
 * a person who pastes fast never sees it.
 */
export const CONTACT_MIN_FILL_MS = 3000;

/**
 * The honeypot: a field every person leaves empty because they can't see it
 * (off-screen, `aria-hidden`, out of the tab order, `autocomplete="off"`), and
 * that form-filling bots fill because they fill everything. Its name and label
 * mean nothing on purpose: a field called "website" or "url" is one a
 * browser's or password manager's autofill may fill for a real person, which
 * used to drop their message. A filled one with a valid form token is still
 * stored, as spam (`services/contact.ts`), so a false positive can be found.
 */
export const CONTACT_HONEYPOT_FIELD = "contact_hp";

/** `?reason=enterprise` → "enterprise"; anything that isn't a topic → null. */
export function parseContactReason(raw: unknown): ContactReason | null {
  return typeof raw === "string" && Object.hasOwn(CONTACT_REASON_LABELS, raw) ? (raw as ContactReason) : null;
}

/* ------------------------------------------------------------------------ */
/* Cleaning                                                                  */
/* ------------------------------------------------------------------------ */

// C0 controls except tab, line feed and carriage return; DEL; C1 controls.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
// Direction marks, embeddings, overrides and isolates: they can make text in
// the admin inbox read differently from what was sent ("Trojan Source").
const BIDI_CONTROLS = /[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

/** One line: control and direction characters dropped, every run of whitespace (line breaks too) one space, trimmed. */
export function cleanLine(raw: string): string {
  return raw.replace(CONTROL_CHARS, "").replace(BIDI_CONTROLS, "").replace(/\s+/g, " ").trim();
}

/** Free text: line breaks kept (normalised to `\n`), control and direction characters dropped, trimmed. */
export function cleanText(raw: string): string {
  return raw
    .replace(/\r\n?|[\u2028\u2029]/g, "\n")
    .replace(CONTROL_CHARS, "")
    .replace(BIDI_CONTROLS, "")
    .trim();
}

/* ------------------------------------------------------------------------ */
/* Validation                                                                */
/* ------------------------------------------------------------------------ */

const L = CONTACT_LIMITS;
/** Refused before cleaning, so a huge value is never run through the regexes. */
const RAW_MAX = 20_000;

function line(required: string, max: number, maxMessage: string, min = 1, minMessage = required) {
  return z
    .string({ error: required })
    .max(RAW_MAX, maxMessage)
    .transform(cleanLine)
    .pipe(z.string().min(1, required).min(min, minMessage).max(max, maxMessage));
}

/**
 * What a contact message is, after cleaning. Unknown keys (the honeypot, the
 * form token) are stripped; the service checks those before this runs.
 */
export const contactFieldsSchema = z.object({
  name: line("Enter your name", L.nameMax, `Keep your name under ${L.nameMax} characters`),
  email: z
    .string({ error: "Enter your email address" })
    .max(RAW_MAX, "That email address is too long")
    .transform(cleanLine)
    .pipe(
      z
        .string()
        .min(1, "Enter your email address")
        .max(L.emailMax, "That email address is too long")
        .email("Enter a valid email address, like name@example.com"),
    ),
  company: z
    .string()
    .max(RAW_MAX, `Keep the company name under ${L.companyMax} characters`)
    .nullish()
    .transform((v) => (v == null ? null : cleanLine(v) || null))
    .pipe(z.string().max(L.companyMax, `Keep the company name under ${L.companyMax} characters`).nullable()),
  reason: z
    .enum(CONTACT_REASON_OPTIONS as [ContactReason, ...ContactReason[]], { error: "Pick a topic" })
    .default("general"),
  subject: line(
    "Add a subject",
    L.subjectMax,
    `Keep the subject under ${L.subjectMax} characters`,
    L.subjectMin,
    `Make the subject at least ${L.subjectMin} characters`,
  ),
  message: z
    .string({ error: "Write your message" })
    .max(RAW_MAX, `Keep your message under ${L.messageMax.toLocaleString("en-US")} characters`)
    .transform(cleanText)
    .pipe(
      z
        .string()
        .min(1, "Write your message")
        .min(L.messageMin, `Tell us a little more — at least ${L.messageMin} characters`)
        .max(L.messageMax, `Keep your message under ${L.messageMax.toLocaleString("en-US")} characters`),
    ),
});

export type ContactFields = z.output<typeof contactFieldsSchema>;
export type ContactField = keyof ContactFields;

/** The first message per field, for inline errors (`{ email: "Enter a valid…" }`). */
export function contactFieldErrors(error: z.ZodError): Partial<Record<ContactField, string>> {
  const out: Partial<Record<ContactField, string>> = {};
  for (const issue of error.issues) {
    const key = issue.path[0];
    if (typeof key === "string" && Object.hasOwn(contactFieldsSchema.shape, key) && !(key in out)) {
      out[key as ContactField] = issue.message;
    }
  }
  return out;
}

/* ------------------------------------------------------------------------ */
/* Replying (the admin inbox)                                                */
/* ------------------------------------------------------------------------ */

/** "Re: <subject>", without stacking a second "Re:". */
export function replySubject(subject: string): string {
  const s = subject.trim();
  return /^re:/i.test(s) ? s : `Re: ${s}`;
}

/** How much of the original a reply quotes — a `mailto:` link much longer than this breaks some mail apps. */
const REPLY_QUOTE_CHARS = 1000;

/**
 * A `mailto:` link that opens a reply: to the sender, "Re: <subject>", a
 * greeting and the original quoted below it. Every part is percent-encoded, so
 * nothing in what they typed can add a recipient or a header.
 */
export function replyMailto(m: { email: string; name: string; subject: string; message: string; sentOn: string }): string {
  const firstName = m.name.trim().split(/\s+/)[0] || m.name.trim();
  const original =
    m.message.length > REPLY_QUOTE_CHARS ? `${m.message.slice(0, REPLY_QUOTE_CHARS).trimEnd()}…` : m.message;
  const quoted = original
    .split("\n")
    .map((l) => (l ? `> ${l}` : ">"))
    .join("\n");
  const body = `Hi ${firstName},\n\n\n\n—\nOn ${m.sentOn}, ${m.name.trim()} wrote:\n${quoted}\n`;
  const to = encodeURIComponent(m.email.trim()).replace(/%40/g, "@");
  return `mailto:${to}?subject=${encodeURIComponent(replySubject(m.subject))}&body=${encodeURIComponent(body)}`;
}

/* ------------------------------------------------------------------------ */
/* The browser's side of the response                                        */
/* ------------------------------------------------------------------------ */

/** `POST /api/contact`'s error body: `{ error, code?, fields? }`. */
export type ContactErrorBody = { error?: unknown; code?: unknown; fields?: unknown };

/** What the form says for a failed send. */
export function contactErrorMessage(status: number, body: unknown): string {
  const b = (body && typeof body === "object" ? body : {}) as ContactErrorBody;
  if (status === 429) {
    return typeof b.error === "string" && b.error
      ? b.error
      : "You've sent several messages in a short time. Please wait a while and try again.";
  }
  if (status >= 500) return "We couldn't send your message just now. Please try again in a moment.";
  if (typeof b.error === "string" && b.error) return b.error;
  return "We couldn't send your message. Please check the form and try again.";
}

/** Field errors the server sent back with a 400 `validation_error`, keeping only known fields. */
export function serverFieldErrors(body: unknown): Partial<Record<ContactField, string>> {
  const fields = (body && typeof body === "object" ? (body as ContactErrorBody).fields : null) ?? null;
  if (!fields || typeof fields !== "object") return {};
  const out: Partial<Record<ContactField, string>> = {};
  for (const [k, v] of Object.entries(fields as Record<string, unknown>)) {
    if (Object.hasOwn(contactFieldsSchema.shape, k) && typeof v === "string") out[k as ContactField] = v;
  }
  return out;
}
