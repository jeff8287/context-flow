// The drawer under the map: the sessions that are on, laid out over time. Secondary to the map, so it starts closed.
// It zooms along time as a video editor's timeline does (axis.ts): Alt/Option and the wheel, or a pinch, about the
// pointer; Shift and the wheel, or a sideways swipe, along time; = and - and \ while the pointer is over it; the
// range bar under it; a drag along the clock. The plain wheel still scrolls it up and down. The names stay put, and
// so does the height of a lane. What is seen is kept as two moments, and kept through drawing again.
// A lane with too little room for its turns is drawn by where context went to or came from another session, the
// turns between two such places one stretch saying how many they are; with less room still, only by where a session
// was split off from it or it from another (digest.ts). Each lane goes by its own room, so a quiet one keeps its turns.
// The white line is the playhead, and the talk in the pane its monitor (playhead.ts): the line stands at the moment of
// what is at the top of the talk's page, and goes along as the talk is read, the drawer turning a page when it goes out
// of sight; dragged by its head, the talk goes along with it. A line of context that moved, pressed, shows in the pane
// what went along it, as on the map.
// Where two lanes changed one file at once (notice.ts), a band in the colour of a warning joins them over that time.
import * as d3 from "d3";
import type { ItemHead, Session } from "../../core/src/model.ts";
import { Axis, cluster, fold, marks, MINUTE, unitFor, type View } from "./axis.ts";
import { crowded, levelOf, runs as runsOf, runWords, type Level } from "./digest.ts";
import { crossingsOf, marksOf, momentsOf, movedOf, SPLIT, stretchesOf } from "./lanework.ts";
import { turn } from "./playhead.ts";
import { act, ago, CLIENT, clock, colorOf, day, el, fit, KIND, LINK, owner, state } from "./state.ts";
import { turnsBySession } from "./turns.ts";

export interface LaneShown { prompt: boolean; answer: boolean; change: boolean; move: boolean; split: boolean; fold: boolean }
const EMPTY_LEGEND: LaneShown = { prompt: false, answer: false, change: false, move: false, split: false, fold: false };
let shownLegend: LaneShown = { ...EMPTY_LEGEND };
/** Which kinds of marks the time drawer currently draws, so the legend explains only what is on screen. */
export const laneLegend = (): LaneShown => shownLegend;
function publishLegend(next: LaneShown) {
  if (JSON.stringify(next) === JSON.stringify(shownLegend)) return;
  shownLegend = next;
  act.legend();
}

const PITCH = 32;
/** Marks or stretches of work nearer than this on the screen are drawn as one. */
const APART = 6;
/** How much a key press zooms. */
const STEP = 1.6;
/** Room under the lanes for the range bar. */
const BAR = 18;

/** What is seen; none: everything. */
let view: View | null = null;
/** What was seen before \ fitted everything, for \ to go back to. */
let before: View | null = null;
/** The right edge is on the latest moment: it stays there as records come in. */
let follow = false;
/** The moment the talk is at (the mark pressed last, or what is at the top of the talk's page), drawn as the white
 *  line: what = and - zoom about when the pointer is elsewhere. */
let cursor: number | null = null;
/** The axis drawn last, for what is done with the pointer and the keys until the next drawing. */
let axis: Axis | null = null;
let over = false;
let pointer: number | null = null;
let wired = false;
let frame = 0;

const redraw = () => {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => { if (state.lanes && state.snap) drawLanes(); });
};

/** Show another stretch of time. */
function show(next: View | null) {
  view = next;
  follow = false;
  if (next && axis) {
    const seen = new Axis(axis.spans, axis.left, axis.room, next);
    follow = !seen.fitted && seen.p0 >= seen.width() - seen.room - 1;
  }
  redraw();
}

/** The white line stands at another moment: the pane is told, for the sessions it lists folded. */
function setCursor(at: number) {
  cursor = at;
  act.moment(at);
}

/** Move the white line where it now is, without drawing the drawer again; drawn again if it is not there to move. */
function placeCursor() {
  const head = el<SVGSVGElement>("lanes").querySelector<SVGGElement>(".lane-playhead");
  if (!head || !axis || cursor === null) return redraw();
  head.setAttribute("transform", "translate(" + axis.x(cursor) + ",0)");
}

