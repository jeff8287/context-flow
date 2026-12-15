// Pastes, found by matching text: what a person typed into one session that an agent had said, or changed in a file,
// earlier in another. Nothing in the records says the text was carried over, so a paste is a finding and is drawn as
// one (grade "paste"), with the stretches that match as its grounds.
//
// How: text is first flattened (Markdown marks, list marks, the +/- of a diff and runs of blanks go, since text copied
// off a screen has lost them). A run of K letters starting at a word is a window. A prompt and an earlier item of
// another session that share a window are grown from it, letter by letter, into the whole stretch they share.
import { PIECE_MARK } from "./links.ts";
import type { Item, ItemKind, Link, SameRequest, Session } from "./model.ts";

/** The shortest run of letters that counts as the same text. */
export const K = 32;
/** How many letters a prompt must share with one item before it is called a paste. */
export const MIN = 80;
/** And how long one unbroken stretch of them must be: file names and short lines of code that two sessions both
 *  happen to mention add up to many letters without anything having been carried over. */
export const LONG = 64;
/** A window found in the items of this many sessions is something everybody says: not a sign of a paste. */
const COMMON = 5;
const PARTS = 8;
/** How soon after it was typed into one session the same request must be typed into another to be one request given
 *  to both: as soon as links.ts keeps two changes of a file together. Of the requests of MIN letters or more that the
 *  sessions of one computer were given more than once (#122), 28 of 33 came within this of the one before. */
export const SAME_WITHIN = 30 * 60_000;

/** What makes the text a prompt shares with another session's item a paste: how many letters in all (min), how long
 *  one unbroken stretch of them (long), and whether the text is flattened first (flatten: as a screen shows it). The
 *  map draws by RULE; scripts/paste-eval.ts tries others against what people judged (#131). */
export interface PasteRule { min: number; long: number; flatten: boolean }
export const RULE: PasteRule = { min: MIN, long: LONG, flatten: true };

/** The text matched for an item, and where each of its letters stood: flattened, or as it was. */
function shaped(text: string, kind: ItemKind, flatten: boolean): { text: string; raw: Uint32Array } {
  return flatten ? flat(text, kind) : { text, raw: Uint32Array.from({ length: text.length }, (_, at) => at) };
}

/** Whether a line opens or closes a fenced code block at at: three or more backticks or tildes, with no backtick after
 *  the backticks on the line (three backticks with more later on the line are code within the line, which is shown). */
function fenceAt(text: string, at: number): boolean {
  const mark = text.charCodeAt(at);
  if ((mark !== 96 && mark !== 126) || text.charCodeAt(at + 1) !== mark || text.charCodeAt(at + 2) !== mark) return false;
  if (mark === 126) return true;
  let end = text.indexOf("\n", at);
  if (end === -1) end = text.length;
  let rest = at + 3;
  while (rest < end && text.charCodeAt(rest) === 96) rest += 1;
  for (; rest < end; rest += 1) if (text.charCodeAt(rest) === 96) return false;
  return true;
}

