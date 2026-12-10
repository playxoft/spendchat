import { describe, expect, it } from "vitest";
import { CONTACT_REASONS, CONTACT_STATUSES } from "@/db/schema";
import {
  CONTACT_LIMITS,
  CONTACT_REASON_LABELS,
  CONTACT_REASON_OPTIONS,
  CONTACT_STATUS_OPTIONS,
  cleanLine,
  cleanText,
  contactErrorMessage,
  contactFieldErrors,
  contactFieldsSchema,
  parseContactReason,
  replyMailto,
  replySubject,
  serverFieldErrors,
} from "@/lib/contact";
import {
  FORM_TOKEN_TTL_MS,
  checkFormToken,
  formTokenId,
  hashSender,
  senderIp,
  senderKey,
  signFormToken,
  utcDay,
} from "@/lib/contact-guard";

/**
 * The contact form's pure pieces: topics in step with the schema enum, field
 * cleaning, the shared validation, the reply link, the browser's error text,
 * and the anti-spam primitives (signed form token, sender key and hash).
 */

const valid = {
  name: "Asha Rao",
  email: "asha@example.com",
  company: "",
  reason: "enterprise",
  subject: "Team billing for 40 people",
  message: "We'd like one invoice for every workspace in our company.",
};

describe("topics and statuses", () => {
  it("label every schema reason, in the schema's order", () => {
    expect(CONTACT_REASON_OPTIONS).toEqual([...CONTACT_REASONS]);
    expect(CONTACT_STATUS_OPTIONS).toEqual([...CONTACT_STATUSES]);
    for (const r of CONTACT_REASONS) expect(CONTACT_REASON_LABELS[r].length).toBeGreaterThan(3);
  });

  it("reads ?reason= leniently", () => {
    expect(parseContactReason("enterprise")).toBe("enterprise");
    expect(parseContactReason("Enterprise")).toBeNull();
    expect(parseContactReason("toString")).toBeNull();
    expect(parseContactReason(null)).toBeNull();
    expect(parseContactReason(["security"])).toBeNull();
  });
});

describe("cleaning", () => {
  it("makes a single line: control and direction characters gone, whitespace collapsed", () => {
    expect(cleanLine("  Hello\r\n\tworld \u0000\u0007 ")).toBe("Hello world");
    expect(cleanLine("evil\u202Etxt.exe")).toBe("eviltxt.exe");
    expect(cleanLine("a\u2028b\u00A0c")).toBe("a b c");
    expect(cleanLine("\u0085")).toBe("");
  });

  it("keeps a message's line breaks, normalised, and drops the rest", () => {
    expect(cleanText("  line one\r\nline two\rthree\u2029four\u0000\u001B[31m  ")).toBe("line one\nline two\nthree\nfour[31m");
    expect(cleanText("tab\there")).toBe("tab\there");
    expect(cleanText("\u2066isolated\u2069")).toBe("isolated");
  });
});

describe("contactFieldsSchema", () => {
  it("accepts a good message, trimming and nulling an empty company", () => {
    const r = contactFieldsSchema.parse({ ...valid, name: "  Asha   Rao ", subject: "Line\none" });
    expect(r).toEqual({ ...valid, company: null, subject: "Line one", reason: "enterprise" });
  });

  it("defaults the topic to general and ignores unknown keys", () => {
    const r = contactFieldsSchema.parse({ ...valid, reason: undefined, website: "x", formToken: "t" });
    expect(r.reason).toBe("general");
    expect(r).not.toHaveProperty("website");
    expect(r).not.toHaveProperty("formToken");
  });

  it("refuses what the form refuses, one message per field", () => {
    const res = contactFieldsSchema.safeParse({
      name: "   ",
      email: "not-an-email",
      company: "c".repeat(CONTACT_LIMITS.companyMax + 1),
      reason: "lunch",
      subject: "hi",
      message: "too short",
    });
    expect(res.success).toBe(false);
    const errors = contactFieldErrors(res.error!);
    expect(Object.keys(errors).sort()).toEqual(["company", "email", "message", "name", "reason", "subject"]);
    expect(errors.name).toBe("Enter your name");
    expect(errors.subject).toMatch(/at least 3/);
    expect(errors.message).toMatch(/at least 20/);
  });

  it("caps every field at its column, counted after cleaning", () => {
    const at = (field: string, value: string) => contactFieldsSchema.safeParse({ ...valid, [field]: value }).success;
    expect(at("name", "n".repeat(CONTACT_LIMITS.nameMax))).toBe(true);
    expect(at("name", "n".repeat(CONTACT_LIMITS.nameMax + 1))).toBe(false);
    expect(at("subject", "s".repeat(CONTACT_LIMITS.subjectMax + 1))).toBe(false);
    expect(at("message", "m".repeat(CONTACT_LIMITS.messageMax))).toBe(true);
    expect(at("message", "m".repeat(CONTACT_LIMITS.messageMax + 1))).toBe(false);
    // Padding that cleaning removes doesn't count against the cap.
    expect(at("message", `   ${"m".repeat(CONTACT_LIMITS.messageMax)}\n\n  `)).toBe(true);
    // A message of only control characters is empty.
    expect(at("message", "\u0000".repeat(30))).toBe(false);
    expect(at("email", `${"e".repeat(250)}@example.com`)).toBe(false);
  });
});

