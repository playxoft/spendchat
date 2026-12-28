import { seal, unseal } from "./secret-box";

/**
 * Promo codes, as pure functions: what a code may look like, how a typed one
 * is read, the keyed hash it's looked up by (and the server secret that keys
 * it), the sealed copy the admin list shows it from, the hint for codes made
 * before sealing, and whether one can be redeemed now. The database side is `services/promo-codes.ts` (redeeming)
 * and `services/admin.ts` (making them).
 *
 * A code is compared after `normalizePromoCode`: case, spaces and hyphens
 * don't matter, so `spr-4k2m` and `SPR4K2M` are the same code. Generated codes
 * use Crockford's base32 alphabet (no I, L, O or U), 16 characters — 80 bits,
 * which no rate limit needs to protect; a custom code an admin types
 * ("FRIENDS26") is guessable, and the per-person attempt cap is what guards it.
 */

/** Crockford base32: digits and capitals without I, L, O and U. */
export const PROMO_CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const PROMO_CODE_GENERATED_LENGTH = 16;
export const PROMO_CODE_MIN = 4;
export const PROMO_CODE_MAX = 32;

/** The comparable form of a typed code, or null when it can't be one. */
export function normalizePromoCode(raw: string): string | null {
  const code = raw.replace(/[\s-]+/g, "").toUpperCase();
  if (code.length < PROMO_CODE_MIN || code.length > PROMO_CODE_MAX) return null;
  return /^[A-Z0-9]+$/.test(code) ? code : null;
}

/** A fresh random code, grouped in fours for reading aloud: `7K2M-…`. */
export function generatePromoCode(random: (n: number) => Uint8Array = randomBytes): string {
  const bytes = random(PROMO_CODE_GENERATED_LENGTH);
  let out = "";
  for (let i = 0; i < PROMO_CODE_GENERATED_LENGTH; i++) {
    // 256 is a multiple of 32, so taking the low five bits is unbiased.
    out += PROMO_CODE_ALPHABET[bytes[i]! & 31];
    if (i % 4 === 3 && i < PROMO_CODE_GENERATED_LENGTH - 1) out += "-";
  }
  return out;
}

function randomBytes(n: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(n));
}

/** Used only where no server secret exists at all — tests and a bare `next dev`. */
const DEV_SECRET = "spendchat-promo-code-dev-secret";

/**
 * The HMAC key codes are hashed with: `PROMO_CODE_SECRET` when it's set, else
 * the first server-only secret every deployment already has (as the contact
 * form and appeal links fall back — but never to their own optional keys, so
 * setting one of those later can't move this one). Keyed, a copy of the
 * database alone can't be searched for short custom codes ("FRIENDS26").
 *
 * **Changing the key invalidates every code already made** — they no longer
 * hash to their rows, and redeeming one answers `promo_code_invalid`. While
 * `PROMO_CODE_SECRET` is unset, so does rotating the credential it fell back
 * to: set it in production before making codes. With no secret at all,
 * production refuses rather than hash with a key anyone can read.
 */
export function promoCodeSecret(): string {
  const found = [
    process.env.PROMO_CODE_SECRET,
    process.env.ZEPTOMAIL_TOKEN,
    process.env.R2_SECRET_ACCESS_KEY,
    process.env.NEON_POSTGRES_DATABASE_URL,
  ].find((v): v is string => typeof v === "string" && v.length >= 16);
  if (found) return found;
  if (process.env.NODE_ENV === "production") {
    throw new Error("Promo codes need a server secret (PROMO_CODE_SECRET) to hash with");
  }
  return DEV_SECRET;
}

const keys = new Map<string, Promise<CryptoKey>>();

function hmacKey(secret: string): Promise<CryptoKey> {
  let key = keys.get(secret);
  if (!key) {
    key = crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
      "sign",
    ]);
    keys.set(secret, key);
  }
  return key;
}

/**
 * What a code is stored and looked up by: HMAC-SHA-256 of its normalized form,
 * keyed by `secret` (the server's, `promoCodeSecret`), under a label of its
 * own, hex.
 */
export async function promoCodeHash(normalized: string, secret: string = promoCodeSecret()): Promise<string> {
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), new TextEncoder().encode(`promo-code:v1:${normalized}`));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The label promo codes are sealed under (`lib/secret-box.ts`). */
const SEAL_PURPOSE = "promo-code";

/**
 * The code as made (`7K2M-…` or the admin's own), encrypted under the same
 * server secret as the hash, so the admin list can show it again. A database
 * copy alone opens neither.
 */
export function sealPromoCode(display: string, secret: string = promoCodeSecret()): Promise<string> {
  return seal(display, SEAL_PURPOSE, secret);
}

/** The code back from `sealPromoCode`, or null (made before codes were sealed, or the key changed). */
export function unsealPromoCode(sealed: string | null, secret: string = promoCodeSecret()): Promise<string | null> {
  return unseal(sealed, SEAL_PURPOSE, secret);
}

/** Enough of a code to tell it apart in a list, never enough to use it. */
export function promoCodeHint(normalized: string): string {
  return normalized.length >= 8 ? `${normalized.slice(0, 4)}…${normalized.slice(-2)}` : `${normalized.slice(0, 2)}…`;
}

export type PromoCodeState = "active" | "disabled" | "expired" | "used_up";

/** Can this code be redeemed at `now`? Disabled beats expired beats used up. */
export function promoCodeState(
  code: { disabledAt: Date | null; expiresAt: Date | null; redemptions: number; maxRedemptions: number },
  now: Date = new Date(),
): PromoCodeState {
  if (code.disabledAt) return "disabled";
  if (code.expiresAt && code.expiresAt.getTime() <= now.getTime()) return "expired";
  if (code.redemptions >= code.maxRedemptions) return "used_up";
  return "active";
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** When a grant made at `from` for `days` ends — null for no end. */
export function grantEndsAt(from: Date, days: number | null): Date | null {
  return days == null ? null : new Date(from.getTime() + days * DAY_MS);
}