/** Text with what a screen does not show taken out, and for each letter left, where it stood. */
export function flat(text: string, kind: ItemKind): { text: string; raw: Uint32Array } {
  const out = new Uint16Array(text.length);
  const raw = new Uint32Array(text.length);
  let n = 0;
  let blank = true; // a blank is owed nothing at the very start, and only one is kept in a row
  let lineStart = true;
  for (let i = 0; i < text.length; i += 1) {
    let ch = text.charCodeAt(i);
    if (lineStart) {
      lineStart = false;
      if (kind === "change") {
        if (text.startsWith("+++", i) || text.startsWith("---", i) || text.startsWith("@@", i)) {
          const end = text.indexOf("\n", i);
          i = end === -1 ? text.length : end - 1; // the line's end is read next, as a blank
          continue;
        }
        if (ch === 43 || ch === 45 || ch === 32) ch = 32; // the mark a diff puts before each line
      } else {
        let j = i;
        while (text.charCodeAt(j) === 32 || text.charCodeAt(j) === 9) j += 1;
        if (fenceAt(text, j)) {
          // a line that opens or closes a code block is not on the screen, nor the language named on it ("js")
          const end = text.indexOf("\n", j);
          i = end === -1 ? text.length : end - 1; // the line's end is read next, as a blank
          continue;
        }
        const first = text.charCodeAt(j);
        let k = j;
        while (k - j < 3 && text.charCodeAt(k) >= 48 && text.charCodeAt(k) <= 57) k += 1;
        if ((first === 45 || first === 42 || first === 43 || first === 0x2022) && text.charCodeAt(j + 1) === 32) { i = j + 1; ch = 32; } // a list mark
        else if (k > j && text.charCodeAt(k) === 46 && text.charCodeAt(k + 1) === 32) { i = k + 1; ch = 32; } // "1. "
      }
    }
    if (ch === 10) { lineStart = true; ch = 32; }
    if (ch === 93 && text.charCodeAt(i + 1) === 40) {
      // "](where a link goes)": only its label is on the screen
      const close = text.indexOf(")", i + 2);
      if (close !== -1 && close - i < 400 && text.lastIndexOf("\n", close) < i) { i = close; continue; }
    }
    if (ch === 42 || ch === 95 || ch === 35 || ch === 62 || ch === 124 || ch === 126 || ch === 96 || ch === 91 || ch === 93) continue;
    if (ch === 32 || ch === 9 || ch === 13 || ch === 0xa0) {
      if (!blank) { out[n] = 32; raw[n] = i; n += 1; blank = true; }
      continue;
    }
    out[n] = ch; raw[n] = i; n += 1; blank = false;
  }
  if (n && out[n - 1] === 32) n -= 1;
  return { text: new TextDecoder("utf-16le").decode(out.subarray(0, n)), raw: raw.subarray(0, n) };
}

/** What the person typed: the pieces this tool put after it are recorded links already. */
function typedPart(text: string): string {
  const at = text.indexOf(PIECE_MARK);
  return at === -1 ? text : text.slice(0, at);
}

interface Seg { q0: number; q1: number; p0: number; p1: number }
const flats = new Map<string, { size: number; text: string }>();
/** What was found for each prompt, kept apart for each set of projects looked through: with another project on the
 *  map there is more that a prompt may have been pasted from. */
const keptIn = new Map<string, Map<string, { size: number; links: Link[] }>>();

function flatOf(item: Item, flatten = true): string {
  const key = flatten ? item.id : "as-is:" + item.id;
  const have = flats.get(key);
  if (have && have.size === item.text.length) return have.text;
  const made = shaped(item.kind === "prompt" ? typedPart(item.text) : item.text, item.kind, flatten).text;
  flats.set(key, { size: item.text.length, text: made });
  return made;
}

/** The session on the map that a session is part of: a subagent or a side talk is part of the session it hangs off. */
function topIn(byId: Map<string, Session>, id: string): string {
  let session = byId.get(id);
  for (let guard = 0; session && (session.origin === "subagent" || session.origin === "side") && session.parentId && guard < 8; guard += 1) session = byId.get(session.parentId) ?? session;
  return session?.id ?? id;
}

/** A link for each stretch of a prompt that was said or changed earlier in another session. What was found for a
 *  prompt is kept while the recorded items it points to remain visible. Gemini can rewrite its record on rewind.
 *  before: for a fork, the request of its parent that it was made before, where that is known (links.ts). rule: what
 *  counts as a paste (the map's, unless another is being tried). */