describe("replying", () => {
  it("prefixes Re: once", () => {
    expect(replySubject("Billing question")).toBe("Re: Billing question");
    expect(replySubject("RE: Billing question")).toBe("RE: Billing question");
  });

  it("encodes everything, so nothing typed can add a header or recipient", () => {
    const link = replyMailto({
      email: "a+b@example.com",
      name: "Mallory Q",
      subject: "Hi&bcc=evil@example.com",
      message: "line 1\n\nline 3",
      sentOn: "Nov 25, 2026",
    });
    const url = new URL(link);
    expect(url.protocol).toBe("mailto:");
    expect(decodeURIComponent(url.pathname)).toBe("a+b@example.com");
    expect([...url.searchParams.keys()]).toEqual(["subject", "body"]);
    expect(url.searchParams.get("subject")).toBe("Re: Hi&bcc=evil@example.com");
    expect(url.searchParams.get("body")).toBe(
      "Hi Mallory,\n\n\n\n—\nOn Nov 25, 2026, Mallory Q wrote:\n> line 1\n>\n> line 3\n",
    );
  });

  it("quotes at most 1,000 characters of a long message", () => {
    const body = new URL(
      replyMailto({ email: "a@b.co", name: "A", subject: "S", message: "x".repeat(4000), sentOn: "today" }),
    ).searchParams.get("body")!;
    expect(body).toContain(`> ${"x".repeat(1000)}…`);
    expect(body.length).toBeLessThan(1100);
  });
});

