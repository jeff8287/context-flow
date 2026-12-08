// Made from packages/web/src/digest.ts by integrations/sync.mjs, with its types taken out. Change that file and run the script, not this copy.
// How much of a lane the drawer shows, by how much room its turns have on the screen. Close enough, every turn and
// what came of it (turns). Further out, only where context went to or came from another session, with the turns
// between two such places drawn as one stretch that says how many turns it holds (moves). Further still, only where
// a session was split off (splits): a fork or a session made from it. A stretch says its number of turns while there
// is room for the words, and says nothing once the splits themselves stand close. Worked out without a page, so that
// it can be tried (test/digest.test.ts).

                                                 

/** Less room than this for a turn, and its lane is drawn by where context moved. */
export const TURN_PX = 14;
/** Less room than this for a place where context moved, and only the splits are drawn. */
export const MOVE_PX = 32;
/** Less room than this for a split, and the stretches between them no longer say how many turns they hold. */
export const SPLIT_PX = 28;

/** How a lane is drawn, from how wide it is on the screen and how many turns and places where context moved are seen in it. */
export function levelOf(width        , turns        , moves        )        {
  if (turns === 0 || width / turns >= TURN_PX) return "turns";
  if (moves === 0 || width / moves >= MOVE_PX) return "moves";
  return "splits";
}

/** The splits stand so close that the stretches between them are left without words. */
export function crowded(width        , splits        )          {
  return splits > 0 && width / splits < SPLIT_PX;
}

                                              
                                                            

/** The turns (in order of time) gathered into runs: a cut (a place where context moved) after a turn began and
 *  before the next begins ends the run there. A turn with a cut in it stays whole, in the run it began in. */
export function runs(turns        , cuts          )        {
  const sorted = [...cuts].sort((a, b) => a - b);
  const out        = [];
  let next = 0;
  for (const turn of turns) {
    let cut = false;
    for (; next < sorted.length && sorted[next] <= turn.a; next += 1) cut = true;
    const run = out[out.length - 1];
    if (run && !cut) {
      run.b = Math.max(run.b, turn.b);
      run.turns += 1;
    } else out.push({ a: turn.a, b: turn.b, turns: 1 });
  }
  return out;
}

/** What a run says of itself in room pixels at 10.5px: '턴 N', or only N, or nothing. */
export function runWords(turns        , room        , quiet         )         {
  if (quiet) return "";
  const long = "턴 " + turns;
  const wide = (text        ) => [...text].reduce((sum, ch) => sum + (ch.charCodeAt(0) < 128 ? 6 : 10.5), 0);
  if (wide(long) + 8 <= room) return long;
  if (wide(String(turns)) + 6 <= room) return String(turns);
  return "";
}
