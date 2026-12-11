"use client";

import * as React from "react";
import { Check, ChevronDown } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { searchByName } from "@/lib/picker-search";
import { cn } from "@/lib/utils";
import type { Category } from "@/db/schema";
import { PickerSearchInput, usePickerSearch } from "./picker-search";

type Cat = Pick<Category, "id" | "name" | "icon">;
/** A list row: a category, or the "No category" row (`id` null). */
type Row = { id: string | null; name: string; icon: string | null };

/** The "No category" row's place in the list: first, and only while the search
 *  box is empty — a search is for a category. */
const NONE_ROW: Row = { id: null, name: "No category", icon: null };

/**
 * One category, picked by typing: the edit dialog's and the AI review rows'
 * category field. Looks like the `Select` it replaced; opens with a search box
 * — type to filter, ↓/↑ to move, Enter or Tab to pick.
 *
 * A modal popover, like the `Select` was: inside the edit dialog a non-modal
 * one would sit outside the dialog's scroll lock, and the list couldn't be
 * scrolled with a wheel.
 */
export function CategorySelect({
  categories,
  value,
  onChange,
  ariaLabel = "Category",
  placeholder = "No category",
  className,
  disabled,
}: {
  /** The categories for the transaction's type, already ordered. */
  categories: Cat[];
  /** The picked category's id; `null` for none. */
  value: string | null;
  onChange: (id: string | null) => void;
  ariaLabel?: string;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = React.useState(false);
  const selected = value ? (categories.find((c) => c.id === value) ?? null) : null;
  const search = usePickerSearch({
    open,
    // The current category's row (after "No category"), so Enter keeps it.
    startIndex: selected ? categories.indexOf(selected) + 1 : 0,
  });
  // Taken apart up front: `bindList` goes to `ref`, and reading the rest off
  // the same object after that would count as reading a ref during render.
  const { bindList, listId, onOpenAutoFocus, query, nav } = search;
  const searching = query.trim().length > 0;
  const rows: Row[] = searching
    ? searchByName(categories, query)
    : [NONE_ROW, ...categories];

  function choose(row: Row) {
    onChange(row.id);
    setOpen(false);
  }
  const { active, onKeyDown, optionProps } = nav(rows.length, (i) => choose(rows[i]));

  return (
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={selected ? `${ariaLabel}: ${selected.name}` : ariaLabel}
          // The `SelectTrigger` look, so it still reads as one field in a row
          // of them.
          className={cn(
            "flex h-8 w-full min-w-0 items-center justify-between gap-1.5 rounded-lg border border-input bg-transparent py-2 pr-2 pl-2.5 text-sm whitespace-nowrap transition-colors outline-none select-none",
            "focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 data-[state=open]:border-ring",
            "dark:bg-input/30 dark:hover:bg-input/50",
            className,
          )}
        >
          <span className={cn("min-w-0 truncate", !selected && "text-muted-foreground")}>
            {selected ? `${selected.icon ? `${selected.icon} ` : ""}${selected.name}` : placeholder}
          </span>
          <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        closeOnOutsideClick
        onOpenAutoFocus={onOpenAutoFocus}
        className="w-(--radix-popover-trigger-width) min-w-56 gap-0 overflow-hidden p-0"
      >
        <PickerSearchInput
          search={search}
          active={active}
          onKeyDown={onKeyDown}
          placeholder="Search categories…"
          label="Search categories"
        />
        <div
          ref={bindList}
          id={listId}
          role="listbox"
          aria-label="Categories"
          className="max-h-64 overflow-y-auto p-1"
        >
          {rows.length === 0 ? (
            <p className="px-2 py-4 text-center text-sm text-muted-foreground">
              No category matches “{query.trim()}”
            </p>
          ) : (
            rows.map((c, i) => {
              const isSelected = c.id === (selected?.id ?? null);
              return (
                <button
                  key={c.id ?? "none"}
                  type="button"
                  role="option"
                  {...optionProps(i)}
                  aria-selected={isSelected}
                  onClick={() => choose(c)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none",
                    i === active && "bg-accent text-accent-foreground",
                    c.id === null && "text-muted-foreground",
                  )}
                >
                  <Check
                    aria-hidden
                    className={cn("size-4 shrink-0", isSelected ? "opacity-100" : "opacity-0")}
                  />
                  {c.icon ? <span aria-hidden>{c.icon}</span> : null}
                  <span className="min-w-0 truncate">{c.name}</span>
                </button>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
