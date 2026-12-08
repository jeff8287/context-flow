// Made from packages/web/src/axis.ts by integrations/sync.mjs, with its types taken out. Change that file and run the script, not this copy.
// The time axis of the drawer, worked out without a page so that it can be tried (test/axis.test.ts).
// Time where none of the shown sessions did anything for a while is folded: each stretch where something was done
// (a span) takes room for its own length, and between two spans there is a fold of a fixed width on the screen. The
// folds together take at most half the room: with more spans than that leaves room for, each is narrower, so that
// everything still fits. The axis is zoomed as a video editor's timeline is: along time only, the folds keeping their
// width, so that a zoomed view never fills with days nobody worked. What is seen is kept as the moments at its two
// edges (View), not as pixels, so that it outlives a drawing again with other sessions or new records.

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
/** Idle for longer than this between two moments, and the time between is folded. */
export const GAP = 30 * MINUTE;
/** A span is never shorter than this, so that a lone moment has some room. */
export const LEAST = 4 * MINUTE;
/** How wide a fold is on the screen, at every zoom, while the folds take no more than half the room (Axis.fold). */
export const FOLD = 22;
/** The closest the axis goes: a second is this many pixels. */
export const MOST = 40 / SECOND;

                       
                                                               
            
            
                                                                                               
            
                                            
              
 

/** The moments to be shown, gathered into spans with the idle stretches between them left out. */
export function fold(moments          )         {
  const sorted = moments.filter((at) => Number.isFinite(at) && at > 0).sort((a, b) => a - b);
  const spans         = [];
  for (const at of sorted) {
    const last = spans[spans.length - 1];
    if (last && at - last.b <= GAP) last.b = at;
    else spans.push({ a: at, b: at, u: 0, len: 0 });
  }
  let u = 0;
  for (const span of spans) {
    span.u = u;
    span.len = Math.max(span.b - span.a, LEAST);
    u += span.len;
  }
  return spans;
}

/** What is seen of the axis: the moments at its left and right edges. None: everything, fitted to the room. */
                                                  

/** An axis laid out in room pixels (from left), for the spans and what is seen of them. */
export class Axis {
           spans        ;
           left        ;
           room        ;
  /** How wide a fold is on this axis: FOLD, or less when the folds would take more than half the room. */
           fold        ;
  /** Pixels for a millisecond of folded time. */
           k        ;
  /** Where the left edge is, in pixels of the whole axis laid out at k from its beginning. */
           p0        ;
  /** The least k: everything fits the room. */
           fitK        ;

  constructor(spans        , left        , room        , view             ) {
    this.spans = spans;
    this.left = left;
    this.room = Math.max(1, room);
    const folds = Math.max(0, spans.length - 1);
    this.fold = folds ? Math.min(FOLD, this.room / 2 / folds) : FOLD;
    const total = this.total;
    this.fitK = total > 0 ? (this.room - this.fold * folds) / total : 1;
    if (!view || !spans.length) {
      this.k = this.fitK;
      this.p0 = 0;
      return;
    }
    const between = this.spanOf(view.to) - this.spanOf(view.from);
    const length = this.u(view.to) - this.u(view.from);
    const k = length > 0 ? (this.room - this.fold * between) / length : this.fitK;
    this.k = Math.min(MOST, Math.max(this.fitK, Number.isFinite(k) && k > 0 ? k : this.fitK));
    this.p0 = this.clampP0(this.pos(view.from));
  }

  /** The length of all the spans, folded. */
  get total() {
    const last = this.spans[this.spans.length - 1];
    return last ? last.u + last.len : 0;
  }

  /** Whether everything is seen. */
  get fitted() { return this.k <= this.fitK * 1.0001; }

  /** The span a moment falls in or, between two spans, the one after; before them all, the first. */
  spanOf(at        )         {
    let found = 0;
    for (let i = 0; i < this.spans.length; i += 1) if (this.spans[i].a <= at) found = i;
    if (found < this.spans.length - 1 && at > this.spans[found].a + this.spans[found].len) found += 1;
    return found;
  }

  /** A moment on the folded time line. Within a fold, the beginning of the span after it. */
  u(at        )         {
    if (!this.spans.length) return 0;
    const span = this.spans[this.spanOf(at)];
    return span.u + Math.min(Math.max(at - span.a, 0), span.len);
  }

  /** Where a moment is, in pixels of the whole axis laid out at k from its beginning. The end of a span and the
   *  beginning of the next are one point of the folded time line, but a fold apart on the screen: so it goes by the span. */
  pos(at        , k = this.k)         {
    if (!this.spans.length) return 0;
    const i = this.spanOf(at);
    const span = this.spans[i];
    return (span.u + Math.min(Math.max(at - span.a, 0), span.len)) * k + this.fold * i;
  }

