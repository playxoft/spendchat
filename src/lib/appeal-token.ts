/**
 * The appeal link's token. A suspended person can't sign in, so the link in
 * their suspension notice is how we know an appeal is theirs: it names the
 * account and the notice, carries an expiry, and is HMAC-SHA-256 signed with a
 * server secret. Nothing is stored for it — a token is good while its
 * signature checks out and it hasn't expired; whether the account is still
 * suspended by that notice is the service's question (`services/appeals.ts`).
 *
 * Pure — the key is an argument (`appealSecret()` picks it) — and Web Crypto
 * only, so it runs the same on Workers, in Node and in tests, like
 * `contact-guard.ts`.
 *
 * Shape: `v1.<payload>.<signature>`, both base64url. The payload is 36 bytes:
 * the user id's 16, the notice id's 16, and the expiry in Unix seconds (4,
 * big-endian). About 95 characters — short enough for an email link.
 */

const enc = new TextEncoder();
const LABEL = "account-appeal:v1";

const keys = new Map<string, Promise<CryptoKey>>();

function hmacKey(secret: string): Promise<CryptoKey> {
  let key = keys.get(secret);
  if (!key) {
    key = crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    keys.set(secret, key);
  }
  return key;
}

function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64url(text: string): Uint8Array | null {
  try {
    const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuidBytes(id: string): Uint8Array {
  if (!UUID_RE.test(id)) throw new Error("Not a uuid");
  const hex = id.replace(/-/g, "");
  return Uint8Array.from({ length: 16 }, (_, i) => Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16));
}

function uuidOf(bytes: Uint8Array): string {
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function sign(secret: string, payload: string): Promise<string> {
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(`${LABEL}:${payload}`));
  return base64url(new Uint8Array(sig));
}

/** Constant-time string compare (both sides are fixed-length signatures). */
function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export type AppealTokenClaims = { userId: string; noticeId: string; expiresAt: Date };

/** Sign a token for one suspension notice, good until `expiresAt` (to the second). */
export async function signAppealToken(
  secret: string,
  claims: { userId: string; noticeId: string; expiresAt: Date },
): Promise<string> {
  const exp = Math.floor(claims.expiresAt.getTime() / 1000);
  if (!Number.isSafeInteger(exp) || exp <= 0 || exp > 0xffff_ffff) throw new Error("Expiry out of range");
  const bytes = new Uint8Array(36);
  bytes.set(uuidBytes(claims.userId), 0);
  bytes.set(uuidBytes(claims.noticeId), 16);
  new DataView(bytes.buffer).setUint32(32, exp);
  const payload = base64url(bytes);
  return `v1.${payload}.${await sign(secret, payload)}`;
}

const TOKEN_RE = /^v1\.([A-Za-z0-9_-]{48})\.([A-Za-z0-9_-]{43})$/;

/** Could this be a token we signed? Checked before anything else (a cheap shape test). */
export function isAppealTokenShape(token: unknown): token is string {
  return typeof token === "string" && TOKEN_RE.test(token);
}

export type AppealTokenCheck =
  | { status: "ok"; claims: AppealTokenClaims }
  | { status: "expired"; claims: AppealTokenClaims }
  | { status: "invalid" };

/**
 * Is this a token we signed, and is it still in date? The signature is
 * checked first, so "expired" is only ever said of a real token — a forged one
 * is just `invalid`, and its claims are never read.
 */
export async function checkAppealToken(secret: string, token: unknown, now: number = Date.now()): Promise<AppealTokenCheck> {
  if (typeof token !== "string") return { status: "invalid" };
  const m = TOKEN_RE.exec(token);
  if (!m) return { status: "invalid" };
  const payload = m[1]!;
  if (!sameString(m[2]!, await sign(secret, payload))) return { status: "invalid" };
  const bytes = fromBase64url(payload);
  if (!bytes || bytes.length !== 36) return { status: "invalid" };
  const exp = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(32);
  const claims: AppealTokenClaims = {
    userId: uuidOf(bytes.subarray(0, 16)),
    noticeId: uuidOf(bytes.subarray(16, 32)),
    expiresAt: new Date(exp * 1000),
  };
  return exp * 1000 <= now ? { status: "expired", claims } : { status: "ok", claims };
}
