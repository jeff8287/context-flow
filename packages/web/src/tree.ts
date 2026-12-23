// What the list shows of the projects and their sessions, worked out without a page: the order of the sessions under a
// project and which of them stand before its fold, which of the projects that are not on the map stand before theirs,
// and what a word typed finds.
import type { Project, SessionHead } from "../../core/src/model.ts";

/** A session as the list needs it: one of the map's, or one of a project that is not on it (read by name and state alone). */
export type Listed = SessionHead;

/** It waits on the person: at work, to be allowed something or for an answer to what it asked; or the last thing said to
 *  it from here came to nothing. */
export const mine = (session: Listed) => (session.activity === "running" && Boolean(session.needs)) || Boolean(session.failed);
/** It is at work and waits on nobody, whatever came of what was said to it before. */
export const atWork = (session: Listed) => session.activity === "running" && !session.needs;
const RANK = { running: 1, waiting: 2, idle: 3, archived: 4 } as const;
/** Where a session stands under its project: the ones that wait on the person first, then the ones at work, the ones
 *  that wait for the next thing said, the quiet ones, the ones put away. */
export const rank = (session: Listed) => (mine(session) ? 0 : RANK[session.activity]);
/** A project's sessions as the list has them: by where they stand, the one that moved last first. */
export function ordered<T extends Listed>(sessions: T[]): T[] {
  return [...sessions].sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt);
}

/** Which state the list is narrowed to. */
export type Kind = "all" | "mine" | "work" | "waiting";
export const fits = (session: Listed, kind: Kind) => kind === "all" || (kind === "mine" ? mine(session) : kind === "work" ? atWork(session) : session.activity === "waiting" && !mine(session));

/** Of a project's sessions, the ones the list shows before its fold is opened, and the rest. Every session at work, or
 *  that waits on the person, is shown, every one that is kept in sight (on the map, or its talk open), and the three that moved last: a talk
 *  just begun in another program is not put behind the fold because the map is full. The ones that wait for the next
 *  thing said fill up to most rows, the one spoken to last first. A fold that would hide one or two rows hides none. */
export function shownFirst<T extends Listed>(sessions: T[], kept: (id: string) => boolean, most = 8): { first: T[]; rest: T[] } {
  const sorted = ordered(sessions);
  const first = new Set(sorted.filter((session) => session.activity === "running" || mine(session) || kept(session.id)));
  for (const session of sessions.filter((one) => one.activity !== "archived").sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 3)) first.add(session);
  for (const session of sorted) {
    if (first.size >= most) break;
    if (session.activity === "waiting") first.add(session);
  }
  const rest = sorted.filter((session) => !first.has(session));
  if (rest.length <= 2 && rest.every((session) => session.activity !== "archived")) return { first: sorted, rest: [] };
  return { first: sorted.filter((session) => first.has(session)), rest };
}

/** Whether a session is found by a word typed (made plain already): by the name it is shown by, or, when that is one
 *  the person gave it, by the one its client gave it. */
export const calledBy = (session: Listed, typed: string) => plain(session.title + "\n" + (session.given ?? "")).includes(typed);

/** Words as they are compared in a box. A Korean name read from a folder on macOS may have its letters taken apart
 *  (NFD) while the same name typed has them whole (NFC): both are made whole. */
export const plain = (text: string) => text.normalize("NFC").toLowerCase();
/** What a project is found by: its name, and its folders as they are and with the home folder as ~. */
export const findable = (one: Project) => plain([one.name, ...one.roots, ...one.roots.map((root) => root.replace(/^\/(?:Users|home)\/[^/]+/, "~"))].join("\n"));
/** The words typed, each to be found by itself: ‘api 문서’ finds what has both, in any order. */
export const wordsOf = (typed: string) => plain(typed).split(/\s+/).filter(Boolean);
/** Whether a text (made plain already) has every one of the words. */
export const hasAll = (text: string, words: string[]) => words.every((word) => text.includes(word));

const LATELY = 30 * 24 * 60 * 60_000;
/** The projects that are not on the map, as the list has them. near: the ones shown at once. far: the ones behind a
 *  fold. gone: the ones taken off the list. While they are few they are all near, in the order they were given (as
 *  the Codex sidebar has them), the ones found from the folders after the rest. Once they are many, the ones worked in
 *  lately are near, the one worked in last first (recent), and the rest far. */
export function arrange(projects: Project[], on: string[], activity: Record<string, number>, now: number, most = 8): { near: Project[]; far: Project[]; gone: Project[]; recent: boolean } {
  const gone = projects.filter((one) => one.hidden);
  const rest = projects.filter((one) => !one.hidden && !on.includes(one.id));
  const inOrder = [...rest.filter((one) => !one.found), ...rest.filter((one) => one.found)];
  if (rest.length <= most + 2) return { near: inOrder, far: [], gone, recent: false };
  const at = (one: Project) => activity[one.id] ?? 0;
  const lately = rest.filter((one) => at(one) > 0 && now - at(one) <= LATELY).sort((a, b) => at(b) - at(a)).slice(0, most);
  if (!lately.length) return { near: inOrder.slice(0, most), far: inOrder.slice(most), gone, recent: false };
  return { near: lately, far: inOrder.filter((one) => !lately.includes(one)), gone, recent: true };
}
