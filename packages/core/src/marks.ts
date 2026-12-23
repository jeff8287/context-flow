// What the person marks a session with on the screen: a name of their own for it, that it is kept at the top of the
// list, that it is left out of it. A mark is this tool's alone (store.ts keeps them in marks.json): no client's record
// is touched, and the client goes on calling the session what it called it. They are laid over the sessions only where
// a screen is answered; everything else reads the sessions as the records have them.
import type { End, Pin, Place, SentNow, Session, SessionHead, Snapshot, TraceStep } from "./model.ts";
import { marksToChange, readMarks, writeMarks, type Mark } from "./store.ts";
import { oneLine } from "./util.ts";

/** What is to be changed of some sessions' marks. A thing that is not named stays as it is. name: empty takes it away. */
export interface MarkChange { name?: string; pin?: boolean; hide?: boolean }

/** A name as it is kept: on one line, and no longer than a list can show. */
export const nameOf = (text: string) => oneLine(text.replace(/\s+/g, " ").trim(), 80);

/** Change the marks of some sessions, and keep them. A session with nothing marked any more is not kept at all. The
 *  one that is put away is no longer kept at the top, and the other way round: it is one or the other. One that is
 *  pinned again after it was put away stands where it stood among the pinned ones. */
export function mark(sessions: SessionHead[], change: MarkChange, now: number): void {
  const marks = marksToChange();
  for (const session of sessions) {
    const had: Mark = marks[session.id] ?? {};
    const next: Mark = { ...had };
    if (change.name !== undefined) {
      const name = nameOf(change.name);
      if (name && name !== session.title) next.name = name;
      else delete next.name;
    }
    if (change.pin !== undefined) {
      delete next.pinned;
      if (change.pin) {
        next.pinned = had.pinned ?? had.was ?? now;
        delete next.hidden;
      }
    }
    if (change.hide !== undefined) {
      delete next.hidden;
      if (change.hide) {
        next.hidden = had.hidden ?? now;
        next.was = had.pinned ?? had.was;
        delete next.pinned;
      }
    }
    if (!next.hidden || !next.was) delete next.was;
    // (what is said of a pinned one before its project is read; of one put away, for when it is pinned again)
    if (next.pinned || next.was) next.last = { project: session.projectId ?? "", client: session.client, title: session.title, at: session.updatedAt };
    else delete next.last;
    if (next.name || next.pinned || next.hidden) marks[session.id] = next;
    else delete marks[session.id];
  }
  writeMarks(marks);
}

const laid = <T extends SessionHead>(session: T, one: Mark | undefined): T => (one
  ? { ...session, ...(one.name ? { title: one.name, given: session.title } : {}), ...(one.pinned ? { pinned: one.pinned } : {}), ...(one.hidden ? { hidden: true as const } : {}) }
  : session);

/** The sessions as a screen is told of them: with what each is marked with laid over it. The ones given stay as they are. */
export function marked<T extends SessionHead>(sessions: T[]): T[] {
  const marks = readMarks();
  return Object.keys(marks).length ? sessions.map((session) => laid(session, marks[session.id])) : sessions;
}

/** The sessions by the names the person gave them and nothing else of the marks: as they go into a file for others. */
export function called(sessions: Session[]): Session[] {
  const marks = readMarks();
  return sessions.map((session) => (marks[session.id]?.name ? { ...session, title: marks[session.id].name! } : session));
}

/** What became of what was said, with the sessions by the names the person gave them. */
export function calledSent(now: SentNow): SentNow {
  const marks = readMarks();
  return { ...now, sent: now.sent.map((one) => (marks[one.session]?.name ? { ...one, title: marks[one.session].name! } : one)) };
}

/** The titles of sessions that stand elsewhere than on the sessions themselves: at the far end of what went between
 *  projects, and of what waits to go. Each by the name the person gave it, where there is one. */
function renamed(marks: Record<string, Mark>) {
  const place = <T extends Place>(where: T, id: string): T => (marks[id]?.name ? { ...where, title: marks[id].name! } : where);
  const end = <T extends { sessionId: string; where?: Place }>(one: T): T => (one.where && marks[one.sessionId]?.name ? { ...one, where: place(one.where, one.sessionId) } : one);
  // (an end that is of another project says so, though a link's ends in general do not)
  const link = <T extends { from: End; to: End }>(one: T): T => {
    const from = end(one.from as End & { where?: Place });
    const to = end(one.to as End & { where?: Place });
    return from === one.from && to === one.to ? one : { ...one, from, to };
  };
  return { place, end, link };
}

/** A map as a screen is told of it: its sessions with their marks laid over them, and every other place that says what
 *  a session is called by the same name. The one given stays as it is. */
export const markedMap = (snapshot: Snapshot): Snapshot => namedAll(snapshot, marked(snapshot.sessions));
/** The same for a file for others: by name alone, with nothing of how the list is kept. */
export const calledMap = (snapshot: Snapshot): Snapshot => namedAll(snapshot, called(snapshot.sessions));
function namedAll(snapshot: Snapshot, sessions: Session[]): Snapshot {
  const marks = readMarks();
  if (!Object.values(marks).some((one) => one.name)) return { ...snapshot, sessions };
  const { place, end, link } = renamed(marks);
  return {
    ...snapshot,
    sessions,
    links: snapshot.links.map(link),
    waiting: snapshot.waiting.map((one) => ({ ...one, from: end(one.from), to: end(one.to) })),
    ...(snapshot.far ? { far: snapshot.far.map((one) => ({ ...one, other: place(one.other, one.other.sessionId) })) } : {}),
  };
}
/** The way a piece went, its ends by the same names. */
export function namedSteps(steps: TraceStep[]): TraceStep[] {
  const { place, link } = renamed(readMarks());
  return steps.map((step) => ({ ...step, link: link(step.link), ...(step.far ? { far: place(step.far, step.far.sessionId) } : {}) }));
}

/** A marked session that no project has any more, as its mark tells of it. */
export function unread(id: string): SessionHead | undefined {
  const one = readMarks()[id];
  return one && { id, client: one.last?.client ?? "codex", projectId: one.last?.project ?? null, title: one.last?.title ?? one.name ?? "", activity: "idle", updatedAt: one.last?.at ?? 0 };
}

/** The sessions kept at the top of the list, of whatever project, in the order they were put there. read: a session
 *  as it was read last, if its project was read since the server started; the others are told of as they were when
 *  they were pinned. */
export function pins(read: (id: string) => Session | undefined): Pin[] {
  return Object.entries(readMarks())
    .filter(([, one]) => one.pinned && one.last)
    .sort(([, a], [, b]) => a.pinned! - b.pinned!)
    .map(([id, one]) => {
      const now = read(id);
      const last = one.last!;
      const head: SessionHead = now
        ? { id, client: now.client, projectId: now.projectId ?? last.project, title: now.title, activity: now.activity, updatedAt: now.updatedAt, cwd: now.cwd, ...(now.needs ? { needs: now.needs } : {}), ...(now.orca ? { orca: now.orca } : {}) }
        : { id, client: last.client, projectId: last.project, title: last.title, activity: "idle", updatedAt: last.at };
      return laid(head, one) as Pin;
    });
}
