import { describe, expect, it } from "vitest";
import {
  SEEN_MAX_AGE_MS,
  adminTabOf,
  badgeLabel,
  badgeText,
  countFrom,
  parseSeenStamps,
  stampVisit,
} from "@/lib/admin-attention";

describe("adminTabOf", () => {
  it("maps a path to its badge tab, detail pages included", () => {
    expect(adminTabOf("/admin/users")).toBe("users");
    expect(adminTabOf("/admin/users/abc")).toBe("users");
    expect(adminTabOf("/admin/feedback")).toBe("feedback");
    expect(adminTabOf("/admin/appeals/1")).toBe("appeals");
    expect(adminTabOf("/admin/plans?tab=given")).toBe("plans");
  });

  it("has no tab for the overview, unbadged tabs or look-alikes", () => {
    for (const p of ["/admin", "/admin/activity", "/admin/codes", "/admin/usersx", "/app/users"]) {
      expect(adminTabOf(p), p).toBeNull();
    }
  });
});

describe("seen stamps", () => {
  it("keep only finite positive numbers for known tabs", () => {
    expect(parseSeenStamps('{"users":5,"plans":"x","workspaces":-1,"feedback":9}')).toEqual({ users: 5 });
    expect(parseSeenStamps("not json")).toEqual({});
    expect(parseSeenStamps(null)).toEqual({});
    expect(parseSeenStamps("[1,2]")).toEqual({});
  });

  it("start every unseen tab at now, and mark the visited one", () => {
    expect(stampVisit({ users: 1 }, null, 100)).toEqual({ users: 1, workspaces: 100, plans: 100 });
    expect(stampVisit({ users: 1, workspaces: 2, plans: 3 }, "users", 100)).toEqual({ users: 100, workspaces: 2, plans: 3 });
    // A waiting tab has no stamp to move.
    expect(stampVisit({ users: 1, workspaces: 2, plans: 3 }, "feedback", 100)).toEqual({ users: 1, workspaces: 2, plans: 3 });
  });

  it("count from a stamp clamped to the past and to the window", () => {
    const now = 10 * SEEN_MAX_AGE_MS;
    expect(countFrom(undefined, now).getTime()).toBe(now);
    expect(countFrom(now + 5_000, now).getTime()).toBe(now);
    expect(countFrom(1, now).getTime()).toBe(now - SEEN_MAX_AGE_MS);
    expect(countFrom(now - 1_000, now).getTime()).toBe(now - 1_000);
  });
});

describe("badges", () => {
  it("show nothing at zero and cap at 99+", () => {
    expect(badgeText(0)).toBeNull();
    expect(badgeText(-1)).toBeNull();
    expect(badgeText(7)).toBe("7");
    expect(badgeText(100)).toBe("99+");
  });

  it("say waiting for the inboxes and new for the lists", () => {
    expect(badgeLabel("feedback", 3)).toBe("3 waiting");
    expect(badgeLabel("users", 2)).toBe("2 new");
    expect(badgeLabel("users", 0)).toBeNull();
  });
});
