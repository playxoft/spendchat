import { SIDEBAR_COLLAPSED_MAX } from "@/lib/validation";

/**
 * Pure helpers behind the sidebar's space tree (workspace → space → profile).
 * Client-safe and unit-tested; the components only render what these return.
 */

export type SpaceLike = { id: string; position: number };
export type SpacedProfile = { id: string; spaceId: string };

export type SpaceGroup<S, P> = { space: S; profiles: P[] };

/**
 * Profiles grouped under their spaces, in sidebar order: spaces by
 * `position` (ties keep the order given), profiles in the order given (the
 * server's sort order). Profiles whose space isn't in `spaces` — which the
 * server shouldn't send, but a stale list could — come back as `orphans`, so
 * nothing the user can open ever silently disappears from the sidebar.
 */
export function groupProfilesBySpace<S extends SpaceLike, P extends SpacedProfile>(
  spaces: readonly S[],
  profiles: readonly P[],
): { groups: SpaceGroup<S, P>[]; orphans: P[] } {
  const ordered = spaces
    .map((space, i) => ({ space, i }))
    .sort((a, b) => a.space.position - b.space.position || a.i - b.i)
    .map((x) => x.space);
  const bySpace = new Map<string, P[]>(ordered.map((s) => [s.id, []]));
  const orphans: P[] = [];
  for (const p of profiles) {
    const list = bySpace.get(p.spaceId);
    if (list) list.push(p);
    else orphans.push(p);
  }
  return {
    groups: ordered.map((space) => ({ space, profiles: bySpace.get(space.id) ?? [] })),
    orphans,
  };
}

/** Every profile in sidebar order — what Shift+1…0 count through. */
export function flattenGroups<S, P>(groups: readonly SpaceGroup<S, P>[], orphans: readonly P[]): P[] {
  return [...groups.flatMap((g) => g.profiles), ...orphans];
}

/** Shift + 1…9, then 0 for the 10th; "" past that. */
export function profileShortcut(index: number): string {
  return index >= 0 && index < 10 ? `shift+${(index + 1) % 10}` : "";
}

/** Fold (`collapsed`) or unfold one space in the saved list: newest first, capped. */
export function toggleCollapsed(list: readonly string[], id: string, collapsed: boolean): string[] {
  const rest = list.filter((x) => x !== id);
  return collapsed ? [id, ...rest].slice(0, SIDEBAR_COLLAPSED_MAX) : rest;
}

/** Swap a space with its neighbour (`-1` up, `+1` down); null when it can't move. */
export function moveSpace<T extends { id: string }>(
  spaces: readonly T[],
  id: string,
  direction: -1 | 1,
): T[] | null {
  const from = spaces.findIndex((s) => s.id === id);
  const to = from + direction;
  if (from < 0 || to < 0 || to >= spaces.length) return null;
  const next = [...spaces];
  [next[from], next[to]] = [next[to]!, next[from]!];
  return next;
}

/**
 * The spaces after a drag: `activeId` lifted out and put where `overId`
 * stands — the sortable list's own move, so the drop lands where the rows made
 * room. Null when nothing moves: no target, dropped on itself, or either id
 * isn't a space in the list (a stale drag). Spaces only ever change places;
 * there is no "into" — they don't nest.
 */
export function spaceOrderAfterDrag<T extends { id: string }>(
  spaces: readonly T[],
  activeId: string,
  overId: string | null | undefined,
): T[] | null {
  if (!overId || activeId === overId) return null;
  const from = spaces.findIndex((s) => s.id === activeId);
  const to = spaces.findIndex((s) => s.id === overId);
  if (from < 0 || to < 0) return null;
  const next = [...spaces];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  return next;
}

/**
 * `spaces` in the order `ids` gives, numbered from 0 — an order still being
 * saved, laid over a fresher list from the server so a space added, renamed
 * or deleted meanwhile shows up without the list jumping back to the old
 * order. A space `ids` doesn't name (added meanwhile) goes after the named
 * ones, by its position; an id with no space (deleted meanwhile) is dropped.
 */
export function withSpaceOrder<T extends SpaceLike>(spaces: readonly T[], ids: readonly string[]): T[] {
  const rank = new Map(ids.map((id, i) => [id, i]));
  const last = ids.length;
  return spaces
    .map((space, i) => ({ space, i, rank: rank.get(space.id) ?? last }))
    .sort((a, b) => a.rank - b.rank || a.space.position - b.space.position || a.i - b.i)
    .map(({ space }, position) => ({ ...space, position }));
}

