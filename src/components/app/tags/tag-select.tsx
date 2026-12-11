"use client";

import { useState } from "react";
import { Check, ChevronDown, Eraser, Hash, Plus } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { TAG_NAME_MAX, TAGS_PER_TRANSACTION_MAX } from "@/lib/validation";
import { searchByName } from "@/lib/picker-search";
import type { TxnTagDTO } from "@/lib/tags";
import { cn } from "@/lib/utils";
import { FittedTagList } from "./fitted-tag-list";
import { TagChip } from "./tag-chip";
import { TagFormDialog } from "./tag-form-dialog";
import { useCreatedTags } from "./use-created-tags";
import { LimitTooltip, LockGlyph, useAddLock } from "../limit-lock";
import { PickerSearchInput, usePickerSearch } from "../picker-search";

/**
 * Pick several tags from the workspace's list — the transactions page's filter,
 * the edit dialog's tag field, the composer's "#" and the AI review rows' tag
 * field are the same control with different triggers.
 *
 * It opens with a search box (`usePickerSearch`): type to filter, ↓/↑ to move,
 * Enter or Tab to tick or untick the highlighted tag — Tab only once you've
 * typed or arrowed to one, so a Tab meant to move on to the buttons under the
 * list never ticks the first tag. The list stays open and the box clears after
 * a pick, so the next name can be typed straight away;
 * with `canCreate`, a name that matches nothing offers "Create" as the last
 * row, so Enter on a new name makes it.
 *
 * A modal popover with outside-click dismissal — what the `DropdownMenu` it
 * replaced gave for free. It used to be a menu so it would close on any
 * outside click even nested in the edit dialog; a menu also steals focus to
 * its rows on hover and runs its own type-ahead, which a search box can't
 * live with. Modal for the dialog's sake: a non-modal popover sits outside the
 * dialog's scroll lock, and its list wouldn't scroll with a wheel.
 */
