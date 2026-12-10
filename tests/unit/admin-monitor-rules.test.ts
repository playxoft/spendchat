import { describe, expect, it } from "vitest";
import {
  ADMIN_MAX_PAGE,
  acquisitionChannel,
  adminSearchHref,
  clampPage,
  isWholeEmail,
  lastUtcDays,
  likePattern,
  oneOf,
  parseAdminQuery,
  planSourceOf,
  publicAuditDetails,
} from "@/lib/admin-monitor-rules";

describe("parseAdminQuery", () => {
  it("empty means everyone", () => {
    expect(parseAdminQuery(undefined)).toEqual({ kind: "all" });
    expect(parseAdminQuery("   ")).toEqual({ kind: "all" });
  });

  it("takes an id, lowercased", () => {
    expect(parseAdminQuery(" 0195F3A2-0000-7000-8000-000000000001 ")).toEqual({
      kind: "id",
      id: "0195f3a2-0000-7000-8000-000000000001",
    });
  });

  it("takes a whole email, lowercased", () => {
    expect(parseAdminQuery("Ana@Example.COM")).toEqual({ kind: "email", email: "ana@example.com" });
    expect(parseAdminQuery(" ana+x@mail.example.co.uk ")).toEqual({ kind: "email", email: "ana+x@mail.example.co.uk" });
  });

  it("anything else of 2+ characters is part of an email or a name, kept as typed", () => {
    for (const q of ["ana", "An", "@example.com", "ana@", "ana@example", "a@b@c", "ana @example.com", "Ana Lopez", "0195f3a2", "50%", "a_b"]) {
      expect(parseAdminQuery(q), q).toEqual({ kind: "term", term: q });
    }
    expect(parseAdminQuery("  zoe  ")).toEqual({ kind: "term", term: "zoe" });
  });

  it("one character, or more than any address could be, matches nothing", () => {
    for (const q of ["a", "%", "x".repeat(400) + "@a.b", "y".repeat(321)]) {
      expect(parseAdminQuery(q), q).toEqual({ kind: "none" });
    }
  });
});

describe("likePattern", () => {
  it("matches the text anywhere, with LIKE's wildcards and its escape taken literally", () => {
    expect(likePattern("zoe")).toBe("%zoe%");
    expect(likePattern("50%")).toBe("%50\\%%");
    expect(likePattern("a_b")).toBe("%a\\_b%");
    expect(likePattern("back\\slash")).toBe("%back\\\\slash%");
    expect(likePattern("%_%")).toBe("%\\%\\_\\%%");
  });
});

describe("isWholeEmail", () => {
  it("is only a whole address — the search that never sits in a URL", () => {
    expect(isWholeEmail("a@b.co")).toBe(true);
    expect(isWholeEmail(" A@B.CO ")).toBe(true);
    for (const q of ["@b.co", "a@b", "a@", "a b@c.d", "0195f3a2-0000-7000-8000-000000000001", "", undefined]) {
      expect(isWholeEmail(q), String(q)).toBe(false);
    }
  });
});

describe("clampPage / oneOf", () => {
  it("clamps untrusted page numbers", () => {
    expect(clampPage(undefined)).toBe(1);
    expect(clampPage("abc")).toBe(1);
    expect(clampPage(0)).toBe(1);
    expect(clampPage(-3)).toBe(1);
    expect(clampPage("2.9")).toBe(2);
    expect(clampPage(1e12)).toBe(ADMIN_MAX_PAGE);
  });

  it("falls back for unknown values", () => {
    expect(oneOf("ai", ["created", "ai"] as const, "created")).toBe("ai");
    expect(oneOf("drop table", ["created", "ai"] as const, "created")).toBe("created");
    expect(oneOf(7, ["created", "ai"] as const, "created")).toBe("created");
  });
});

describe("acquisitionChannel", () => {
  it("follows the growth report: source, then ref, then referrer host", () => {
    expect(acquisitionChannel({ source: "google", ref: "ph", referrer: "x.com" })).toBe("google");
    expect(acquisitionChannel({ ref: "producthunt", referrer: "x.com" })).toBe("producthunt");
    expect(acquisitionChannel({ referrer: "news.ycombinator.com" })).toBe("news.ycombinator.com");
  });

  it("direct when a visit was recorded with no channel; null when none was", () => {
    expect(acquisitionChannel({ capturedAt: "2026-11-01T00:00:00.000Z" })).toBe("direct");
    expect(acquisitionChannel({})).toBeNull();
    expect(acquisitionChannel(null)).toBeNull();
  });

  it("caps a long tag", () => {
    expect(acquisitionChannel({ source: "a".repeat(100) })).toHaveLength(40);
  });
});

