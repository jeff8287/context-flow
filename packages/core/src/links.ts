// What ties sessions together, from what the records say outright, and the pieces this tool itself sent.
// (Pastes found by matching text come later.)
import type { FarLink, Item, Link, LinkKind, Origin, Overlap, Project, Session, Transfer } from "./model.ts";

/** What says, in the text a session was given, which piece this is. */
export const PIECE_MARK = '<context-piece id="';
import { scratch, under } from "./util.ts";

const attr = (text: string) => text.replace(/["<>\n]/g, " ").trim();

/** The message that goes to the receiving session: what the person typed, then each piece between marks that say
 *  which piece it is and where it came from. The mark is how the piece is found again in the session's record. */
export function withPieces(text: string, pieces: { id: string; from: string; kind: string; text: string }[]): string {
  return withBlocks(text, pieces.map(pieceBlock));
}

const NOTE = "(아래는 다른 세션에서 골라 온 맥락입니다.)";

/** The same, for pieces already between their marks (the ones that were set to wait). */
export function withBlocks(text: string, blocks: string[]): string {
  if (!blocks.length) return text;
  return (text ? text + "\n\n" : "") + NOTE + "\n\n" + blocks.join("\n\n");
}

/** What a message is told of the files sent along with it that are not pictures: where they lie, one a line. It
 *  stands after what was typed and before the pieces. */
export const FILES_NOTE = "(함께 보낸 파일입니다. 필요하면 읽어 보세요.)";
export const filesNote = (paths: string[]) => (paths.length ? "\n\n" + FILES_NOTE + "\n" + paths.map((path) => "- " + path).join("\n") : "");

/** The files a message says were sent along with it. */
export function filesIn(text: string): string[] {
  const at = text.indexOf(FILES_NOTE + "\n- ");
  if (at === -1) return [];
  const out: string[] = [];
  for (const row of text.slice(at + FILES_NOTE.length + 1).split("\n")) {
    if (!row.startsWith("- ")) break;
    out.push(row.slice(2));
  }
  return out;
}

/** What the person typed in a message, without what went along with it (the pieces, the list of files): a session is named after that, not after a piece. */
export function withoutPieces(text: string): string {
  const at = text.indexOf(PIECE_MARK);
  let typed = text;
  if (at !== -1) {
    const before = text.slice(0, at).trimEnd();
    typed = before.endsWith(NOTE) ? before.slice(0, -NOTE.length).trimEnd() : before;
  }
  const files = typed.lastIndexOf(FILES_NOTE);
  return files !== -1 && /^(\n- [^\n]+)+\s*$/.test(typed.slice(files + FILES_NOTE.length)) ? typed.slice(0, files).trimEnd() : typed;
}

/** One piece between its marks. */
export function pieceBlock(piece: { id: string; from: string; kind: string; text: string }): string {
  return PIECE_MARK + piece.id + '" from="' + attr(piece.from) + '" kind="' + attr(piece.kind) + '">\n' + piece.text + "\n</context-piece>";
}

/** A link for each piece that was sent and can be found in the receiving session's record. */
export function transferLinks(transfers: Transfer[], items: Item[], left: Map<string, Item> = new Map()): Link[] {
  // (left: what the sessions said and then left behind. A piece can be cut from that too: it was said when it was said.)
  const byId = new Map(items.map((item) => [item.id, item]));
  const prompts = new Map<string, Item[]>();
  for (const item of items) if (item.kind === "prompt") prompts.set(item.sessionId, [...(prompts.get(item.sessionId) ?? []), item]);
  const links: Link[] = [];
  for (const transfer of transfers) {
    // The mark is in what was typed (sent from this screen) or in what a hook put with it (set to wait, then taken).
    const mark = PIECE_MARK + transfer.id + '"';
    const got = (prompts.get(transfer.to.sessionId) ?? []).find((item) => item.text.includes(mark) || item.added?.includes(mark));
    if (!got) continue; // the message never reached the session's record: nothing to draw
    const at = (byId.get(transfer.from.itemId) ?? left.get(transfer.from.itemId))?.at ?? transfer.at;
    // a summary is of the talk up to the item, and no stretch of it: the line starts at the item as a whole
    const summary = Boolean(transfer.from.summary);
    links.push({
      id: "transfer:" + transfer.id,
      grade: "recorded",
      kind: "transfer",
      from: summary ? { sessionId: transfer.from.sessionId, itemId: transfer.from.itemId, at } : { ...transfer.from, at },
      to: { sessionId: transfer.to.sessionId, at: got.at, itemId: got.id },
      chars: transfer.text.length,
      excerpt: transfer.text.slice(0, 600),
      ...(summary ? { summary: true } : {}),
    });
  }
  return links;
}

/** The pieces that went between a session of this project and one of another: only those that say where their other
 *  end is (a piece whose other end is simply gone is nothing to show). One that came in counts once this project's
 *  record holds its mark; one that went out is listed as sent. */
export function farLinks(transfers: Transfer[], sessions: Session[], items: Item[]): FarLink[] {
  const here = new Set(sessions.map((session) => session.id));
  const out: FarLink[] = [];
  for (const transfer of transfers) {
    const from = here.has(transfer.from.sessionId);
    const to = here.has(transfer.to.sessionId);
    if (from === to) continue;
    const summary = Boolean(transfer.from.summary);
    const told = { id: "far:" + transfer.id, chars: transfer.text.length, excerpt: transfer.text.slice(0, 600), ...(summary ? { summary } : {}) };
    // a summary is of the talk up to its item, and no stretch of it
    const range = summary ? {} : { start: transfer.from.start, end: transfer.from.end };
    if (to && transfer.from.where) {
      const mark = PIECE_MARK + transfer.id + '"';
      const got = items.find((item) => item.kind === "prompt" && item.sessionId === transfer.to.sessionId && (item.text.includes(mark) || item.added?.includes(mark)));
      if (!got) continue;
      const { where, sessionId, itemId } = transfer.from;
      out.push({ ...told, dir: "in", sessionId: got.sessionId, itemId: got.id, at: got.at, other: { ...where, sessionId, itemId, ...range } });
    } else if (from && transfer.to.where) {
      out.push({ ...told, dir: "out", sessionId: transfer.from.sessionId, itemId: transfer.from.itemId, ...range, at: transfer.at, other: { ...transfer.to.where, sessionId: transfer.to.sessionId } });
    }
  }
  return out;
}

const KIND: Record<Origin, LinkKind | null> = { user: null, fork: "fork", spawned: "spawn", subagent: "subagent", side: "side", imported: "import" };

/** How a request Orca wrote to hand a session on to another agent begins: its first line (the one for a new session,
 *  or the one for a chat the saved history goes along with), then the line that says the old session is only read. */
const HANDOFF = ["Continue work from the prior Orca session using the context below.", "The saved chat history below provides context for the new user message that follows it."]
  .map((first) => first + "\nThe prior provider session is read-only context; do not resume or modify it.\n");

/** A path Orca puts in such a request, alone between fences: the record of the session handed on. (When it handed on
 *  a chat of its own, the path is of a copy it saved, which is no session's record, and nothing is drawn.) */
const FENCED_PATH = /^(`{3,})text\n(\/[^\n]+)\n\1$/gm;

/** A line from each session that Orca handed on to another agent, to the request that began the new session. The
 *  new session was given the old one's record to read, so the line is of the whole talk until then, and it leaves
 *  the last thing the old session had said by that time. The record is known by its path, or by the session's id at
 *  the end of the file's name (a Codex thread can be in more than one file). */
export function handoffLinks(sessions: Session[], items: Item[]): Link[] {
  const byRecord = new Map(sessions.flatMap((session) => (session.recordPath ? [[session.recordPath, session] as const] : [])));
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const recordOf = (path: string) => {
    const name = path.slice(path.lastIndexOf("/") + 1).replace(/\.[^.]+$/, ""); // (no node:path: the screen is built from this file too)
    return byRecord.get(path) ?? byId.get(name) ?? byId.get(name.slice(-36));
  };
  const links: Link[] = [];
  for (const prompt of items) {
    if (prompt.kind !== "prompt" || !HANDOFF.some((start) => prompt.text.startsWith(start))) continue;
    const handed = [...prompt.text.matchAll(FENCED_PATH)].map((match) => recordOf(match[2])).find((session) => session && session.id !== prompt.sessionId);
    if (!handed) continue;
    const last = items.findLast((item) => item.sessionId === handed.id && item.at <= prompt.at);
    links.push({
      id: "handoff:" + handed.id + ">" + prompt.id,
      grade: "recorded",
      kind: "handoff",
      from: last ? { sessionId: handed.id, itemId: last.id, at: last.at } : { sessionId: handed.id, at: prompt.at },
      to: { sessionId: prompt.sessionId, itemId: prompt.id, at: prompt.at },
    });
  }
  return links;
}

/** What a fork was given when it was made, as its client's record tells it. turn (Codex): the last turn of the
 *  parent that it keeps. request (Claude Code): the last request it was given, by the id of that request's record. */
export interface Kept { turn?: string; request?: string }

/** For each fork: the request of its parent that it was made before. The fork knows what was said before that
 *  request, and neither it nor what followed: a request said again in other words is such a fork, made before the
 *  request it says again. A fork made after all its parent had said has no such request (until the parent is spoken
 *  to again: that request is then one the fork does not know).
 *  items: every session's, each session's in the order they were said. */
export function forkedBefore(sessions: Session[], items: Item[], kept: Map<string, Kept>): Map<string, string> {
  const bySession = new Map<string, Item[]>();
  for (const item of items) {
    const list = bySession.get(item.sessionId);
    if (list) list.push(item);
    else bySession.set(item.sessionId, [item]);
  }
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const out = new Map<string, string>();
  for (const fork of sessions) {
    const told = fork.origin === "fork" && fork.parentId ? kept.get(fork.id) : undefined;
    const parent = fork.parentId ? byId.get(fork.parentId) : undefined;
    if (!told || !parent) continue;
    const said = bySession.get(parent.id) ?? [];
    let last = -1; // the last of the parent's items that the fork knows
    if (told.turn !== undefined) {
      last = said.findLastIndex((item) => item.turnId === told.turn);
      if (last === -1) continue; // the parent's record does not show that turn: where the fork was made is not known
    } else if (told.request !== undefined) {
      last = said.findIndex((item) => item.kind === "prompt" && item.turnId === told.request);
      // A request that is not the parent's own is one the parent was itself given, as a fork: this fork was made
      // before anything was said in the parent, and knows none of it.
      if (last === -1 && parent.origin !== "fork") continue;
    } else continue;
    const next = said.find((item, at) => at > last && item.kind === "prompt");
    if (next) out.set(fork.id, next.id);
  }
  return out;
}

/** A link from each session's recorded parent to it, at the moment the child began. before: for a fork, the request
 *  of the parent it was made before (forkedBefore). */
export function recordedLinks(sessions: Session[], before: Map<string, string> = new Map()): { links: Link[]; outside: number } {
  const known = new Set(sessions.map((session) => session.id));
  const links: Link[] = [];
  let outside = 0;
  for (const session of sessions) {
    if (!session.parentId) continue;
    if (!known.has(session.parentId)) {
      outside += 1;
      continue;
    }
    const kind = KIND[session.origin] ?? "spawn";
    links.push({
      id: kind + ":" + session.parentId + ">" + session.id,
      grade: "recorded",
      kind,
      from: { sessionId: session.parentId, at: session.startedAt, ...(kind === "fork" && before.has(session.id) ? { itemId: before.get(session.id) } : {}) },
      to: { sessionId: session.id, at: session.startedAt },
    });
  }
  return { links, outside };
}

/** How near in time two changes to a file are made together: a session's own make one touch, two sessions' make a
 *  stretch of changing it at once. */
const HALF_HOUR = 30 * 60 * 1000;

/** Files that more than one session changed. A session's changes to a file within half an hour count as one touch;
 *  two sessions' changes within half an hour of each other are a stretch of changing it at once (close). pathOf: the
 *  path a change is compared by (snapshot.ts gives a file in a linked worktree its place in the repository's main work
 *  tree, so that two worktrees' changes to one file are one file's). */
export function overlaps(items: Item[], project: Project, pathOf: (path: string, item: Item) => string = (path) => path): Overlap[] {
  const byPath = new Map<string, Item[]>();
  for (const item of items) {
    if (item.kind !== "change" || !item.path || scratch(item.path)) continue;
    const path = pathOf(item.path, item);
    const list = byPath.get(path) ?? [];
    list.push(item);
    byPath.set(path, list);
  }
  const out: Overlap[] = [];
  for (const [path, list] of byPath) {
    if (new Set(list.map((item) => item.sessionId)).size < 2) continue;
    list.sort((a, b) => a.at - b.at);
    const touches: Overlap["touches"] = [];
    const lastOf = new Map<string, number>();
    for (const item of list) {
      const before = lastOf.get(item.sessionId);
      if (before === undefined || item.at - before > HALF_HOUR) touches.push({ sessionId: item.sessionId, at: item.at, itemId: item.id });
      lastOf.set(item.sessionId, item.at);
    }
    const close: NonNullable<Overlap["close"]> = [];
    for (let one = 0; one < list.length; one += 1) {
      for (let other = one + 1; other < list.length && list[other].at - list[one].at <= HALF_HOUR; other += 1) {
        if (list[one].sessionId === list[other].sessionId) continue;
        const [a, b] = [list[one].sessionId, list[other].sessionId].sort();
        const stretch = close.findLast((found) => found.a === a && found.b === b);
        if (!stretch || list[one].at - stretch.to > HALF_HOUR) close.push({ a, b, from: list[one].at, to: list[other].at, by: list[other].sessionId });
        else if (list[other].at >= stretch.to) Object.assign(stretch, { to: list[other].at, by: list[other].sessionId });
      }
    }
    const root = project.roots.find((candidate) => under(path, candidate));
    out.push({ path: root ? path.slice(root.length + 1) : path, touches, ...(close.length ? { close } : {}) });
  }
  out.sort((a, b) => new Set(b.touches.map((touch) => touch.sessionId)).size - new Set(a.touches.map((touch) => touch.sessionId)).size || a.path.localeCompare(b.path));
  return out;
}
