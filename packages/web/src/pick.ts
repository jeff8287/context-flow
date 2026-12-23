// Picking several sessions, the way files are picked in a file manager: ⌘ (Ctrl) held adds or takes one, Shift held
// takes all from the one picked last to this one. It is neither ‘on the map’ (the box before a row) nor ‘its talk is
// open’: only what the next thing chosen from the menu is done to. Worked out here without a page.

/** What a press with these keys held means. window: open the session in a window of its own (⌥ or Alt held). */
export type Press = "open" | "one" | "range" | "window";
export function pressOf(keys: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }, mac: boolean): Press {
  if (keys.shiftKey) return "range";
  if (mac ? keys.metaKey : keys.ctrlKey) return "one";
  if (keys.altKey) return "window";
  return "open";
}

/** What is picked. last: the one a range is taken from (null: none was picked yet). */
export interface Picked { ids: ReadonlySet<string>; last: string | null }
export const NONE: Picked = { ids: new Set(), last: null };

/** One more, or one less when it was picked already. A range is taken from it next, unless it was let go. */
export function pickOne(now: Picked, id: string): Picked {
  const ids = new Set(now.ids);
  if (ids.delete(id)) return ids.size ? { ids, last: now.last === id ? [...ids].at(-1)! : now.last } : NONE;
  return { ids: ids.add(id), last: id };
}

/** Every one from the last one picked to this one, in the order they are shown. from: where it starts when none was
 *  picked yet (the session whose talk is open). What was picked before stays. The start of the range stays where it
 *  was, so that another press with Shift held stretches the range from the same place. */
export function pickRange(now: Picked, id: string, shown: string[], from: string | null = null): Picked {
  const start = now.last !== null && shown.includes(now.last) ? now.last : from !== null && shown.includes(from) ? from : null;
  const to = shown.indexOf(id);
  if (start === null || to < 0) return { ids: new Set(now.ids).add(id), last: id };
  const at = shown.indexOf(start);
  return { ids: new Set([...now.ids, ...shown.slice(Math.min(at, to), Math.max(at, to) + 1)]), last: start };
}

/** These as well as what was picked. */
export function pickMore(now: Picked, more: string[]): Picked {
  if (!more.length) return now;
  return { ids: new Set([...now.ids, ...more]), last: more.at(-1)! };
}

/** What is still there of what was picked. The same value when all of it is. */
export function pickKept(now: Picked, there: (id: string) => boolean): Picked {
  const ids = [...now.ids].filter(there);
  if (ids.length === now.ids.size) return now;
  return ids.length ? { ids: new Set(ids), last: now.last !== null && ids.includes(now.last) ? now.last : ids.at(-1)! } : NONE;
}

/** The part two corners take in, whichever way it was drawn. */
export interface Part { left: number; top: number; right: number; bottom: number }
export const partOf = (x0: number, y0: number, x1: number, y1: number): Part => ({ left: Math.min(x0, x1), top: Math.min(y0, y1), right: Math.max(x0, x1), bottom: Math.max(y0, y1) });
export const meets = (a: Part, b: Part) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
