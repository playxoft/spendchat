import { describe, expect, it } from "vitest";
import { checkAppealToken, isAppealTokenShape, signAppealToken } from "@/lib/appeal-token";

/**
 * The appeal link's token (`lib/appeal-token.ts`): it names the account and
 * the notice, expires, and a change to any byte — or another key — makes it
 * `invalid`, never a different account's appeal.
 */

const SECRET = "test-secret-for-appeal-links-0123456789";
const USER = "0195f3a2-1111-7000-8000-00000000abcd";
const NOTICE = "0195f3a2-2222-7000-8000-0000000000ef";
const NOW = Date.UTC(2026, 10, 29, 12, 0, 0);
const IN_30_DAYS = new Date(NOW + 30 * 86_400_000);

describe("appeal tokens", () => {
  it("round-trip the account, the notice and the expiry (to the second), in a short link-safe string", async () => {
    const token = await signAppealToken(SECRET, { userId: USER, noticeId: NOTICE, expiresAt: IN_30_DAYS });
    expect(isAppealTokenShape(token)).toBe(true);
    expect(token).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(token.length).toBeLessThan(100);
    const check = await checkAppealToken(SECRET, token, NOW);
    expect(check).toEqual({ status: "ok", claims: { userId: USER, noticeId: NOTICE, expiresAt: IN_30_DAYS } });
  });

  it("expire at the expiry, and only a real token is ever called expired", async () => {
    const token = await signAppealToken(SECRET, { userId: USER, noticeId: NOTICE, expiresAt: IN_30_DAYS });
    expect((await checkAppealToken(SECRET, token, IN_30_DAYS.getTime() - 1000)).status).toBe("ok");
    expect((await checkAppealToken(SECRET, token, IN_30_DAYS.getTime())).status).toBe("expired");
    expect(await checkAppealToken(SECRET, token, IN_30_DAYS.getTime() + 86_400_000)).toMatchObject({
      status: "expired",
      claims: { userId: USER, noticeId: NOTICE },
    });
    // An expired forgery is just invalid.
    expect((await checkAppealToken("another-secret-entirely-0123456789", token, IN_30_DAYS.getTime() + 1)).status).toBe("invalid");
  });

  it("refuse a tampered payload, a tampered signature, another key, and anything that isn't a token", async () => {
    const token = await signAppealToken(SECRET, { userId: USER, noticeId: NOTICE, expiresAt: IN_30_DAYS });
    const [v, payload, sig] = token.split(".") as [string, string, string];
    const flip = (s: string, i: number) => `${s.slice(0, i)}${s[i] === "A" ? "B" : "A"}${s.slice(i + 1)}`;

    // Another account's id, same signature.
    const other = await signAppealToken(SECRET, { userId: NOTICE, noticeId: USER, expiresAt: IN_30_DAYS });
    const [, otherPayload] = other.split(".");
    for (const forged of [
      `${v}.${flip(payload, 3)}.${sig}`,
      `${v}.${flip(payload, 47)}.${sig}`,
      `${v}.${payload}.${flip(sig, 0)}`,
      `${v}.${otherPayload}.${sig}`,
      `v2.${payload}.${sig}`,
      `${token}x`,
    ]) {
      expect((await checkAppealToken(SECRET, forged, NOW)).status, forged).toBe("invalid");
    }
    expect((await checkAppealToken("another-secret-entirely-0123456789", token, NOW)).status).toBe("invalid");
    for (const junk of [undefined, null, 42, "", "v1..", "not-a-token"]) {
      expect((await checkAppealToken(SECRET, junk, NOW)).status).toBe("invalid");
      expect(isAppealTokenShape(junk)).toBe(false);
    }
  });

  it("can only be signed for real ids and a sane expiry", async () => {
    await expect(signAppealToken(SECRET, { userId: "nope", noticeId: NOTICE, expiresAt: IN_30_DAYS })).rejects.toThrow();
    await expect(signAppealToken(SECRET, { userId: USER, noticeId: NOTICE, expiresAt: new Date(0) })).rejects.toThrow();
  });
});
