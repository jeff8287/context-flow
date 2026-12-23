// What is worth telling the person of, found by setting two readings of the records side by side: a session that was
// at work and has stopped, a session that has come to wait for the person, and two sessions that have come to change
// one file at once. And by setting side by side what the server said twice of what was said from here: that it failed
// is in no record, or looks there like a turn that ended. Nothing of the page in here, so that it can be tried without one.
import type { ItemHead, Sent, Session, Snapshot } from "../../core/src/model.ts";
import { sessionOwner } from "../../core/src/session-colours.ts";

/** done: the session ended a turn and waits for what is said next. approval: it waits to be allowed something.
 *  input: it waits for an answer to a question it put. same-file: it is changing a file that another session is
 *  changing too (body: the file, and the other session). failed: what was said to it from here was not answered, or not
 *  to the end. unsent: what was reserved for it could not be sent. (body of both: why.)
 *  project: the one it is of, when that is not on the map. of: the thing said that it tells of (Sent), if it is of one. */
export interface Notice { kind: "done" | "approval" | "input" | "same-file" | "failed" | "unsent"; sessionId: string; title: string; body: string; project?: string; of?: string }

const SAYS = { done: "끝났습니다", approval: "허용을 기다립니다", input: "질문에 답하기를 기다립니다", "same-file": "같은 파일을 다른 세션도 고치고 있습니다", failed: "보낸 말에 답하지 못했습니다", unsent: "예약한 말을 보내지 못했습니다" } as const;

/** What a notice says under the session's name. */
export const noticeLine = (notice: Notice) => SAYS[notice.kind] + (notice.body ? " · " + notice.body : "");

/** How old the last change of a stretch of changing a file at once may be for the stretch to go on still: as near as
 *  two sessions' changes are to be made at once (links.ts). */
const HALF_HOUR = 30 * 60 * 1000;

/** A stretch of time two sessions changed one file at once (links.ts), between the sessions the map draws: what a
 *  subagent or a side talk changed is its session's. a sorts before b; by: the one that made the last change; path:
 *  as the snapshot gives it. now: it goes on at the reading: its last change is at most half an hour old, and one of
 *  the two is at work. */
export interface AtOnce { a: string; b: string; by: string; path: string; from: number; to: number; now: boolean }

export function atOnceOf(snap: Pick<Snapshot, "madeAt" | "sessions" | "overlaps">): AtOnce[] {
  const byId = new Map(snap.sessions.map((session) => [session.id, session]));
  const out: AtOnce[] = [];
  for (const overlap of snap.overlaps) {
    for (const stretch of overlap.close ?? []) {
      const one = sessionOwner(byId, stretch.a);
      const other = sessionOwner(byId, stretch.b);
      const by = sessionOwner(byId, stretch.by);
      if (!one || !other || !by || one.id === other.id) continue;
      const [a, b] = one.id < other.id ? [one.id, other.id] : [other.id, one.id];
      const working = one.activity === "running" || other.activity === "running";
      out.push({ a, b, by: by.id, path: overlap.path, from: stretch.from, to: stretch.to, now: working && snap.madeAt - stretch.to <= HALF_HOUR });
    }
  }
  return out;
}

/** What has come of what was said from here since it was last heard of. Of a session on the map (here) the readings
 *  themselves tell that it ended or waits, and only what failed is told of from this. What was not known of before (the
 *  screen was just opened) is told of all the same when it has failed since. */
export function noticesOfSent(before: Sent[], after: Sent[], here: (session: string) => boolean): Notice[] {
  const was = new Map(before.map((one) => [one.id, one.state]));
  const out: Notice[] = [];
  for (const one of after) {
    if (was.get(one.id) === one.state || one.seen) continue;
    const off = !here(one.session);
    const kind = one.state === "failed" ? (one.reserved ? "unsent" : "failed") : off && one.state === "asks" ? "approval" : off && one.state === "done" ? "done" : null;
    if (kind) out.push({ kind, sessionId: one.session, title: one.title, body: one.error ?? "", of: one.id, ...(off ? { project: one.project } : {}) });
  }
  return out;
}

/** What changed between two readings that the person would want to be told of. A session's subagents and side talks
 *  are its own business, and an archived session nobody waits for. */
export function noticesOf(before: Pick<Snapshot, "madeAt" | "sessions" | "overlaps">, after: Pick<Snapshot, "madeAt" | "sessions" | "items" | "overlaps" | "sent">): Notice[] {
  const was = new Map(before.sessions.map((session) => [session.id, session]));
  // A turn from here that failed, or that the person stopped, is over too, but it is not at an end to be told of as one
  // that did what was asked: of the first noticesOfSent tells, of the second the person knows. The record may look as if
  // it went on for minutes more. It says nothing of a turn begun since, in whichever program.
  const said = after.sent?.sent ?? [];
  const asked = new Map<string, number>();
  for (const item of after.items) if (item.kind === "prompt") asked.set(item.sessionId, Math.max(item.at, asked.get(item.sessionId) ?? 0));
  const broken = new Set(said.filter((one) => (one.state === "failed" || one.state === "stopped") && one.from !== undefined && (asked.get(one.session) ?? 0) <= one.at).map((one) => one.session));
  // the thing said from here that the turn which ended was begun with, when it was one (not one Orca took: when its turn
  // ends is told by the record alone)
  const begun = (id: string) => said.findLast((one) => one.session === id && one.from !== undefined && (one.state === "running" || one.state === "asks" || (one.state === "done" && one.at >= before.madeAt - 10_000)))?.id;
  const lastAnswer = (id: string) => after.items.findLast((item: ItemHead) => item.sessionId === id && item.kind === "answer")?.label ?? "";
  const waits = (session: Session | undefined) => (session?.activity === "running" ? session.needs : undefined);
  const out: Notice[] = [];
  for (const now of after.sessions) {
    if (now.origin === "subagent" || now.origin === "side" || now.activity === "archived") continue;
    const then = was.get(now.id);
    const needs = waits(now);
    if (needs) {
      // told once, when it begins to wait: not again at every reading while it still does
      if (needs !== waits(then)) out.push({ kind: needs, sessionId: now.id, title: now.title, body: now.nowFile ? now.nowFile.split("/").pop() ?? "" : "" });
      continue;
    }
    if (now.activity === "running") continue;
    // It is not at work. It ended a turn since the last reading if it was at work then, or has answered more since
    // (a short turn can begin and end between two readings); a session not seen before, if it was begun since.
    const ended = then ? then.activity === "running" || now.counts.answers > then.counts.answers : now.startedAt >= before.madeAt && now.counts.answers > 0;
    const of = begun(now.id);
    if (ended && !broken.has(now.id)) out.push({ kind: "done", sessionId: now.id, title: now.title, body: lastAnswer(now.id), ...(of ? { of } : {}) });
  }
  // Two sessions that have come to change a file at once: told once for each stretch of it, of the session that made
  // its last change, naming the file and the other session.
  const going = (one: AtOnce) => one.a + " " + one.b + " " + one.path + " " + one.from;
  const told = new Set(atOnceOf(before).filter((one) => one.now).map(going));
  const titled = new Map(after.sessions.map((session) => [session.id, session.title]));
  for (const one of atOnceOf(after)) {
    if (!one.now || told.has(going(one))) continue;
    told.add(going(one));
    const other = one.by === one.a ? one.b : one.a;
    out.push({ kind: "same-file", sessionId: one.by, title: titled.get(one.by) ?? "", body: one.path.split("/").pop() + " · ‘" + (titled.get(other) ?? "") + "’" });
  }
  return out;
}
