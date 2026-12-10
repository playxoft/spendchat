import { describe, expect, it } from "vitest";
import { DISPOSABLE_EMAIL_DOMAINS, disposableDomainRegex, isDisposableEmail } from "@/lib/disposable-email";

describe("isDisposableEmail", () => {
  it("flags well-known throwaway domains, any case, with whitespace around", () => {
    for (const email of [
      "x@mailinator.com",
      "X@Mailinator.COM",
      " x@yopmail.com ",
      "x@guerrillamail.de",
      "x@sharklasers.com",
      "x@10minutemail.com",
      "x@temp-mail.org",
      "x@getnada.com",
      "x@dispostable.com",
      "x@maildrop.cc",
      "x@throwawaymail.com",
      "x@fakeinbox.com",
      "x@mohmal.com",
      "x@emailondeck.com",
      "x@mintemail.com",
      "x@moakt.com",
      "x@trashmail.com",
    ]) {
      expect(isDisposableEmail(email), email).toBe(true);
    }
  });

  it("matches subdomains of a listed domain, but not look-alikes", () => {
    expect(isDisposableEmail("x@inbox.mailinator.com")).toBe(true);
    expect(isDisposableEmail("x@a.b.c.yopmail.fr")).toBe(true);
    expect(isDisposableEmail("x@fakemailinator.com")).toBe(false);
    expect(isDisposableEmail("x@mailinator.com.example.org")).toBe(false);
  });

  it("leaves real providers and odd shapes alone", () => {
    for (const email of ["x@gmail.com", "x@outlook.com", "x@icloud.com", "x@proton.me", "x@company.co.uk", "no-at", "x@", null, undefined, ""]) {
      expect(isDisposableEmail(email), String(email)).toBe(false);
    }
  });

  it("is a curated list of plain, lowercase, unique domains", () => {
    expect(DISPOSABLE_EMAIL_DOMAINS.length).toBeGreaterThanOrEqual(150);
    expect(new Set(DISPOSABLE_EMAIL_DOMAINS).size).toBe(DISPOSABLE_EMAIL_DOMAINS.length);
    for (const d of DISPOSABLE_EMAIL_DOMAINS) expect(d, d).toMatch(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
  });

  it("the SQL regex reads the same set (checked against Postgres in the integration suite)", () => {
    const re = new RegExp(disposableDomainRegex);
    expect(re.test("mailinator.com")).toBe(true);
    expect(re.test("inbox.mailinator.com")).toBe(true);
    expect(re.test("fakemailinator.com")).toBe(false);
    expect(re.test("mailinatorXcom")).toBe(false);
  });
});