describe("the browser's error text", () => {
  it("uses the server's words for 4xx, its own for 5xx and an empty 429", () => {
    expect(contactErrorMessage(400, { error: "Enter your name", code: "validation_error" })).toBe("Enter your name");
    expect(contactErrorMessage(429, { error: "Slow down please" })).toBe("Slow down please");
    expect(contactErrorMessage(429, null)).toMatch(/several messages/);
    expect(contactErrorMessage(500, { error: "db exploded" })).toMatch(/couldn't send/);
    expect(contactErrorMessage(403, "nope")).toMatch(/check the form/);
  });

  it("keeps only known fields from the server's field errors", () => {
    expect(serverFieldErrors({ fields: { email: "Bad", formToken: "x", name: 3 } })).toEqual({ email: "Bad" });
    expect(serverFieldErrors({ fields: "nope" })).toEqual({});
    expect(serverFieldErrors(null)).toEqual({});
  });
});

describe("form token", () => {
  const key = "unit-test-secret-0123456789";
  const t0 = Date.UTC(2026, 10, 29, 12, 0, 0);

  it("is ok from 3 seconds to two hours after it was handed out", async () => {
    const token = await signFormToken(key, t0);
    expect(token).toMatch(/^v2\.\d+\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/);
    expect(FORM_TOKEN_TTL_MS).toBe(2 * 3_600_000);
    expect(await checkFormToken(key, token, t0 + 2999)).toBe("too_fast");
    expect(await checkFormToken(key, token, t0 + 3000)).toBe("ok");
    expect(await checkFormToken(key, token, t0 + FORM_TOKEN_TTL_MS)).toBe("ok");
    expect(await checkFormToken(key, token, t0 + FORM_TOKEN_TTL_MS + 1)).toBe("expired");
  });

  it("carries a signed single-use id: two tokens from the same moment differ", async () => {
    const a = await signFormToken(key, t0);
    const b = await signFormToken(key, t0);
    expect(a).not.toBe(b);
    expect(formTokenId(a)).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(formTokenId(a)).not.toBe(formTokenId(b));
    expect(formTokenId(a)).toBe(a.split(".")[2]);
    for (const bad of [undefined, 42, "", "v1.1795953600000.x", `v2.${t0}`]) expect(formTokenId(bad)).toBeNull();
  });

  it("is invalid when forged, re-timed, re-id'd, signed with another key, from the future or not a token", async () => {
    const token = await signFormToken(key, t0);
    const [, at, id, sig] = token.split(".");
    const later = t0 + 10_000;
    expect(await checkFormToken(key, `v2.${Number(at) - 60_000}.${id}.${sig}`, later)).toBe("invalid");
    // The id is under the signature: a token can't be made "unused" by swapping it.
    const otherId = formTokenId(await signFormToken(key, t0))!;
    expect(await checkFormToken(key, `v2.${at}.${otherId}.${sig}`, later)).toBe("invalid");
    expect(await checkFormToken("another-secret-0123456789", token, later)).toBe("invalid");
    expect(await checkFormToken(key, `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`, later)).toBe("invalid");
    expect(await checkFormToken(key, await signFormToken(key, t0 + 120_000), t0)).toBe("invalid");
    // The old format (no id) isn't accepted any more; the browser fetches a new one.
    for (const bad of [undefined, null, 42, "", "v2.1.x", `v2.${at}`, `v1.${at}.${sig}`]) {
      expect(await checkFormToken(key, bad, later)).toBe("invalid");
    }
  });
});

describe("sender key and hash", () => {
  it("reads the edge's address first, then the first forwarded hop", () => {
    expect(senderIp(new Headers({ "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": "198.51.100.1" }))).toBe("203.0.113.9");
    expect(senderIp(new Headers({ "x-forwarded-for": " 198.51.100.1 , 10.0.0.1" }))).toBe("198.51.100.1");
    expect(senderIp(new Headers())).toBeNull();
  });

  it("counts IPv4 by address and IPv6 by /48", () => {
    expect(senderKey("203.0.113.9")).toBe("203.0.113.9");
    expect(senderKey("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(senderKey("2001:db8:abcd:12:1::5")).toBe("2001:db8:abcd::/48");
    expect(senderKey("2001:0DB8:ABCD:0012:ffff:ffff:ffff:ffff")).toBe("2001:db8:abcd::/48");
    // Every /64 inside one /48 is one sender.
    expect(senderKey("2001:db8:abcd:ffff::1")).toBe(senderKey("2001:db8:abcd:1::1"));
    expect(senderKey("2001:db8:abce::1")).not.toBe(senderKey("2001:db8:abcd::1"));
    expect(senderKey("[2001:db8::1]")).toBe("2001:db8:0::/48");
    expect(senderKey("fe80::1%eth0")).toBe("fe80:0:0::/48");
    expect(senderKey("2001:db8::1:2:3.4.5.6")).toBe("2001:db8:0::/48");
    expect(senderKey(null)).toBe("unknown");
    expect(senderKey("not an ip")).toBe("not an ip");
  });

  it("hashes by key, day and secret — never the address itself", async () => {
    const a = await hashSender("secret-one-0123456789", "203.0.113.9", "2026-11-29");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toContain("203");
    expect(await hashSender("secret-one-0123456789", "203.0.113.9", "2026-11-29")).toBe(a);
    expect(await hashSender("secret-one-0123456789", "203.0.113.9", "2026-11-30")).not.toBe(a);
    expect(await hashSender("secret-one-0123456789", "203.0.113.10", "2026-11-29")).not.toBe(a);
    expect(await hashSender("secret-two-0123456789", "203.0.113.9", "2026-11-29")).not.toBe(a);
  });

  it("names the UTC day", () => {
    expect(utcDay(Date.UTC(2026, 10, 29, 23, 59, 59))).toBe("2026-11-29");
    expect(utcDay(new Date("2026-11-30T00:00:00Z"))).toBe("2026-11-30");
  });
});
