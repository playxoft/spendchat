import { isDisposableEmail } from "@/lib/disposable-email";
import { ACADEMIC_DOMAINS, ACADEMIC_ENDINGS, NOT_ACADEMIC, UNTRUSTED_DOMAINS } from "./data";

/**
 * Is an email address a college or university one? Checked against two open
 * lists shipped inside the app (`./data.ts`, built by
 * `scripts/academic-domains.mjs` from JetBrains/swot and
 * Hipo/university-domains-list) — nothing is sent anywhere to decide it.
 *
 * What a match proves: the address belongs to a college or university, and the
 * confirmation email proves the person can read it. What it doesn't: that
 * they still study there (staff and graduates often keep their address) or
 * their age (the form's tick box). An address the lists don't know is never
 * refused for that — small and new colleges are often missing — it just needs
 * a student ID photo instead. Pure and dependency-light; unit-tested.
 */

export type StudentEmailKind =
  /** A college or university address the lists recognise. */
  | "college"
  /** A free personal mailbox (Gmail, Outlook, Yahoo…): fine to reply to, not proof of studying. */
  | "personal"
  /** A real-looking address the lists don't know (or no longer trust): needs an ID photo. */
  | "other"
  /** A throwaway inbox (`lib/disposable-email.ts`): refused outright. */
  | "disposable"
  /** Not an email address. */
  | "invalid";

export type StudentEmailCheck = { kind: StudentEmailKind; domain: string | null };

/** First labels of free personal mailboxes, whatever the ending (`yahoo.co.in`, `hotmail.fr`). */
const PERSONAL_BRANDS = new Set([
  "gmail",
  "googlemail",
  "yahoo",
  "ymail",
  "rocketmail",
  "hotmail",
  "outlook",
  "live",
  "msn",
  "icloud",
  "me",
  "mac",
  "aol",
  "proton",
  "protonmail",
  "pm",
  "gmx",
  "yandex",
  "rediffmail",
  "zoho",
  "zohomail",
  "mail",
  "inbox",
  "tutanota",
  "tuta",
  "fastmail",
  "hey",
  "qq",
  "163",
  "126",
  "naver",
  "hanmail",
  "daum",
  "web",
  "libero",
  "orange",
  "free",
  "laposte",
  "t-online",
  "seznam",
  "wp",
  "onet",
  "interia",
  "abv",
  "ukr",
  "bigpond",
  "optusnet",
  "sky",
  "btinternet",
  "comcast",
  "verizon",
  "att",
  "sbcglobal",
]);

const EMAIL_RE = /^[^\s@]+@([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)$/;

type Lists = { domains: Set<string>; endings: Set<string>; stop: Set<string>; untrusted: Set<string> };
let lists: Lists | null = null;

function load(): Lists {
  lists ??= {
    domains: new Set(ACADEMIC_DOMAINS.split("\n")),
    endings: new Set(ACADEMIC_ENDINGS.split("\n")),
    stop: new Set(NOT_ACADEMIC.split("\n")),
    untrusted: new Set(UNTRUSTED_DOMAINS.split("\n")),
  };
  return lists;
}

/** `student.uq.edu.au` → [`student.uq.edu.au`, `uq.edu.au`, `edu.au`, `au`]. */
function suffixes(domain: string): string[] {
  const labels = domain.split(".");
  return labels.map((_, i) => labels.slice(i).join("."));
}

/** Second labels of a country's commercial ending (`yahoo.co.in`, `hotmail.com.br`). */
const COMMERCIAL_SECOND = new Set(["co", "com", "net", "org", "ne", "or"]);

/**
 * A free personal mailbox: `gmail.com`, `yahoo.co.in` — the brand directly
 * under an ending. Never `live.unc.edu` or `mail.ustc.edu.cn`, which are
 * universities' own (and are checked against the lists first anyway).
 */
function isPersonalMailbox(domain: string): boolean {
  const labels = domain.split(".");
  if (labels.length === 2) return PERSONAL_BRANDS.has(labels[0]!);
  return labels.length === 3 && COMMERCIAL_SECOND.has(labels[1]!) && PERSONAL_BRANDS.has(labels[0]!);
}

/** The domain of an address, lowercased, or null if it isn't one. */
export function emailDomain(email: string): string | null {
  const m = EMAIL_RE.exec(email.trim().toLowerCase());
  return m?.[1] ?? null;
}

/** What kind of address this is, for the student discount. */
export function classifyStudentEmail(email: string): StudentEmailCheck {
  const domain = emailDomain(email);
  if (!domain) return { kind: "invalid", domain: null };
  if (isDisposableEmail(email)) return { kind: "disposable", domain };
  const { domains, endings, stop, untrusted } = load();
  const all = suffixes(domain);
  // Not academic after all, or abused: no match higher up can vouch for it.
  const distrusted = all.some((s) => stop.has(s) || untrusted.has(s));
  if (!distrusted && all.some((s) => domains.has(s) || endings.has(s))) return { kind: "college", domain };
  if (isPersonalMailbox(domain)) return { kind: "personal", domain };
  return { kind: "other", domain };
}

/** Recognised as a college or university address? */
export function isCollegeEmail(email: string): boolean {
  return classifyStudentEmail(email).kind === "college";
}
