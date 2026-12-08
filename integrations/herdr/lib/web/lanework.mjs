// Made from packages/web/src/lanework.ts by integrations/sync.mjs, with its types taken out. Change that file and run the script, not this copy.
// What the time drawer draws, worked out without a page: the moments its axis is laid over, a lane's stretches of work
// and marks, where context went to or came from another session, the context that moved between two lanes, and what
// a session was doing at the white line. lanes.ts draws these; the Orca panel and the Herdr pane draw the same, from
// copies integrations/sync.mjs makes of this file (test/lanework.test.ts).
                                                                                 
import { GAP } from "./axis.mjs";
import { doingAt } from "./playhead.mjs";
import { endPlace,           } from "./turns.mjs";
import { KIND } from "./words.mjs";

/** What split a session off: what a lane zoomed out furthest still shows. */
export const SPLIT = new Set              (["fork", "spawn"]);

/** The moments the axis is laid over: what the shown sessions said, when each of them began, and now while one of them
 *  is at work. */
export function momentsOf(items            , shown           , now        )           {
  const ids = new Set(shown.map((session) => session.id));
  const said = items.filter((item) => ids.has(item.sessionId) && item.at).map((item) => item.at);
  return said.concat(shown.map((session) => session.startedAt), shown.some((session) => session.activity === "running") ? [now] : []);
}

/** A stretch of work: a request and what came of it, until the next request. */
                                                                  

/** A lane's stretches of work, from its items in the order of time. */
export function stretchesOf(mine            )            {
  const stretches            = [];
  for (const item of mine) {
    const last = stretches[stretches.length - 1];
    if (last && item.kind !== "prompt") last.b = item.at;
    else stretches.push({ a: item.at, b: item.at, first: item });
  }
  return stretches;
}

/** A lane's marks, by kind: its requests, the answers that ended a turn, and its changes. */
export function marksOf(mine            )                               {
  const kinds                               = { prompt: [], answer: [], change: [] };
  for (const item of mine) if (item.kind !== "answer" || item.final) kinds[item.kind].push(item);
  return kinds;
}

/** Where context went to or came from another session: at the turn the map's dot for it is at (turns.ts), the item
 *  that opens there, and the session at the other end. */
                                                                                                              

/** Each shown session's crossings, in the order of time. owner: the session whose tile (and lane) a session is on. */
export function crossingsOf(links        , ids             , owner                                    , turns                     )                          {
  const out = new Map                    ();
  const put = (id        , one          ) => out.set(id, [...(out.get(id) ?? []), one]);
  for (const link of links) {
    const from = owner(link.from.sessionId);
    const to = owner(link.to.sessionId);
    if (!from || !to || from === to) continue;
    if (ids.has(from)) put(from, { ...endPlace(link, "from", turns.get(from) ?? []), link, other: to, out: true });
    if (ids.has(to)) put(to, { ...endPlace(link, "to", turns.get(to) ?? []), link, other: from, out: false });
  }
  for (const list of out.values()) list.sort((a, b) => a.at - b.at);
  return out;
}

/** Context that moved from one shown lane to another, drawn where it arrived. */
                                                                           

/** The context that moved between shown lanes: what came into a session on its own tile from another one. */
export function movedOf(links        , ids             , owner                                    )          {
  const moved          = [];
  for (const link of links) {
    const to = owner(link.to.sessionId);
    const from = owner(link.from.sessionId);
    if (!to || !from || to === from || link.to.sessionId !== to) continue;
    if (ids.has(to) && ids.has(from)) moved.push({ from, to, at: link.to.at, link });
  }
  return moved;
}

/** What a session was doing at a moment, in a line ('지시 · …'); nothing: it was idle then. */
export function doingWords(items            , sessionId        , at        )         {
  const done = doingAt(items.filter((item) => item.sessionId === sessionId), at, GAP);
  return done ? KIND[done.kind] + " · " + done.label : "";
}