/** The talk was moved: the white line goes to the moment of what is at the top of its page, and the drawer turns a
 *  page along time when the line goes out of sight. */
export function readAt(at: number) {
  setCursor(at);
  if (!state.lanes || !axis) return;
  const dx = view ? turn(axis.x(at), axis.left, axis.room) : 0;
  if (dx) show(axis.pan(dx));
  else placeCursor();
}

/** Zoom by a factor about a place in the drawer; with none, about the mark pressed last if it is seen, or the middle. */
function zoomBy(factor: number, x: number | null) {
  if (!axis) return;
  const { left, room } = axis;
  let about = x;
  if (about === null || about < left || about > left + room) {
    const marked = cursor === null ? null : axis.x(cursor);
    about = marked !== null && marked >= left && marked <= left + room ? marked : left + room / 2;
  }
  show(axis.zoom(factor, about));
}

function wire(drawer: HTMLElement, svg: SVGSVGElement) {
  wired = true;
  const place = (event: { clientX: number }) => event.clientX - svg.getBoundingClientRect().left;
  drawer.addEventListener("pointerenter", () => { over = true; });
  drawer.addEventListener("pointerleave", () => { over = false; pointer = null; });
  drawer.addEventListener("pointermove", (event) => { pointer = place(event); });
  drawer.addEventListener("wheel", (event) => {
    if (!axis) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? drawer.clientHeight : 1;
    const dx = event.deltaX * unit;
    const dy = event.deltaY * unit;
    if (event.altKey || event.ctrlKey) {
      // a pinch comes as the wheel with Ctrl, in small steps; a notch of a wheel is a big one
      event.preventDefault();
      zoomBy(Math.exp(-dy * (event.ctrlKey && !event.altKey ? 0.01 : 0.0025)), place(event));
    } else if ((event.shiftKey || Math.abs(dx) > Math.abs(dy)) && !axis.fitted) {
      event.preventDefault();
      show(axis.pan(Math.abs(dx) > Math.abs(dy) ? dx : dy));
    }
  }, { passive: false });
  window.addEventListener("keydown", (event) => {
    if (!state.lanes || !axis || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest?.("input, textarea, select, [contenteditable]")) return;
    if (!over && !drawer.contains(document.activeElement)) return;
    if (event.key === "=" || event.key === "+") zoomBy(STEP, over ? pointer : null);
    else if (event.key === "-" || event.key === "_") zoomBy(1 / STEP, over ? pointer : null);
    else if (event.key === "\\") {
      if (view) { before = view; show(null); }
      else if (before) show(before);
    } else return;
    event.preventDefault();
  });
  // the white line dragged by its head: the talk goes along with it
  let scrubbing = false;
  // a drag along the clock: that stretch fills the drawer
  let from: number | null = null;
  svg.addEventListener("pointerdown", (event) => {
    const x = place(event);
    const y = event.clientY - svg.getBoundingClientRect().top;
    if (!axis || event.button) return;
    if ((event.target as Element).closest?.(".lane-playhead")) {
      scrubbing = true;
      svg.setPointerCapture(event.pointerId);
      event.preventDefault();
      return;
    }
    if (y > 26 || x < axis.left || x > axis.left + axis.room) return;
    from = x;
    svg.setPointerCapture(event.pointerId);
  });
  svg.addEventListener("pointermove", (event) => {
    if (scrubbing && axis) {
      const at = axis.at(Math.min(Math.max(place(event), axis.left), axis.left + axis.room));
      setCursor(at);
      placeCursor();
      act.scrub(at);
      return;
    }
    if (from === null || !axis) return;
    const x = Math.min(Math.max(place(event), axis.left), axis.left + axis.room);
    let pick = svg.querySelector<SVGRectElement>(".lane-pick");
    if (!pick) {
      pick = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      pick.setAttribute("class", "lane-pick");
      svg.append(pick);
    }
    pick.setAttribute("x", String(Math.min(from, x)));
    pick.setAttribute("y", "2");
    pick.setAttribute("width", String(Math.abs(x - from)));
    pick.setAttribute("height", String(Math.max(0, svg.getBoundingClientRect().height - 4)));
  });
  const end = (event: PointerEvent) => {
    scrubbing = false;
    if (from === null || !axis) return;
    const x = Math.min(Math.max(place(event), axis.left), axis.left + axis.room);
    const start = from;
    from = null;
    svg.querySelector(".lane-pick")?.remove();
    if (event.type === "pointerup" && Math.abs(x - start) > APART) show(axis.between(axis.at(start), axis.at(x)));
  };
  svg.addEventListener("pointerup", end);
  svg.addEventListener("pointercancel", end);

  // the range bar: where what is seen lies in the whole; its ends zoom, its middle moves along time
  const bar = document.createElement("div");
  bar.id = "lanes-range";
  bar.hidden = true;
  bar.title = "양 끝을 끌면 확대하고, 가운데를 끌면 옮깁니다. 두 번 누르면 전체를 봅니다";
  bar.innerHTML = '<div class="thumb"><span class="grip a"></span><span class="grip b"></span></div>';
  drawer.append(bar);
  bar.addEventListener("dblclick", () => show(null));
  bar.addEventListener("pointerdown", (event) => {
    if (!axis || event.button) return;
    const start = axis.share();
    const which = (event.target as HTMLElement).closest(".grip.a") ? "a" : (event.target as HTMLElement).closest(".grip.b") ? "b" : (event.target as HTMLElement).closest(".thumb") ? "both" : null;
    if (!which) return;
    event.preventDefault();
    bar.setPointerCapture(event.pointerId);
    const track = bar.getBoundingClientRect();
    const x0 = event.clientX;
    const shown = axis;
    const move = (moved: PointerEvent) => {
      const df = (moved.clientX - x0) / Math.max(1, track.width);
      let a = start.a;
      let b = start.b;
      if (which === "a") a = Math.min(start.a + df, b - 0.01);
      else if (which === "b") b = Math.max(start.b + df, a + 0.01);
      else {
        const shift = Math.min(Math.max(df, -start.a), 1 - start.b);
        a += shift;
        b += shift;
      }
      show(a <= 0.0001 && b >= 0.9999 ? null : { from: shown.atShare(a), to: shown.atShare(b) });
    };
    const done = () => { bar.removeEventListener("pointermove", move); bar.removeEventListener("pointerup", done); bar.removeEventListener("pointercancel", done); };
    bar.addEventListener("pointermove", move);
    bar.addEventListener("pointerup", done);
    bar.addEventListener("pointercancel", done);
  });
}

