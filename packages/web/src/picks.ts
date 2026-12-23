// The sessions picked on this screen (pick.ts says by what presses), shown on their rows and tiles, and changed from
// either. What can be done with them, and the bar that says how many there are, is menus.ts.
import { act, MAC, owner, state } from "./state.ts";
import { NONE, pickKept, pickMore, pickOne, pickRange, pressOf, type Picked, type Press } from "./pick.ts";

export const isPicked = (id: string) => state.picked.ids.has(id);

export function setPicked(next: Picked) {
  if (next === state.picked) return;
  state.picked = next;
  showPicked();
  act.picked();
}
export function clearPicked(): boolean {
  if (!state.picked.ids.size) return false;
  setPicked(NONE);
  return true;
}
export const addPicked = (ids: string[]) => setPicked(pickMore(state.picked, ids));
export const pickOnly = (ids: string[]) => setPicked(pickMore(NONE, ids));

/** A row or a tile, marked as picked or not. It says so to a screen reader too, on the button that is pressed for it;
 *  one that is not picked says nothing (its press opens the talk, it is no switch). */
export function markPicked(node: HTMLElement) {
  const on = isPicked(node.dataset.id!);
  node.classList.toggle("picked", on);
  const button = node.matches(".tile") ? node : node.querySelector(".row-open");
  if (on) button?.setAttribute("aria-pressed", "true");
  else button?.removeAttribute("aria-pressed");
}
/** The rows and tiles that are there now, marked. (One drawn anew is marked as it is drawn.) */
const showPicked = () => document.querySelectorAll<HTMLElement>("#list .row[data-id], #world .tile[data-id]").forEach(markPicked);

/** The sessions of the list in the order it shows them. */
const shown = () => [...new Set([...document.querySelectorAll<HTMLElement>("#list .row[data-id]")].map((node) => node.dataset.id!))];

/** A session was pressed, on its row or its tile: with keys held it is picked, and nothing is opened. Says what else
 *  the press was for: to be opened (what was picked is then let go), or opened in a window of its own. */
export function pressed(event: MouseEvent, id: string, where: "list" | "map"): Exclude<Press, "one" | "range"> | null {
  const press = pressOf(event, MAC);
  // (on the map there is no order to take a range by: there Shift adds one, as ⌘ does)
  if (press === "range" && where === "list") setPicked(pickRange(state.picked, id, shown(), state.open ? owner(state.open)?.id ?? null : null));
  else if (press === "one" || press === "range") setPicked(pickOne(state.picked, id));
  else {
    if (press === "open") clearPicked();
    return press;
  }
  return null;
}

/** What is no more there of what was picked is let go. */
export function keepPicked(there: (id: string) => boolean) { setPicked(pickKept(state.picked, there)); }
