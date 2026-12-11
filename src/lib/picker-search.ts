/**
 * Type-to-filter for the category and tag dropdowns (the composer's category
 * popover, the AI review rows, the edit dialog and every tag menu).
 *
 * Pure, so the ranking and the key map are pinned by unit tests: the pickers
 * themselves run in a React tree and this repo's vitest projects have no DOM.
 */

/** A letter or digit, in any script — what a word is made of. */
const WORD_CHAR = /[\p{L}\p{N}]/u;

/**
 * The options whose name contains `query`, case-insensitively, best first: a
 * name that starts with it, then one with a word that starts with it ("bills"
 * finds "Phone bills"), then any other match. Ties keep the list's own order,
 * so an empty query returns the list as it was.
 */
export function searchByName<T extends { name: string }>(
  options: readonly T[],
  query: string,
): T[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [...options];
  const ranked: { item: T; rank: number; index: number }[] = [];
  options.forEach((item, index) => {
    const name = item.name.toLocaleLowerCase();
    const at = name.indexOf(needle);
    if (at < 0) return;
    let rank = 2;
    if (at === 0) rank = 0;
    else if (!WORD_CHAR.test(name[at - 1])) rank = 1;
    else {
      // The first hit can sit mid-word while a later one starts a word:
      // "an" in "Bank and fees". Look for that before settling on 2.
      for (let from = at + 1; ; from++) {
        const next = name.indexOf(needle, from);
        if (next < 0) break;
        if (!WORD_CHAR.test(name[next - 1])) {
          rank = 1;
          break;
        }
        from = next;
      }
    }
    ranked.push({ item, rank, index });
  });
  ranked.sort((a, b) => a.rank - b.rank || a.index - b.index);
  return ranked.map((r) => r.item);
}

export type PickerKeyAction = "next" | "prev" | "pick";

/**
 * What a key pressed in a picker's search box does: ↓/↑ move the highlight,
 * Enter or Tab picks it. `null` leaves the key to the field (typing, caret
 * keys) or to the popover (Escape closes it).
 *
 * Shift+Tab is left alone so it still steps back out of the box, and Enter
 * with a modifier belongs to whatever chord it is (⌘↵ saves the AI review). An
 * Enter that commits an IME composition is the input method's, not a pick.
 *
 * `tabPicks: false` leaves Tab to move focus. The multi-select tag picker sets
 * it until the user has typed or arrowed to a row: there an untouched list
 * highlights its first tag, so a Tab meant to move on would tick a tag nobody
 * chose — and, the list staying open, never reach the buttons under it.
 */
export function pickerKeyAction(
  e: {
    key: string;
    shiftKey?: boolean;
    altKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    isComposing?: boolean;
    keyCode?: number;
  },
  { tabPicks = true }: { tabPicks?: boolean } = {},
): PickerKeyAction | null {
  if (e.isComposing || e.keyCode === 229) return null;
  const modified = !!(e.altKey || e.ctrlKey || e.metaKey);
  switch (e.key) {
    case "ArrowDown":
      return modified ? null : "next";
    case "ArrowUp":
      return modified ? null : "prev";
    case "Enter":
      return modified || e.shiftKey ? null : "pick";
    case "Tab":
      return modified || e.shiftKey || !tabPicks ? null : "pick";
    default:
      return null;
  }
}
