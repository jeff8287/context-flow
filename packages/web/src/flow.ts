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

/** On the screen, in pixels: how wide a card must be for what was asked to be read in it, how wide a mark of a turn
 *  must be to be told from the next, and how tall the room for the turns must be for cards. */
export const CARD = 96;
export const TICK = 4;
export const ROW = 24;
/** Between two cards that follow one another closely: room for the link that joins them into a train. */
export const LINK = 6;

/** Where the cards go in a tile shown as its turns, in the map's units, at zoom k: under its name (two lines) and the
 *  line of its state, down to its foot, along its bar. The tile's letters, and from close up its padding too, keep
 *  their size on the screen (style.css), so the room for the cards grows as the map is zoomed in. */
export function bandOf(bar: number, h: number, k: number) {
  const pad = (px: number) => Math.min(px, px / k);
  const top = pad(8) + 56 / k;
  return { x: 0, y: top, w: bar, h: Math.max(0, Math.min(h - top - pad(6), BAND_MOST / k)) };
}
/** On the screen, in pixels: the most the room for the cards takes, however far the map is zoomed in, so that a
 *  session close up still fits in the window. */
export const BAND_MOST = 460;

/** On the screen, in pixels: how wide a card, and how tall the room for the cards, must be for a card to open and
 *  show what happened in its turn; and how wide a card must be to show it as marks under what was asked. */
export const OPEN_W = 170;
export const OPEN_H = 120;
export const MARKS_W = 120;

/** Close enough for cards (the room for them tall enough), or from far off a bar with a mark for each turn. */
export const cardsFit = (tall: number) => tall >= ROW;
/** Whether a card opens at zoom k, under a room for the cards `tall` map units high: a turn of its own, large enough. */
export const opens = (card: { from: number; to: number; w: number }, k: number, tall: number) => card.from === card.to && card.w * k >= OPEN_W && tall * k >= OPEN_H;

// ---------- a session along the time it was at work ----------

const MINUTE = 60_000;
/** A pause longer than this, between turns or within one, is folded: it takes REST minutes on the bar, whatever its length. */
export const PAUSE = 15 * MINUTE;
export const REST = 1;
/** Minutes: the least a turn takes on the bar, so that one that was over in a moment can still be seen. */
export const LEAST = 0.25;
/** Map units for a minute of work: an hour is 600. Every session is drawn on this one scale; the map zooms far enough
 *  either way (map.ts) to see a whole session of days and to read a turn of seconds. */
export const PER_MINUTE = 10;
/** The least length of a bar, and the least room a tile takes for its name. */
export const BAR_LEAST = 8;
export const NAME_ROOM = 150;

/** Where each turn lies on a session's bar, in minutes of work from its beginning; and where pauses were folded. */
export interface Timeline { spans: { from: number; to: number }[]; rests: number[]; total: number }

/** A session laid along the time it was at work. A turn runs from its request to its last item; a pause longer than
 *  PAUSE is folded. now: for a session at work, the last turn runs on until now (unless that too is a long pause). */
export function timelineOf(turns: Turn[], now?: number): Timeline {
  const spans: Timeline["spans"] = [];
  const rests: number[] = [];
  let at = 0;
  let last = turns[0]?.at ?? 0;
  const pass = (to: number) => {
    const gap = to - last;
    if (gap > PAUSE) { rests.push(at + REST / 2); at += REST; }
    else if (gap > 0) at += gap / MINUTE;
    last = Math.max(last, to);
  };
  turns.forEach((turn, n) => {
    pass(turn.at);
    const from = at;
    for (const item of turn.items) pass(item.at);
    if (now !== undefined && n === turns.length - 1) pass(now);
    at = Math.max(at, from + LEAST);
    spans.push({ from, to: at });
  });
  return { spans, rests, total: at };
}

/** How long a session's bar is, and how much room its tile takes (its name may be longer than its bar). */
export const barOf = (line: Timeline) => Math.max(BAR_LEAST, line.total * PER_MINUTE);
export const roomOf = (line: Timeline) => Math.max(barOf(line), NAME_ROOM);

/** The units turns that are too narrow to be shown one by one are put together by: the clock's own, as a calendar's
 *  are. Each is said as a time of day or a day; past the last, whatever is left goes together. */
