// The time flow in the panel: the screen's time drawer (packages/web/src/lanes.ts), drawn into the panel's narrow room.
// The Orca panel and the VS Code / Cursor graph tab draw it alike: integrations/sync.mjs copies this file into both.
// What is drawn is worked out by the screen's own modules, copied beside this file by integrations/sync.mjs: the axis
// with idle time folded, a lane's stretches of work and marks, how much of a lane is kept by its room, where context
// crossed between sessions, the white line. It zooms along time only: Alt or Ctrl and the wheel about the pointer,
// = and - (and \\ for everything) while the pointer is over it, or the buttons above it; Shift and the wheel, or a
// sideways swipe, move along time. A press on a mark opens the talk there; a press elsewhere on a lane puts the white
// line there, and the talk goes to what was said by then.
// Left out for the narrow panel: the range bar under the lanes, picking a stretch by dragging along the clock, dragging
// the white line by its head, and the words of what a stretch of work was asked to do.
import { Axis, cluster, fold, marks, MINUTE, unitFor } from "./web/axis.js";
import { crowded, levelOf, runs as runsOf, runWords } from "./web/digest.js";
import { crossingsOf, marksOf, momentsOf, movedOf, SPLIT, stretchesOf } from "./web/lanework.js";
import { turn } from "./web/playhead.js";
import { turnsBySession } from "./web/turns.js";
import { CLIENT, KIND, LINK } from "./web/words.js";

const NS = "http://www.w3.org/2000/svg";
/** A lane's height. */
const PITCH = 26;
/** Where the first lane is, under the clock. */
const TOP = 34;
/** Room on the left for the names. */
const NAMES = 92;
/** Marks or stretches of work nearer than this on the screen are drawn as one. */
const APART = 6;
/** How much a key press or a button zooms. */
export const STEP = 1.6;

let svg = null;
/** What is drawn from (the panel sets it): the sessions shown, by when they began; the items and links of the project;
 *  the session each session's line is drawn on (owner); colours; the sessions on the way of a piece being followed. */
let data = null;
/** What a press does: open(session, item?, at?) opens a talk; moment(at) tells the panel the white line moved. */
let act = null;
/** What is seen (none: everything), and the axis drawn last. */
let view = null;
let axis = null;
/** The white line: the moment the talk is at. */
let cursor = null;
let over = false;
let pointer = null;

const make = (tag, attrs = {}, parent = svg) => {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  parent?.append(node);
  return node;
};
const titled = (node, text) => {
  make("title", {}, node).textContent = text;
  return node;
};
const two = (value) => String(value).padStart(2, "0");
const clock = (at) => { const date = new Date(at); return two(date.getHours()) + ":" + two(date.getMinutes()); };
const day = (at) => { const date = new Date(at); return two(date.getMonth() + 1) + "-" + two(date.getDate()); };
/** Text cut to so many letters, with … where it was cut. */
const cut = (text, most) => ([...text].length > most ? [...text].slice(0, most - 1).join("") + "…" : text);

/** Show another stretch of time (none: everything). */
function show(next) {
  view = next;
  draw();
}

/** Put the white line at a moment, and tell the panel. */
function setCursor(at) {
  cursor = at;
  act.moment(at);
}

/** Zoom by a factor about a place; with none, about the white line if it is seen, or the middle. */
export function zoomBy(factor, x = null) {
  if (!axis) return;
  const { left, room } = axis;
  let about = x;
  if (about === null || about < left || about > left + room) {
    const marked = cursor === null ? null : axis.x(cursor);
    about = marked !== null && marked >= left && marked <= left + room ? marked : left + room / 2;
  }
  show(axis.zoom(factor, about));
}

/** See everything; again, back to what was seen. */
let before = null;
export function fitAll() {
  if (view) { before = view; show(null); }
  else if (before) show(before);
}

/** The talk was moved: the white line goes to the moment of what is at the top of it, and the lanes turn a page along
 *  time when the line goes out of sight. */
export function readAt(at) {
  cursor = at;
  if (!axis) return draw();
  const dx = view ? turn(axis.x(at), axis.left, axis.room) : 0;
  if (dx) show(axis.pan(dx));
  else draw();
}

export const timeAt = () => cursor;

