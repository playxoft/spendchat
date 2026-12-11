"use client";

import * as React from "react";
import { Search } from "lucide-react";
import { stepPickerIndex } from "@/lib/tags";
import { pickerKeyAction } from "@/lib/picker-search";
import { cn } from "@/lib/utils";

/**
 * The search box every category and tag dropdown opens with, and the
 * highlight it drives: type to filter, ↓/↑ to move, Enter or Tab to pick.
 *
 * Focus stays in the box the whole time — the list is a `listbox` the box
 * points into with `aria-activedescendant`, the combobox pattern — so typing
 * never stops to wait for a click, and a picker that stays open (tags are
 * multi-select) is ready for the next name straight after a pick.
 *
 * Each picker owns its rows (a "No category" row, a "Create" row), so the hook
 * holds the query and the raw highlight, and `nav(count, onPick)` clamps that
 * highlight to whatever the picker rendered this time — the clamp
 * `markerPickerModel` documents, for the same reason: a highlight left past the
 * end of a list the query just narrowed must not pick the wrong row.
 */
export function usePickerSearch({
  open,
  startIndex = 0,
  tabNeedsAim = false,
}: {
  open: boolean;
  /** Where the highlight starts each time the picker opens — the current
   *  value's row, so Enter straight away keeps it. */
  startIndex?: number;
  /** Tab picks only once the user has typed or arrowed to a row since the
   *  picker opened or last picked; until then it moves focus. For the
   *  multi-select tag picker (see `pickerKeyAction`). */
  tabNeedsAim?: boolean;
}) {
  const id = React.useId();
  const [query, setQueryState] = React.useState("");
  const [rawActive, setActive] = React.useState(startIndex);
  // Whether the highlight is somewhere the user put it — by typing or arrows.
  const [aimed, setAimed] = React.useState(false);
  // The box and the list, as state set from callback refs (`ref={bindList}`)
  // rather than `useRef`s: the pickers read the rest of what this returns while
  // rendering, and a ref object in that bundle would make every such read a
  // ref read.
  const [inputEl, bindInput] = React.useState<HTMLInputElement | null>(null);
  const [listEl, bindList] = React.useState<HTMLDivElement | null>(null);

  // A fresh search each time it opens. Adjusted while rendering rather than in
  // an effect, so the first frame already shows the whole list.
  const [wasOpen, setWasOpen] = React.useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setQueryState("");
      setActive(startIndex);
      setAimed(false);
    }
  }

  // Keep the highlighted row in view. Scrolls the list box itself, never
  // `scrollIntoView`, which may also scroll the page behind the popover.
  React.useEffect(() => {
    const list = listEl;
    const row = list?.querySelector<HTMLElement>("[data-picker-active]");
    if (!list || !row) return;
    const box = list.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    if (r.top < box.top) list.scrollBy({ top: r.top - box.top });
    else if (r.bottom > box.bottom) list.scrollBy({ top: r.bottom - box.bottom });
  }, [listEl, rawActive, query, open]);

  function setQuery(next: string) {
    setQueryState(next);
    // A new query means a new best match, and that's the first row.
    setActive(0);
    setAimed(next.trim().length > 0);
  }

  /**
   * Radix focuses the first control in the popover when it opens. Point that at
   * the search box — but only with a mouse or trackpad: on a phone, focusing a
   * field throws the keyboard up over the list you opened to look at. There the
   * box is one tap away, and the popover itself takes focus.
   */
  function onOpenAutoFocus(e: Event) {
    e.preventDefault();
    const fine =
      typeof window !== "undefined" && window.matchMedia?.("(pointer: fine)").matches;
    if (fine) inputEl?.focus({ preventScroll: true });
    else (e.currentTarget as HTMLElement | null)?.focus?.({ preventScroll: true });
  }

  const listId = `${id}-list`;
  const optionId = (i: number) => `${id}-opt-${i}`;

  function nav(count: number, onPick: (index: number) => void) {
    const active = count > 0 ? Math.min(Math.max(rawActive, 0), count - 1) : -1;

    function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
      // The box sits in a portal, but React events still bubble to the
      // component that rendered it — the composer's form, the edit dialog —
      // and a keystroke here is the search's, not theirs. Escape is left to
      // the popover, which closes on it.
      if (e.key !== "Escape") e.stopPropagation();
      const action = pickerKeyAction(e.nativeEvent, { tabPicks: !tabNeedsAim || aimed });
      if (!action) return;
      if (action === "pick") {
        // Nothing to pick: let Tab move on to the buttons under the list.
        if (active < 0) return;
        e.preventDefault();
        onPick(active);
        // A list that stays open (tags) is untouched again after a pick, so
        // the next Tab moves on instead of picking the same row back off.
        setAimed(false);
        return;
      }
      e.preventDefault();
      if (count > 0) {
        setActive(stepPickerIndex(active, count, action === "next" ? 1 : -1));
        setAimed(true);
      }
    }

    /** Spread on each row (which says `role="option"` itself, where the
     *  linter can see it). Hover moves the highlight only when the pointer
     *  actually moves — `mouseenter` would also fire when keyboard scrolling
     *  slides a row under a resting pointer, and yank the highlight there. */
    function optionProps(i: number) {
      return {
        id: optionId(i),
        tabIndex: -1,
        "data-picker-active": i === active ? "" : undefined,
        onPointerMove: () => {
          if (i !== active) setActive(i);
        },
        // Keep focus in the search box: a click picks, the box keeps typing.
        onMouseDown: (e: React.MouseEvent) => e.preventDefault(),
      };
    }

    return { active, onKeyDown, optionProps };
  }

  return { query, setQuery, bindInput, bindList, listId, optionId, onOpenAutoFocus, nav };
}

export type PickerSearch = ReturnType<typeof usePickerSearch>;

/** The box itself, at the top of the popover. */
export function PickerSearchInput({
  search,
  active,
  onKeyDown,
  placeholder,
  label,
  className,
}: {
  search: PickerSearch;
  /** The highlighted row, from `nav` — `-1` when nothing matches. */
  active: number;
  onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  placeholder: string;
  /** Names the box for a screen reader. */
  label: string;
  className?: string;
}) {
  // Taken apart first: `bindInput` goes to `ref`, and reading the others off
  // the same object afterwards would count as reading a ref while rendering.
  const { bindInput, listId, optionId, query, setQuery } = search;
  return (
    <div className={cn("flex items-center gap-2 border-b px-2.5", className)}>
      <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <input
        ref={bindInput}
        type="text"
        role="combobox"
        aria-expanded
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={active >= 0 ? optionId(active) : undefined}
        aria-label={label}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        // 16px on phones so iOS doesn't zoom the page when the box takes focus.
        className="h-9 w-full min-w-0 bg-transparent text-base outline-none placeholder:text-muted-foreground md:text-sm"
      />
    </div>
  );
}
