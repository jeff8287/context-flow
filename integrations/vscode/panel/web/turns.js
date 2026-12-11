// Made from packages/web/src/turns.ts by integrations/sync.mjs, with its types taken out. Change that file and run the script, not this copy.
// Which turn of its session each end of a line is at. A turn is a request and what came after it until the next
// request. The map's dots (map.ts) and the time drawer (lanes.ts) both go by this, so that a line is at the same turn
// in both. Nothing of the page in here, so that it can be tried without one.
// (turnsOf, turnAt and forkTurn follow the rules of jeff8287/context-flow#63, which was not merged.)
                                                              
                                       

                       
                                                                                                                      
            
                                                           
             
                                                    
             
              
                              
                  
 

/** A dot of a tile's column of turns, close up: the turns it stands for (indexes of its session's turns; more than
 *  one when neighbours were put together), and how far it stands from the middle of the column (above it: less than 0). */
                                                    

/** One session's items, in the order of its record, as turns. A turn begins at each request. */
export function turnsOf(items            )         {
  const turns         = [];
  for (const item of items) {
    if (item.kind === "prompt" || !turns.length) turns.push({ n: item.kind === "prompt" ? (turns.at(-1)?.n ?? 0) + 1 : 0, id: item.id, at: item.at, end: item.at, items: [] });
    const turn = turns.at(-1) ;
    turn.items.push(item.id);
    turn.end = Math.max(turn.end, item.at);
  }
  return turns;
}

/** Each session's turns, from the items of all of them (in the order of their records). */
export function turnsBySession(items            )                      {
  const of = new Map                    ();
  for (const item of items) {
    const mine = of.get(item.sessionId);
    if (mine) mine.push(item);
    else of.set(item.sessionId, [item]);
  }
  return new Map([...of].map(([id, mine]) => [id, turnsOf(mine)]));
}

/** Which turn an end of a line is at: the turn that holds the item, or failing that, the last turn begun by then.
 *  -1 when there are no turns. */
export function turnAt(turns        , itemId         , at         )         {
  if (!turns.length) return -1;
  if (itemId) {
    const found = turns.findIndex((turn) => turn.items.includes(itemId));
    if (found !== -1) return found;
  }
  if (at === undefined) return turns.length - 1;
  const before = turns.findLastIndex((turn) => turn.at <= at);
  return before === -1 ? 0 : before;
}

/** The turn of a parent that a fork was made after: the last the fork knows. before: the parent's request the fork
 *  was made before (link.from.itemId). Without it, the last turn begun by the time the fork was. */
export function forkTurn(turns        , before                    , at        )         {
  if (before) {
    const next = turns.findIndex((turn) => turn.items.includes(before));
    if (next !== -1) return Math.max(0, next - 1);
  }
  return turnAt(turns, undefined, at);
}

/** What made a session out of another: its line goes into the new session's first turn. */
const MADE = new Set              (["fork", "spawn", "subagent", "side", "import"]);

/** Which of its session's turns an end of a link is at. turns: the turns of the session the end is drawn on (for a
 *  subagent's end, the session it hangs off: its item is not among them, and the end goes by its time).
 *  A fork leaves the last turn its parent had said before it, and every session made out of another begins at its
 *  first turn. A piece or a paste leaves the turn its item is in and comes into the turn of the request it went with.
 *  An end whose item is not known is at the turn under way at its time. */
export function endTurn(link      , side               , turns        )         {
  if (!turns.length) return -1;
  if (side === "to" && MADE.has(link.kind)) return 0;
  const end = link[side];
  if (side === "from" && link.kind === "fork") return forkTurn(turns, end.itemId, end.at);
  return turnAt(turns, end.itemId, end.at);
}

/** Where an end of a link stands in time, for the drawer: at its own time while that lies in the turn it is at
 *  (endTurn), else at the end of that turn (a fork made later from an earlier answer); and the item it opens, its
 *  own where that is in the turn, else the turn's first. */
export function endPlace(link      , side               , turns        )                                              {
  const end = link[side];
  const turn = endTurn(link, side, turns);
  if (turn === -1) return { turn, at: end.at, item: end.itemId };
  const mine = turns[turn];
  const next = turns[turn + 1];
  const within = (turn === 0 || end.at >= mine.at) && (!next || end.at < next.at);
  return { turn, at: within ? end.at : mine.end, item: end.itemId && mine.items.includes(end.itemId) ? end.itemId : mine.id };
}

/** Which turns a line of the map is at: for each link of the flow, the turn of the session it came from that it left
 *  and the turn of the session it went to that it came into; for each piece set to wait, the turn it leaves (it has
 *  come into none yet). -1 where a session has no turns. turnsBy: each session's turns (turnsBySession). */
export function flowTurns(flow      , turnsBy                     )                                                   {
  const from = turnsBy.get(flow.from) ?? [];
  const to = turnsBy.get(flow.to) ?? [];
  return {
    links: flow.links.map((link) => [endTurn(link, "from", from), endTurn(link, "to", to)]),
    waiting: flow.waiting.map((piece) => turnAt(from, piece.from.itemId, piece.at)),
  };
}

/** The turns of each session that a line of context leaves or comes into, once each and in order: the ones a tile
 *  shows as dots. Only flows draw dots: files two sessions both changed are no context that moved. */
export function turnsWithLines(flows        , turnsBy                     )                        {
  const used = new Map                     ();
  const use = (id        , turn        ) => { if (turn >= 0) used.set(id, (used.get(id) ?? new Set()).add(turn)); };
  for (const flow of flows) {
    const turns = flowTurns(flow, turnsBy);
    for (const [from, to] of turns.links) { use(flow.from, from); use(flow.to, to); }
    for (const from of turns.waiting) use(flow.from, from);
  }
  return new Map([...used].map(([id, turns]) => [id, [...turns].sort((a, b) => a - b)]));
}

/** The turns of a session that context left or came into (indexes of its turns, in order), as dots down a column of
 *  the given room: the same distance apart whatever lies between them, at most `most` apart, about the column's
 *  middle (one dot stands in the middle, where a line meets a tile from further off). Where they do not all fit at
 *  least `least` apart, neighbours are put together into one dot: zoomed further in, `least` is less in the map's
 *  units, and they come apart. */
export function dotsOf(turns          , room        , least        , most        )        {
  const all = [...new Set(turns)].filter((turn) => turn >= 0).sort((a, b) => a - b);
  const fit = Math.max(1, Math.floor(room / least) + 1);
  const count = Math.min(all.length, fit);
  const groups             = [];
  for (let at = 0; at < count; at += 1) groups.push(all.slice(Math.floor((at * all.length) / count), Math.floor(((at + 1) * all.length) / count)));
  const apart = count > 1 ? Math.min(most, room / (count - 1)) : 0;
  return groups.map((group, at) => ({ turns: group, at: (at - (count - 1) / 2) * apart }));
}
