/**
 * Masking for what leaves the app for a third party — the Telegram ops alerts
 * (`lib/ops-alert-messages.ts`): an email is shown as `r•••@g•••.com`, enough
 * to tell two alerts apart and to recognise an address you already know,
 * never enough to read one off a chat. The site admin console (`/admin`) shows
 * real emails and names to site admins instead (the owner's decision,
 * 2026-12-01 — see `services/admin-monitor.ts`), so don't reach for this there.
 * Pure — imported by server code and client components alike.
 */

const DOT = "•••";

function maskPart(part: string): string {
  return part ? `${part[0]}${DOT}` : DOT;
}

/** `rnithin@gmail.com` → `r•••@g•••.com`; `a@b.co.uk` → `a•••@b•••.uk`. */
export function maskEmail(email: string | null | undefined): string {
  if (!email) return "—";
  const at = email.lastIndexOf("@");
  if (at <= 0 || at === email.length - 1) return DOT;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const dot = domain.lastIndexOf(".");
  const host = dot > 0 ? domain.slice(0, dot) : domain;
  const tld = dot > 0 ? domain.slice(dot + 1) : "";
  return `${maskPart(local)}@${maskPart(host)}${tld ? `.${tld}` : ""}`;
}

/** First 8 characters of a uuid, for compact tables (`0195f3a2…`). */
export function shortId(id: string): string {
  return id.length > 8 ? `${id.slice(0, 8)}…` : id;
}