/** A space's resting box in the sidebar, as a drag measured it (px; `top` < `bottom`). */
export type SpaceRect = { id: string; top: number; bottom: number };

/**
 * How far a dragged space moves before it gives up its own place for one far
 * away (past a tall, unfolded space). Places closer together than twice this
 * split halfway, as a list of equal rows always does.
 */
export const SPACE_DRAG_SNAP_PX = 24;

/**
 * Where the dragged space's top comes to rest in each space's place, top to
 * bottom — the sortable list's own landing spots. Above the dragged space, a
 * place starts at that space's top; below it, the dragged space ends where
 * that space ends (the ones in between close up). Its own place is its own
 * top. Null when `activeId` isn't one of `rects`.
 */
export function spaceLandingSpots(
  rects: readonly SpaceRect[],
  activeId: string,
): { id: string; top: number }[] | null {
  const sorted = [...rects].sort((a, b) => a.top - b.top);
  const own = sorted.findIndex((r) => r.id === activeId);
  if (own < 0) return null;
  const height = sorted[own]!.bottom - sorted[own]!.top;
  return sorted.map((r, i) => ({ id: r.id, top: i <= own ? r.top : r.bottom - height }));
}

/** Index into `spots` of the place a dragged space whose top is at `top` would take. */
function landingIndex(spots: readonly { id: string; top: number }[], own: number, top: number, snap: number): number {
  const step = top >= spots[own]!.top ? 1 : -1;
  let at = own;
  for (let next = own + step; next >= 0 && next < spots.length; next += step) {
    const from = spots[at]!.top;
    const reach = Math.min(snap, Math.abs(spots[next]!.top - from) / 2);
    if ((top - from) * step <= reach) break;
    at = next;
  }
  return at;
}

/**
 * Whose place a dragged space takes (its own id = it stays), judged by where
 * its top — the header row it is held by — would land, not by the centres of
 * whole sections: with the profiles unfolded a space can be ten times
 * another's height, and centre-to-centre a tall space had to travel half its
 * own height to pass a short one (the pointer off the top of the list), a
 * short one half the tall one's.
 *
 * Moving away from its place, the space takes the next place once it is
 * `snap` past the one it holds, or halfway to the next if that is nearer —
 * so passing a tall space takes a short move, and rows of equal height still
 * swap halfway. Null when `activeId` isn't one of `rects`.
 */
export function spaceDropTarget(
  rects: readonly SpaceRect[],
  activeId: string,
  top: number,
  snap = SPACE_DRAG_SNAP_PX,
): string | null {
  const spots = spaceLandingSpots(rects, activeId);
  if (!spots) return null;
  const own = spots.findIndex((s) => s.id === activeId);
  return spots[landingIndex(spots, own, top, snap)]!.id;
}

/**
 * The keyboard's move: where the dragged space's top goes for one place up
 * (`-1`) or down (`+1`) from the place it would take now — exactly that
 * place's landing spot, so `spaceDropTarget` reads it back as that place and
 * every press moves one step. Null at either end, or for an unknown id.
 */
export function spaceKeyboardTop(
  rects: readonly SpaceRect[],
  activeId: string,
  top: number,
  direction: -1 | 1,
  snap = SPACE_DRAG_SNAP_PX,
): number | null {
  const spots = spaceLandingSpots(rects, activeId);
  if (!spots) return null;
  const own = spots.findIndex((s) => s.id === activeId);
  const next = spots[landingIndex(spots, own, top, snap) + direction];
  return next ? next.top : null;
}

/**
 * The workspace's full profile order after reordering one space's profiles:
 * spaces in sidebar order, `reordered` standing in for that space's list.
 * `reorderProfiles` takes the whole list, so a drag inside one space still
 * sends every profile — and evens out any old cross-space numbering.
 */
export function profileOrderAfterReorder<S extends SpaceLike, P extends SpacedProfile>(
  groups: readonly SpaceGroup<S, P>[],
  orphans: readonly P[],
  spaceId: string,
  reordered: readonly P[],
): string[] {
  return [
    ...groups.flatMap((g) => (g.space.id === spaceId ? reordered : g.profiles)),
    ...orphans,
  ].map((p) => p.id);
}
