// The conclusions a person marked in what sessions said, and who has which (#128). A conclusion the person said a
// later one of the same session takes the place of is an old one: a session that took in only that may not know the
// new one. Who took in a conclusion is followed as a piece is (trace.ts): along pieces and pastes, onward through
// the sessions they went on to, and into forks made after it was said.
import type { Conclusion, ConclusionView, FarLink, Item, Link, Session } from "./model.ts";
import { emptySession, mainSession } from "./session-colours.ts";
import { tracePiece } from "./trace.ts";

/** Each conclusion of a session on the map, with who has it. The sessions that have none of a conclusion's line are
 *  counted among those at work or waiting for the person, in the project of the session it was said in. */
export function conclusionViews(conclusions: Conclusion[], links: Link[], bodies: Map<string, Item>, sessions: Session[], far: FarLink[] = [], left: Map<string, Item> = new Map()): ConclusionView[] {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  /** The session on the map a session is part of: a subagent or a side talk is part of the one it hangs off. */
  const ownerOf = (id: string): string => {
    let session = byId.get(id);
    for (let guard = 0; session && !mainSession(session) && session.parentId && guard < 8; guard += 1) session = byId.get(session.parentId) ?? session;
    return session?.id ?? id;
  };
  const here = conclusions.filter((one) => byId.has(one.sessionId) && (bodies.has(one.itemId) || left.has(one.itemId)));
  const known = new Map(here.map((one) => [one.id, one]));
  const reached = new Map<string, Set<string>>();
  for (const one of here) {
    const steps = tracePiece({ sessionId: one.sessionId, itemId: one.itemId, start: one.start, end: one.end }, links, bodies, sessions, far, left);
    const own = ownerOf(one.sessionId);
    reached.set(one.id, new Set(steps.filter((step) => step.dir === "onward" && !step.far).map((step) => ownerOf(step.link.to.sessionId)).filter((id) => id !== own)));
  }
  /** The conclusions one takes the place of, the nearest first. */
  const older = (one: Conclusion): Conclusion[] => {
    const out: Conclusion[] = [];
    for (let at = known.get(one.replaces ?? ""); at && !out.includes(at) && at.id !== one.id; at = known.get(at.replaces ?? "")) out.push(at);
    return out;
  };
  const busy = sessions.filter((session) => mainSession(session) && !emptySession(session) && (session.activity === "running" || session.activity === "waiting")).map((session) => session.id);
  return here.map((one) => {
    const got = reached.get(one.id)!;
    const before = new Set(older(one).flatMap((other) => [...reached.get(other.id)!]));
    const own = ownerOf(one.sessionId);
    const project = byId.get(one.sessionId)?.projectId;
    return {
      ...one,
      replacedBy: here.find((other) => other.replaces === one.id)?.id ?? null,
      got: [...got],
      old: [...before].filter((id) => !got.has(id)),
      none: busy.filter((id) => id !== own && byId.get(id)?.projectId === project && !got.has(id) && !before.has(id)),
    };
  });
}
