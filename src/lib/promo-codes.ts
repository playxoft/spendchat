/**
 * Promo codes, as pure functions: what a code may look like, how a typed one
 * is read, the hash it's stored and looked up by, the hint an admin tells
 * codes apart by, and whether one can be redeemed now. The database side is
 * `services/promo-codes.ts` (redeeming) and `services/admin.ts` (making them).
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

/** What a code is stored and looked up by: SHA-256 of its normalized form, hex. */
export async function promoCodeHash(normalized: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`promo:${normalized}`));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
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
