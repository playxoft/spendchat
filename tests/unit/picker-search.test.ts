import { describe, expect, it } from "vitest";
import { pickerKeyAction, searchByName } from "@/lib/picker-search";

const names = (xs: { name: string }[]) => xs.map((x) => x.name);
const list = [
  { name: "Gifts" },
  { name: "Food" },
  { name: "Phone bills" },
  { name: "Fuel" },
  { name: "Bank and fees" },
  { name: "Café" },
];

describe("searchByName", () => {
  it("returns the list unchanged (a copy) for an empty or blank query", () => {
    expect(names(searchByName(list, ""))).toEqual(names(list));
    expect(names(searchByName(list, "   "))).toEqual(names(list));
    expect(searchByName(list, "")).not.toBe(list);
  });

  it("matches case-insensitively and drops non-matches", () => {
    expect(names(searchByName(list, "FU"))).toEqual(["Fuel"]);
    expect(searchByName(list, "zzz")).toEqual([]);
  });

  it("ranks a name prefix first, then a word prefix, then any substring", () => {
    // "f": Food, Fuel start with it; "fees" is a word in "Bank and fees";
    // "Gifts" and "Café" only contain it.
    expect(names(searchByName(list, "f"))).toEqual([
      "Food",
      "Fuel",
      "Bank and fees",
      "Gifts",
      "Café",
    ]);
  });

  it("finds a word that starts later even when an earlier hit is mid-word", () => {
    // "an" is mid-word in "Bank" but starts "and".
    expect(names(searchByName([{ name: "Scan" }, { name: "Bank and fees" }], "an"))).toEqual([
      "Bank and fees",
      "Scan",
    ]);
  });

  it("trims the query and handles accents", () => {
    expect(names(searchByName(list, " café "))).toEqual(["Café"]);
  });
});

describe("pickerKeyAction", () => {
  it("maps arrows to moves and Enter/Tab to a pick", () => {
    expect(pickerKeyAction({ key: "ArrowDown" })).toBe("next");
    expect(pickerKeyAction({ key: "ArrowUp" })).toBe("prev");
    expect(pickerKeyAction({ key: "Enter" })).toBe("pick");
    expect(pickerKeyAction({ key: "Tab" })).toBe("pick");
  });

  it("leaves Shift+Tab, modified Enter and typing alone", () => {
    expect(pickerKeyAction({ key: "Tab", shiftKey: true })).toBeNull();
    expect(pickerKeyAction({ key: "Enter", metaKey: true })).toBeNull();
    expect(pickerKeyAction({ key: "Enter", ctrlKey: true })).toBeNull();
    expect(pickerKeyAction({ key: "Enter", shiftKey: true })).toBeNull();
    expect(pickerKeyAction({ key: "a" })).toBeNull();
    expect(pickerKeyAction({ key: "Escape" })).toBeNull();
  });

  it("leaves Tab to move focus when the picker says Tab doesn't pick yet", () => {
    expect(pickerKeyAction({ key: "Tab" }, { tabPicks: false })).toBeNull();
    // Enter and the arrows are unaffected.
    expect(pickerKeyAction({ key: "Enter" }, { tabPicks: false })).toBe("pick");
    expect(pickerKeyAction({ key: "ArrowDown" }, { tabPicks: false })).toBe("next");
    expect(pickerKeyAction({ key: "Tab" }, { tabPicks: true })).toBe("pick");
  });

  it("never picks on an IME composition's Enter", () => {
    expect(pickerKeyAction({ key: "Enter", isComposing: true })).toBeNull();
    expect(pickerKeyAction({ key: "Enter", keyCode: 229 })).toBeNull();
  });
});
