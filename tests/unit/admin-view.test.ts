import { describe, expect, it } from "vitest";
import {
  ADMIN_VIEW_HOME,
  ADMIN_VIEW_KINDS,
  adminViewHref,
  adminViewParam,
  adminViewRedirect,
  formatAdminView,
  parseAdminView,
  sameAdminView,
} from "@/lib/admin-view";

const ID = "0195f3a2-0000-7000-8000-000000000001";
const OTHER = "0195f3a2-0000-7000-8000-000000000002";

describe("parseAdminView", () => {
  it("reads every kind with a uuid, lowercasing the id", () => {
    for (const kind of ADMIN_VIEW_KINDS) {
      expect(parseAdminView(`${kind}:${ID}`), kind).toEqual({ kind, id: ID });
    }
    expect(parseAdminView(`user:${ID.toUpperCase()}`)).toEqual({ kind: "user", id: ID });
    // A repeated param: the first one counts.
    expect(parseAdminView([`workspace:${ID}`, `user:${OTHER}`])).toEqual({ kind: "workspace", id: ID });
  });

  it("is null for anything that isn't a kind and an id", () => {
    for (const raw of [
      undefined,
      null,
      "",
      42,
      ID,
      `user:`,
      `user:${ID}x`,
      `user:not-an-id`,
      `person:${ID}`,
      `USER:${ID}`,
      `constructor:${ID}`,
      `user:ana@example.com`,
      `:${ID}`,
      [],
    ]) {
      expect(parseAdminView(raw), String(raw)).toBeNull();
    }
  });

  it("round-trips through formatAdminView", () => {
    const view = { kind: "contact" as const, id: ID };
    expect(formatAdminView(view)).toBe(`contact:${ID}`);
    expect(parseAdminView(formatAdminView(view))).toEqual(view);
    expect(adminViewParam(`appeal:${ID.toUpperCase()}`)).toBe(`appeal:${ID}`);
    expect(adminViewParam("appeal:nope")).toBeUndefined();
  });

  it("compares two views by kind and id, case aside", () => {
    expect(sameAdminView({ kind: "user", id: ID }, { kind: "user", id: ID.toUpperCase() })).toBe(true);
    expect(sameAdminView({ kind: "user", id: ID }, { kind: "workspace", id: ID })).toBe(false);
    expect(sameAdminView({ kind: "user", id: ID }, { kind: "user", id: OTHER })).toBe(false);
    expect(sameAdminView(null, { kind: "user", id: ID })).toBe(false);
    expect(sameAdminView(undefined, null)).toBe(false);
  });
});

describe("adminViewHref", () => {
  it("opens a view on the page that's open, keeping every other param in order", () => {
    expect(adminViewHref("/admin/users", "filter=banned&sort=lastSeen&page=3", { kind: "user", id: ID })).toBe(
      `/admin/users?filter=banned&sort=lastSeen&page=3&view=user:${ID}`,
    );
    expect(adminViewHref("/admin/plans", "?tab=given", { kind: "workspace", id: ID })).toBe(
      `/admin/plans?tab=given&view=workspace:${ID}`,
    );
    expect(adminViewHref("/admin/contact", null, { kind: "contact", id: ID })).toBe(`/admin/contact?view=contact:${ID}`);
  });

  it("swaps the view that's open for another — never two", () => {
    const href = adminViewHref("/admin/users", `q=ana&view=user:${ID}&filter=new`, { kind: "workspace", id: OTHER });
    expect(href).toBe(`/admin/users?q=ana&filter=new&view=workspace:${OTHER}`);
    expect(href.match(/view=/g)).toHaveLength(1);
  });

  it("closes the panel by dropping view, and only view", () => {
    expect(adminViewHref("/admin/users", `filter=banned&view=user:${ID}`, null)).toBe("/admin/users?filter=banned");
    expect(adminViewHref("/admin/feedback", `view=feedback:${ID}`, null)).toBe("/admin/feedback");
    expect(adminViewHref("/admin/feedback", "", null)).toBe("/admin/feedback");
  });

  it("takes params as an object (a page's searchParams) or URLSearchParams too", () => {
    expect(adminViewHref("/admin/users", { filter: "banned", page: undefined, tag: ["a", "b"] }, { kind: "user", id: ID })).toBe(
      `/admin/users?filter=banned&tag=a&tag=b&view=user:${ID}`,
    );
    const params = new URLSearchParams({ status: "all" });
    expect(adminViewHref("/admin/appeals", params, { kind: "appeal", id: ID })).toBe(`/admin/appeals?status=all&view=appeal:${ID}`);
    // The caller's params aren't changed.
    expect(params.toString()).toBe("status=all");
  });

  it("keeps other params' escaping — only the colon is left readable", () => {
    expect(adminViewHref("/admin/users", { q: "ana lo&x=1" }, { kind: "user", id: ID })).toBe(
      `/admin/users?q=ana+lo%26x%3D1&view=user:${ID}`,
    );
    // A literal "%3A" someone typed stays escaped as itself.
    expect(adminViewHref("/admin/users", { q: "%3A" }, null)).toBe("/admin/users?q=%253A");
  });
});

describe("adminViewRedirect", () => {
  it("sends an old detail URL to its list with the panel open", () => {
    expect(adminViewRedirect("user", ID)).toBe(`/admin/users?view=user:${ID}`);
    expect(adminViewRedirect("workspace", ID.toUpperCase())).toBe(`/admin/workspaces?view=workspace:${ID}`);
    expect(adminViewRedirect("contact", ID)).toBe(`/admin/contact?view=contact:${ID}`);
    expect(adminViewRedirect("appeal", ID)).toBe(`/admin/appeals?view=appeal:${ID}`);
    expect(adminViewRedirect("feedback", ID)).toBe(`/admin/feedback?view=feedback:${ID}`);
    for (const kind of ADMIN_VIEW_KINDS) expect(ADMIN_VIEW_HOME[kind]).toMatch(/^\/admin\//);
  });

  it("is null for an id that isn't one, so nothing else lands in the URL", () => {
    expect(adminViewRedirect("user", "not-an-id")).toBeNull();
    expect(adminViewRedirect("feedback", `${ID}&q=ana@example.com`)).toBeNull();
    expect(adminViewRedirect("workspace", "")).toBeNull();
  });
});
