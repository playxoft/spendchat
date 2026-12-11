import { describe, expect, it } from "vitest";
import {
  flattenGroups,
  groupProfilesBySpace,
  moveSpace,
  profileOrderAfterReorder,
  profileShortcut,
  spaceDropTarget,
  spaceKeyboardTop,
  spaceLandingSpots,
  spaceOrderAfterDrag,
  toggleCollapsed,
  withSpaceOrder,
  type SpaceRect,
} from "@/lib/sidebar-spaces";
import { SIDEBAR_COLLAPSED_MAX } from "@/lib/validation";

/** The sidebar's space tree: grouping, order, shortcuts and the folded list. */

const space = (id: string, position: number) => ({ id, position, name: id });
const profile = (id: string, spaceId: string) => ({ id, spaceId, name: id });

describe("groupProfilesBySpace", () => {
  it("orders spaces by position and keeps profiles in the given order", () => {
    const { groups, orphans } = groupProfilesBySpace(
      [space("b", 1), space("a", 0)],
      [profile("p1", "b"), profile("p2", "a"), profile("p3", "b")],
    );
    expect(groups.map((g) => g.space.id)).toEqual(["a", "b"]);
    expect(groups.map((g) => g.profiles.map((p) => p.id))).toEqual([["p2"], ["p1", "p3"]]);
    expect(orphans).toEqual([]);
  });
  it("keeps empty spaces, and returns profiles of unknown spaces as orphans", () => {
    const { groups, orphans } = groupProfilesBySpace(
      [space("a", 0), space("e", 1)],
      [profile("p1", "a"), profile("lost", "gone")],
    );
    expect(groups[1]).toEqual({ space: space("e", 1), profiles: [] });
    expect(orphans.map((p) => p.id)).toEqual(["lost"]);
  });
  it("breaks position ties by the order given", () => {
    const { groups } = groupProfilesBySpace([space("x", 0), space("y", 0)], []);
    expect(groups.map((g) => g.space.id)).toEqual(["x", "y"]);
  });
});

describe("flattenGroups + profileShortcut", () => {
  it("counts through every space top to bottom, orphans last", () => {
    const { groups, orphans } = groupProfilesBySpace(
      [space("a", 0), space("b", 1)],
      [profile("p3", "b"), profile("p1", "a"), profile("o", "zz"), profile("p2", "a")],
    );
    expect(flattenGroups(groups, orphans).map((p) => p.id)).toEqual(["p1", "p2", "p3", "o"]);
  });
  it("is Shift+1…9 then Shift+0, and nothing past the tenth", () => {
    expect(profileShortcut(0)).toBe("shift+1");
    expect(profileShortcut(8)).toBe("shift+9");
    expect(profileShortcut(9)).toBe("shift+0");
    expect(profileShortcut(10)).toBe("");
    expect(profileShortcut(-1)).toBe("");
  });
});

describe("toggleCollapsed", () => {
  it("puts a folded space first and unfolding removes it", () => {
    expect(toggleCollapsed(["x", "y"], "y", true)).toEqual(["y", "x"]);
    expect(toggleCollapsed(["x", "y"], "x", false)).toEqual(["y"]);
    expect(toggleCollapsed([], "x", false)).toEqual([]);
  });
  it("caps the list, dropping the oldest", () => {
    const full = Array.from({ length: SIDEBAR_COLLAPSED_MAX }, (_, i) => `s${i}`);
    const next = toggleCollapsed(full, "new", true);
    expect(next).toHaveLength(SIDEBAR_COLLAPSED_MAX);
    expect(next[0]).toBe("new");
    expect(next).not.toContain(`s${SIDEBAR_COLLAPSED_MAX - 1}`);
  });
});

describe("moveSpace", () => {
  const list = [space("a", 0), space("b", 1), space("c", 2)];
  it("swaps with the neighbour", () => {
    expect(moveSpace(list, "b", -1)?.map((s) => s.id)).toEqual(["b", "a", "c"]);
    expect(moveSpace(list, "b", 1)?.map((s) => s.id)).toEqual(["a", "c", "b"]);
  });
  it("refuses to move past either end or an unknown id", () => {
    expect(moveSpace(list, "a", -1)).toBeNull();
    expect(moveSpace(list, "c", 1)).toBeNull();
    expect(moveSpace(list, "zz", 1)).toBeNull();
  });
});