export function pasteLinks(items: Item[], sessions: Session[], scope = "", before: Map<string, string> = new Map(), rule: PasteRule = RULE): Link[] {
  const room = scope + "|" + rule.min + "|" + rule.long + "|" + rule.flatten; // what was found by one rule is no answer for another
  let kept = keptIn.get(room);
  if (!kept) keptIn.set(room, (kept = new Map()));
  const flatOne = (item: Item) => flatOf(item, rule.flatten);
  const byId = new Map(sessions.map((session) => [session.id, session]));
  // a subagent or a side talk is part of the session it hangs off: text does not move by going between them
  const topOf = (id: string) => topIn(byId, id);
  // A fork began with what its parent had said up to where it was made: that is not pasted into it again. Where it
  // was made is the request it was made before, when the records tell (a request said again is forked before that
  // request, however long afterwards), and never later than when the fork itself began. What the parent said after
  // that, the fork was not given. For each session a fork has something from: until when what that session said is
  // the fork's own. (A copy of a session has all of it.)
  const whenOf = new Map(items.map((item) => [item.id, item.at]));
  const inherits = (id: string): Map<string, number> => {
    const out = new Map<string, number>();
    let session = byId.get(id);
    for (let guard = 0; session && (session.origin === "fork" || session.origin === "imported") && session.parentId && guard < 16; guard += 1) {
      const until = session.origin === "imported" ? Infinity : Math.min(whenOf.get(before.get(session.id) ?? "") ?? Infinity, session.startedAt + 1);
      const from = topOf(session.parentId);
      out.set(from, Math.max(out.get(from) ?? 0, until));
      session = byId.get(session.parentId);
    }
    return out;
  };
  // what a person typed: a prompt handed to a subagent was written by an agent, and is no sign of a paste either way
  const prompts = items.filter((item) => item.kind === "prompt" && topOf(item.sessionId) === item.sessionId);
  const fresh = new Set(prompts.filter((item) => {
    const previous = kept.get(item.id);
    return !previous || previous.size !== item.text.length || previous.links.some((link) => link.from.itemId && !whenOf.has(link.from.itemId));
  }).map((item) => item.id));
  if (fresh.size) {
    // every window of every prompt, and which prompts hold it: a fresh prompt is matched through it, and any prompt
    // tells whether an agent was only saying back what a person had typed
    const index = new Map<string, number[]>(); // window -> [prompt, place, prompt, place, …]
    const texts = prompts.map(flatOne);
    texts.forEach((text, t) => {
      for (let q = 0; q + K <= text.length; q += 1) {
        if (q && text.charCodeAt(q - 1) !== 32) continue;
        const window = text.substr(q, K);
        const list = index.get(window);
        if (list) list.push(t, q);
        else index.set(window, [t, q]);
      }
    });
    const sources = items.filter((item) => item.kind !== "prompt");
    const hits: { s: number; p: number; window: string }[] = [];
    const spread = new Map<string, Map<string, number>>(); // when each session first said a window
    sources.forEach((source, s) => {
      const text = flatOne(source);
      for (let p = 0; p + K <= text.length; p += 1) {
        if (p && text.charCodeAt(p - 1) !== 32) continue;
        const window = text.substr(p, K);
        if (!index.has(window)) continue;
        hits.push({ s, p, window });
        const where = spread.get(window) ?? new Map<string, number>();
        const id = topOf(source.sessionId);
        where.set(id, Math.min(where.get(id) ?? Infinity, source.at));
        spread.set(window, where);
      }
    });
    // Words become common when enough sessions have said them. Later answers cannot erase an earlier paste.
    const commonSince = new Map<string, number>();
    for (const [window, where] of spread) {
      if (where.size >= COMMON) commonSince.set(window, [...where.values()].sort((a, b) => a - b)[COMMON - 1]);
    }
    const found = new Map<number, Map<number, Seg[]>>(); // prompt -> source -> the stretches they share
    const had = new Map<number, Set<number>>(); // prompt -> the sources its session was given when it was made
    const up = new Map<string, Map<string, number>>();
    for (const hit of hits) {
      const source = sources[hit.s];
      const list = index.get(hit.window)!;
      // typed by a person before the agent said it: the agent was saying it back, and the words are the person's
      let echoed = false;
      for (let at = 0; at < list.length && !echoed; at += 2) echoed = prompts[list[at]].at < source.at;
      if (echoed) continue;
      const from = topOf(source.sessionId);
      for (let at = 0; at < list.length; at += 2) {
        const t = list[at];
        const q = list[at + 1];
        const prompt = prompts[t];
        if (!fresh.has(prompt.id) || source.at >= prompt.at || from === prompt.sessionId || (commonSince.get(hit.window) ?? Infinity) < prompt.at) continue;
        let above = up.get(prompt.sessionId);
        if (!above) up.set(prompt.sessionId, (above = inherits(prompt.sessionId)));
        // What the session was given is looked at like anything else, so that a stretch it accounts for is not
        // put down to a session that only said the same later; it is no paste, and is left out at the end.
        if (source.at < (above.get(from) ?? -Infinity)) {
          const given = had.get(t);
          if (given) given.add(hit.s);
          else had.set(t, new Set([hit.s]));
        }
        const per = found.get(t) ?? new Map<number, Seg[]>();
        found.set(t, per);
        const segs = per.get(hit.s) ?? [];
        per.set(hit.s, segs);
        if (segs.some((seg) => seg.p0 - seg.q0 === hit.p - q && q >= seg.q0 && q < seg.q1)) continue; // inside a stretch already grown
        const a = texts[t];
        const b = flatOne(source);
        let q0 = q;
        let p0 = hit.p;
        while (q0 > 0 && p0 > 0 && a.charCodeAt(q0 - 1) === b.charCodeAt(p0 - 1)) { q0 -= 1; p0 -= 1; }
        let q1 = q + K;
        let p1 = hit.p + K;
        while (q1 < a.length && p1 < b.length && a.charCodeAt(q1) === b.charCodeAt(p1)) { q1 += 1; p1 += 1; }
        if (a.charCodeAt(q0) === 32) { q0 += 1; p0 += 1; } // a blank at either end is the gap between words, not part of what was carried
        if (a.charCodeAt(q1 - 1) === 32) { q1 -= 1; p1 -= 1; }
        segs.push({ q0, q1, p0, p1 });
      }
    }
    const made = new Map<string, Link[]>();
    for (const [t, per] of found) {
      const prompt = prompts[t];
      const length = texts[t].length;
      const cover = (segs: Seg[], taken?: Uint8Array) => {
        let count = 0;
        const seen = new Uint8Array(length);
        for (const seg of segs) for (let q = seg.q0; q < seg.q1; q += 1) if (!seen[q]) { seen[q] = 1; if (!taken || !taken[q]) count += 1; }
        return count;
      };
      let left = [...per].map(([s, segs]) => ({ s, segs, all: cover(segs) })).filter((one) => one.all >= rule.min && one.segs.some((seg) => seg.q1 - seg.q0 >= rule.long));
      const taken = new Uint8Array(length);
      const links: Link[] = [];
      let promptFlat: ReturnType<typeof shaped> | null = null;
      while (left.length) {
        // The most of the prompt that is not yet accounted for; among items that account for about as much, the one
        // that said it first: where the text first appeared, not a later copy of it.
        const scored = left.map((one) => ({ ...one, gain: cover(one.segs, taken) })).filter((one) => one.gain >= rule.min);
        if (!scored.length) break;
        const most = Math.max(...scored.map((one) => one.gain));
        const near = scored.filter((one) => one.gain >= most * 0.9).sort((x, y) => sources[x.s].at - sources[y.s].at);
        const given = had.get(t);
        const pick = near.find((one) => given?.has(one.s)) ?? near[0];
        for (const seg of pick.segs) taken.fill(1, seg.q0, seg.q1);
        left = left.filter((one) => one.s !== pick.s);
        if (given?.has(pick.s)) continue; // the session had this from the start: nothing was carried into it
        const source = sources[pick.s];
        promptFlat ??= shaped(typedPart(prompt.text), "prompt", rule.flatten);
        const sourceFlat = shaped(source.text, source.kind, rule.flatten);
        const segs = [...pick.segs].sort((x, y) => y.q1 - y.q0 - (x.q1 - x.q0));
        const range = (map: Uint32Array, from: number, to: number): [number, number] => [map[from], map[to - 1] + 1];
        const parts = segs.slice(0, PARTS).map((seg) => ({ from: range(sourceFlat.raw, seg.p0, seg.p1), to: range(promptFlat!.raw, seg.q0, seg.q1) }));
        links.push({
          id: "paste:" + source.id + ">" + prompt.id,
          grade: "paste",
          kind: "paste",
          from: { sessionId: source.sessionId, itemId: source.id, at: source.at, start: Math.min(...parts.map((part) => part.from[0])), end: Math.max(...parts.map((part) => part.from[1])) },
          to: { sessionId: prompt.sessionId, itemId: prompt.id, at: prompt.at, start: Math.min(...parts.map((part) => part.to[0])), end: Math.max(...parts.map((part) => part.to[1])) },
          chars: pick.all,
          excerpt: prompt.text.slice(parts[0].to[0], parts[0].to[1]).replace(/^[\s.,;:!?)\]}"'`*_>-]+/, "").slice(0, 600),
          parts,
        });
      }
      made.set(prompt.id, links);
    }
    for (const item of prompts) if (fresh.has(item.id)) kept.set(item.id, { size: item.text.length, links: made.get(item.id) ?? [] });
  }
  const known = new Set(sessions.map((session) => session.id));
  return prompts.flatMap((item) => kept.get(item.id)?.links ?? []).filter((link) => known.has(link.from.sessionId) && known.has(link.to.sessionId));
}