const two = (n: number) => String(n).padStart(2, "0");
const clockOf = (at: Date) => two(at.getHours()) + ":" + two(at.getMinutes());
const UNITS: { ms: number; say: (at: Date) => string }[] = [
  { ms: 5 * MINUTE, say: clockOf },
  { ms: 15 * MINUTE, say: clockOf },
  { ms: 60 * MINUTE, say: (at) => at.getHours() + "시" },
  { ms: 6 * 60 * MINUTE, say: (at) => at.getHours() + "시부터" },
  { ms: 24 * 60 * MINUTE, say: (at) => two(at.getMonth() + 1) + "-" + two(at.getDate()) },
];
/** Which unit of the day a moment is in, by the local clock (a day is the person's day). */
const unitOf = (at: number, ms: number) => Math.floor((at - new Date(at).getTimezoneOffset() * MINUTE) / ms);

/** A card on a session's bar: one turn, or turns put together. from, to: the first and last turn in it. x, w: where it
 *  stands on the bar, in map units. label: for turns put together, the time of day they are of. */
export interface Card { from: number; to: number; x: number; w: number; label?: string }

/** The cards of a session's bar at zoom k. Each turn wide enough on the screen (least: pixels) is a card of its own;
 *  neighbours that are not are put together by the finest unit of the clock (5 minutes, a quarter, an hour, six hours,
 *  a day) that leaves each lot wide enough, and by coarser ones where that is not enough. A lot never reaches over a
 *  folded pause. The units are the clock's, so a lot only ever splits as the map is zoomed in, and where it does is
 *  where the person zooms in: what lies outside the window is not drawn. */
export function cardsOf(turns: Turn[], line: Timeline, bar: number, k: number, least = CARD, place: Place = straight(line.total, bar)): Card[] {
  const card = (from: number, to: number, label?: string): Card => ({ from, to, x: place(line.spans[from].from), w: place(line.spans[to].to) - place(line.spans[from].from), ...(label !== undefined ? { label } : {}) });
  const wide = (from: number, to: number) => card(from, to).w * k >= least;
  /** Turns too narrow by themselves, put together by the unit at `level` or a coarser one. */
  const together = (list: number[], level: number): Card[] => {
    if (list.length === 1) return [card(list[0], list[0])];
    if (level >= UNITS.length) return [card(list[0], list.at(-1)!, "")];
    const unit = UNITS[level];
    const lots: number[][] = [];
    for (const n of list) {
      const last = lots.at(-1);
      if (last && unitOf(turns[last[0]].at, unit.ms) === unitOf(turns[n].at, unit.ms)) last.push(n);
      else lots.push([n]);
    }
    const out: Card[] = [];
    let narrow: number[] = []; // lots too narrow at this unit, one after another: put together by a coarser one
    const flush = () => { if (narrow.length) out.push(...together(narrow, level + 1)); narrow = []; };
    for (const lot of lots) {
      if (lot.length > 1 && wide(lot[0], lot.at(-1)!)) { flush(); out.push(card(lot[0], lot.at(-1)!, unit.say(new Date(turns[lot[0]].at)))); }
      else narrow.push(...lot);
    }
    flush();
    return out;
  };
  // the turns as runs between folded pauses; in a run, those wide enough stand alone
  const cards: Card[] = [];
  let run: number[] = [];
  const end = () => {
    let narrow: number[] = [];
    const flush = () => { if (narrow.length) cards.push(...together(narrow, 0)); narrow = []; };
    for (const n of run) {
      if (wide(n, n)) { flush(); cards.push(card(n, n)); }
      else narrow.push(n);
    }
    flush();
    run = [];
  };
  turns.forEach((_, n) => {
    if (n > 0 && line.rests.some((rest) => rest > line.spans[n - 1].to && rest < line.spans[n].from)) end();
    run.push(n);
  });
  end();
  return cards;
}

// ---------- a lens on a session's bar ----------

/** Where a minute of a session's work stands on its bar, in map units from the bar's beginning. */
export type Place = (minutes: number) => number;
/** The bar as it is: every minute as wide. */
export const straight = (total: number, bar: number): Place => (minutes) => (total > 0 ? (minutes / total) * bar : 0);