  /** How wide the whole axis is at this k. */
  width(k = this.k)         { return this.total * k + this.fold * Math.max(0, this.spans.length - 1); }

          clampP0(p0        , k = this.k)         {
    return Math.min(Math.max(p0, 0), Math.max(0, this.width(k) - this.room));
  }

  /** Where a moment is drawn. */
  x(at        )         { return this.left + this.pos(at) - this.p0; }

  /** The moment drawn at a place (within a fold: the nearer of its two sides). */
  at(x        , k = this.k, p0 = this.p0)         {
    if (!this.spans.length) return 0;
    const p = x - this.left + p0;
    let i = 0;
    for (let j = 0; j < this.spans.length; j += 1) if (this.spans[j].u * k + this.fold * j <= p) i = j;
    const span = this.spans[i];
    const start = span.u * k + this.fold * i;
    const into = (p - start) / k;
    if (into <= span.len) return span.a + Math.max(0, into);
    // in the fold after it
    const next = this.spans[i + 1];
    if (!next) return span.a + span.len;
    const end = start + span.len * k;
    return p - end < this.fold / 2 ? span.a + span.len : next.a;
  }

  /** What is seen at a k and a left edge, as the moments at the two edges; everything seen: none. */
          viewAt(k        , p0        )              {
    if (k <= this.fitK * 1.0001) return null;
    const at = this.clampP0(p0, k);
    return { from: this.at(this.left, k, at), to: this.at(this.left + this.room, k, at) };
  }

  /** The view after zooming by a factor about a place, which stays where it is. */
  zoom(factor        , x        )              {
    const k = Math.min(MOST, Math.max(this.fitK, this.k * factor));
    return this.viewAt(k, this.pos(this.at(x), k) - (x - this.left));
  }

  /** The view after moving along time by some pixels (forward: later). */
  pan(dx        )              { return this.viewAt(this.k, this.p0 + dx); }

  /** The view seen with its two edges at these moments (in either order); too narrow, then as close as the axis goes. */
  between(a        , b        )              {
    const [from, to] = a <= b ? [a, b] : [b, a];
    const length = this.u(to) - this.u(from);
    const folds = this.spanOf(to) - this.spanOf(from);
    const k = Math.min(MOST, Math.max(this.fitK, length > 0 ? (this.room - this.fold * folds) / length : MOST));
    const mid = (this.pos(from, k) + this.pos(to, k)) / 2;
    return this.viewAt(k, mid - this.room / 2);
  }

  /** Where what is seen lies in the whole, as fractions of the whole laid out to fit: for the range bar. */
  share()                           {
    const whole = this.width(this.fitK);
    if (whole <= 0) return { a: 0, b: 1 };
    const fitted = (x        ) => this.pos(this.at(x), this.fitK) / whole;
    return { a: fitted(this.left), b: fitted(this.left + this.room) };
  }

  /** The moment at a fraction of the whole laid out to fit: for the range bar. */
  atShare(f        )         {
    return this.at(this.left + Math.min(Math.max(f, 0), 1) * this.width(this.fitK), this.fitK, 0);
  }
}

/** The steps a clock can be read in, from the finest. */
export const UNITS = [10 * SECOND, 30 * SECOND, MINUTE, 5 * MINUTE, 10 * MINUTE, 30 * MINUTE, 60 * MINUTE, 180 * MINUTE, 360 * MINUTE, 1440 * MINUTE];

/** The finest step whose marks stand at least this many pixels apart at k. */
export function unitFor(k        , apart = 64)         {
  return UNITS.find((unit) => unit * k >= apart) ?? UNITS[UNITS.length - 1];
}

/** The marks of a step within a span, on the local clock (an offset from UTC, in minutes, as Date gives it). */
export function marks(span      , unit        , offset                        )           {
  const out           = [];
  const end = span.a + span.len;
  const local = (at        ) => at - offset(at) * MINUTE;
  let at = Math.ceil(local(span.a) / unit) * unit + offset(span.a) * MINUTE;
  for (let guard = 0; at <= end && guard < 2000; guard += 1, at += unit) if (at > span.a) out.push(at);
  return out;
}

/** Neighbours closer on the screen than so many pixels go together: each group is its first and last place. */
export function cluster   (things     , x                      , apart        )        {
  const groups        = [];
  let last = -Infinity;
  for (const thing of things) {
    const at = x(thing);
    if (groups.length && at - last < apart) groups[groups.length - 1].push(thing);
    else groups.push([thing]);
    last = at;
  }
  return groups;
}
