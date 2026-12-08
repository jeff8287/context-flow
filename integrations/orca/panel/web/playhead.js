// Made from packages/web/src/playhead.ts by integrations/sync.mjs, with its types taken out. Change that file and run the script, not this copy.
// The white line of the time drawer and the talk of the pane, kept at one moment, as an editor's playhead and its
// program monitor are: what the talk shows at the top of its page is the moment the line stands at; the line dragged,
// the talk goes to what was said then. Worked out without a page, so that it can be tried (test/playhead.test.ts).

/** A message or a stretch of work in the talk: where it is on the page, and when it was said. */
                                                                

/** The moment the talk is at: what stands at the top of its page (the innermost of what reaches over the top, or else
 *  the first under it). None: nothing with a time is shown. */
export function topOf(rows       , edge        )                {
  let over             = null;
  for (const row of rows) if (row.top <= edge && row.bottom > edge) over = row; // in the order of the page: the last is the innermost
  if (over) return over.at;
  for (const row of rows) if (row.top > edge) return row.at;
  return rows.length ? rows[rows.length - 1].at : null;
}

/** Which of the things said (in the order of the page) the talk goes to for a moment: the last said by then; before
 *  them all, the first. */
export function rowAt                          (rows     , at        )           {
  let found           = null;
  for (const row of rows) if (row.at <= at && (!found || row.at >= found.at)) found = row;
  return found ?? rows[0] ?? null;
}

/** How far the drawer moves along time (in pixels) for the line, at x, to be seen: nothing while it is; past an edge,
 *  as a page is turned: gone out at one edge, it stands a quarter of the room in from the other, with the time it is
 *  heading for ahead of it. */
export function turn(x        , left        , room        )         {
  if (x < left) return x - (left + room * 0.75);
  if (x > left + room) return x - (left + room * 0.25);
  return 0;
}

/** What a session was doing at a moment: the last thing it did by then, unless that was longer ago than gap (it was
 *  idle then). None: it was doing nothing. For the sessions listed folded over the talk. */
export function doingAt                          (things     , at        , gap        )           {
  let found           = null;
  for (const thing of things) if (thing.at <= at && (!found || thing.at >= found.at)) found = thing;
  return found && at - found.at <= gap ? found : null;
}