describe("spaceOrderAfterDrag", () => {
  const list = [space("a", 0), space("b", 1), space("c", 2), space("d", 3)];
  const ids = (l: { id: string }[] | null) => l?.map((s) => s.id) ?? null;
  it("moves the dragged space to where the target stands, down or up", () => {
    expect(ids(spaceOrderAfterDrag(list, "a", "c"))).toEqual(["b", "c", "a", "d"]);
    expect(ids(spaceOrderAfterDrag(list, "d", "b"))).toEqual(["a", "d", "b", "c"]);
    expect(ids(spaceOrderAfterDrag(list, "b", "a"))).toEqual(["b", "a", "c", "d"]);
    expect(ids(spaceOrderAfterDrag(list, "a", "d"))).toEqual(["b", "c", "d", "a"]);
  });
  it("keeps every space exactly once and leaves the input alone", () => {
    const next = spaceOrderAfterDrag(list, "c", "a");
    expect(ids(next)?.slice().sort()).toEqual(["a", "b", "c", "d"]);
    expect(ids(list)).toEqual(["a", "b", "c", "d"]);
  });
  it("is null when nothing moves: no target, itself, or an id that isn't listed", () => {
    expect(spaceOrderAfterDrag(list, "a", null)).toBeNull();
    expect(spaceOrderAfterDrag(list, "a", undefined)).toBeNull();
    expect(spaceOrderAfterDrag(list, "b", "b")).toBeNull();
    expect(spaceOrderAfterDrag(list, "zz", "a")).toBeNull();
    expect(spaceOrderAfterDrag(list, "a", "zz")).toBeNull();
  });
});

describe("withSpaceOrder", () => {
  const server = [space("a", 0), space("b", 1), space("c", 2)];
  it("lays an order being saved over the server's list, numbered from 0", () => {
    const next = withSpaceOrder(server, ["c", "a", "b"]);
    expect(next.map((s) => [s.id, s.position])).toEqual([
      ["c", 0],
      ["a", 1],
      ["b", 2],
    ]);
    expect(server.map((s) => s.position)).toEqual([0, 1, 2]);
  });
  it("puts a space added meanwhile after the named ones and drops a deleted one", () => {
    const fresh = [space("new", 3), space("a", 0), space("c", 2)];
    expect(withSpaceOrder(fresh, ["c", "b", "a"]).map((s) => s.id)).toEqual(["c", "a", "new"]);
  });
  it("keeps what the server sent, renamed fields included", () => {
    const renamed = [{ ...space("a", 0), name: "Home" }, space("b", 1)];
    expect(withSpaceOrder(renamed, ["b", "a"]).map((s) => s.name)).toEqual(["b", "Home"]);
  });
});

/** Spaces stacked top to bottom with the sidebar's 4px gap: [id, height] each. */
function stack(...items: [string, number][]): SpaceRect[] {
  let top = 0;
  return items.map(([id, height]) => {
    const rect = { id, top, bottom: top + height };
    top += height + 4;
    return rect;
  });
}

describe("spaceLandingSpots", () => {
  it("lands on a space's top above the dragged one and ends at its bottom below", () => {
    // a 0–32, b 36–636 (unfolded), c 640–672, d 676–708.
    const rects = stack(["a", 32], ["b", 600], ["c", 32], ["d", 32]);
    expect(spaceLandingSpots(rects, "b")).toEqual([
      { id: "a", top: 0 },
      { id: "b", top: 36 },
      { id: "c", top: 72 },
      { id: "d", top: 108 },
    ]);
    expect(spaceLandingSpots(rects, "a")?.map((s) => s.top)).toEqual([0, 604, 640, 676]);
  });
  it("reads the rects in any order, and is null for an unknown space", () => {
    const rects = stack(["a", 32], ["b", 32]);
    expect(spaceLandingSpots([...rects].reverse(), "a")?.map((s) => s.id)).toEqual(["a", "b"]);
    expect(spaceLandingSpots(rects, "zz")).toBeNull();
  });
});