/** How much of the bar the stretch under the lens takes at most, however far in the lens is turned. */
export const LENS_SHARE = 0.6;
/** How far in the lens can be turned on a session of `total` minutes: until the stretch under it is as short as the
 *  turn it is about (`least` minutes), or twelve seconds. Further in there would be nothing more to see of it. */
export const lensDeepest = (total: number, least = 0.2) => Math.max(1, total / Math.max(0.2, least));

/** What a lens turned at a minute of a session is about: the turn nearest that minute (a pause or the time between two
 *  turns has nothing to show), as the middle of that turn and how long it took. */
export function lensOnto(line: Timeline, minute: number): { focus: number; long: number } {
  let best = -1;
  let gap = Infinity;
  line.spans.forEach((span, n) => {
    const off = minute < span.from ? span.from - minute : minute > span.to ? minute - span.to : 0;
    if (off < gap) { gap = off; best = n; }
  });
  if (best === -1) return { focus: minute, long: 0.2 };
  const span = line.spans[best];
  return { focus: (span.from + span.to) / 2, long: span.to - span.from };
}

/** The stretch of a session's work under a lens turned `power` times in about `focus` (minutes): a stretch of
 *  total/power minutes, as near the focus as the session allows. */
export function lensStretch(total: number, power: number, focus: number): { from: number; to: number } {
  const long = total / Math.max(1, power);
  const from = Math.min(Math.max(0, focus - long / 2), total - long);
  return { from, to: from + long };
}

/** A session's bar seen through a lens: the stretch about the focus is widened to take a larger share of the bar (up
 *  to LENS_SHARE as the lens is turned further in), and what lies on either side is pressed into what is left, each
 *  side in proportion to its minutes. The bar keeps its two ends, and the order of everything on it. power 1: as it is. */
export function lensOf(total: number, bar: number, power: number, focus: number): Place {
  if (power <= 1 || total <= 0) return straight(total, bar);
  const { from, to } = lensStretch(total, power, focus);
  const share = Math.max(LENS_SHARE, 1 - (1 - LENS_SHARE) * (1 - 1 / power) * 2.5) * bar; // grows smoothly from all of it to LENS_SHARE
  const inside = Math.max(share, ((to - from) / total) * bar); // never narrower than it would be without the lens
  const rest = bar - inside;
  const before = from + (total - to) > 0 ? (rest * from) / (from + (total - to)) : 0;
  return (minutes) => {
    if (minutes <= from) return from > 0 ? (minutes / from) * before : 0;
    if (minutes <= to) return before + ((minutes - from) / (to - from)) * inside;
    return before + inside + (total - to > 0 ? ((minutes - to) / (total - to)) * (rest - before) : 0);
  };
}

/** The minute of a session's work at a place on its bar seen through a lens: the place undone. */
export function unlens(place: Place, total: number, x: number): number {
  let lo = 0;
  let hi = total;
  for (let n = 0; n < 50; n += 1) {
    const mid = (lo + hi) / 2;
    if (place(mid) < x) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** The card a turn is in. */
export const cardFor = (cards: Card[], turn: number) => cards.find((one) => turn >= one.from && turn <= one.to) ?? null;

/** The cards that lie in the window, and a little beside it: the bar begins at x0 on the screen at zoom k, and the
 *  window runs from 0 to view. */
export function inWindow(cards: Card[], x0: number, k: number, view: number): Card[] {
  return cards.filter((one) => x0 + (one.x + one.w) * k > -view * 0.25 && x0 + one.x * k < view * 1.25);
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

/** Where a turn's card stands in a tile, in map units from the tile's upper left corner, at zoom k: the card of the
 *  turn, or of the lot it is in; null when it has none. An open card takes all the room for the cards. */
export function cardBox(cards: Card[], turn: number, band: { y: number; h: number }, k: number, open = false): { x: number; y: number; w: number; h: number } | null {
  const card = cardFor(cards, turn);
  if (!card) return null;
  return { x: card.x, y: band.y, w: Math.max(card.w, 1 / k), h: open ? band.h : Math.min(band.h, 46 / k) };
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