export function TagSelect({
  tags,
  value,
  onChange,
  onCreated,
  canCreate = false,
  placeholder = "Add tags…",
  triggerLabel,
  triggerAriaLabel,
  className,
  align = "start",
  max = TAGS_PER_TRANSACTION_MAX,
  compact = false,
  field = false,
  showCount = true,
  open,
  onOpenChange,
}: {
  /** Every tag in the workspace, already name-ordered by the server. */
  tags: TxnTagDTO[];
  /** Selected ids, in pick order. */
  value: string[];
  onChange: (ids: string[]) => void;
  /** Fired when a tag is created from the "Create new tag" row, so a caller
   *  that renders its own chips can resolve the new id before the server list
   *  catches up (the composer keeps the same kind of local list). */
  onCreated?: (tag: TxnTagDTO) => void;
  /** Offer a "Create new tag" row (the edit dialog; not the filter). */
  canCreate?: boolean;
  /** The compact trigger's count badge. Off where the selection is already on
   *  screen beside the button — inside a field whose chips say the same thing,
   *  where the badge also has no room and floats outside the field. */
  showCount?: boolean;
  placeholder?: string;
  /** Plain text in place of the selected chips — the edit dialog uses it,
   *  because it renders the full, removable selection underneath instead. */
  triggerLabel?: string;
  /** Names the control for a screen reader, as the Type/Category filters do.
   *  The visible text is the selection, which doesn't say what it selects. */
  triggerAriaLabel?: string;
  className?: string;
  align?: "start" | "end";
  max?: number;
  /** Icon-only trigger with a count — for the composer's control strip, where
   *  a full-width control would crowd out the date and profile beside it. */
  compact?: boolean;
  /** A trigger shaped like the Select beside it — "#", then as many chips as
   *  its width holds and a "+N" for the rest — for the AI review rows, where
   *  the tags share a narrow corner and a fixed two chips would overflow it. */
  field?: boolean;
  /** Controlled open state, so something else on screen can open this menu —
   *  the composer's "+N" tag overflow does. */
  open?: boolean;
  onOpenChange?: (v: boolean) => void;
}) {
  const [creating, setCreating] = useState(false);
  // The name typed into the search box when "Create" was picked from it.
  const [createName, setCreateName] = useState("");
  // Controlled when the caller passes `open` (the composer's "+N" opens it).
  const [ownOpen, setOwnOpen] = useState(false);
  const isOpen = open ?? ownOpen;
  function setOpen(next: boolean) {
    if (open === undefined) setOwnOpen(next);
    onOpenChange?.(next);
  }
  // Tags created from this control, until the server list carries them.
  const created = useCreatedTags(tags);
  const all = created.known;
  const known = new Map(all.map((t) => [t.id, t]));
  // Pick order, not list order — the chips should read in the order they were
  // chosen, and an id that no longer resolves (a tag deleted in another tab)
  // simply drops out rather than rendering a blank chip.
  const selected = value.map((id) => known.get(id)).filter((t): t is TxnTagDTO => !!t);
  const atMax = value.length >= max;
  // The plan's tag cap: the Create row still opens the form, which explains.
  const tagLock = useAddLock("tags", { used: all.length });

  function toggle(id: string) {
    if (value.includes(id)) onChange(value.filter((v) => v !== id));
    else if (!atMax) onChange([...value, id]);
  }

  const search = usePickerSearch({ open: isOpen, tabNeedsAim: true });
  // Taken apart up front: `bindList` goes to `ref`, and reading the rest off
  // the same object after that would count as reading a ref during render.
  const { bindList, listId, onOpenAutoFocus, query, setQuery, nav } = search;
  const typed = query.trim();
  const results = searchByName(all, query);
  // "Create" only for a name nothing has yet — compared the way the database's
  // `lower(name)` unique index does, or the form would promise a clash.
  const creatable =
    canCreate &&
    !atMax &&
    typed.length > 0 &&
    !all.some((t) => t.name.toLowerCase() === typed.toLowerCase());
  const optionCount = results.length + (creatable ? 1 : 0);

  function openCreate(name: string) {
    setCreateName(name.slice(0, TAG_NAME_MAX));
    setOpen(false);
    setCreating(true);
  }

  function pick(i: number) {
    if (i === results.length) {
      openCreate(typed);
      return;
    }
    const tag = results[i];
    if (!tag || (!value.includes(tag.id) && atMax)) return;
    toggle(tag.id);
    // A search was for this tag; clear it so the next name starts fresh. A
    // pick made by arrowing through the whole list keeps its place instead.
    if (query) setQuery("");
  }
  const { active, onKeyDown, optionProps } = nav(optionCount, pick);

  return (
    <>
      <Popover open={isOpen} onOpenChange={setOpen} modal>
        <PopoverTrigger asChild>
          {compact ? (
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label={
                value.length ? `Tags (${value.length} selected)` : "Tags"
              }
              className={cn("relative size-8 shrink-0", className)}
            >
              <Hash className="size-4" />
              {showCount && value.length > 0 ? (
                <span className="absolute -top-1 -right-1 flex size-4 items-center justify-center rounded-full bg-primary text-[10px] font-medium text-primary-foreground">
                  {value.length}
                </span>
              ) : null}
            </Button>
          ) : field ? (
            // The SelectTrigger's own look, so it reads as one more field in
            // the row rather than a button. `FittedTagList` measures, so the
            // count takes over exactly when the next chip wouldn't fit.
            //
            // `contain-inline-size`: the field takes its width from where it
            // is placed, never from its chips. In the AI rows it spans an
            // `auto` grid column, which shown chips would otherwise widen —
            // shifting that row's columns off the rows around it, and breaking
            // the rule `FittedTagList` measures by.
            <button
              type="button"
              // The names, not a count: chips the field folds into "+N" are
              // otherwise unreadable without a mouse to hover them.
              aria-label={selected.length ? `Tags: ${selected.map((t) => t.name).join(", ")}` : "Tags"}
              className={cn(
                "flex h-8 min-w-0 items-center gap-1.5 rounded-lg border border-input bg-transparent pr-2 pl-2 text-sm whitespace-nowrap transition-colors outline-none select-none contain-inline-size",
                "focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 data-[state=open]:border-ring dark:bg-input/30 dark:hover:bg-input/50",
                className,
              )}
            >
              <Hash className="size-3.5 shrink-0 text-muted-foreground" />
              {selected.length === 0 ? (
                <span className="min-w-0 flex-1 truncate text-left text-muted-foreground">
                  {placeholder}
                </span>
              ) : (
                // `max-w-20`: a chip narrower than the room beside the "+N",
                // so a long first name truncates instead of the field showing
                // only a count.
                <FittedTagList tags={selected} chipClassName="max-w-20 text-xs" className="flex-1" />
              )}
              <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
            </button>
          ) : (
          <Button
            type="button"
            variant="outline"
            aria-label={triggerAriaLabel}
            className={cn("justify-start font-normal", className)}
          >
            <Hash className="size-4 shrink-0 text-muted-foreground" />
            {triggerLabel ? (
              <span className="truncate">{triggerLabel}</span>
            ) : selected.length === 0 ? (
              <span className="text-muted-foreground">{placeholder}</span>
            ) : (
              // One line, never wraps: the first two chips and a "+N" for the
              // rest, so the trigger's height can't change with the selection.
              <span className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
                {selected.slice(0, 2).map((t) => (
                  <TagChip key={t.id} tag={t} className="text-xs" />
                ))}
                {selected.length > 2 ? (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    +{selected.length - 2}
                  </span>
                ) : null}
              </span>
            )}
            <ChevronDown className="ml-auto size-4 shrink-0 text-muted-foreground" />
          </Button>
          )}
        </PopoverTrigger>
        <PopoverContent
          align={align}
          closeOnOutsideClick
          onOpenAutoFocus={onOpenAutoFocus}
          className="min-w-64 gap-0 overflow-hidden p-0"
        >
          <PickerSearchInput
            search={search}
            active={active}
            onKeyDown={onKeyDown}
            placeholder={canCreate ? "Search or create a tag…" : "Search tags…"}
            label={canCreate ? "Search or create a tag" : "Search tags"}
          />
          <div
            ref={bindList}
            id={listId}
            role="listbox"
            aria-multiselectable
            aria-label="Tags"
            className="max-h-56 overflow-y-auto p-1"
          >
            {all.length === 0 && !creatable ? (
              <p className="px-2 py-2 text-sm text-muted-foreground">
                {canCreate
                  ? "No tags yet — type a name to create the first one."
                  : "No tags in this workspace yet."}
              </p>
            ) : results.length === 0 && !creatable ? (
              <p className="px-2 py-2 text-sm text-muted-foreground">
                No tag matches “{typed}”
              </p>
            ) : null}
            {results.map((tag, i) => {
              const checked = value.includes(tag.id);
              const dead = !checked && atMax;
              return (
                <button
                  key={tag.id}
                  type="button"
                  role="option"
                  {...optionProps(i)}
                  // A checkable row: in the filter there is no other way to
                  // know what is selected.
                  aria-selected={checked}
                  aria-disabled={dead || undefined}
                  onClick={() => pick(i)}
                  // An unticked row is dead while the cap is reached — say so
                  // by graying it, rather than letting the click do nothing.
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none",
                    i === active && "bg-accent text-accent-foreground",
                    dead && "opacity-50",
                  )}
                >
                  <span
                    className={cn(
                      "flex size-4 shrink-0 items-center justify-center rounded border",
                      checked && "border-transparent",
                    )}
                    style={checked ? { backgroundColor: tag.color } : undefined}
                  >
                    {checked ? <Check className="size-3 text-white" aria-hidden /> : null}
                  </span>
                  <TagChip tag={tag} className="text-xs" />
                </button>
              );
            })}
            {creatable ? (
              <button
                type="button"
                role="option"
                {...optionProps(results.length)}
                aria-selected={false}
                onClick={() => pick(results.length)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none",
                  results.length === active && "bg-accent text-accent-foreground",
                )}
              >
                <Plus className="size-4 shrink-0" aria-hidden />
                <span className="min-w-0 truncate">
                  Create “{typed.slice(0, TAG_NAME_MAX)}”
                </span>
                {tagLock ? <LockGlyph className="ml-auto" /> : null}
              </button>
            ) : null}
          </div>

          {atMax ? (
            <p className="px-3 py-1.5 text-xs text-muted-foreground">
              {max} tags is the limit — untick one to pick another.
            </p>
          ) : null}

          {/* Clearing is always on screen and disabled while there's nothing
              to clear. It used to appear only once a tag was ticked, so the
              footer grew a row under the pointer mid-selection, and the way to
              clear wasn't there to find before you needed it. Clearing keeps
              the list open, like ticking does: the list is the confirmation
              that it worked. */}
          <div className="border-t p-1">
            {canCreate ? (
              <div className="flex items-center gap-1">
                {/* Disabled at the cap, rather than opening a form whose result
                    can't be applied: it used to create the tag, close, and
                    silently not attach it — the work looked lost. */}
                <LimitTooltip lock={atMax ? null : tagLock} side="left">
                  <button
                    type="button"
                    disabled={atMax}
                    onClick={() => openCreate(typed)}
                    className="flex flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent disabled:pointer-events-none disabled:opacity-50"
                  >
                    <Plus className="size-4" /> Create new tag
                    {tagLock && !atMax && <LockGlyph className="ml-auto" />}
                  </button>
                </LimitTooltip>
                <Tooltip>
                  {/* The trigger is a wrapper, not the button: a disabled
                      button takes no pointer events, and the tooltip is how
                      anyone finds out what an unlabelled eraser does. */}
                  <TooltipTrigger asChild>
                    <span className="shrink-0">
                      <button
                        type="button"
                        disabled={value.length === 0}
                        onClick={() => onChange([])}
                        aria-label="Clear all tags"
                        className="flex size-8 items-center justify-center rounded-md outline-none hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent disabled:pointer-events-none disabled:opacity-50"
                      >
                        <Eraser className="size-4" />
                      </button>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="top">
                    {value.length === 0 ? "No tags to clear" : "Clear all tags"}
                  </TooltipContent>
                </Tooltip>
              </div>
            ) : (
              <button
                type="button"
                disabled={value.length === 0}
                onClick={() => onChange([])}
                className="flex w-full items-center rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent disabled:pointer-events-none disabled:opacity-50"
              >
                Clear selection
              </button>
            )}
          </div>
        </PopoverContent>
      </Popover>

      {canCreate ? (
        <TagFormDialog
          open={creating}
          onOpenChange={setCreating}
          initialName={createName}
          onSaved={(tag) => {
            created.add(tag);
            onCreated?.(tag);
            // Apply it straight away — creating a tag from inside a picker is
            // only ever a step towards putting it on this transaction. The cap
            // can't be reached here: the row that opens this form is disabled
            // at the cap.
            onChange([...value, tag.id]);
          }}
        />
      ) : null}
    </>
  );
}
