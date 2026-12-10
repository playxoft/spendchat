import { CONTACT_MIN_FILL_MS } from "@/lib/contact";

/**
 * The contact form's anti-spam pieces that need a key: the signed form token
 * (a tamper-evident "this form was handed out at T", carrying a random id so
 * the server can take each token once) and the salted daily hash of the
 * sender's address the per-sender cap counts by. Pure — the key is an
 * argument (`services/contact.ts` picks it) — and Web Crypto only, so it runs
 * the same on Workers, in Node and in tests. Server code only: nothing here is
 * secret, but the key passed in is.
 */

const enc = new TextEncoder();

/**
 * A form token is good for two hours, and for one message (`services/contact.ts`
 * records its id when it's used). The browser swaps an expired or used one for
 * a fresh token and sends again by itself, so a form left open longer still sends.
 */
export const FORM_TOKEN_TTL_MS = 2 * 3_600_000;
/** Isolates' clocks agree closely; a token "from the future" past this is forged. */
export const CLOCK_SKEW_MS = 60_000;

const keys = new Map<string, Promise<CryptoKey>>();

function hmacKey(secret: string): Promise<CryptoKey> {
  let key = keys.get(secret);
  if (!key) {
    key = crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    keys.set(secret, key);
  }
  return key;
}

async function hmac(secret: string, data: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(data)));
}

function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time string compare (both sides are fixed-length signatures). */
function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function formSignature(secret: string, issuedAt: number, id: string): Promise<string> {
  return hmac(secret, `contact-form:v2:${issuedAt}:${id}`).then(base64url);
}

/** 16 random bytes, base64url — the token's single-use id. */
function newTokenId(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(16)));
}

/** `v2.<issuedAtMs>.<id>.<HMAC-SHA-256 of the time and id, base64url>`. */
export async function signFormToken(secret: string, issuedAt: number = Date.now()): Promise<string> {
  const at = Math.floor(issuedAt);
  const id = newTokenId();
  return `v2.${at}.${id}.${await formSignature(secret, at, id)}`;
}

export type FormTokenCheck = "ok" | "too_fast" | "expired" | "invalid";

const TOKEN_RE = /^v2\.(\d{10,16})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;

/**
 * Is this a token we signed, handed out at least `minFillMs` and at most
 * `FORM_TOKEN_TTL_MS` ago? The signature is checked first, so "too fast" is
 * only ever said of a real token — a forged one is just `invalid`. Whether it
 * was already used is the caller's to check, by `formTokenId`.
 */
export async function checkFormToken(
  secret: string,
  token: unknown,
  now: number = Date.now(),
  minFillMs: number = CONTACT_MIN_FILL_MS,
): Promise<FormTokenCheck> {
  if (typeof token !== "string") return "invalid";
  const m = TOKEN_RE.exec(token);
  if (!m) return "invalid";
  const issuedAt = Number(m[1]);
  if (!Number.isSafeInteger(issuedAt)) return "invalid";
  if (!sameString(m[3]!, await formSignature(secret, issuedAt, m[2]!))) return "invalid";
  if (issuedAt > now + CLOCK_SKEW_MS) return "invalid";
  if (now - issuedAt < minFillMs) return "too_fast";
  if (now - issuedAt > FORM_TOKEN_TTL_MS) return "expired";
  return "ok";
}

/**
 * The single-use id a token carries — what the server records when the token
 * is spent. Only meaningful once `checkFormToken` said "ok" (the id is under
 * the signature, so it can't be swapped); null for anything not token-shaped.
 */
export function formTokenId(token: unknown): string | null {
  if (typeof token !== "string") return null;
  return TOKEN_RE.exec(token)?.[2] ?? null;
}

/** "2026-11-29" — the UTC day a sender hash belongs to. */
export function utcDay(at: Date | number): string {
  return new Date(at).toISOString().slice(0, 10);
}

/**
 * The address a request came from: Cloudflare's `cf-connecting-ip` (set by the
 * edge, which overwrites anything a client sends), else the first
 * `x-forwarded-for` hop (local dev, tests). Null when there's neither.
 */
export function senderIp(headers: Pick<Headers, "get">): string | null {
  const cf = headers.get("cf-connecting-ip")?.trim();
  if (cf) return cf;
  const first = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return first || null;
}

/**
 * What the per-sender caps count by. An IPv4 address is itself; an IPv6 one is
 * its /48 — a home or office line is handed at least a /64 and usually a /56 or
 * a /48, so counting anything narrower would let one sender rotate through
 * millions of addresses (a /64 alone is 2^64). An IPv4-mapped IPv6 address
 * (`::ffff:1.2.3.4`) is its IPv4. Anything that isn't an address is kept as it
 * is (lower-cased), which still caps it.
 */
export function senderKey(ip: string | null): string {
  if (!ip) return "unknown";
  const s = ip.trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0]!;
  const mapped = /^(?:0{0,4}:){0,5}:?ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (mapped) return mapped[1]!;
  if (!s.includes(":")) return s;

  const halves = s.split("::");
  if (halves.length > 2) return s;
  const groupsOf = (part: string | undefined): string[] => (part ? part.split(":") : []);
  // An embedded IPv4 tail fills the last two groups.
  const width = (gs: string[]) => gs.reduce((n, g) => n + (g.includes(".") ? 2 : 1), 0);
  const head = groupsOf(halves[0]);
  const tail = halves.length === 2 ? groupsOf(halves[1]) : [];
  const groups =
    halves.length === 2 ? [...head, ...Array<string>(Math.max(0, 8 - width(head) - width(tail))).fill("0"), ...tail] : head;
  if (groups.length < 3 || !groups.slice(0, 3).every((g) => /^[0-9a-f]{1,4}$/.test(g))) return s;
  return `${groups
    .slice(0, 3)
    .map((g) => g.replace(/^0+(?=.)/, ""))
    .join(":")}::/48`;
}

/**
 * The stored `ip_hash`: HMAC-SHA-256, keyed by the server secret, of the
 * sender key and the UTC day. Keyed, so the 2^32 IPv4 addresses can't be
 * hashed through to recover one from a database copy; daily, so two days'
 * messages from one address don't share a value.
 */
export async function hashSender(secret: string, key: string, day: string): Promise<string> {
  return hex(await hmac(secret, `contact-sender:v1:${day}:${key}`));
}
