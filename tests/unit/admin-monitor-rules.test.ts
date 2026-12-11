import { describe, expect, it } from "vitest";
import {
  ADMIN_MAX_PAGE,
  acquisitionChannel,
  addressFragment,
  adminSearchHref,
  clampPage,
  isAddressSearch,
  lastUtcDays,
  likePattern,
  normalizeAdminQuery,
  oneOf,
  parseAdminQuery,
  planSourceOf,
  publicAuditDetails,
  purchaseState,
} from "@/lib/admin-monitor-rules";
import { pageRange } from "@/components/admin/admin-ui";
import { AUDIT_ACTION_LABEL, auditActionLabel } from "@/components/admin/audit-labels";

describe("normalizeAdminQuery", () => {
  it("unwraps an address the way mail clients and documents show it", () => {
    for (const q of [
      "Ana <ana@example.com>",
      '"Ana Lopez" <ana@example.com>',
      "<ana@example.com>",
      '"ana@example.com"',
      "'ana@example.com'",
      "“ana@example.com”",
      "ana@example.com.",
      "ana@example.com,",
      "ana@example.com;",
      "mailto:ana@example.com",
      '  "<ana@example.com>", ',
      "Ana <mailto:ana@example.com>.",
    ]) {
      expect(normalizeAdminQuery(q), q).toBe("ana@example.com");
    }
  });

  it("leaves everything else as typed (trimmed)", () => {
    for (const q of ["zoe", "Ana Lopez", "50%", "a_b", "@example.com", "0195f3a2-0000-7000-8000-000000000001", "Tom <3"]) {
      expect(normalizeAdminQuery(` ${q} `), q).toBe(q);
    }
    expect(normalizeAdminQuery(undefined)).toBe("");
    expect(normalizeAdminQuery('"')).toBe('"');
  });
});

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

  it("takes a whole email however it was pasted — never a part of one", () => {
    for (const q of ["Ana <Ana@Example.com>", "<ana@example.com>", '"ana@example.com"', "ana@example.com.", "ana@example.com;"]) {
      expect(parseAdminQuery(q), q).toEqual({ kind: "email", email: "ana@example.com" });
    }
    expect(parseAdminQuery(' "0195F3A2-0000-7000-8000-000000000001", ')).toEqual({
      kind: "id",
      id: "0195f3a2-0000-7000-8000-000000000001",
    });
    expect(parseAdminQuery('"Ana Lopez"')).toEqual({ kind: "term", term: "Ana Lopez" });
  });

  it("anything else of 2+ characters is part of an email or a name, kept as typed", () => {
    for (const q of ["ana", "An", "@example.com", "ana@", "ana@example", "a@b@c", "ana @example.com", "Ana Lopez", "0195f3a2", "50%", "a_b"]) {
      expect(parseAdminQuery(q), q).toEqual({ kind: "term", term: q });
    }
    expect(parseAdminQuery("  zoe  ")).toEqual({ kind: "term", term: "zoe" });
  });

  it("one character, or more than any address could be, matches nothing", () => {
    for (const q of ["a", "%", "x".repeat(400) + "@a.b", "y".repeat(321), '"a"', "<a>"]) {
      expect(parseAdminQuery(q), q).toEqual({ kind: "none" });
    }
    expect(parseAdminQuery('""')).toEqual({ kind: "all" });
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

describe("isAddressSearch", () => {
  it("is any text with an @ — whole, partial or wrapped; it never sits in a URL", () => {
    for (const q of ["a@b.co", " A@B.CO ", "@b.co", "a@b", "a@", "ana@example", "Ana <ana@example.com>", "ana@example.com."]) {
      expect(isAddressSearch(q), q).toBe(true);
    }
    for (const q of ["ana", "Ana Lopez", "example.com", "0195f3a2-0000-7000-8000-000000000001", "", undefined]) {
      expect(isAddressSearch(q), String(q)).toBe(false);
    }
  });
});

describe("addressFragment", () => {
  it("is the part before the first @, else after the last — never an @", () => {
    expect(addressFragment("ana@exam")).toBe("ana");
    expect(addressFragment("ana.lopez@example.com")).toBe("ana.lopez");
    expect(addressFragment("@example.com")).toBe("example.com");
    expect(addressFragment("a@example.com")).toBe("example.com");
    expect(addressFragment("ana@b@c.d")).toBe("ana");
    for (const q of ["ana@b@c.d", "@x@example.com", "x@y@z.com"]) {
      expect(addressFragment(q) ?? "", q).not.toContain("@");
    }
  });

  it("is null when neither side is long enough to search by, or there's no @", () => {
    for (const q of ["a@", "@b", "a@b", "@", "ana"]) {
      expect(addressFragment(q), q).toBeNull();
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

describe("purchaseState", () => {
  const state = (status: string, over: { superseded?: boolean; cancelAtPeriodEnd?: boolean; inTrial?: boolean } = {}) =>
    purchaseState({ status, superseded: false, cancelAtPeriodEnd: false, inTrial: false, ...over });

  it("void beats everything, then ended, then the live statuses", () => {
    expect(state("active", { superseded: true, inTrial: true })).toBe("void");
    expect(state("cancelled", { superseded: true })).toBe("void");
    for (const status of ["cancelled", "expired", "failed", "something_new"]) expect(state(status), status).toBe("ended");
    expect(state("pending")).toBe("pending");
    expect(state("paused")).toBe("paused");
    expect(state("on_hold", { cancelAtPeriodEnd: true })).toBe("on_hold");
    expect(state("past_due", { cancelAtPeriodEnd: true })).toBe("failing");
  });

  it("an active one is cancelling, trialing or plain active — a cancellation said before a trial", () => {
    expect(state("active", { cancelAtPeriodEnd: true, inTrial: true })).toBe("cancelling");
    expect(state("active", { inTrial: true })).toBe("trialing");
    expect(state("active")).toBe("active");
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
    // Plans → Give a plan carries its tab, so an empty search stays there.
    expect(adminSearchHref("/admin/plans", { kind: "all" }, { tab: "give" })).toBe("/admin/plans?tab=give");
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

  it("never writes a term with an @ — whoever built it, it lands as no match", () => {
    for (const term of ["ana@example.com", "@example.com", "ana@"]) {
      const href = adminSearchHref("/admin/users", { kind: "term", term }, { sort: "lastSeen" });
      expect(href, term).toBe("/admin/users?nomatch=1&sort=lastSeen");
    }
  });

  it("opens the side panel on what an id search found — and only for an id", () => {
    const WS = "0195f3a2-0000-7000-8000-000000000002";
    expect(adminSearchHref("/admin/users", { kind: "id", id: ID }, { sort: "lastSeen" }, { kind: "user", id: ID })).toBe(
      `/admin/users?q=${ID}&sort=lastSeen&view=user:${ID}`,
    );
    expect(adminSearchHref("/admin/plans", { kind: "id", id: WS }, { tab: "give" }, { kind: "workspace", id: WS })).toBe(
      `/admin/plans?q=${WS}&tab=give&view=workspace:${WS}`,
    );
    // Nothing found by id: no panel, whatever was passed.
    expect(adminSearchHref("/admin/users", { kind: "term", term: "ana" }, {}, { kind: "user", id: ID })).toBe("/admin/users?q=ana");
    expect(adminSearchHref("/admin/users", { kind: "nomatch" }, {}, { kind: "user", id: ID })).toBe("/admin/users?nomatch=1");
    // A view that isn't one is dropped, and a kept `view` param never rides along.
    expect(adminSearchHref("/admin/users", { kind: "id", id: ID }, { view: "user" }, { kind: "user", id: "ana@example.com" })).toBe(
      `/admin/users?q=${ID}`,
    );
  });
});

describe("pageRange", () => {
  it("is the 1-based range on the page", () => {
    expect(pageRange(1, 50, 120)).toEqual({ last: 3, past: false, from: 1, to: 50 });
    expect(pageRange(3, 50, 120)).toEqual({ last: 3, past: false, from: 101, to: 120 });
    expect(pageRange(1, 50, 0)).toEqual({ last: 1, past: false, from: 0, to: 0 });
  });

  it("past the last page it says so instead of a backwards range", () => {
    expect(pageRange(10, 50, 120)).toEqual({ last: 3, past: true, from: 0, to: 0 });
    expect(pageRange(2, 50, 0)).toEqual({ last: 1, past: true, from: 0, to: 0 });
  });
});

describe("auditActionLabel", () => {
  it("labels every action the services write", () => {
    for (const action of [
      "grant_plan",
      "revoke_grant",
      "create_promo_code",
      "disable_promo_code",
      "create_discount",
      "delete_discount",
      "user.ban",
      "user.unban",
      "user.warn",
      "user.firebase_sync",
      "appeal.reply",
      "delete_feedback",
      "delete_contact_message",
    ]) {
      expect(Object.hasOwn(AUDIT_ACTION_LABEL, action), action).toBe(true);
    }
    expect(auditActionLabel("user.ban")).toBe("Suspended the account");
  });

  it("spells out an action with no label, and never reads the prototype", () => {
    expect(auditActionLabel("plan.grant")).toBe("Plan grant");
    expect(auditActionLabel("constructor")).toBe("Constructor");
    expect(auditActionLabel("")).toBe("");
  });
});
