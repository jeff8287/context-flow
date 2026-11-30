// A session as the turns it went through, laid out along its tile from left to right. How much of that is shown goes
// by how large the tile is on the screen, tile by tile, not by one level for the whole map: from far off a row of
// ticks along the tile's foot, one for each turn (or for a few); close up a card for each turn with what was asked.
// When the turns do not all fit as cards, the oldest are folded into one, and come out again as the tile grows.
// Nothing of the page in here, so that it can be tried without one.
import type { ItemHead, Session, Step, StepKind } from "../../core/src/model.ts";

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

/** On the screen, in pixels: how wide a card, and how tall the room for the cards, must be for a card to open and
 *  show what happened in its turn; and how wide a card must be to show it as marks under what was asked. */
export const OPEN_W = 170;
export const OPEN_H = 120;
export const MARKS_W = 120;

/** How a tile shows its turns, given the room for them on the screen (wide, tall: pixels).
 *  ticks: one tick for every `per` turns. cards: the turns from `from` on, one card each; those before are folded;
 *  each card `each` pixels wide, and open (showing what happened in its turn) when it is large enough. */
export type Strip = { look: "ticks"; per: number } | { look: "cards"; from: number; each: number; open: boolean };

export function stripOf(count: number, wide: number, tall: number): Strip {
  if (tall >= ROW && wide >= 2 * CARD && count > 0) {
    const from = count * CARD <= wide ? 0 : count - Math.max(1, Math.floor((wide - FOLD) / CARD));
    const each = (wide - (from ? FOLD : 0) + LINK) / (count - from) - LINK;
    return { look: "cards", from, each, open: each >= OPEN_W && tall >= OPEN_H };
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
  const tall = strip.open ? band.h : Math.min(band.h, 46 / k);
  if (turn < strip.from) return { x: band.x, y: band.y, w: (FOLD - LINK) / k, h: tall };
  const x0 = band.x + (strip.from ? FOLD / k : 0);
  const each = (band.x + band.w - x0 + LINK / k) / (count - strip.from);
  return { x: x0 + (turn - strip.from) * each, y: band.y, w: each - LINK / k, h: tall };
}

/** One line of an open turn: what the agent said, a change it made, or a tool it called. */
export interface Row {
  kind: "answer" | "change" | StepKind;
  label: string;
  /** The item to open the talk at: the line's own, or for a step the item it came after. */
  item: string;
  failed?: boolean;
  /** Not a line but the lines folded here: how many. */
  folded?: number;
  /** For a tool call: the step's id (a subagent's call is matched with the subagent by it). */
  step?: string;
  /** A line of a subagent's, shown under the call that made it: how deep, and whose talk it opens. */
  depth?: number;
  session?: string;
}

/** What happened in a turn, in the order it happened: after each of its items, the steps that came after that item.
 *  The request heads the card and is no line. A change to a file is said by the change itself, so a step that only
 *  made one (Edit, Write) is left out. first: the session's first turn, which also has the steps from before anything was said. */
export function rowsOf(turn: Turn, steps: Step[], first = false): Row[] {
  const after = new Map<string | null, Step[]>();
  for (const step of steps) {
    if (step.kind === "edit") continue;
    const list = after.get(step.after);
    if (list) list.push(step);
    else after.set(step.after, [step]);
  }
  const rows: Row[] = [];
  const stepRows = (key: string | null, item: string) => {
    for (const step of after.get(key) ?? []) rows.push({ kind: step.kind, label: step.label, item, step: step.id, ...(step.failed ? { failed: true } : {}) });
  };
  if (first) stepRows(null, turn.id);
  for (const item of turn.items) {
    if (item.kind !== "prompt") rows.push({ kind: item.kind, label: item.kind === "change" && item.path ? item.path.split("/").slice(-2).join("/") : item.label, item: item.id });
    stepRows(item.id, item.id);
  }
  return rows;
}

/** The lines that fit in room lines: all of them, or the first ones and the last, with the rest folded between. */
export function fitRows(rows: Row[], room: number): Row[] {
  if (rows.length <= room) return rows;
  if (room < 3) return [{ kind: "other", label: "", item: rows[0]?.item ?? "", folded: rows.length }];
  const head = rows.slice(0, room - 2);
  return [...head, { kind: "other", label: "", item: rows[room - 2].item, folded: rows.length - head.length - 1 }, rows[rows.length - 1]];
}

/** Which subagent each call of one went to. The record of a call does not say, so the parent's subagents are taken
 *  in the order they began, each for the first call made before it began (a little leeway for clocks). By step id. */
export function matchAgents(steps: Step[], kids: Session[]): Map<string, string> {
  const calls = steps.filter((step) => step.kind === "agent").sort((a, b) => a.at - b.at);
  const left = [...kids].sort((a, b) => a.startedAt - b.startedAt);
  const out = new Map<string, string>();
  for (const call of calls) {
    const at = left.findIndex((kid) => kid.startedAt >= call.at - 5_000);
    if (at === -1) break;
    out.set(call.id, left[at].id);
    left.splice(0, at + 1); // those that began before this call were nobody's: a call of another kind, or not of these turns
  }
  return out;
}

/** The lines of an open turn with what its subagents did under the calls that made them, as far as there is room:
 *  the turn's own lines come first; what room is left is shared among its subagents, and each one's lines are folded
 *  to its share. inner: for each line, the lines of the subagent it called (or nothing). */
export function nestRows(rows: Row[], inner: (Row[] | null)[], room: number): Row[] {
  const calls = inner.map((one, at) => (one?.length ? at : -1)).filter((at) => at !== -1);
  const spare = room - rows.length;
  if (!calls.length || spare < 2) return fitRows(rows, room);
  const share = Math.max(2, Math.floor(spare / calls.length));
  let left = spare;
  const out: Row[] = [];
  rows.forEach((row, at) => {
    out.push(row);
    const mine = inner[at];
    if (!mine?.length || left < 2) return;
    const fitted = fitRows(mine, Math.min(share, left, mine.length));
    left -= fitted.length;
    for (const one of fitted) out.push({ ...one, depth: (one.depth ?? 0) + 1 });
  });
  return out;
}
