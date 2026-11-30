// A session as the turns it went through, laid out along its tile from left to right. How much of that is shown goes
// by how large the tile is on the screen, tile by tile, not by one level for the whole map: from far off a row of
// ticks along the tile's foot, one for each turn (or for a few); close up a card for each turn with what was asked.
// When the turns do not all fit as cards, the oldest are folded into one, and come out again as the tile grows.
// Nothing of the page in here, so that it can be tried without one.
import type { ItemHead } from "../../core/src/model.ts";

/** A request and what came after it until the next request: the answers, the changes. */
export interface Turn {
  /** 1 for the first request. 0 for what was said before any request (a session another one made, a fork's start). */
  n: number;
  /** Its first item: the request, where its talk opens. */
  id: string;
  prompt: ItemHead | null;
  items: ItemHead[];
  at: number;
  answers: number;
  changes: number;
}

/** One session's items, in the order of its record, as turns. A turn begins at each request. */
export function turnsOf(items: ItemHead[]): Turn[] {
  const turns: Turn[] = [];
  for (const item of items) {
    if (item.kind === "prompt" || !turns.length) turns.push({ n: item.kind === "prompt" ? (turns.at(-1)?.n ?? 0) + 1 : 0, id: item.id, prompt: item.kind === "prompt" ? item : null, items: [], at: item.at, answers: 0, changes: 0 });
    const turn = turns.at(-1)!;
    turn.items.push(item);
    if (item.kind === "answer") turn.answers += 1;
    if (item.kind === "change") turn.changes += 1;
  }
  return turns;
}

/** Each session's turns, from the items of all of them (in the order of their records). */
export function turnsBySession(items: ItemHead[]): Map<string, Turn[]> {
  const of = new Map<string, ItemHead[]>();
  for (const item of items) {
    const mine = of.get(item.sessionId);
    if (mine) mine.push(item);
    else of.set(item.sessionId, [item]);
  }
  return new Map([...of].map(([id, mine]) => [id, turnsOf(mine)]));
}

/** On the screen, in pixels: how wide a card must be for what was asked to be read in it, how wide a tick must be to
 *  be told from the next, how wide the folded turns are, and how tall the room for the turns must be for cards. */
export const CARD = 96;
export const TICK = 4;
export const FOLD = 66;
export const ROW = 24;

/** Where the turns go in a tile shown as its turns, in the map's units, at zoom k: under its title (two lines) and
 *  the line of its state, down to its foot. The tile's letters, and from close up its padding too, keep their size on
 *  the screen (style.css), so the room for the turns grows as the map is zoomed in. */
export function bandOf(w: number, h: number, k: number) {
  const pad = (px: number) => Math.min(px, px / k);
  const top = pad(10) + 56 / k;
  const bottom = pad(9);
  return { x: pad(15), y: top, w: w - pad(15) - pad(11), h: Math.max(0, h - top - bottom) };
}
/** Between two cards: room for the link that joins them into a train. */
export const LINK = 12;

/** How a tile shows its turns, given the room for them on the screen (wide, tall: pixels).
 *  ticks: one tick for every `per` turns. cards: the turns from `from` on, one card each; those before are folded. */
export type Strip = { look: "ticks"; per: number } | { look: "cards"; from: number };

export function stripOf(count: number, wide: number, tall: number): Strip {
  if (tall >= ROW && wide >= 2 * CARD && count > 0) {
    if (count * CARD <= wide) return { look: "cards", from: 0 };
    return { look: "cards", from: count - Math.max(1, Math.floor((wide - FOLD) / CARD)) };
  }
  return { look: "ticks", per: Math.max(1, Math.ceil((count * TICK) / Math.max(1, wide))) };
}

/** Which of n cards, side by side over a band, lie in the window: the band's left and right edges are at x0 and x1 on
 *  the screen, and the window runs from 0 to view. A few beyond each side are kept, so that a small move needs no redrawing. */
export function inWindow(n: number, x0: number, x1: number, view: number): [number, number] {
  if (n <= 0 || x1 <= x0) return [0, 0];
  const each = (x1 - x0) / n;
  const lo = Math.max(0, Math.floor((0 - x0) / each) - 4);
  const hi = Math.min(n, Math.ceil((view - x0) / each) + 4);
  return lo < hi ? [lo, hi] : [0, 0];
}

/** Which turn an end of a line is at: the turn that holds the item, or failing that, the last turn begun by then.
 *  -1 when there are no turns. */
export function turnAt(turns: Turn[], itemId?: string, at?: number): number {
  if (!turns.length) return -1;
  if (itemId) {
    const found = turns.findIndex((turn) => turn.items.some((item) => item.id === itemId));
    if (found !== -1) return found;
  }
  if (at === undefined) return turns.length - 1;
  const before = turns.findLastIndex((turn) => turn.at <= at);
  return before === -1 ? 0 : before;
}

/** The turn of a parent that a fork was made after: the last the fork knows. before: the parent's request the fork
 *  was made before (link.from.itemId). Without it, the last turn begun by the time the fork was. */
export function forkTurn(turns: Turn[], before: string | undefined, at: number): number {
  if (before) {
    const next = turns.findIndex((turn) => turn.id === before || turn.items.some((item) => item.id === before));
    if (next !== -1) return Math.max(0, next - 1);
  }
  return turnAt(turns, undefined, at);
}

/** Where a turn's card stands in a tile drawn at zoom k, in the map's units from the tile's upper left corner; for a
 *  turn that is folded, the folded turns' card. Null when the tile shows ticks. Mirrors style.css (.tile-flow.cards). */
export function cardOf(w: number, h: number, k: number, count: number, strip: Strip, turn: number): { x: number; y: number; w: number; h: number } | null {
  if (strip.look !== "cards" || turn < 0 || turn >= count) return null;
  const band = bandOf(w, h, k);
  const tall = Math.min(band.h, 46 / k);
  if (turn < strip.from) return { x: band.x, y: band.y, w: (FOLD - LINK) / k, h: tall };
  const x0 = band.x + (strip.from ? FOLD / k : 0);
  const each = (band.x + band.w - x0 + LINK / k) / (count - strip.from);
  return { x: x0 + (turn - strip.from) * each, y: band.y, w: each - LINK / k, h: tall };
}