/** Forget what was found: for tests, which make up records with the same ids again and again. */
export function forgetPastes(): void {
  flats.clear();
  keptIn.clear();
}

/** The requests typed into more than one session: the same words, as a screen shows them and MIN letters or more,
 *  each typed within SAME_WITHIN of the one before. A session is one member however often it was given them; its
 *  first request of them stands for it. What a fork or a copy holds of the talk it was made from was not typed into it:
 *  a request found at the same moment in another session of the same line of forks and copies is left out. */
export function sameRequests(items: Item[], sessions: Session[]): SameRequest[] {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  /** The session a line of forks and copies began with (the one it names, when that is not read here). */
  const lineOf = (id: string): string => {
    let at = id;
    for (let guard = 0; guard < 16; guard += 1) {
      const session = byId.get(at);
      if (!session?.parentId || (session.origin !== "fork" && session.origin !== "imported")) break;
      at = session.parentId;
    }
    return at;
  };
  // what a person typed, by its words: a prompt handed to a subagent was written by an agent
  const byWords = new Map<string, Item[]>();
  for (const item of items) {
    if (item.kind !== "prompt" || topIn(byId, item.sessionId) !== item.sessionId) continue;
    const words = flatOf(item);
    if (words.length < MIN) continue;
    byWords.set(words, [...(byWords.get(words) ?? []), item]);
  }
  const found: SameRequest[] = [];
  for (const [words, said] of byWords) {
    said.sort((a, b) => a.at - b.at);
    const typed = said.filter((item, at) => !said.slice(0, at).some((other) => other.sessionId !== item.sessionId && Math.abs(other.at - item.at) < 1000 && lineOf(other.sessionId) === lineOf(item.sessionId)));
    let run: Item[] = [];
    const end = () => {
      const members = run.filter((item, at) => run.findIndex((other) => other.sessionId === item.sessionId) === at);
      if (members.length < 2) return;
      found.push({
        id: "same:" + members[0].id,
        excerpt: typedPart(members[0].text).replace(/\s+/g, " ").trim().slice(0, 160),
        chars: words.length,
        members: members.map((item) => ({ sessionId: item.sessionId, itemId: item.id, at: item.at })),
      });
    };
    for (const item of typed) {
      if (run.length && item.at - run[run.length - 1].at > SAME_WITHIN) { end(); run = []; }
      run.push(item);
    }
    end();
  }
  return found.sort((a, b) => a.members[0].at - b.members[0].at);
}