describe("planSourceOf", () => {
  it("names what gives the workspace its plan", () => {
    expect(planSourceOf("free", "free", "free")).toBe("free");
    expect(planSourceOf("plus", "plus", "free")).toBe("subscription");
    // Paying for Plus and given Plus: the subscription is what it pays for.
    expect(planSourceOf("plus", "plus", "plus")).toBe("subscription");
    // Paying for Plus, given Pro: Pro comes from the grant.
    expect(planSourceOf("pro", "plus", "pro")).toBe("grant");
    expect(planSourceOf("plus", "free", "plus")).toBe("grant");
    // Set by hand with nothing behind it.
    expect(planSourceOf("pro", "free", "free")).toBe("manual");
  });
});

describe("lastUtcDays", () => {
  it("lists every UTC day ending today, oldest first", () => {
    const days = lastUtcDays(new Date("2026-03-02T23:30:00-05:00"), 4); // 2026-03-03 04:30 UTC
    expect(days).toEqual(["2026-02-28", "2026-03-01", "2026-03-02", "2026-03-03"]);
  });
});

describe("publicAuditDetails", () => {
  it("keeps non-personal scalars and ids", () => {
    expect(
      publicAuditDetails({
        grantId: "g1",
        promoCodeId: "p1",
        plan: "plus",
        durationDays: 90,
        endsAt: "2026-12-01T00:00:00.000Z",
        reason: "chargeback fraud",
        cancelled: false,
        lastDay: null,
      }),
    ).toEqual({
      grantId: "g1",
      promoCodeId: "p1",
      plan: "plus",
      durationDays: 90,
      endsAt: "2026-12-01T00:00:00.000Z",
      reason: "chargeback fraud",
      cancelled: false,
      lastDay: null,
    });
  });

  it("drops emails, codes, hints, names, notes and amounts", () => {
    expect(
      publicAuditDetails({
        email: "ana@example.com",
        buyerEmail: "x",
        code: "SPRING50",
        hint: "SPR…",
        name: "Ana",
        workspaceName: "Ana's Workspace",
        note: "friend of the founder",
        amountMinor: 19900,
        price: 199,
        total: 1,
      }),
    ).toEqual({});
  });

  it("drops any value with an @, long strings and nested structures", () => {
    expect(
      publicAuditDetails({
        reason: "spam from ana@example.com",
        status: "x".repeat(500),
        deep: { a: { b: 1 } },
      }),
    ).toEqual({});
  });

  it("flattens one level and joins scalar arrays", () => {
    expect(
      publicAuditDetails({ planChange: { from: "free", to: "plus" }, plans: ["plus", "pro"], replaced: [] }),
    ).toEqual({ "planChange.from": "free", "planChange.to": "plus", plans: "plus, pro", replaced: "" });
    expect(publicAuditDetails({ planChange: null })).toEqual({ planChange: null });
  });

  it("anything but an object is nothing", () => {
    expect(publicAuditDetails(null)).toEqual({});
    expect(publicAuditDetails("x")).toEqual({});
    expect(publicAuditDetails([1, 2])).toEqual({});
  });
});

describe("adminSearchHref", () => {
  const ID = "0195f3a2-0000-7000-8000-000000000001";

  it("puts an id or a part in q, no match in nomatch, and nothing for an empty search", () => {
    expect(adminSearchHref("/admin/users", { kind: "id", id: ID })).toBe(`/admin/users?q=${ID}`);
    expect(adminSearchHref("/admin/users", { kind: "term", term: "ana lo" }, { filter: "disposable" })).toBe(
      "/admin/users?q=ana+lo&filter=disposable",
    );
    expect(adminSearchHref("/admin/plans", { kind: "nomatch" })).toBe("/admin/plans?nomatch=1");
    expect(adminSearchHref("/admin/workspaces", { kind: "all" })).toBe("/admin/workspaces");
  });

  it("keeps plain-word params only, and never q/nomatch/page from them", () => {
    expect(
      adminSearchHref("/admin/users", { kind: "id", id: ID }, { filter: "active", sort: "lastSeen", plan: undefined }),
    ).toBe(`/admin/users?q=${ID}&filter=active&sort=lastSeen`);
    expect(
      adminSearchHref("/admin/users", { kind: "all" }, { sort: "a@b.c", filter: "x y", q: "z@z.z", nomatch: "1", page: "3" }),
    ).toBe("/admin/users");
  });

  it("never carries an address in a kept param", () => {
    const href = adminSearchHref("/admin/users", { kind: "nomatch" }, { filter: "someone@example.com" });
    expect(href).not.toContain("@");
  });
});
