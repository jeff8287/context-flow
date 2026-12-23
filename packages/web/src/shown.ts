// What a window shows, kept for as long as it is open: which sessions are on the map, which are picked, and the talks
// that are open. A page loaded again in it (the update button does that, and so does a person) comes back to them. A
// window opened anew starts with what is at work, as a map does. Worked out here without a page; main.ts keeps it and
// takes it up again.

/** Where something stood on the screen and how large it was, in the screen's own pixels. */
export interface Place { x: number; y: number; w: number; h: number }
/** The side of a session a talk was on. A terminal is not come back to: its shell would be started with nobody asking. */
export type Side = "talk" | "context";
/** A session's window of its own over the map (apart.ts). before: where it stood before the windows were stood side by
 *  side. byHand: it was put where it is by hand. rolled: only its head was in sight. */
export interface Standing { id: string; side: Side; at: Place; before?: Place; byHand: boolean; rolled: boolean }
/** The talks that were open. */
export interface Talks {
  /** The one in the page's own pane. */
  open: string | null;
  side: Side;
  /** It was folded away into the dock. */
  folded: boolean;
  /** The session looked at alone, with what is tied to it. */
  focus: string | null;
  /** Where its pane floated over the map. null: it had not floated yet. */
  at: Place | null;
  /** The right one of two side by side. id null: it was not chosen yet. */
  beside: { id: string | null; side: Side; folded: boolean } | null;
  docked: string[];
  /** The windows of their own, the lowest first. */
  aparts: Standing[];
  /** How many of those lay under the page's own pane. */
  under: number;
  /** The windows stood side by side. */
  spread: boolean;
}

/** projects: the ones that were on the map. on: the sessions that were shown. picked: the ones picked for what is
 *  chosen next. talks: not there when a screen that did not keep them kept the rest. */
export interface Shown { projects: string[]; on: string[]; picked: string[]; talks?: Talks }

type Raw = Record<string, unknown>;
const raw = (value: unknown): value is Raw => typeof value === "object" && value !== null && !Array.isArray(value);
const ids = (list: unknown): list is string[] => Array.isArray(list) && list.every((one) => typeof one === "string");
const name = (value: unknown): value is string | null => value === null || typeof value === "string";
const side = (value: unknown): value is Side => value === "talk" || value === "context";
const yesNo = (value: unknown): value is boolean => typeof value === "boolean";
const place = (value: unknown): value is Place => raw(value) && [value.x, value.y, value.w, value.h].every(Number.isFinite);
const standing = (value: unknown): value is Standing =>
  raw(value) && typeof value.id === "string" && side(value.side) && place(value.at) && (value.before === undefined || place(value.before)) && yesNo(value.byHand) && yesNo(value.rolled);
const beside = (value: unknown): value is Talks["beside"] => value === null || (raw(value) && name(value.id) && side(value.side) && yesNo(value.folded));
const talks = (value: unknown): value is Talks =>
  raw(value) && name(value.open) && side(value.side) && yesNo(value.folded) && name(value.focus) && (value.at === null || place(value.at)) && beside(value.beside)
  && ids(value.docked) && Array.isArray(value.aparts) && value.aparts.every(standing) && Number.isFinite(value.under) && yesNo(value.spread);

/** What was kept, read back. null: nothing was, or not in a way that can be read. An update may bring a screen that
 *  keeps the talks in another way than the one before it did: they are then left out, and the map is come back to. */
export function readShown(kept: string | null): Shown | null {
  try {
    const was: unknown = JSON.parse(kept ?? "null");
    if (!raw(was) || !ids(was.projects) || !ids(was.on) || !ids(was.picked)) return null;
    return { projects: was.projects, on: was.on, picked: was.picked, ...(talks(was.talks) ? { talks: was.talks } : {}) };
  } catch {
    return null;
  }
}

/** What is on the map as the page comes back to it. Of the projects that were on it: what was shown of them, which
 *  can be nothing. (Also one whose record is not there yet: a server just started may read it a little later.) Of a
 *  project that was not: what a map opened anew shows of it (fresh). */
export function shownAgain(was: Shown, fresh: string[], projectOf: (session: string) => string | undefined): string[] {
  return [...new Set([...was.on, ...fresh.filter((id) => !was.projects.includes(projectOf(id) ?? ""))])];
}

/** The talks that can be opened again: of the sessions that are still there. With the left of two side by side gone,
 *  the right one is opened by itself, as when the left is closed. */
export function talksLeft(was: Talks, there: (session: string) => boolean): Talks {
  const kept = (id: string | null) => (id !== null && there(id) ? id : null);
  const right = was.beside && kept(was.beside.id);
  const left = kept(was.open);
  const pair = was.beside && left && (right || was.beside.id === null) ? was.beside : null;
  const alone = !left && right && !was.beside!.folded ? { open: right, side: was.beside!.side, folded: false } : { open: left, side: was.side, folded: was.folded };
  const aparts = was.aparts.filter((one) => there(one.id));
  return { ...was, ...alone, focus: kept(was.focus), beside: pair, docked: was.docked.filter(there), aparts, under: was.aparts.slice(0, was.under).filter((one) => there(one.id)).length };
}

/** A place on the screen as it is now, which may be smaller than it was: the size kept to what fits, and enough of it
 *  in sight to be taken hold of by. */
export function onScreen(at: Place, screen: { w: number; h: number }, least: { w: number; h: number }): Place {
  const w = Math.max(least.w, Math.min(screen.w - 24, at.w));
  const h = Math.max(least.h, Math.min(screen.h - 68, at.h));
  return { x: Math.max(88 - w, Math.min(screen.w - 80, at.x)), y: Math.max(8, Math.min(screen.h - 40, at.y)), w, h };
}