describe("spaceDropTarget", () => {
  const rects = stack(["a", 32], ["b", 600], ["c", 32], ["d", 32]);
  it("stays put until the space has really moved", () => {
    expect(spaceDropTarget(rects, "b", 36)).toBe("b");
    expect(spaceDropTarget(rects, "a", 0)).toBe("a");
    expect(spaceDropTarget(rects, "zz", 0)).toBeNull();
  });
  it("swaps equal rows halfway, like any sortable list", () => {
    const even = stack(["a", 32], ["b", 32], ["c", 32]);
    expect(spaceDropTarget(even, "b", 36 + 18)).toBe("b");
    expect(spaceDropTarget(even, "b", 36 + 19)).toBe("c");
    expect(spaceDropTarget(even, "b", 36 - 19)).toBe("a");
  });
  it("moves a tall, unfolded space past a short one in a short move, either way", () => {
    // Centre to centre this took ~160px; held by its header it takes under 20.
    expect(spaceDropTarget(rects, "b", 36 - 18)).toBe("b");
    expect(spaceDropTarget(rects, "b", 36 - 19)).toBe("a");
    expect(spaceDropTarget(rects, "b", 36 + 19)).toBe("c");
    expect(spaceDropTarget(rects, "b", 108)).toBe("d");
  });
  it("moves a short space past a tall one once it is the snap distance on its way", () => {
    expect(spaceDropTarget(rects, "a", 24)).toBe("a");
    expect(spaceDropTarget(rects, "a", 25)).toBe("b");
    // c, under the tall space, going up past it.
    expect(spaceDropTarget(rects, "c", 640 - 24)).toBe("c");
    expect(spaceDropTarget(rects, "c", 640 - 25)).toBe("b");
    expect(spaceDropTarget(rects, "c", 0)).toBe("a");
  });
  it("goes on to the following places at their halfway marks", () => {
    // a's places: b ends at 604, c at 640, d at 676.
    expect(spaceDropTarget(rects, "a", 604 + 18)).toBe("b");
    expect(spaceDropTarget(rects, "a", 604 + 19)).toBe("c");
    expect(spaceDropTarget(rects, "a", 900)).toBe("d");
  });
});

describe("spaceKeyboardTop", () => {
  const rects = stack(["a", 32], ["b", 600], ["c", 32], ["d", 32]);
  /** Every place an arrow key visits from `start`, read back through `spaceDropTarget`. */
  function walk(id: string, start: number, direction: -1 | 1) {
    const seen: string[] = [];
    let top: number | null = start;
    while ((top = spaceKeyboardTop(rects, id, top, direction)) !== null) {
      seen.push(spaceDropTarget(rects, id, top)!);
    }
    return seen;
  }
  it("moves a tall space one place per press, down and back up", () => {
    expect(walk("b", 36, 1)).toEqual(["c", "d"]);
    expect(walk("b", 108, -1)).toEqual(["c", "b", "a"]);
  });
  it("moves a short space past a tall one in one press", () => {
    expect(walk("a", 0, 1)).toEqual(["b", "c", "d"]);
    expect(walk("c", 640, -1)).toEqual(["b", "a"]);
  });
  it("is null at either end and for an unknown space", () => {
    expect(spaceKeyboardTop(rects, "a", 0, -1)).toBeNull();
    expect(spaceKeyboardTop(rects, "b", 108, 1)).toBeNull();
    expect(spaceKeyboardTop(rects, "zz", 0, 1)).toBeNull();
  });
});

describe("profileOrderAfterReorder", () => {
  it("sends the whole workspace order with one space's profiles replaced", () => {
    const { groups, orphans } = groupProfilesBySpace(
      [space("a", 0), space("b", 1)],
      [profile("p1", "a"), profile("p2", "a"), profile("p3", "b"), profile("o", "zz")],
    );
    expect(
      profileOrderAfterReorder(groups, orphans, "a", [profile("p2", "a"), profile("p1", "a")]),
    ).toEqual(["p2", "p1", "p3", "o"]);
  });
});
