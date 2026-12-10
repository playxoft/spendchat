import { createHash, createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PROMO_CODE_ALPHABET,
  generatePromoCode,
  grantEndsAt,
  normalizePromoCode,
  promoCodeHash,
  promoCodeHint,
  promoCodeSecret,
  promoCodeState,
} from "@/lib/promo-codes";

describe("normalizePromoCode", () => {
  it("ignores case, spaces and hyphens", () => {
    expect(normalizePromoCode(" spr-4k2m ")).toBe("SPR4K2M");
    expect(normalizePromoCode("SPR 4K2M")).toBe("SPR4K2M");
    expect(normalizePromoCode("7K2M-AB12-CD34-EF56")).toBe("7K2MAB12CD34EF56");
  });

  it("refuses anything that can't be a code", () => {
    expect(normalizePromoCode("abc")).toBeNull(); // too short
    expect(normalizePromoCode("A".repeat(33))).toBeNull(); // too long
    expect(normalizePromoCode("FRIENDS!")).toBeNull();
    expect(normalizePromoCode("café2026")).toBeNull();
    expect(normalizePromoCode("----")).toBeNull();
  });
});

describe("generatePromoCode", () => {
  it("is 16 Crockford characters in groups of four", () => {
    const code = generatePromoCode();
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
    expect(normalizePromoCode(code)).toHaveLength(16);
  });

  it("maps each byte's low five bits onto the alphabet", () => {
    const bytes = Uint8Array.from({ length: 16 }, (_, i) => i * 2 + 256 - 32); // high bits set, low bits 0,2,4…
    const code = generatePromoCode(() => bytes);
    const expected = Array.from(bytes, (b) => PROMO_CODE_ALPHABET[b & 31]).join("");
    expect(code.replace(/-/g, "")).toBe(expected);
  });

  it("doesn't repeat", () => {
    const seen = new Set(Array.from({ length: 200 }, () => generatePromoCode()));
    expect(seen.size).toBe(200);
  });
});

describe("promoCodeHash", () => {
  it("is a stable hex HMAC-SHA-256, different per code", async () => {
    const a = await promoCodeHash("SPR4K2M");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(await promoCodeHash("SPR4K2M")).toBe(a);
    expect(await promoCodeHash("SPR4K2N")).not.toBe(a);
  });

  it("is keyed by the server secret, under a label of its own — not a plain hash anyone can recompute", async () => {
    const secret = "a-server-secret-of-some-length";
    const keyed = await promoCodeHash("FRIENDS26", secret);
    expect(keyed).toBe(createHmac("sha256", secret).update("promo-code:v1:FRIENDS26").digest("hex"));
    expect(await promoCodeHash("FRIENDS26", "another-secret-of-some-length")).not.toBe(keyed);
    expect(keyed).not.toBe(createHash("sha256").update("promo:FRIENDS26").digest("hex"));
  });
});

describe("promoCodeSecret", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is PROMO_CODE_SECRET when set, else an existing server secret — never the contact or appeal keys", () => {
    vi.stubEnv("PROMO_CODE_SECRET", "promo-secret-0123456789");
    vi.stubEnv("ZEPTOMAIL_TOKEN", "zepto-token-0123456789");
    expect(promoCodeSecret()).toBe("promo-secret-0123456789");
    vi.stubEnv("PROMO_CODE_SECRET", "");
    vi.stubEnv("CONTACT_FORM_SECRET", "contact-secret-0123456789");
    vi.stubEnv("APPEAL_TOKEN_SECRET", "appeal-secret-0123456789");
    expect(promoCodeSecret()).toBe("zepto-token-0123456789");
  });

  it("refuses in production with no secret at all; elsewhere uses a fixed dev key", () => {
    for (const name of ["PROMO_CODE_SECRET", "ZEPTOMAIL_TOKEN", "R2_SECRET_ACCESS_KEY", "NEON_POSTGRES_DATABASE_URL"]) {
      vi.stubEnv(name, "");
    }
    expect(promoCodeSecret()).toMatch(/dev/);
    vi.stubEnv("NODE_ENV", "production");
    expect(() => promoCodeSecret()).toThrow(/PROMO_CODE_SECRET/);
  });
});

describe("promoCodeHint", () => {
  it("shows the ends of a long code and the start of a short one", () => {
    expect(promoCodeHint("7K2MAB12CD34EF56")).toBe("7K2M…56");
    expect(promoCodeHint("FRIEND")).toBe("FR…");
  });
});

describe("promoCodeState", () => {
  const base = { disabledAt: null, expiresAt: null, redemptions: 0, maxRedemptions: 5 };
  const now = new Date("2026-11-11T12:00:00Z");

  it("is active with uses left and no end passed", () => {
    expect(promoCodeState(base, now)).toBe("active");
    expect(promoCodeState({ ...base, expiresAt: new Date("2026-11-12T00:00:00Z") }, now)).toBe("active");
  });

  it("disabled beats expired beats used up", () => {
    const past = new Date("2026-11-01T00:00:00Z");
    expect(promoCodeState({ ...base, disabledAt: past, expiresAt: past, redemptions: 5 }, now)).toBe("disabled");
    expect(promoCodeState({ ...base, expiresAt: past, redemptions: 5 }, now)).toBe("expired");
    expect(promoCodeState({ ...base, expiresAt: now }, now)).toBe("expired");
    expect(promoCodeState({ ...base, redemptions: 5 }, now)).toBe("used_up");
  });
});

describe("grantEndsAt", () => {
  it("adds whole days, or has no end", () => {
    const from = new Date("2026-11-11T12:00:00Z");
    expect(grantEndsAt(from, 30)!.toISOString()).toBe("2026-12-11T12:00:00.000Z");
    expect(grantEndsAt(from, null)).toBeNull();
  });
});