/** Wire the lanes to the pointer and the keys, once. */
export function setTime(node, actions) {
  svg = node;
  act = actions;
  const place = (event) => event.clientX - svg.getBoundingClientRect().left;
  svg.addEventListener("pointerenter", () => { over = true; });
  svg.addEventListener("pointerleave", () => { over = false; pointer = null; });
  svg.addEventListener("pointermove", (event) => { pointer = place(event); });
  svg.addEventListener("wheel", (event) => {
    if (!axis) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? svg.clientHeight : 1;
    const dx = event.deltaX * unit;
    const dy = event.deltaY * unit;
    if (event.altKey || event.ctrlKey) {
      event.preventDefault();
      zoomBy(Math.exp(-dy * (event.ctrlKey && !event.altKey ? 0.01 : 0.0025)), place(event));
    } else if ((event.shiftKey || Math.abs(dx) > Math.abs(dy)) && !axis.fitted) {
      event.preventDefault();
      show(axis.pan(Math.abs(dx) > Math.abs(dy) ? dx : dy));
    }
  }, { passive: false });
  window.addEventListener("keydown", (event) => {
    if (!over || !axis || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target?.closest?.("input, textarea")) return;
    if (event.key === "=" || event.key === "+") zoomBy(STEP, pointer);
    else if (event.key === "-" || event.key === "_") zoomBy(1 / STEP, pointer);
    else if (event.key === "\\") fitAll();
    else return;
    event.preventDefault();
  });
  // a press on a lane, off its marks: the white line goes there, and the talk to what was said by then
  svg.addEventListener("click", (event) => {
    if (!axis || event.defaultPrevented) return;
    const x = place(event);
    if (x < axis.left || x > axis.left + axis.room) return;
    setCursor(axis.at(x));
    draw();
  });
}

/** Draw the lanes from what the panel holds. */
export function drawTime(next) {
  data = next;
  draw();
}