export function drawLanes() {
  const snap = state.snap!;
  const drawer = el<HTMLElement>("drawer");
  const node = el<SVGSVGElement>("lanes");
  if (!wired) wire(drawer, node);
  const svg = d3.select<SVGSVGElement, unknown>(node);
  svg.selectAll("*").remove();
  const range = el<HTMLElement>("lanes-range");
  const chosen = [...state.on].map((id) => state.sessions.get(id)).filter((session): session is Session => Boolean(session)).sort((a, b) => a.startedAt - b.startedAt);
  const need = 40 + Math.max(1, chosen.length) * PITCH + 10;
  svg.attr("height", need);
  const width = Math.max(320, drawer.getBoundingClientRect().width);
  if (!chosen.length) {
    axis = null;
    range.hidden = true;
    drawer.style.height = Math.min(Math.round(window.innerHeight * 0.42), need) + "px";
    svg.append("text").attr("class", "lane-none").attr("x", width / 2).attr("y", 46).attr("text-anchor", "middle").text("켜 둔 세션이 없습니다");
    publishLegend({ ...EMPTY_LEGEND });
    return;
  }
  const nextLegend: LaneShown = { ...EMPTY_LEGEND };
  const ids = new Set(chosen.map((session) => session.id));
  const heads = snap.items.filter((item) => ids.has(item.sessionId) && item.at);
  // Time with the idle stretches folded: only spans where a shown session did something take up room. A session at
  // work is doing something now.
  const now = Date.now();
  const busy = chosen.some((session) => session.activity === "running");
  const spans = fold(momentsOf(snap.items, chosen, now));
  const left = width < 620 ? 136 : 212;
  const right = width - 22;
  const room = right - left;
  const whole = spans.length ? { from: spans[0].a, to: spans[spans.length - 1].a + spans[spans.length - 1].len } : null;
  // a view of time no longer drawn is let go; a view on the latest stays on it
  if (view && (!whole || view.to < whole.from || view.from > whole.to)) { view = null; follow = false; }
  if (view && follow) view = new Axis(spans, left, room, view).pan(Infinity);
  const X = new Axis(spans, left, room, view);
  if (view && X.fitted) view = null;
  axis = X;
  const x = (at: number) => X.x(at);
  const seen = (at: number, by = 16) => x(at) >= left - by && x(at) <= right + by;

  range.hidden = !view;
  drawer.style.height = Math.min(Math.round(window.innerHeight * 0.42), need + (view ? BAR : 0)) + "px";
  if (view) {
    const share = X.share();
    range.style.marginLeft = left + "px";
    range.style.width = room + "px";
    const thumb = range.querySelector<HTMLElement>(".thumb")!;
    thumb.style.left = share.a * 100 + "%";
    thumb.style.width = Math.max(0.5, (share.b - share.a) * 100) + "%";
  }

  const bottom = 46 + (chosen.length - 1) * PITCH + 14;
  // the names and the rows under the pointer go below what is drawn in time, so that a mark can be pressed
  const rows = svg.append("g");
  svg.append("clipPath").attr("id", "lanes-clip").append("rect").attr("x", left - 4).attr("y", 0).attr("width", room + 12).attr("height", need);
  const plot = svg.append("g").attr("clip-path", "url(#lanes-clip)");

  // the clock: where each span begins, and between, marks in the finest step that leaves room for its words
  const unit = unitFor(X.k);
  const offset = (at: number) => new Date(at).getTimezoneOffset();
  const say = (at: number) => (unit >= 1440 * MINUTE ? day(at) : unit < MINUTE ? clock(at) + ":" + String(new Date(at).getSeconds()).padStart(2, "0") : clock(at));
  let lastDay = "";
  let taken = -100;
  const label = (at: number, start: boolean) => {
    const where = x(at);
    if (where < left - 2 || where > right + 2) return;
    if (!start) plot.append("path").attr("class", "lane-tick").attr("d", "M" + where + " 20 V24");
    const today = day(at);
    const text = today !== lastDay && unit < 1440 * MINUTE ? today + " " + say(at) : say(at);
    const long = text.length * 6.4;
    const spot = Math.min(where, width - 4 - long);
    if (spot < taken + 8) return; // it would run into the label before it; the day is then said by the next one that fits
    svg.append("text").attr("class", "lane-axis" + (today !== lastDay || start ? " day" : "") + (start ? " start" : "")).attr("x", spot).attr("y", 16).text(text);
    lastDay = today;
    taken = spot + long;
  };
  spans.forEach((span, at) => {
    if (at) {
      const fold = x(span.a) - X.fold / 2;
      if (fold > left - 4 && fold < right + 4) {
        nextLegend.fold = true;
        const gapMs = Math.max(0, span.a - (spans[at - 1].a + spans[at - 1].len));
        plot.append("path").attr("class", "lane-fold").attr("d", "M" + fold + " 24 V" + bottom);
        plot.append("path").attr("class", "lane-fold-hit").attr("d", "M" + fold + " 24 V" + bottom)
          .append("title").text(ago(0, gapMs) + " 쉼 · 활동이 없는 구간을 접었습니다");
      }
    }
    label(span.a, true);
    for (const mark of marks(span, unit, offset)) label(mark, false);
  });

  // now, while a session shown is at work, and the mark pressed last
  if (busy && seen(now, 0)) plot.append("path").attr("class", "lane-now").attr("d", "M" + x(now) + " 22 V" + bottom).append("title").text("지금 " + clock(now));
  if (cursor !== null && whole && cursor >= whole.from && cursor <= whole.to && seen(cursor, 0)) {
    const head = plot.append("g").attr("class", "lane-playhead").attr("transform", "translate(" + x(cursor) + ",0)");
    head.append("path").attr("class", "lane-cursor").attr("d", "M0 26 V" + bottom);
    head.append("path").attr("class", "lane-cursor-head").attr("d", "M-5 17 h10 v4 l-5 5 l-5 -5 z")
      .append("title").text("끌면 대화창이 그 시각에 한 말로 넘어갑니다");
  }
  // under the marks, so that a mark on a line of context that moved can still be pressed: where the lines are pressed
  const presses = plot.append("g");
  // two sessions changing one file at once: a band from the one lane to the other, under the marks, over that time
  const together = plot.append("g");
  for (const one of state.graph.atOnce) {
    if (!ids.has(one.a) || !ids.has(one.b) || x(one.to) < left - 16 || x(one.from) > right + 16) continue;
    const [top, low] = [one.a, one.b].map((id) => 46 + chosen.findIndex((session) => session.id === id) * PITCH).sort((p, q) => p - q);
    const titles = [one.a, one.b].map((id) => "‘" + (state.sessions.get(id)?.title ?? "") + "’").join(", ");
    together.append("rect").attr("class", "lane-same" + (one.now ? " now" : "")).attr("x", x(one.from) - 2).attr("y", top - 6)
      .attr("width", Math.max(4, x(one.to) - x(one.from) + 4)).attr("height", low - top + 12).attr("rx", 3)
      .append("title").text("같은 때 고친 파일 · " + one.path + " · " + clock(one.from) + "–" + clock(one.to) + " · " + titles);
  }

  // where context went to or came from another session, by session: the places a lane zoomed out keeps. Each is at the
  // turn the map's dot for it is at (turns.ts): a fork made later from an earlier answer stands at the end of that answer's turn.
  const turns = turnsBySession(snap.items);
  const ownerId = (id: string) => owner(id)?.id;
  const moves = crossingsOf(snap.links, ids, ownerId, turns);
  const levels = new Map<string, Level>();

  for (const session of chosen) {
    const y = 46 + chosen.indexOf(session) * PITCH;
    const color = colorOf(session.id);
    const mine = heads.filter((item) => item.sessionId === session.id).sort((a, b) => a.at - b.at);
    const lane = rows.append("g").attr("class", "lane " + session.activity).attr("data-id", session.id).style("--c", color)
      .on("pointerenter", () => act.hover(session.id)).on("pointerleave", () => act.hover(null));
    lane.append("rect").attr("class", "lane-hit").attr("x", 4).attr("y", y - PITCH / 2 + 1).attr("width", width - 8).attr("height", PITCH - 2).attr("rx", 7);
    const mark = lane.append("g").attr("class", "lane-sw " + session.client);
    if (session.client === "gemini") mark.append("path").attr("d", `M17.5 ${y - 6} L23.5 ${y} L17.5 ${y + 6} L11.5 ${y} Z`);
    else if (session.client === "antigravity") mark.append("path").attr("d", `M17.5 ${y - 6} L23.5 ${y + 5} L11.5 ${y + 5} Z`);
    else if (session.client === "agy") mark.append("path").attr("d", `M11.5 ${y - 5} L23.5 ${y - 5} L17.5 ${y + 6} Z`);
    else if (session.client === "orca") mark.append("path").attr("d", `M14.5 ${y - 5.2} L20.5 ${y - 5.2} L23.5 ${y} L20.5 ${y + 5.2} L14.5 ${y + 5.2} L11.5 ${y} Z`);
    else mark.append("rect").attr("x", 12).attr("y", y - 5.5).attr("width", 11).attr("height", 11).attr("rx", session.client === "codex" ? 5.5 : 3);
    mark.append("title").text(CLIENT[session.client]);
    lane.append("text").attr("class", "lane-title").attr("x", 31).attr("y", y + 4).text(fit(session.title, 12.5, left - 42)).on("click", () => act.openChat(session.id)).append("title").text(session.title);
    if (!mine.length) continue;
    const marked = plot.append("g").attr("class", "lane " + session.activity).attr("data-id", session.id).style("--c", color)
      .on("pointerenter", () => act.hover(session.id)).on("pointerleave", () => act.hover(null));
    marked.append("path").attr("class", "lane-line").attr("d", "M" + x(mine[0].at) + " " + y + " H" + x(mine[mine.length - 1].at));
    // a stretch of work runs from a request to what came of it, until the next request; stretches nearer than a few
    // pixels are one, so that zooming in parts them
    const stretches = stretchesOf(mine);
    // with too little room for its turns, the lane is drawn by where context moved, or only by where it was split (digest.ts)
    const inside = (at: number) => Math.min(Math.max(x(at), left), right);
    const wide = inside(mine[mine.length - 1].at) - inside(mine[0].at);
    const places = moves.get(session.id) ?? [];
    const level = levelOf(wide, stretches.filter((stretch) => seen(stretch.a, 0)).length, places.filter((place) => seen(place.at, 0)).length);
    levels.set(session.id, level);
    if (level !== "turns") {
      const kept = level === "moves" ? places : places.filter((place) => SPLIT.has(place.link.kind));
      const quiet = level === "splits" && crowded(wide, kept.filter((place) => seen(place.at, 0)).length);
      for (const run of runsOf(stretches, kept.map((place) => place.at))) {
        if (x(run.b) < left - 8 || x(run.a) > right + 8) continue;
        const long = Math.max(3, x(run.b) - x(run.a));
        marked.append("rect").attr("class", "lane-work run").attr("x", x(run.a)).attr("y", y - 3).attr("width", long).attr("height", 6).attr("rx", 3)
          .on("click", () => show(X.between(run.a - (run.b - run.a) * 0.08 - 20_000, run.b + (run.b - run.a) * 0.08 + 20_000)))
          .append("title").text("턴 " + run.turns + " · " + clock(run.a) + (run.b - run.a >= MINUTE ? "–" + clock(run.b) : "") + " · 누르면 이 구간을 확대합니다");
        const from = Math.max(x(run.a), left);
        const words = runWords(run.turns, Math.min(x(run.a) + long, right) - from, quiet);
        if (words) marked.append("text").attr("class", "lane-said").attr("x", from).attr("y", y + 14).text(words);
      }
      for (const group of cluster(kept.filter((place) => seen(place.at)), (place) => x(place.at), APART)) {
        const at = x(group[0].at);
        const many = group.length > 1;
        const split = group.some((place) => SPLIT.has(place.link.kind));
        if (split) nextLegend.split = true;
        else nextLegend.move = true;
        const r = many ? 6 : 5;
        const mark = marked.append("path").attr("class", "lane-move" + (split ? " split" : "") + (many ? " many" : ""))
          .attr("d", "M" + at + " " + (y - r) + " l" + r + " " + r + " l" + -r + " " + r + " l" + -r + " " + -r + " z");
        if (many) {
          const a = group[0].at;
          const b = group[group.length - 1].at;
          mark.on("click", () => show(X.between(a - (b - a) * 0.15 - 20_000, b + (b - a) * 0.15 + 20_000)))
            .append("title").text("맥락이 오간 자리 " + group.length + "개 · " + clock(a) + "–" + clock(b) + " · 누르면 이 구간을 확대합니다");
        } else {
          const place = group[0];
          const other = state.sessions.get(place.other)?.title ?? "다른 세션";
          mark.on("click", () => { setCursor(place.at); act.openChat(session.id, place.item, undefined, true); })
            .append("title").text(LINK[place.link.kind] + " · " + clock(place.at) + " · " + (place.out ? "→ " : "← ") + other);
        }
      }
      continue;
    }
    const runs: (typeof stretches)[] = [];
    for (const stretch of stretches) {
      const run = runs[runs.length - 1];
      if (run && x(stretch.a) - x(run[run.length - 1].b) < APART) run.push(stretch);
      else runs.push([stretch]);
    }
    for (const group of runs) {
      const a = group[0].a;
      const b = group[group.length - 1].b;
      if (x(b) < left - 8 || x(a) > right + 8) continue;
      const wide = Math.max(3, x(b) - x(a));
      const bar = marked.append("rect").attr("class", "lane-work").attr("x", x(a)).attr("y", y - 3).attr("width", wide).attr("height", 6).attr("rx", 3);
      bar.append("title").text(clock(a) + (b - a >= MINUTE ? "–" + clock(b) : "") + (group.length > 1 ? " · 요청 " + group.length + "개" : ""));
      // with room, what the stretch was asked to do, as a clip in an editor says its name
      const first = group[0].first;
      const from = Math.max(x(a), left);
      const space = Math.min(x(a) + wide, right) - from - 2;
      if (group.length === 1 && first.kind === "prompt" && space >= 48) {
        const words = fit(first.label, 10.5, space);
        if (words.length > 1) marked.append("text").attr("class", "lane-said").attr("x", from).attr("y", y + 14).text(words);
      }
    }
    // marks nearer than a few pixels are one mark; pressed, it zooms in on them
    const kinds = marksOf(mine);
    for (const [kind, items] of Object.entries(kinds) as [keyof typeof kinds, ItemHead[]][]) {
      for (const group of cluster(items.filter((item) => seen(item.at)), (item) => x(item.at), APART)) {
        nextLegend[kind] = true;
        const at = x(group[0].at);
        const many = group.length > 1;
        let mark: d3.Selection<any, unknown, null, undefined>;
        if (kind === "prompt") mark = marked.append("path").attr("d", "M" + at + " " + (y - 8) + " V" + (y + 8) + (many ? " M" + (at + 3) + " " + (y - 8) + " V" + (y + 8) : ""));
        else if (kind === "answer") mark = marked.append("circle").attr("cx", at).attr("cy", y).attr("r", many ? 4.2 : 3.4);
        else mark = marked.append("path").attr("d", "M" + (at - 2.5) + " " + (y - 13) + " h5 v5 h-5 z" + (many ? " M" + (at - 0.5) + " " + (y - 15) + " h5 v5" : ""));
        mark.attr("class", "lane-mark " + kind + (many ? " many" : ""));
        if (many) {
          const a = group[0].at;
          const b = group[group.length - 1].at;
          mark.on("click", () => show(X.between(a - (b - a) * 0.15 - 20_000, b + (b - a) * 0.15 + 20_000)))
            .append("title").text(KIND[kind] + " " + group.length + "개 · " + clock(a) + "–" + clock(b) + " · 누르면 이 구간을 확대합니다");
        } else {
          const item = group[0];
          mark.on("click", () => { setCursor(item.at); act.openChat(session.id, item.id, undefined, true); })
            .append("title").text(KIND[kind] + " · " + clock(item.at) + " · " + item.label);
        }
      }
    }
  }
  // context that moved, drawn where it arrived in time
  const byId = new Map(chosen.map((session) => [session.id, session]));
  for (const moved of movedOf(snap.links, ids, ownerId)) {
    const link = moved.link;
    const child = byId.get(moved.to)!;
    const parent = byId.get(moved.from)!;
    if (!seen(moved.at)) continue;
    // a lane drawn by its splits only has no place for other context that moved
    if (!SPLIT.has(link.kind) && (levels.get(child.id) === "splits" || levels.get(parent.id) === "splits")) continue;
    const to = 46 + chosen.indexOf(child) * PITCH;
    const from = 46 + chosen.indexOf(parent) * PITCH;
    const at = x(link.to.at);
    const down = to > from ? 1 : -1;
    const found = link.grade === "paste";
    const read = link.grade === "read";
    const look = found ? " found" : read ? " read" : "";
    const note = found
      ? " · 기록에는 없고 글자를 견줘 찾았습니다"
      : read
        ? " · 한 세션이 고친 파일을 다른 세션이 읽었다고 기록에 있습니다. 읽은 것을 썼는지는 모릅니다"
        : "";
    const group = plot.append("g").attr("class", "lane-flow" + look).style("--c", colorOf(parent.id));
    const d = "M" + (at - 12) + " " + (from + down * 4) + " C" + (at - 12) + " " + (from + down * 16) + " " + at + " " + (to - down * 22) + " " + at + " " + (to - down * 12);
    group.append("path").attr("d", d);
    group.append("path").attr("class", "head").attr("d", "M" + at + " " + (to - down * 6) + " l-4.5 " + -down * 7 + " h9 z");
    // pressed, the pane shows what went along it, as a line of the map does
    presses.append("path").attr("class", "lane-press").attr("d", d + " V" + (to - down * 6))
      .on("click", () => { setCursor(link.to.at); act.openEdge(parent.id, child.id); })
      .append("title").text(LINK[link.kind] + " · " + clock(link.to.at) + " · ‘" + parent.title + "’ → ‘" + child.title + "’" + note + " · 누르면 넘어간 것을 봅니다");
  }
  publishLegend(nextLegend);
}