function draw() {
  if (!svg || !data) return;
  svg.textContent = "";
  const shown = data.shown;
  const width = Math.max(240, svg.parentElement.clientWidth);
  const bottom = TOP + Math.max(0, shown.length - 1) * PITCH + 12;
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(bottom + 6));
  if (!shown.length) {
    axis = null;
    make("text", { class: "lane-none", x: width / 2, y: 28, "text-anchor": "middle" }).textContent = "세션이 없습니다";
    return;
  }
  const ids = new Set(shown.map((session) => session.id));
  const now = data.now;
  const busy = shown.some((session) => session.activity === "running");
  const spans = fold(momentsOf(data.items, shown, now));
  const left = NAMES;
  const right = width - 8;
  const room = right - left;
  const whole = spans.length ? { from: spans[0].a, to: spans[spans.length - 1].a + spans[spans.length - 1].len } : null;
  if (view && (!whole || view.to < whole.from || view.from > whole.to)) view = null;
  const X = new Axis(spans, left, room, view);
  if (view && X.fitted) view = null;
  axis = X;
  const x = (at) => X.x(at);
  const seen = (at, by = 16) => x(at) >= left - by && x(at) <= right + by;

  const clip = make("clipPath", { id: "time-clip" });
  make("rect", { x: left - 4, y: 0, width: room + 10, height: bottom + 6 }, clip);
  const plot = make("g", { "clip-path": "url(#time-clip)" });

  // the clock: where each span begins, and between, marks in the finest step that leaves room for its words
  const unit = unitFor(X.k, 56);
  const offset = (at) => new Date(at).getTimezoneOffset();
  const say = (at) => (unit >= 1440 * MINUTE ? day(at) : clock(at));
  let lastDay = "";
  let taken = -100;
  const label = (at, start) => {
    const where = x(at);
    if (where < left - 2 || where > right + 2) return;
    if (!start) make("path", { class: "lane-tick", d: "M" + where + " 18 V22" }, plot);
    const today = day(at);
    const text = today !== lastDay && unit < 1440 * MINUTE ? today + " " + say(at) : say(at);
    const long = text.length * 5.6;
    const spot = Math.min(where, width - 2 - long);
    if (spot < taken + 6) return;
    make("text", { class: "lane-axis" + (start ? " start" : ""), x: spot, y: 13 }).textContent = text;
    lastDay = today;
    taken = spot + long;
  };
  spans.forEach((span, at) => {
    if (at) {
      const folded = x(span.a) - X.fold / 2;
      if (folded > left - 4 && folded < right + 4) titled(make("path", { class: "lane-fold", d: "M" + folded + " 22 V" + bottom }, plot), "30분 넘게 아무도 일하지 않은 시간을 접었습니다");
    }
    label(span.a, true);
    for (const mark of marks(span, unit, offset)) label(mark, false);
  });
  if (busy && seen(now, 0)) titled(make("path", { class: "lane-now", d: "M" + x(now) + " 22 V" + bottom }, plot), "지금 " + clock(now));
  if (cursor !== null && whole && cursor >= whole.from && cursor <= whole.to && seen(cursor, 0)) {
    titled(make("path", { class: "lane-cursor", d: "M" + x(cursor) + " 20 V" + bottom }, plot), clock(cursor) + " · 대화창이 이 시각을 보고 있습니다");
  }

  const turns = turnsBySession(data.items);
  const moves = crossingsOf(data.links, ids, data.owner, turns);
  const levels = new Map();
  const yOf = (id) => TOP + shown.findIndex((session) => session.id === id) * PITCH;
  for (const session of shown) {
    const y = yOf(session.id);
    const lane = make("g", { class: "lane " + session.activity + (data.onWay.has(session.id) ? " way" : "") });
    lane.style.setProperty("--c", data.colour(session.id));
    // the name: its client's shape, as on the map, and what the session is called
    const name = make("g", { class: "lane-name" }, lane);
    if (session.client === "gemini") make("path", { class: "sw", d: `M10 ${y - 5} L15 ${y} L10 ${y + 5} L5 ${y} Z` }, name);
    else if (session.client === "antigravity") make("path", { class: "sw", d: `M10 ${y - 5} L15 ${y + 4} L5 ${y + 4} Z` }, name);
    else if (session.client === "agy") make("path", { class: "sw", d: `M5 ${y - 4} L15 ${y - 4} L10 ${y + 5} Z` }, name);
    else if (session.client === "orca") make("path", { class: "sw", d: `M7.5 ${y - 4.5} L12.5 ${y - 4.5} L15 ${y} L12.5 ${y + 4.5} L7.5 ${y + 4.5} L5 ${y} Z` }, name);
    else make("rect", { class: "sw", x: 5, y: y - 4.5, width: 9, height: 9, rx: session.client === "codex" ? 4.5 : 2 }, name);
    make("text", { class: "lane-title", x: 20, y: y + 4 }, name).textContent = cut(session.title || "(제목 없음)", 9);
    titled(name, session.title + " · " + CLIENT[session.client] + " · 누르면 그 대화를 엽니다");
    name.addEventListener("click", (event) => { event.preventDefault(); act.open(session.id, undefined, cursor ?? undefined); });
    const mine = data.items.filter((item) => item.sessionId === session.id && item.at).sort((a, b) => a.at - b.at);
    if (!mine.length) continue;
    const marked = make("g", { class: "lane " + session.activity + (data.onWay.has(session.id) ? " way" : "") }, plot);
    marked.style.setProperty("--c", data.colour(session.id));
    make("path", { class: "lane-line", d: "M" + x(mine[0].at) + " " + y + " H" + x(mine[mine.length - 1].at) }, marked);
    const stretches = stretchesOf(mine);
    const inside = (at) => Math.min(Math.max(x(at), left), right);
    const wide = inside(mine[mine.length - 1].at) - inside(mine[0].at);
    const places = moves.get(session.id) ?? [];
    const level = levelOf(wide, stretches.filter((stretch) => seen(stretch.a, 0)).length, places.filter((one) => seen(one.at, 0)).length);
    levels.set(session.id, level);
    const press = (node, run) => node.addEventListener("click", (event) => { event.preventDefault(); run(); });
    const zoomTo = (a, b, margin) => show(X.between(a - (b - a) * margin - 20_000, b + (b - a) * margin + 20_000));
    if (level !== "turns") {
      // too little room for its turns: drawn by where context crossed, or only by where it was split (digest.js)
      const kept = level === "moves" ? places : places.filter((one) => SPLIT.has(one.link.kind));
      const quiet = level === "splits" && crowded(wide, kept.filter((one) => seen(one.at, 0)).length);
      for (const run of runsOf(stretches, kept.map((one) => one.at))) {
        if (x(run.b) < left - 8 || x(run.a) > right + 8) continue;
        const long = Math.max(3, x(run.b) - x(run.a));
        const bar = titled(make("rect", { class: "lane-work run", x: x(run.a), y: y - 3, width: long, height: 6, rx: 3 }, marked), "턴 " + run.turns + " · " + clock(run.a) + (run.b - run.a >= MINUTE ? "–" + clock(run.b) : "") + " · 누르면 이 구간을 확대합니다");
        press(bar, () => zoomTo(run.a, run.b, 0.08));
        const from = Math.max(x(run.a), left);
        const words = runWords(run.turns, Math.min(x(run.a) + long, right) - from, quiet);
        if (words) make("text", { class: "lane-said", x: from, y: y + 12 }, marked).textContent = words;
      }
      for (const group of cluster(kept.filter((one) => seen(one.at)), (one) => x(one.at), APART)) {
        const at = x(group[0].at);
        const many = group.length > 1;
        const split = group.some((one) => SPLIT.has(one.link.kind));
        const r = many ? 5.5 : 4.5;
        const mark = make("path", { class: "lane-move" + (split ? " split" : "") + (many ? " many" : ""), d: "M" + at + " " + (y - r) + " l" + r + " " + r + " l" + -r + " " + r + " l" + -r + " " + -r + " z" }, marked);
        if (many) {
          titled(mark, "맥락이 오간 자리 " + group.length + "개 · " + clock(group[0].at) + "–" + clock(group[group.length - 1].at) + " · 누르면 이 구간을 확대합니다");
          press(mark, () => zoomTo(group[0].at, group[group.length - 1].at, 0.15));
        } else {
          const one = group[0];
          titled(mark, LINK[one.link.kind] + " · " + clock(one.at) + " · " + (one.out ? "→ " : "← ") + data.title(one.other));
          press(mark, () => { setCursor(one.at); act.open(session.id, one.item, one.at); });
        }
      }
      continue;
    }
    const runs = [];
    for (const stretch of stretches) {
      const run = runs[runs.length - 1];
      if (run && x(stretch.a) - x(run[run.length - 1].b) < APART) run.push(stretch);
      else runs.push([stretch]);
    }
    for (const group of runs) {
      const a = group[0].a;
      const b = group[group.length - 1].b;
      if (x(b) < left - 8 || x(a) > right + 8) continue;
      titled(make("rect", { class: "lane-work", x: x(a), y: y - 3, width: Math.max(3, x(b) - x(a)), height: 6, rx: 3 }, marked), clock(a) + (b - a >= MINUTE ? "–" + clock(b) : "") + (group.length > 1 ? " · 요청 " + group.length + "개" : ""));
    }
    // marks nearer than a few pixels are one mark; pressed, it zooms in on them
    for (const [kind, items] of Object.entries(marksOf(mine))) {
      for (const group of cluster(items.filter((item) => seen(item.at)), (item) => x(item.at), APART)) {
        const at = x(group[0].at);
        const many = group.length > 1;
        let mark;
        if (kind === "prompt") mark = make("path", { d: "M" + at + " " + (y - 7) + " V" + (y + 7) + (many ? " M" + (at + 3) + " " + (y - 7) + " V" + (y + 7) : "") }, marked);
        else if (kind === "answer") mark = make("circle", { cx: at, cy: y, r: many ? 3.8 : 3 }, marked);
        else mark = make("path", { d: "M" + (at - 2.5) + " " + (y - 12) + " h5 v5 h-5 z" + (many ? " M" + (at - 0.5) + " " + (y - 14) + " h5 v5" : "") }, marked);
        mark.setAttribute("class", "lane-mark " + kind + (many ? " many" : ""));
        if (many) {
          titled(mark, KIND[kind] + " " + group.length + "개 · " + clock(group[0].at) + "–" + clock(group[group.length - 1].at) + " · 누르면 이 구간을 확대합니다");
          press(mark, () => zoomTo(group[0].at, group[group.length - 1].at, 0.15));
        } else {
          const item = group[0];
          titled(mark, KIND[kind] + " · " + clock(item.at) + " · " + item.label);
          press(mark, () => { setCursor(item.at); act.open(session.id, item.id, item.at); });
        }
      }
    }
  }
  // context that moved, drawn where it arrived in time
  for (const moved of movedOf(data.links, ids, data.owner)) {
    if (!seen(moved.at)) continue;
    // a lane drawn by its splits only has no place for other context that moved
    if (!SPLIT.has(moved.link.kind) && (levels.get(moved.to) === "splits" || levels.get(moved.from) === "splits")) continue;
    const to = yOf(moved.to);
    const from = yOf(moved.from);
    const at = x(moved.at);
    const down = to > from ? 1 : -1;
    const group = make("g", { class: "lane-flow" + (moved.link.grade === "paste" ? " paste" : "") }, plot);
    group.style.setProperty("--c", data.colour(moved.from));
    const d = "M" + (at - 10) + " " + (from + down * 4) + " C" + (at - 10) + " " + (from + down * 14) + " " + at + " " + (to - down * 18) + " " + at + " " + (to - down * 10);
    make("path", { d }, group);
    make("path", { class: "head", d: "M" + at + " " + (to - down * 5) + " l-4 " + -down * 6 + " h8 z" }, group);
    const hit = titled(make("path", { class: "lane-press", d: d + " V" + (to - down * 5) }, group), LINK[moved.link.kind] + " · " + clock(moved.at) + " · ‘" + data.title(moved.from) + "’ → ‘" + data.title(moved.to) + "’ · 누르면 받은 자리를 엽니다");
    hit.addEventListener("click", (event) => { event.preventDefault(); setCursor(moved.at); act.open(moved.to, moved.link.to.itemId, moved.at); });
  }
}
