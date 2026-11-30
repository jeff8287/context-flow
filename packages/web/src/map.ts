// How much is shown goes by how far in the map is zoomed. From far off: the sessions by name and state, and the lines
// between them. In between: what each line is (its label), and each session's state in words. Close up: what was
// last asked of a session, and the pieces that went along a line. Letters keep their size on the screen whatever the
// zoom, so that what is shown can be read; it is the room around them that grows.
// The map: the sessions that are switched on, as tiles, and what ties them. Context that moved is a coloured line
// with beads running the way it went; a paste that was only found by matching text is a dashed line; pieces set to
// go and not yet gone are a dotted line with a hollow head; files two sessions both changed are a grey dotted line.
// A tile can be dragged to another place; it stays there (kept for the project) until the map is tidied again.
// With several projects on the map, each has a part of it to itself, framed and named; what went between two
// projects is then a line from one frame into another. Where the tiles stand is worked out in place.ts; a line that
// would run behind a tile is led round the tiles (route.ts).
import * as d3 from "d3";
import type { Session, Step } from "../../core/src/model.ts";
import { bandOf, barOf, BAR_LEAST, CARD, cardBox, cardFor, cardsFit, cardsOf, forkTurn, inWindow, lensDeepest, lensOf, lensOnto, LINK, MARKS_W, matchAgents, nestRows, OPEN_H, opens, roomOf, unlens, rowsOf, TICK, timelineOf, turnAt, turnsBySession, type Card, type Row, type Timeline, type Turn } from "./flow.ts";
import { GX, GY, H, W, layout, placeZones, planZones, zoneOrder, type Frame, type Plan, type Spot, type Zone } from "./place.ts";
import { behind, drawn, field, restsOn, rounded, route, sampled, type Field, type Rect, type Way } from "./route.ts";
import { act, ago, call, CLIENT, clock, colorOf, el, flowLabel, h, ICON, many, owner, projectOf, projectsOn, projName, quietFor, state, stateWord, type Flow } from "./state.ts";

/** Where the person put a tile, by session: it overrides the place the layout gives. Kept for each set of projects.
 *  With one project on the map it is a place on the map. With several, a place within the tile's own project's part
 *  of the map: that part can then grow and push the others along, and no two parts ever overlap. */
let pins = new Map<string, Spot>();
let pinsOf: string | null = null;
/** With several projects on the map: which part each session is in, and how far that part's own places lie from the map's. */
let zoneOf = new Map<string, string>();
let shifts = new Map<string, Spot>();
const shiftOf = (id: string): Spot => shifts.get(zoneOf.get(id) ?? "") ?? { x: 0, y: 0 };
/** Whether a tile is the only one of its project on a map of several: its part of the map is then the tile itself,
 *  and there is nowhere within it to move the tile to. A press on it moves the map, as a press beside it would. */
const lone = (id: string) => shifts.size > 0 && [...zoneOf.values()].filter((zone) => zone === zoneOf.get(id)).length === 1;
/** How the picture is set out, and for what it was worked out: it is worked out again when what is on the map or the window changes, not while a tile is dragged. */
let planned: { key: string; plan: Plan } | null = null;
/** The whole picture as last drawn, on the map. */
let pictured: Frame = { x: 0, y: 0, w: 0, h: 0 };
/** Whether the whole picture lies in the window as the map now stands. */
function inView(): boolean {
  const host = el<HTMLElement>("map");
  const box = host.getBoundingClientRect();
  const view = d3.zoomTransform(host);
  return view.applyX(pictured.x) >= -2 && view.applyY(pictured.y) >= -2 && view.applyX(pictured.x + pictured.w) <= box.width + 2 && view.applyY(pictured.y + pictured.h) <= box.height + 2;
}
/** The tile being dragged, and when one was last let go (the press that moved a tile does not also open its talk). */
let moving: string | null = null;
let movedAt = 0;
const SNAP = 11; // half the board's dot grid
/** Where each tile now on the map stands, as last drawn, and how wide it is (it grows with the session's turns). */
let placed = new Map<string, Spot>();
let widths = new Map<string, number>();
const wideOf = (id: string) => widths.get(id) ?? W;
/** Each session's turns, as last drawn; where they lie along the time it was at work; and how long its bar is. */
let turnsBy = new Map<string, Turn[]>();
let timelines = new Map<string, Timeline>();
let bars = new Map<string, number>();
/** A session's bar as drawn at zoom k: from far off a mark for each turn (or lot of turns); close up, once the room
 *  under its name is tall enough, a card for each, and open ones where a card is large enough. */
/** For a session whose bar is zoomed in on by itself: how far, and about which minute of its work. */
const lensBy = new Map<string, { power: number; focus: number; deepest: number; at: number }>();
/** How wide a bar may be on the screen: the window's width, less a margin. A bar that would be longer as the map is
 *  zoomed in stops there; what lies in it is then looked into with the lens. */
const barRoom = () => Math.max(320, el<HTMLElement>("map").getBoundingClientRect().width - 140);
function barAt(id: string, k: number) {
  const turns = turnsBy.get(id) ?? [];
  const line = timelines.get(id) ?? { spans: [], rests: [], total: 0 };
  const bar = Math.min(bars.get(id) ?? BAR_LEAST, barRoom() / k);
  const lens = lensBy.get(id);
  const place = lensOf(line.total, bar, lens?.power ?? 1, lens?.focus ?? 0);
  const band = bandOf(bar, H, k);
  const near = turns.length > 0 && cardsFit(band.h * k);
  const cards = turns.length ? cardsOf(turns, line, bar, k, near ? CARD : TICK, place) : [];
  const open = (card: Card) => near && opens(card, k, band.h);
  return { turns, line, bar, band, near, cards, open, place, lens };
}

/** The session whose bar a wheel is over: that wheel is for the session (lensWheel), not for the map as a whole. While
 *  a wheel goes on turning (no pause of more than a moment), it stays with the session it began over, even when that
 *  session's bar has moved from under the pointer. */
let wheeling: { id: string; at: number } | null = null;
function barUnder(event: Event): string | null {
  const now = Date.now();
  if (wheeling && now - wheeling.at < 600 && placed.has(wheeling.id)) {
    wheeling.at = now;
    return wheeling.id;
  }
  const id = (event.target as Element).closest?.<HTMLElement>(".tile-flow")?.closest<HTMLElement>(".tile")?.dataset.id;
  wheeling = id && placed.has(id) ? { id, at: now } : null;
  return wheeling?.id ?? null;
}
/** A wheel over a session's bar zooms in on that session and keeps it in the window. Until its bar is as wide as the
 *  window may make it, the map is zoomed about the pointer and then moved so that the bar and its cards stay in the
 *  window; from there on the map stays as it is and the session is zoomed into by itself: the stretch of its work
 *  under the pointer widens and the rest is pressed to either side. Out again, the other way round. The stretch is
 *  chosen where the wheel began and kept while it turns, so that what the person is looking at stays under the pointer. */
function lensWheel(event: WheelEvent) {
  const id = barUnder(event);
  const spot = id ? placed.get(id) : undefined;
  if (!id || !spot || !zoom) return;
  event.preventDefault();
  event.stopPropagation();
  hidePeek();
  const host = el<HTMLElement>("map");
  const view = d3.zoomTransform(host);
  const turn = Math.exp(-event.deltaY * (event.deltaMode ? 0.05 : 0.0025));
  // the map is zoomed until the bar is as wide as the window may make it and close enough for its cards to open
  const near = bandOf(1, H, view.k).h * view.k >= OPEN_H;
  const full = (bars.get(id) ?? 0) * view.k >= barRoom() - 1;
  if (!lensBy.has(id) && !(full && near && turn > 1)) {
    // the map, about the pointer, and then the session back into the window
    const box = host.getBoundingClientRect();
    const k = Math.max(FARTHEST, Math.min(DEEPEST, view.k * turn));
    const px = event.clientX - box.left;
    const py = event.clientY - box.top;
    let x = px - ((px - view.x) / view.k) * k;
    let y = py - ((py - view.y) / view.k) * k;
    const wide = Math.min(bars.get(id) ?? 0, barRoom() / k) * k;
    const left = spot.x * k + x;
    if (left < 40) x += 40 - left;
    else if (left + wide > box.width - 40) x -= Math.min(left - 40, left + wide - (box.width - 40));
    const top = spot.y * k + y;
    const tall = (bandOf(1, H, k).y + bandOf(1, H, k).h) * k;
    if (top < 60) y += 60 - top;
    else if (top + tall > box.height - 50) y -= Math.min(top - 60, top + tall - (box.height - 50));
    d3.select(host).call(zoom.transform, d3.zoomIdentity.translate(x, y).scale(k));
    return;
  }
  const drawn = barAt(id, view.k);
  const x = (event.clientX - host.getBoundingClientRect().left - view.x) / view.k - spot.x;
  const now = Date.now();
  const kept = lensBy.get(id);
  // about the turn nearest the pointer, and no further in than that turn filling the lens
  const onto = kept && now - kept.at < 700 ? { focus: kept.focus, deepest: kept.deepest } : (() => { const near = lensOnto(drawn.line, unlens(drawn.place, drawn.line.total, Math.max(0, Math.min(drawn.bar, x)))); return { focus: near.focus, deepest: lensDeepest(drawn.line.total, near.long) }; })();
  const focus = onto.focus;
  const power = Math.min(onto.deepest, Math.max(1, (kept?.power ?? 1) * turn));
  if (power <= 1.01) lensBy.delete(id);
  else lensBy.set(id, { power, focus, deepest: onto.deepest, at: now });
  cancelAnimationFrame(again);
  again = requestAnimationFrame(() => { if (shown) drawMap(); }); // the cards move, and the lines that meet them
}
/** Back to the whole of a session's bar. */
function lensOff(id: string) {
  if (!lensBy.delete(id)) return;
  drawMap();
}
/** From far off, where the bar runs along the tile's foot (style.css: .tile-flow.ticks). */
const footOf = (k: number) => { const tall = Math.max(4, 7 / k); return { y: H - Math.min(6, 6 / k) - tall, h: tall }; };
/** Where lines meet each session's turns, as last drawn: by turn, the edges of the tile they leave or enter by. The
 *  cards of those turns are marked on that edge. */
let portsBy = new Map<string, Map<number, Set<Side>>>();
type Side = "top" | "bottom" | "left" | "right";
const STEP: Record<Side, [number, number]> = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] };
/** The zoom the lines were last laid out for: where they meet the turns' cards goes by it. */
let linesAt = 1;

/** A tile let go on top of another is moved to the nearest place where it lies on none. */
function settle(id: string) {
  const spot = pins.get(id);
  if (!spot) return;
  // (with several projects on the map: among the tiles of its own project, by their places within that project's part)
  const off = shiftOf(id);
  const others = [...placed].filter(([other]) => other !== id && zoneOf.get(other) === zoneOf.get(id)).map(([other, at]) => ({ x: at.x - off.x, y: at.y - off.y, w: wideOf(other) }));
  const mine = wideOf(id);
  const hits = (x: number, y: number) => others.some((at) => x < at.x + at.w + 10 && at.x < x + mine + 10 && y < at.y + H + 10 && at.y < y + H + 10);
  if (!hits(spot.x, spot.y)) return;
  let best: Spot | null = null;
  let least = Infinity;
  for (let dx = -30; dx <= 30; dx += 1) {
    for (let dy = -30; dy <= 30; dy += 1) {
      const far = Math.hypot(dx, dy);
      if (far >= least) continue;
      const x = spot.x + dx * SNAP * 2;
      const y = spot.y + dy * SNAP * 2;
      if (!hits(x, y)) { best = { x, y }; least = far; }
    }
  }
  if (best) pins.set(id, best);
}

function readPins(project: string) {
  pinsOf = project;
  pins = new Map();
  let kept: unknown = null;
  try {
    kept = JSON.parse(localStorage.getItem("cf-spots:" + project) ?? "null");
  } catch { /* storage may be shut off; the places then last for this page only */ }
  // an exported record opens with its tiles where the person who exported it had put them, until they are moved here
  if (!Array.isArray(kept)) kept = state.bundle?.view.spots ?? [];
  for (const [id, x, y] of kept as unknown[][]) if (typeof id === "string" && Number.isFinite(x) && Number.isFinite(y)) pins.set(id, { x: x as number, y: y as number });
}
/** Where these sessions' tiles were put by hand: [id, x, y] for each that was moved. */
export function spotsOf(ids: string[]): [string, number, number][] {
  return ids.filter((id) => pins.has(id)).map((id) => [id, pins.get(id)!.x, pins.get(id)!.y]);
}
function keepPins() {
  try {
    localStorage.setItem("cf-spots:" + (pinsOf ?? ""), JSON.stringify([...pins].map(([id, spot]) => [id, spot.x, spot.y])));
  } catch { /* as above */ }
}
/** Put every tile back where the layout would have it. */
export function tidyMap() {
  pins.clear();
  keepPins();
  shown = ""; // and fit the picture again
  drawMap();
}

let zoom: d3.ZoomBehavior<HTMLElement, unknown> | null = null;
let fitted = d3.zoomIdentity;
let shown = "";
let again = 0;

/** Light up one session, the lines that touch it and the sessions at their other ends; the rest steps back. */
export function focusMap(id: string | null) {
  const world = el<HTMLElement>("world");
  world.querySelectorAll(".lit").forEach((node) => node.classList.remove("lit"));
  world.classList.remove("focus");
  if (id === null || !state.on.has(id)) return;
  const lit = new Set([id]);
  world.querySelectorAll<HTMLElement>("[data-a]").forEach((node) => {
    const a = node.dataset.a!;
    const others = node.dataset.b!.split(" ");
    if (a !== id && !others.includes(id)) return;
    node.classList.add("lit");
    if (!node.classList.contains("pill")) lit.add(a).add(others[0]); // a label can stand for several lines; the lines say which sessions
  });
  world.querySelectorAll<HTMLElement>(".tile").forEach((node) => node.classList.toggle("lit", lit.has(node.dataset.id!)));
  world.classList.toggle("focus", lit.size > 1); // a session nothing ties has nothing to point at: leave the rest as it is
}

let resting = 0;
function hidePeek() {
  clearTimeout(resting);
  el<HTMLElement>("peek").hidden = true;
}
/** When the pointer rests on a tile: what was last asked of the session, what it is at, and what ties it. The tile itself stays short. */
function peek(session: Session, tile: HTMLElement) {
  clearTimeout(resting);
  resting = window.setTimeout(() => {
    const card = el<HTMLElement>("peek");
    const stage = el<HTMLElement>("stage").getBoundingClientRect();
    const box = tile.getBoundingClientRect();
    card.textContent = "";
    card.style.setProperty("--c", colorOf(session.id));
    card.append(h("b", "peek-title", session.title));
    const items = state.snap!.items;
    let asked = "";
    for (let at = items.length - 1; at >= 0 && !asked; at -= 1) if (items[at].sessionId === session.id && items[at].kind === "prompt") asked = items[at].label;
    if (asked) {
      const row = h("div", "peek-row");
      row.append(h("i", "", "마지막 요청"), asked);
      card.append(row);
    }
    if (session.activity === "running" && (session.needs || quietFor(session, state.snap!.madeAt) >= 2)) {
      const row = h("div", "peek-row");
      const quiet = quietFor(session, state.snap!.madeAt);
      row.append(h("i", "", "지금"), session.needs === "approval" ? "허용을 기다리고 있습니다. 그 세션의 창에서 답해 주세요" + (quiet >= 2 ? " (" + quiet + "분째)" : "") : session.needs ? "질문에 답하기를 기다리고 있습니다" : "작업 중인데 " + quiet + "분째 기록이 없습니다. 오래 걸리는 명령이거나, 허용을 기다리는 중일 수 있습니다");
      card.append(row);
    }
    if (session.activity === "running" && session.nowFile) {
      const row = h("div", "peek-row");
      row.append(h("i", "", "지금 고치는 파일"), session.nowFile.split("/").slice(-2).join("/"));
      card.append(row);
    }
    const name = (id: string) => state.sessions.get(id)?.title ?? "";
    for (const flow of state.graph.flows) {
      if (flow.to !== session.id && flow.from !== session.id) continue;
      const row = h("div", "peek-row");
      row.append(h("i", "", (flow.to === session.id ? "← " : "→ ") + flowLabel(flow)), name(flow.to === session.id ? flow.from : flow.to));
      card.append(row);
    }
    const shares = state.graph.shares.filter((share) => share.a === session.id || share.b === session.id);
    for (const share of shares.slice(0, 3)) {
      const row = h("div", "peek-row");
      row.append(h("i", "", "≈ " + share.files.slice(0, 2).join(", ") + (share.files.length > 2 ? " 외 " + (share.files.length - 2) : "")), name(share.a === session.id ? share.b : share.a));
      card.append(row);
    }
    const kids = state.graph.kids.get(session.id)?.length ?? 0;
    const of = many() ? projectOf(session.id) : undefined;
    card.append(h("div", "peek-foot", [of ? "프로젝트 " + projName(of) : "", session.client === "codex" ? "Codex" : "Claude Code", session.model, "요청 " + session.counts.prompts, "변경 " + session.counts.changes, kids ? "서브에이전트·곁가지 " + kids : ""].filter(Boolean).join(" · ")));
    card.hidden = false;
    // beside the tile where there is room, else under it; never off the map
    const wide = card.offsetWidth;
    const tall = card.offsetHeight;
    let x = box.right - stage.left + 10;
    let y = box.top - stage.top;
    if (x + wide > stage.width - 8) x = box.left - stage.left - wide - 10;
    if (x < 8) {
      // no room at either side: under the tile, or over it when the map ends below
      x = Math.max(8, Math.min(stage.width - wide - 8, box.left - stage.left));
      y = box.bottom - stage.top + 8;
      if (y + tall > stage.height - 8) y = box.top - stage.top - tall - 8;
    }
    card.style.left = x + "px";
    card.style.top = Math.max(8, Math.min(stage.height - tall - 8, y)) + "px";
  }, 380);
}

export function fitMap() {
  if (zoom) d3.select(el<HTMLElement>("map")).transition().duration(220).call(zoom.transform, fitted);
}

/** Below FAR only names and lines are shown; from NEAR on, what was asked and what went along the lines. */
const FAR = 0.75;
const NEAR = 1.35;
/** How wide the list in a label may be, close up: it must fit in the room between two columns. */
const MORE = 64;
const levelOf = (k: number) => (k < FAR ? "far" : k < NEAR ? "mid" : "near");

/** How far in the map can be zoomed: far enough to read one turn of a long session; and how far out: far enough to see
 *  the whole of a session that was at work for days (its bar is as long as the time it took). */
const DEEPEST = 160;
const FARTHEST = 0.02;
/** One step in or out: to the middle of the next level, about the middle of the window. Past the levels, twice as far each step. */
export function stepZoom(dir: 1 | -1) {
  if (!zoom) return;
  const host = el<HTMLElement>("map");
  const k = d3.zoomTransform(host).k;
  const stops = [0.05, 0.15, 0.3, 0.55, 1, 1.6, 3, 6, 12, 24, 48, 96];
  const next = dir > 0 ? stops.find((stop) => stop > k + 0.02) ?? DEEPEST : [...stops].reverse().find((stop) => stop < k - 0.02) ?? FARTHEST;
  d3.select(host).transition().duration(240).call(zoom.scaleTo, next);
}

export function drawMap() {
  const host = el<HTMLElement>("map");
  const world = el<HTMLElement>("world");
  const svg = d3.select<SVGSVGElement, unknown>("#links");
  const sessions = [...state.on].map((id) => state.sessions.get(id)).filter((session): session is Session => Boolean(session));
  el<HTMLElement>("empty").hidden = sessions.length > 0;
  world.querySelectorAll(".tile, .pill, .zone, .zone-name").forEach((node) => node.remove());
  world.classList.remove("focus"); // the tile the pointer was on is gone with the rest, and with it the reason to dim
  hidePeek();
  svg.selectAll("*").remove();
  if (!zoom) {
    zoom = d3.zoom<HTMLElement, unknown>().scaleExtent([FARTHEST, DEEPEST]).on("zoom", (event) => {
      hidePeek();
      // zoom, not a scale: the browser lays the map out again at its size, so that letters are laid out as large as
      // they are seen however far it is zoomed in (scaled, they are laid out a fraction of a pixel high and come out
      // broken). A translation of an element that is zoomed is zoomed with it.
      world.style.zoom = String(event.transform.k);
      world.style.transform = "translate(" + event.transform.x / event.transform.k + "px," + event.transform.y / event.transform.k + "px)";
      world.style.setProperty("--k", String(event.transform.k)); // letters are sized against it, to stay the same on the screen
      laterFlows(); // each tile shows as much of its turns as it now has room for
      const level = levelOf(event.transform.k);
      if (world.dataset.level === level) return;
      const first = !world.dataset.level;
      world.dataset.level = level;
      // labels are other sizes at another level, so where they go is worked out again
      if (!first) { cancelAnimationFrame(again); again = requestAnimationFrame(() => { if (shown) drawMap(); }); }
    });
    // a press on a tile moves that tile, not the map (the wheel still zooms over it)
    zoom.filter((event) => {
      if ((event.ctrlKey && event.type !== "wheel") || event.button) return false;
      if (event.type === "wheel" && barUnder(event)) return false; // a wheel over a session's bar is for that session (lensWheel)
      const tile = event.type === "wheel" ? null : (event.target as Element).closest?.<HTMLElement>(".tile");
      return !tile || lone(tile.dataset.id ?? "");
    });
    d3.select(host).call(zoom).on("dblclick.zoom", null);
    host.addEventListener("wheel", lensWheel, { passive: false });
  }
  if (!sessions.length) { shown = ""; return; }
  const ids = new Set(sessions.map((session) => session.id));
  const flows = state.graph.flows.filter((flow) => ids.has(flow.from) && ids.has(flow.to));
  const shares = state.graph.shares.filter((share) => ids.has(share.a) && ids.has(share.b));
  const box = host.getBoundingClientRect();
  const above = 54;
  const below = 46;
  const zones = many();
  const project = (state.snap?.project.id ?? "").split(",").sort().join(","); // the same projects are the same map, in whatever order they were put on it
  if (pinsOf !== project) readPins(project);
  // (the projects on the map are of it: one put on with no session shown yet changes how the map is set out)
  const key = project + "|" + [...ids].sort().join(",") + "|" + flows.map((flow) => flow.from + ">" + flow.to).sort().join(",") + "|" + shares.length + "|" + Math.round(box.width) + "x" + Math.round(box.height);
  // Each project's part of the map, in the order they stand; with one project, the whole map is the one part.
  const known = new Set(projectsOn().map((one) => one.id));
  const partOf = (session: Session) => (!zones ? "" : session.projectId && known.has(session.projectId) ? session.projectId : projectsOn()[0].id);
  const parts: Zone[] = zones ? zoneOrder(projectsOn().map((one) => ({ id: one.id, sessions: sessions.filter((session) => partOf(session) === one.id) })), flows) : [{ id: "", sessions }];
  // each session along the time it was at work: its tile takes the room of its bar, or of its name when that is longer
  turnsBy = turnsBySession(state.snap!.items);
  timelines = new Map(sessions.map((session) => [session.id, timelineOf(turnsBy.get(session.id) ?? [], session.activity === "running" ? state.snap!.madeAt : undefined)]));
  bars = new Map([...timelines].map(([id, line]) => [id, barOf(line)]));
  widths = new Map([...timelines].map(([id, line]) => [id, roomOf(line)]));
  const wideAs = (session: Session) => wideOf(session.id);
  if (planned?.key !== key) planned = { key, plan: planZones(parts, flows, shares, { w: box.width - 48, h: box.height - above - below - 14 }, wideAs) };
  let spots: Map<string, Spot>;
  let frames = new Map<string, Frame>();
  zoneOf = new Map(sessions.map((session) => [session.id, partOf(session)]));
  if (zones) {
    const set = placeZones(parts, flows, shares, planned.plan, pins, undefined, wideAs);
    spots = set.spots;
    frames = set.frames;
    shifts = set.shift;
  } else {
    spots = layout(sessions, flows, shares, planned.plan.each, wideAs);
    for (const [id, spot] of pins) if (spots.has(id)) spots.set(id, spot);
    shifts = new Map();
  }
  placed = spots;
  el<HTMLElement>("tidy").hidden = ![...pins.keys()].some((id) => ids.has(id));
  // Fit the whole picture in the window; it is set again only when the sessions shown, what ties them, or the window
  // changed, so that a refresh does not undo where the user moved to. (Worked out before the lines are drawn: how
  // wide a label is on the map goes by the zoom.)
  const all = [...spots].map(([id, spot]): Frame => ({ x: spot.x, y: spot.y, w: wideOf(id), h: H })); // a tile may have been dragged up or to the left of where the layout begins
  const bounds = zones ? [...frames.values()].map((frame): Frame => ({ x: frame.x - 4, y: frame.y - 10, w: frame.w + 8, h: frame.h + 14 })) : all; // the frames of the projects, and their names, are part of the picture
  const left = Math.min(...bounds.map((one) => one.x));
  const top = Math.min(...bounds.map((one) => one.y));
  const wide = Math.max(...bounds.map((one) => one.x + one.w)) - left;
  const tall = Math.max(...bounds.map((one) => one.y + one.h)) - top;
  pictured = { x: left, y: top, w: wide, h: tall };
  const fit = Math.max(FARTHEST, Math.min(1, (box.width - 40) / wide, (box.height - above - below) / tall)); // the whole picture: a long session's bar is long
  const free = box.height - above - below - tall * fit;
  fitted = d3.zoomIdentity.translate(Math.max(20, (box.width - wide * fit) / 2) - left * fit, above + Math.max(0, free) * 0.35 - top * fit).scale(fit);
  const scale = key !== shown ? fit : d3.zoomTransform(host).k;
  const level = levelOf(scale);
  const zoomed = Math.max(FAR, scale); // labels are not shown below FAR
  const name = (id: string) => state.sessions.get(id)?.title ?? "";
  const at = (id: string) => { const spot = spots.get(id)!; const w = wideOf(id); return { x: spot.x, y: spot.y, r: spot.x + w, b: spot.y + H, cx: spot.x + w / 2, cy: spot.y + H / 2 }; };
  const short = (text: string, room: number) => { const one = text.replace(/\s+/g, " ").trim(); return one.length > room ? one.slice(0, room - 1) + "…" : one; };
  /** more: what a label says besides, close up (the pieces that went along a line, the files two sessions both changed).
   *  brief: there is no room for the label where it belongs, and it has come down to this mark (a number, or nothing
   *  but a dot or its icon); the label itself shows while the pointer is on it or on a session at one of its ends. */
  const pill = (x: number, y: number, cls: string, color: string, label: string, tip: string, a: string, b: string, icon = "", press?: () => void, more: string[] = [], brief?: string) => {
    const made = h("span", "pill " + cls + (press ? " press" : "") + (brief !== undefined ? " small" : ""));
    if (press) made.onclick = press;
    if (brief !== undefined) {
      const mark = h("span", "pill-short");
      if (icon) mark.innerHTML = icon;
      mark.append(brief);
      made.append(mark);
    }
    const head = h("span", "pill-head");
    if (icon) head.innerHTML = icon;
    head.append(label);
    made.append(head);
    if (more.length) {
      const list = h("span", "pill-more");
      for (const line of more.slice(0, 3)) list.append(h("span", "", line));
      if (more.length > 3) list.append(h("span", "", "외 " + (more.length - 3)));
      made.append(list);
    }
    made.style.left = x + "px";
    made.style.top = y + "px";
    made.style.setProperty("--c", color);
    made.title = tip;
    made.dataset.a = a;
    made.dataset.b = b;
    world.append(made);
  };

  // Labels must not sit on one another. Where each is put is kept, and a label that has more than one place to go
  // takes the first that is free. The labels of shared files have one place only, so they are placed first.
  const taken: { x: number; y: number; w: number; h: number }[] = [];
  /** How much room a label takes on the map: its letters keep their size on the screen, and close up it lists what went along. */
  const size = (label: string, lines = 0, icon = false) => {
    const listed = level === "near" ? Math.min(lines, 3) + (lines > 3 ? 1 : 0) : 0;
    const w = ([...label].reduce((sum, ch) => sum + (ch.charCodeAt(0) < 128 ? 6 : 10.5), 0) + 19 + (icon ? 12 : 0)) / zoomed;
    return { w: listed ? Math.max(w, MORE + 18 / zoomed) : w, h: (20 + (listed ? listed * 13.5 + 7 : 0)) / zoomed };
  };
  /** The room of a label that has come down to a mark. */
  const tiny = (brief: string, icon = false) => ({ w: (Math.max(brief.length * 6.5 + (icon ? 11 : 0), 4) + 9) / zoomed, h: 16 / zoomed });
  /** A place on a curve: t runs from 0 at its beginning to 1 at its end. */
  const onCurve = (curve: number[], t: number): [number, number] => {
    const u = 1 - t;
    const weigh = (p0: number, p1: number, p2: number, p3: number) => u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
    return [weigh(curve[0], curve[2], curve[4], curve[6]), weigh(curve[1], curve[3], curve[5], curve[7])];
  };
  const open = (x: number, y: number, room: { w: number; h: number }) => !taken.some((box) => Math.abs(box.x - x) < (box.w + room.w) / 2 + 4 && Math.abs(box.y - y) < (box.h + room.h) / 2 + 1);
  const tiles = sessions.map((session) => at(session.id));
  // each project's part of the map: what its frame holds
  const areas = [...frames].map(([id, frame]) => ({ id, rect: { x: frame.x, y: frame.y, r: frame.x + frame.w, b: frame.y + frame.h } }));
  // where context went both ways between two sessions, the two lines keep apart
  const both = new Set(flows.map((flow) => flow.from + " " + flow.to));
  const liftOf = (flow: Flow) => (both.has(flow.to + " " + flow.from) ? (flow.from < flow.to ? -11 : 11) : 0);
  // The lines along which a line can be led round the tiles: worked out only when some line needs to be.
  let made: Field | null = null;
  const grid = () => {
    if (!made) {
      const xs: number[] = [];
      const ys: number[] = [];
      const through = (id: string, lift: number) => { const tile = at(id); xs.push(tile.cx + lift); ys.push(tile.cy + lift); };
      for (const flow of flows) { through(flow.from, liftOf(flow)); through(flow.to, liftOf(flow)); }
      for (const share of shares) { through(share.a, 0); through(share.b, 0); }
      made = field(tiles, xs, ys, areas.map((area) => area.rect));
    }
    return made;
  };
  /** The parts of the map the two ends of a line are in: the line keeps out of the others where it can. */
  const homeOf = (one: string, other: string) => areas.flatMap((area, at) => (area.id === zoneOf.get(one) || area.id === zoneOf.get(other) ? [at] : []));
  /** Whether a line drawn through these points must be led another way: it would run behind a tile, or through the part of a project that neither of its ends is in. */
  const astray = (points: [number, number][], one: string, other: string) => {
    if (behind(points, tiles, at(one), at(other))) return true;
    const home = homeOf(one, other);
    return areas.some((area, index) => !home.includes(index) && points.some(([x, y]) => x > area.rect.x && x < area.rect.r && y > area.rect.y && y < area.rect.b));
  };
  // An arrowhead keeps its size on the screen once the map is zoomed in: so does the room the line leaves for it.
  const spike = 10 / Math.max(1, scale);
  const half = 6 / Math.max(1, scale);
  /** An arrowhead whose point is at x, y, coming into a tile by that side. */
  const arrow = (x: number, y: number, side: "left" | "right" | "top" | "bottom") => side === "left" ? "M" + x + " " + y + " l" + -spike + " " + -half + " v" + 2 * half + " z"
    : side === "right" ? "M" + x + " " + y + " l" + spike + " " + -half + " v" + 2 * half + " z"
    : side === "top" ? "M" + x + " " + y + " l" + -half + " " + -spike + " h" + 2 * half + " z" : "M" + x + " " + y + " l" + -half + " " + spike + " h" + 2 * half + " z";
  const headOf = (way: Way, into: Rect) => {
    const [x, y] = way.points[way.points.length - 1];
    return way.into === "left" ? arrow(into.x - 1, y, "left") : way.into === "right" ? arrow(into.r + 1, y, "right") : way.into === "top" ? arrow(x, into.y - 1, "top") : arrow(x, into.b + 1, "bottom");
  };
  const ports = new Map<string, Map<number, Set<Side>>>();
  /** How many lines have left each card by each side so far: each next one keeps a little apart from those before. */
  const leaving = new Map<string, number>();
  /** Where a line meets a session: close up, the card of the turn it is about (or of the lot that turn is in), by the
   *  card's side - a line goes on from the last turn by the right and comes into the first by the left, as the train
   *  would go on, and otherwise leaves or comes in under the card (over it when the other end is above). From far off,
   *  an end of the session's bar. Null when the session has no turns. */
  const port = (id: string, turn: number, other: string, end: "from" | "to"): { x: number; y: number; side: Side } | null => {
    const drawn = barAt(id, scale);
    if (!drawn.turns.length) return null;
    const me = at(id);
    const them = at(other);
    if (!drawn.near) {
      const foot = footOf(scale);
      const y = me.y + foot.y + foot.h / 2;
      const side: Side = end === "from" ? (them.cx >= me.x + drawn.bar / 2 ? "right" : "left") : them.cx < me.x + drawn.bar / 2 ? "left" : "right";
      return { x: side === "right" ? me.x + drawn.bar : me.x, y, side };
    }
    const card = cardFor(drawn.cards, turn);
    const box = card ? cardBox(drawn.cards, turn, drawn.band, scale, drawn.open(card)) : null;
    if (!card || !box) return null;
    const side: Side = end === "to" && card.from === 0 && them.cx < me.x ? "left" : end === "from" && card.to === drawn.turns.length - 1 && them.x > me.x + drawn.bar - 1 ? "right" : them.b <= me.y + 8 ? "top" : "bottom";
    const mine = ports.get(id) ?? new Map<number, Set<Side>>();
    mine.set(card.from, (mine.get(card.from) ?? new Set()).add(side));
    ports.set(id, mine);
    const x = me.x + box.x;
    const y = me.y + box.y;
    return side === "left" ? { x, y: y + box.h / 2, side } : side === "right" ? { x: x + box.w, y: y + box.h / 2, side } : { x: x + box.w / 2, y: side === "top" ? y : y + box.h, side };
  };
  /** A curve from one place to another that leaves and arrives along the given ways (unit steps), and how much it bends. */
  const bent = (p0: [number, number], d0: [number, number], p3: [number, number], d3: [number, number]) => {
    const pull = Math.max(28, Math.hypot(p3[0] - p0[0], p3[1] - p0[1]) / 2.4);
    return [p0[0], p0[1], p0[0] + d0[0] * pull, p0[1] + d0[1] * pull, p3[0] + d3[0] * pull, p3[1] + d3[1] * pull, p3[0], p3[1]];
  };
  /** Whether a label put there would keep off every tile. */
  const clear = (x: number, y: number, room: { w: number; h: number }) => !tiles.some((tile) => x + room.w / 2 > tile.x + 1 && x - room.w / 2 < tile.r - 1 && y + room.h / 2 > tile.y + 1 && y - room.h / 2 < tile.b - 1);
  /** Whether another tile stands between two that are one over the other. */
  const blocked = (a: ReturnType<typeof at>, b: ReturnType<typeof at>) => tiles.some((tile) => tile.cy > Math.min(a.b, b.b) && tile.cy < Math.max(a.y, b.y) && tile.r > Math.min(a.x, b.x) && tile.x < Math.max(a.r, b.r));
  /** One over the other (their widths overlap), with this much room between them from top to bottom. */
  const stacked = (a: ReturnType<typeof at>, b: ReturnType<typeof at>) => a.x < b.r + 12 && b.x < a.r + 12;
  const gap = (a: ReturnType<typeof at>, b: ReturnType<typeof at>) => Math.max(b.y - a.b, a.y - b.b);
  /** The turn in which a session first changed one of the files it shares with another. */
  const touchTurn = (share: { a: string; b: string }, id: string) => {
    let first: { itemId: string; at: number } | undefined;
    for (const overlap of state.snap!.overlaps) {
      const whose = overlap.touches.map((touch) => owner(touch.sessionId)?.id ?? touch.sessionId);
      if (!whose.includes(share.a) || !whose.includes(share.b)) continue;
      overlap.touches.forEach((touch, n) => { if (whose[n] === id && (!first || touch.at < first.at)) first = touch; });
    }
    return turnAt(turnsBy.get(id) ?? [], first?.itemId, first?.at);
  };
  // files two sessions both changed: a dotted line without a head, since it does not say context moved
  const ties = shares.map((share) => {
    let a = at(share.a);
    let b = at(share.b);
    let curve: number[]; // the line when nothing stands in its way
    let mx: number;
    if (stacked(a, b)) {
      if (a.y > b.y) [a, b] = [b, a];
      if (b.y - a.b > 0 && !blocked(a, b)) {
        const mid = (a.b + b.y) / 2;
        curve = [a.cx, a.b + 3, a.cx, mid, b.cx, mid, b.cx, b.y - 3];
        mx = (a.cx + b.cx) / 2;
      } else {
        const out = a.r + 40;
        curve = [a.r + 3, a.cy, out, a.cy, out, b.cy, b.r + 3, b.cy];
        mx = (a.r + 3) / 4 + out * 0.75;
      }
    } else {
      if (a.x > b.x) [a, b] = [b, a];
      const x1 = a.r + 3;
      const x2 = b.x - 3;
      const pull = Math.max(26, (x2 - x1) / 2);
      curve = [x1, a.cy, x1 + pull, a.cy, x2 - pull, b.cy, x2, b.cy];
      mx = (x1 + x2) / 2;
    }
    const label = share.files.length === 1 ? share.files[0] : "파일 " + share.files.length;
    let my = stacked(a, b) && b.y - a.b > 0 && !blocked(a, b) ? (a.b + b.y) / 2 : (a.cy + b.cy) / 2;
    // close up, between the turns that first changed one of the files
    const pa = port(share.a, touchTurn(share, share.a), share.b, "from");
    const pb = port(share.b, touchTurn(share, share.b), share.a, "to");
    if (pa || pb) {
      const end = (one: string, other: string, p: ReturnType<typeof port>): [[number, number], [number, number]] => {
        if (p) return [[p.x + STEP[p.side][0] * 3, p.y + STEP[p.side][1] * 3], STEP[p.side]];
        const me = at(one);
        const right = at(other).cx > me.cx;
        return [[right ? me.r + 3 : me.x - 3, me.cy], [right ? 1 : -1, 0]];
      };
      const [p0, d0] = end(share.a, share.b, pa);
      const [p3, d3] = end(share.b, share.a, pb);
      curve = bent(p0, d0, p3, d3);
      [mx, my] = onCurve(curve, 0.5);
    }
    let d = drawn([curve]);
    let rests: [number, number][] = [[mx, my], ...[0.35, 0.65, 0.25, 0.75].map((t) => onCurve(curve, t))]; // where its label may sit, the best first
    if (!pa && !pb && astray(sampled([curve]), share.a, share.b)) {
      // it would run behind a tile: round the tiles instead
      const way = route(grid(), a, b, { home: homeOf(share.a, share.b) });
      if (way) {
        d = rounded(way.points);
        rests = restsOn(way.points);
      }
    }
    // The label keeps off the tiles and the labels before it; where the whole of it has no room, its icon stands for it.
    const full = size(label, share.files.length > 1 ? share.files.length : 0, true);
    const brief = share.files.length > 1 ? String(share.files.length) : "";
    const small = tiny(brief, true);
    const fits = (room: { w: number; h: number }) => rests.find(([x, y]) => open(x, y, room) && clear(x, y, room));
    let room = full;
    let spot = fits(full);
    if (!spot) { room = small; spot = fits(small) ?? rests.find(([x, y]) => open(x, y, small)) ?? rests[0]; }
    [mx, my] = spot;
    taken.push({ x: mx, y: my, ...room });
    return { share, d, mx, my, label, brief: room === small ? brief : undefined };
  });

  // Context that moved: a line in the colour of the session it came from, an arrowhead where it arrived. The line and
  // its label can be pressed: they open the list of what went along it.
  const fan = d3.group(flows, (flow) => flow.from + " " + flowLabel(flow));
  const said = new Set<string>();
  for (const flow of flows) {
    const a = at(flow.from);
    const b = at(flow.to);
    const color = colorOf(flow.from);
    const label = flowLabel(flow);
    const waits = !flow.links.length; // nothing has gone along it yet
    const found = !waits && flow.links.every((link) => link.grade === "paste"); // nothing recorded: only text that matches
    const look = waits ? " wait" : found ? " found" : "";
    const tip = "‘" + name(flow.from) + "’ → ‘" + name(flow.to) + "’ · " + label + (waits ? " · 받는 세션에 다음 말을 치면 함께 갑니다" : found ? " · 기록에는 없고 글자를 견줘 찾았습니다 · 누르면 근거를 봅니다" : " · 누르면 넘어간 것을 봅니다");
    const lift = liftOf(flow);
    const y1 = a.cy + lift;
    const y2 = b.cy + lift;
    // The turns it is about: those of the first piece that went along it (a fork: the last turn its parent had said)
    const first = [...flow.links].sort((p, q) => p.from.at - q.from.at)[0];
    const waiting = flow.waiting[0];
    const fromTurns = turnsBy.get(flow.from) ?? [];
    const toTurns = turnsBy.get(flow.to) ?? [];
    const fromTurn = first ? (first.kind === "fork" ? forkTurn(fromTurns, first.from.itemId, first.from.at) : turnAt(fromTurns, first.from.itemId, first.from.at)) : turnAt(fromTurns, waiting?.from.itemId, waiting?.at);
    const toTurn = first ? turnAt(toTurns, first.to.itemId, first.to.at) : toTurns.length - 1;
    const pa = port(flow.from, fromTurn, flow.to, "from");
    const pb = port(flow.to, toTurn, flow.from, "to");
    let d: string;
    let head: string;
    let mx: number;
    let places: [number, number][] = []; // where the label may go, the best first
    let bend: number[] = []; // the line when it is one curve: its two ends and the two points that pull it
    let curves: number[][] = []; // the line when it is more than one
    // A line that passes over columns in between must not run behind the tiles there: it takes the nearest gap
    // between their rows, and its label sits in that gap.
    const between = sessions.map((session) => at(session.id)).filter((spot) => spot.x > Math.min(a.x, b.x) + 1 && spot.x < Math.max(a.x, b.x) - 1);
    const hidden = between.some((spot) => spot.y - 8 < Math.max(y1, y2) && spot.b + 8 > Math.min(y1, y2));
    const lane = hidden
      ? between.flatMap((spot) => [spot.y - GY / 2, spot.b + GY / 2]).filter((y) => !between.some((spot) => y > spot.y - 9 && y < spot.b + 9))
          .sort((p, q) => Math.abs(p - y1) + Math.abs(p - y2) - Math.abs(q - y1) - Math.abs(q - y2))[0]
      : undefined;
    const over = stacked(a, b);
    if (pa || pb) {
      // close up: from the card of the turn it left, to the card of the turn it came into
      const right = b.cx >= a.cx;
      const apart = pa ? leaving.get(flow.from + " " + fromTurn + " " + pa.side) ?? 0 : 0;
      if (pa) leaving.set(flow.from + " " + fromTurn + " " + pa.side, apart + 1);
      const shift = (apart % 2 ? -1 : 1) * Math.ceil(apart / 2) * 9 / Math.max(1, scale); // along the card's edge: 0, +9, -9, +18 …
      if (pa && (pa.side === "top" || pa.side === "bottom")) pa.x += shift;
      else if (pa) pa.y += shift;
      const p0: [number, number] = pa ? [pa.x + STEP[pa.side][0] * 2, pa.y + STEP[pa.side][1] * 2] : [right ? a.r + 2 : a.x - 2, y1];
      const d0: [number, number] = pa ? STEP[pa.side] : [right ? 1 : -1, 0];
      const p3: [number, number] = pb ? [pb.x + STEP[pb.side][0] * spike, pb.y + STEP[pb.side][1] * spike] : [right ? b.x - spike : b.r + spike, y2];
      const d3: [number, number] = pb ? STEP[pb.side] : [right ? -1 : 1, 0];
      bend = bent(p0, d0, p3, d3);
      d = drawn([bend]);
      // Out from under (or over) a turn that is not the last, towards a tile beyond the train: it runs along the train
      // first, just clear of it, and turns towards the other end past the train's end, so that it crosses none of the
      // later turns and where it left them is plain to see.
      const barEnd = a.x + (bars.get(flow.from) ?? 0);
      const beyond = b.x > barEnd - 1 ? 1 : b.r < a.x + 1 ? -1 : 0;
      if (pa && (pa.side === "bottom" || pa.side === "top") && beyond) {
        const down = pa.side === "bottom" ? 1 : -1;
        const lane = pa.y + down * (16 + apart * 9) / Math.max(1, scale);
        const turn = 8 / Math.max(1, scale);
        const end = beyond > 0 ? barEnd : a.x;
        curves = [[p0[0], p0[1], p0[0], lane, p0[0], lane, p0[0] + beyond * turn, lane], [p0[0] + beyond * turn, lane, end, lane], bent([end, lane], [beyond, 0], p3, d3)];
        d = drawn(curves);
        bend = curves[2];
        places = [[(p0[0] + end) / 2, lane], ...[0.5, 0.35, 0.65].map((t) => onCurve(curves[2], t))];
      }
      head = pb ? arrow(pb.x + STEP[pb.side][0], pb.y + STEP[pb.side][1], pb.side) : arrow(right ? b.x - 1 : b.r + 1, y2, right ? "left" : "right");
      mx = onCurve(bend, 0.5)[0];
    } else if (over && gap(a, b) >= 40 && !blocked(a, b)) {
      // one over the other with room between them (a tile was moved there): straight down, or up, from the one into the other
      const turn = b.y >= a.b ? 1 : -1;
      const xa = a.cx + lift;
      const xb = b.cx + lift;
      const ya = turn > 0 ? a.b + 2 : a.y - 2;
      const yb = turn > 0 ? b.y - spike : b.b + spike;
      const pull = Math.max(16, Math.abs(yb - ya) / 2);
      d = "M" + xa + " " + ya + " C" + xa + " " + (ya + turn * pull) + " " + xb + " " + (yb - turn * pull) + " " + xb + " " + yb;
      bend = [xa, ya, xa, ya + turn * pull, xb, yb - turn * pull, xb, yb];
      head = arrow(xb, turn > 0 ? b.y - 1 : b.b + 1, turn > 0 ? "top" : "bottom");
      mx = (xa + xb) / 2;
    } else if (!over && b.x > a.x) {
      const x1 = a.r + 2;
      const x2 = b.x - spike;
      const pull = Math.max(26, (x2 - x1) / 2);
      d = "M" + x1 + " " + y1 + " C" + (x1 + pull) + " " + y1 + " " + (x2 - pull) + " " + y2 + " " + x2 + " " + y2;
      bend = [x1, y1, x1 + pull, y1, x2 - pull, y2, x2, y2];
      if (lane !== undefined) {
        const turn = GX - 4; // each bend stays inside the room between two columns
        curves = [[x1, y1, x1 + turn * 0.6, y1, x1 + turn * 0.4, lane, x1 + turn, lane], [x1 + turn, lane, x2 - turn, lane], [x2 - turn, lane, x2 - turn * 0.4, lane, x2 - turn * 0.6, y2, x2, y2]];
        d = drawn(curves);
        places = [[(x1 + x2) / 2, lane], [x2 - turn / 2, (lane + y2) / 2], [x1 + turn / 2, (y1 + lane) / 2]];
      }
      head = arrow(b.x - 1, y2, "left");
      mx = (x1 + x2) / 2;
    } else if (!over && b.x < a.x) {
      // back to the left: out of the left side, in at the right side
      const x1 = a.x - 2;
      const x2 = b.r + spike;
      const pull = Math.max(26, (x1 - x2) / 2);
      d = "M" + x1 + " " + y1 + " C" + (x1 - pull) + " " + y1 + " " + (x2 + pull) + " " + y2 + " " + x2 + " " + y2;
      bend = [x1, y1, x1 - pull, y1, x2 + pull, y2, x2, y2];
      if (lane !== undefined) {
        const turn = GX - 4;
        curves = [[x1, y1, x1 - turn * 0.6, y1, x1 - turn * 0.4, lane, x1 - turn, lane], [x1 - turn, lane, x2 + turn, lane], [x2 + turn, lane, x2 + turn * 0.4, lane, x2 + turn * 0.6, y2, x2, y2]];
        d = drawn(curves);
        places = [[(x1 + x2) / 2, lane], [x2 + turn / 2, (lane + y2) / 2], [x1 - turn / 2, (y1 + lane) / 2]];
      }
      head = arrow(b.r + 1, y2, "right");
      mx = (x1 + x2) / 2;
    } else {
      // The same column, or one over the other with no room between: out to one side and in again. To the right,
      // unless tiles stand close on that side and none on the left: beside a column of tiles is where the lines
      // and the labels between the columns are.
      const upper = Math.min(a.y, b.y);
      const lower = Math.max(a.b, b.b);
      const beside = (from: number, to: number) => tiles.filter((tile) => tile.b > upper && tile.y < lower && tile.r > from && tile.x < to).length;
      const rightmost = Math.max(a.r, b.r);
      const leftmost = Math.min(a.x, b.x);
      if (beside(leftmost - 100, leftmost - 1) < beside(rightmost + 1, rightmost + 100)) {
        const x1 = a.x - 2;
        const x2 = b.x - spike;
        const out = leftmost - 56;
        bend = [x1, y1, out, y1, out, y2, x2, y2];
        head = arrow(b.x - 1, y2, "left");
        mx = (x1 + x2) / 8 + out * 0.75;
      } else {
        const x1 = a.r + 2;
        const x2 = b.r + spike;
        const out = rightmost + 56;
        bend = [x1, y1, out, y1, out, y2, x2, y2];
        head = arrow(b.r + 1, y2, "right");
        mx = (x1 + x2) / 8 + out * 0.75;
      }
      d = drawn([bend]);
    }
    // Drawn so, the line may still run behind a tile (a tile that was moved; a session of another project; a row that
    // has no gap where the line needs one), or through the part of a project it has nothing to do with. It is then
    // led round the tiles, at right angles, and its label sits on it.
    if (!pa && !pb && astray(sampled(curves.length ? curves : [bend]), flow.from, flow.to)) {
      const way = route(grid(), a, b, { lift, head: true, tip: spike, home: homeOf(flow.from, flow.to) });
      if (way) {
        d = rounded(way.points);
        head = headOf(way, b);
        places = restsOn(way.points);
      }
    }
    if (!places.length) places = [0.5, 0.4, 0.6, 0.3, 0.7, 0.22, 0.78].map((t) => onCurve(bend, t)); // along the curve: its middle first, then further and further towards either end
    const group = svg.append("g").attr("class", "link" + look).attr("data-a", flow.from).attr("data-b", flow.to).style("--c", color);
    group.append("path").attr("class", "pipe").attr("d", d);
    if (!look) group.append("path").attr("class", "beads").attr("d", d);
    group.append("path").attr("class", "head").attr("d", head);
    group.append("path").attr("class", "press").attr("d", d).on("click", () => act.openEdge(flow.from, flow.to)).append("title").text(tip);
    // Several sessions that came out of the same one the same way share one label, where the lines leave it.
    const together = fan.get(flow.from + " " + label)!;
    const plain = together.every((one) => !one.waiting.length && one.links.every((link) => link.kind !== "transfer" && link.kind !== "paste") && at(one.to).x > a.x + 1);
    if (together.length > 1 && plain) {
      if (said.has(flow.from + " " + label)) continue;
      said.add(flow.from + " " + label);
      taken.push({ x: a.r + 36, y: a.cy, ...size(label) });
      pill(a.r + 36, a.cy, "flow", color, label, "‘" + name(flow.from) + "’에서 " + together.length + "개 세션으로 · " + label, flow.from, together.map((one) => one.to).join(" "), "", () => act.openEdge(flow.from, null));
    } else {
      const went = [...flow.links.filter((link) => link.kind === "transfer" || link.kind === "paste").map((link) => link.excerpt ?? ""), ...flow.waiting.map((piece) => piece.excerpt)].filter(Boolean);
      // A label stays on its own line (off it, nobody could tell whose it is) and keeps off the other labels and off
      // the tiles. Where there is no room for that, what it lists gives way first; then the label comes down to a
      // mark (how many pieces went, or a bare dot) that says the rest when the pointer is on it. Only a mark may
      // touch a tile, and it is put on another label only when its line has no free place at all.
      const full = size(label, went.length);
      const bare = size(label, 0);
      const count = flow.links.filter((link) => link.kind === "transfer" || link.kind === "paste").length + flow.waiting.length;
      const brief = count ? String(count) : "";
      const small = tiny(brief);
      const fits = (room: { w: number; h: number }, strict: boolean) => places.find(([x, y]) => open(x, y, room) && (!strict || clear(x, y, room)));
      let room = full;
      let spot = fits(full, true);
      if (!spot) { room = bare; spot = fits(bare, true); }
      if (!spot) { room = small; spot = fits(small, true) ?? fits(small, false) ?? places[0]; }
      const [px, py] = spot;
      taken.push({ x: px, y: py, ...room });
      pill(px, py, "flow" + look, color, label, tip, flow.from, flow.to, "", () => act.openEdge(flow.from, flow.to), room === full ? went.map((text) => "“" + short(text, 24) + "”") : [], room === small ? brief : undefined);
    }
  }
  for (const tie of ties) {
    svg.append("path").attr("class", "link tieline").attr("data-a", tie.share.a).attr("data-b", tie.share.b).attr("d", tie.d);
    pill(tie.mx, tie.my, "share", "", tie.label, "둘 다 고친 파일: " + tie.share.files.join(", "), tie.share.a, tie.share.b, ICON.file, undefined, tie.share.files.length > 1 && tie.brief === undefined ? tie.share.files : [], tie.brief);
  }

  // each project's frame, around wherever its tiles stand, with its name on its upper edge (over any line that crosses there)
  for (const one of zones ? projectsOn() : []) {
    const frame = frames.get(one.id);
    if (!frame) continue;
    const zone = h("div", "zone");
    zone.style.left = frame.x + "px";
    zone.style.top = frame.y + "px";
    zone.style.width = frame.w + "px";
    zone.style.height = frame.h + "px";
    const name = h("span", "zone-name", projName(one));
    name.style.left = frame.x + 16 + "px";
    name.style.top = frame.y + "px";
    world.append(zone, name);
  }

  const now = state.snap!.madeAt;
  const asked = new Map<string, string>(); // what was last asked of each session: shown on its tile close up
  for (const item of state.snap!.items) if (item.kind === "prompt") asked.set(item.sessionId, item.label);
  for (const session of sessions) {
    const spot = spots.get(session.id)!;
    const tile = h("button", "tile flowing " + session.activity + (state.open === session.id ? " open" : "")); // (no box: a name, a state, a bar)
    tile.dataset.id = session.id;
    tile.style.left = spot.x + "px";
    tile.style.top = spot.y + "px";
    tile.style.width = wideOf(session.id) + "px";
    tile.style.setProperty("--c", colorOf(session.id));
    tile.append(h("span", "tile-title", session.title));
    const ask = asked.get(session.id);
    if (ask && ask.slice(0, 30) !== session.title.slice(0, 30)) tile.append(h("span", "tile-ask", ask)); // a session asked one thing is named after it already
    const meta = h("span", "tile-meta");
    const status = h("span", "tile-status");
    const quiet = quietFor(session, now);
    if (session.activity === "running" && session.needs) {
      // it has stopped to be allowed something, or to be answered: the one state that will not pass by itself
      tile.classList.add("needs");
      status.append(h("i", "bang", "!"), h("span", "", stateWord(session) + (quiet >= 2 ? " · " + quiet + "분째" : "")));
    } else if (session.activity === "running") status.append(h("i", "pulse"), h("span", "", "작업 중" + (quiet >= 2 ? " · " + quiet + "분째 조용" : session.nowFile ? " · " + session.nowFile.split("/").pop() : "")));
    else if (session.activity === "waiting") status.append(h("span", "", "답 기다림"));
    else status.append(h("span", "", ago(session.updatedAt, now) + " 전"));
    meta.append(status);
    // The small marks share one pill, and say how many only when there are more than one (the number is in their tip).
    const marks = h("span", "tile-marks");
    const kids = state.graph.kids.get(session.id)?.length ?? 0;
    if (kids) {
      const chip = h("span", "chipx");
      chip.innerHTML = ICON.branch;
      if (kids > 1) chip.append(String(kids));
      chip.title = "이 세션이 부린 서브에이전트와 곁가지 대화 " + kids + "개";
      marks.append(chip);
    }
    const far = (state.snap!.far ?? []).filter((one) => (owner(one.sessionId)?.id ?? one.sessionId) === session.id);
    if (far.length) {
      // pieces that went between this session and sessions of other projects: no line can show them here
      const chip = h("span", "chipx reach");
      chip.append("⇄" + (far.length > 1 ? " " + far.length : ""));
      chip.title = "다른 프로젝트의 세션과 주고받은 조각 " + far.length + "개 (" + [...new Set(far.map((one) => one.other.projectName))].join(", ") + "). 누르면 봅니다.";
      chip.onclick = (event) => { event.stopPropagation(); act.openEdge(session.id, null); };
      marks.append(chip);
    }
    const off = [...(state.graph.near.get(session.id) ?? [])].filter((id) => !state.on.has(id));
    if (off.length) {
      const chip = h("span", "chipx reach");
      chip.innerHTML = ICON.link;
      chip.append("+" + off.length);
      chip.title = "이어진 세션 " + off.length + "개가 꺼져 있습니다. 누르면 켭니다.";
      chip.onclick = (event) => { event.stopPropagation(); off.forEach((id) => state.on.add(id)); act.render(); };
      marks.append(chip);
    }
    if (marks.childElementCount) meta.append(marks);
    meta.append(h("span", "tile-counts", "요청 " + session.counts.prompts + (session.counts.changes ? " · 변경 " + session.counts.changes : "")));
    // which client: a shape, as at the head of a talk (a circle for Codex, a square for Claude Code)
    const client = h("i", "tile-client client-mark " + session.client);
    client.title = CLIENT[session.client];
    client.setAttribute("role", "img");
    client.setAttribute("aria-label", CLIENT[session.client]);
    meta.append(client);
    tile.append(meta);
    tile.append(h("span", "tile-flow")); // its turns: drawn by drawFlows, as much of them as the tile has room for
    if (moving === session.id) tile.classList.add("moving");
    tile.onpointerdown = (event) => grab(event, session.id, spot);
    tile.onclick = () => { if (Date.now() - movedAt < 350) return; hidePeek(); act.openChat(session.id); };
    tile.onpointerenter = () => { if (moving) return; act.hover(session.id); if (Date.now() > state.calm) peek(session, tile); };
    tile.onpointerleave = () => { if (moving) return; act.hover(null); hidePeek(); };
    world.append(tile);
  }

  portsBy = ports;
  linesAt = scale;
  if (key !== shown) {
    d3.select(host).call(zoom.transform, fitted);
    shown = key;
  }
  markTrace();
  if (moving) focusMap(moving); // the tile under the hand, and its lines, stay lit while everything is drawn again
  drawFlows();
}

/** Each session's steps (the tools it called), asked for the first time one of its turns is seen close up, and again
 *  when its record has grown: by session, for the moment of its record they were read at. */
const stepsBy = new Map<string, { at: number; steps: Step[] | null }>();
function stepsFor(session: Session): Step[] | null {
  const kept = stepsBy.get(session.id);
  if (kept && kept.at === session.updatedAt) return kept.steps;
  if (kept && kept.at === -1) return kept.steps; // being asked for
  stepsBy.set(session.id, { at: -1, steps: kept?.steps ?? null });
  void call<{ steps: Step[] }>("/api/steps?session=" + encodeURIComponent(session.id))
    .then((got) => { stepsBy.set(session.id, { at: session.updatedAt, steps: got.steps }); })
    .catch(() => { stepsBy.set(session.id, { at: session.updatedAt, steps: [] }); }) // (an older bundle, a session gone: no steps to show)
    // (a subagent's steps show inside its parent's tile: every tile is looked at again)
    .finally(() => { document.querySelectorAll<HTMLElement>("#world .tile-flow").forEach((box) => { box.dataset.sig = ""; }); laterFlows(); });
  return kept?.steps ?? null;
}
const KIND_WORD: Record<Row["kind"], string> = { answer: "답", change: "변경", read: "읽기", search: "찾기", command: "명령", edit: "고침", web: "웹", agent: "에이전트", other: "툴" };

let flowing = 0;
function laterFlows() {
  cancelAnimationFrame(flowing);
  flowing = requestAnimationFrame(drawFlows);
}

/** Zoom in on a stretch of a session's bar (a lot of turns put together) until it spans the window, about its middle. */
function zoomOnto(id: string, card: Card) {
  const spot = placed.get(id);
  if (!zoom || !spot) return;
  const host = el<HTMLElement>("map");
  const box = host.getBoundingClientRect();
  const k = Math.min(DEEPEST, Math.max(d3.zoomTransform(host).k * 1.5, (box.width - 120) / Math.max(card.w, 1)));
  const to = d3.zoomIdentity.translate(box.width / 2 - (spot.x + card.x + card.w / 2) * k, box.height / 2 - (spot.y + H / 2) * k).scale(k);
  d3.select(host).transition().duration(320).call(zoom.transform, to);
}

/** Each tile in the window shows its turns, as many as it has room for on the screen: ticks along its foot from far
 *  off, cards with what was asked close up. A tile outside the window keeps what it last showed. */
function drawFlows() {
  const host = el<HTMLElement>("map");
  const view = d3.zoomTransform(host);
  const room = host.getBoundingClientRect();
  el<HTMLElement>("world").querySelectorAll<HTMLElement>(".tile").forEach((tile) => {
    const id = tile.dataset.id!;
    const spot = placed.get(id);
    const box = tile.querySelector<HTMLElement>(".tile-flow");
    const session = state.sessions.get(id);
    if (!spot || !box || !session) return;
    const left = view.applyX(spot.x);
    if (left + wideOf(id) * view.k < 0 || left > room.width || view.applyY(spot.y + H) < 0 || view.applyY(spot.y) > room.height) return;
    const drawn = barAt(id, view.k);
    const { turns, line, bar, band } = drawn;
    const place = drawn.place;
    const lens = drawn.lens ? Math.round(drawn.lens.power * 100) + "@" + Math.round(drawn.lens.focus * 100) : "";
    const live = session.activity === "running" ? (session.needs ? "needs" : "live") : "";
    const marks = portsBy.get(id);
    const marked = (turn: number) => [...(marks?.get(turn) ?? [])].map((side) => " port-" + side).join("");
    const shown = inWindow(drawn.cards, left, view.k, room.width); // of hundreds of cards, those in the window
    const rests = () => line.rests.map((rest) => { const mark = h("i", "rest"); mark.style.left = place(rest) + "px"; mark.title = "15분 넘게 쉰 자리"; return mark; });
    // zoomed into by itself: the way back to the whole of it, at its end
    const whole = () => {
      if (!drawn.lens) return [];
      const back = h("span", "lens-off", "전체 ×" + (drawn.lens.power >= 10 ? Math.round(drawn.lens.power) : drawn.lens.power.toFixed(1)));
      back.title = "이 세션 안을 확대해 보고 있습니다. 누르면 세션 전체로 돌아갑니다 (막대를 두 번 눌러도 됩니다)";
      back.onclick = (event) => { event.stopPropagation(); lensOff(id); };
      return [back];
    };
    box.ondblclick = (event) => { event.stopPropagation(); lensOff(id); };
    box.style.width = bar + "px";
    if (!drawn.near) {
      // from far off: the bar, and on it a mark for each turn (or each lot of turns), as long as the time it took
      const sig = "t" + bar + "/" + lens + "/" + shown.map((one) => one.from + "-" + one.to).join(",") + "/" + live;
      if (box.dataset.sig === sig) return;
      box.dataset.sig = sig;
      box.className = "tile-flow ticks";
      box.textContent = "";
      for (const one of shown) {
        const mark = h("i", "tick" + (live && one.to === turns.length - 1 ? " " + live : ""));
        mark.style.left = one.x + "px";
        mark.style.width = one.w + "px";
        box.append(mark);
      }
      box.append(...rests(), ...whole());
      return;
    }
    // Close up: a card for each turn wide enough, and lots of turns put together by the clock's units
    const single = (one: Card) => one.from === one.to;
    const marking = shown.some((one) => single(one) && one.w * view.k >= MARKS_W);
    const steps = marking ? stepsFor(session) : null;
    const lines = Math.max(1, Math.floor((band.h * view.k - 66) / 17)); // under what was asked (two lines), a line each
    const opened = shown.some((one) => drawn.open(one));
    // an open turn's calls of subagents, with what each subagent did: its own lines, under the call
    const kids = opened && steps ? (state.graph.kids.get(id) ?? []).filter((kid) => kid.origin === "subagent") : [];
    const agents = kids.length && steps ? matchAgents(steps, kids) : new Map<string, string>();
    const innerOf = (rows: Row[]) => rows.map((row) => {
      const kid = row.step ? state.sessions.get(agents.get(row.step) ?? "") : undefined;
      if (!kid) return null;
      const said = stepsFor(kid) ?? [];
      return (turnsBy.get(kid.id) ?? []).flatMap((turn, n) => rowsOf(turn, said, n === 0)).map((one) => ({ ...one, session: kid.id }));
    });
    const sig = "c" + bar + "/" + lens + "/" + shown.map((one) => one.from + "-" + one.to + (drawn.open(one) ? "o" : one.w * view.k >= MARKS_W ? "m" : "")).join(",") + "/" + live + "/" + [...(marks ?? [])].map(([turn, sides]) => turn + [...sides].join("")).join(",") + "/" + (steps ? steps.length : "-") + "/" + (opened ? lines : 0) + "/" + kids.map((kid) => stepsBy.get(kid.id)?.steps?.length ?? "-").join(",");
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig;
    box.className = "tile-flow cards";
    box.textContent = "";
    const row = h("span", "turn-row");
    for (const one of shown) {
      const card = h("span", "turn" + (single(one) ? "" : " lot") + (drawn.open(one) ? " open" : "") + (live && one.to === turns.length - 1 ? " " + live : "") + marked(one.from));
      card.style.left = one.x + "px";
      card.style.width = "max(calc(1px / var(--k)), calc(" + one.w + "px - " + LINK + "px / var(--k)))";
      if (!single(one)) {
        // turns put together: when, and how many; pressed, the lot is zoomed in on until its turns stand apart
        const count = one.to - one.from + 1;
        card.append(h("span", "turn-ask", (one.label ? one.label + " · " : "") + "턴 " + count));
        card.title = "턴 " + turns[one.from].n + "–" + turns[one.to].n + " (" + count + "개) · " + clock(turns[one.from].at) + "부터 · 누르면 이 묶음을 키웁니다";
        card.onclick = (event) => { event.stopPropagation(); hidePeek(); zoomOnto(id, one); };
        row.append(card);
        continue;
      }
      const turn = turns[one.from];
      const open = drawn.open(one);
      const asked = turn.prompt?.label ?? "앞선 대화";
      const head = h("span", "turn-ask");
      head.append(h("b", "", turn.n ? String(turn.n) : "·"), asked);
      // an open card is laid out at the screen's size and shrunk back by the zoom: letters a pixel high, laid out and
      // then blown up, would not line up
      const inner = open ? h("span", "turn-in") : card;
      if (open) card.append(inner);
      inner.append(head);
      const rows = steps && one.w * view.k >= MARKS_W ? rowsOf(turn, steps, one.from === 0) : null;
      if (rows && !open && rows.length) {
        // not open yet: a mark for each thing that happened, under what was asked
        const ticks = h("span", "turn-marks");
        for (const each of rows.slice(0, 60)) ticks.append(h("i", "k-" + each.kind + (each.failed ? " failed" : "")));
        card.append(ticks);
      }
      if (rows && open) {
        const list = h("span", "turn-steps");
        for (const each of nestRows(rows, innerOf(rows), lines)) {
          const item = h("span", "step k-" + each.kind + (each.failed ? " failed" : "") + (each.folded ? " folded" : "") + (each.depth ? " depth" : ""));
          if (each.folded) item.append("… " + each.folded + "개 더");
          else item.append(h("i", "", KIND_WORD[each.kind]), each.label);
          if (each.failed) item.title = "실패한 툴";
          item.onclick = (event) => { event.stopPropagation(); hidePeek(); if (each.folded) zoomOnto(id, one); else act.openChat(each.session ?? id, each.item); };
          list.append(item);
        }
        if (!rows.length) list.append(h("span", "step none", "아직 아무 일도 없습니다"));
        inner.append(list);
      }
      const took = Math.max(0, Math.round((line.spans[one.from].to - line.spans[one.from].from) * 10) / 10);
      card.title = (turn.n ? "턴 " + turn.n : "첫 요청 앞") + " · " + clock(turn.at) + " · " + (took >= 1 ? Math.round(took) + "분" : "1분 안") + (turn.answers ? " · 답 " + turn.answers : "") + (turn.changes ? " · 변경 " + turn.changes : "") + "\n" + asked;
      card.onclick = (event) => { event.stopPropagation(); hidePeek(); act.openChat(id, turn.id); };
      row.append(card);
    }
    box.append(row, ...rests(), ...whole());
  });
  // Close up, the lines meet the cards of their turns, and the cards move as the map is zoomed: the lines are laid
  // out again for the new zoom.
  const lines = state.graph.flows.length + state.graph.shares.length > 0;
  if (lines && Math.abs(view.k / linesAt - 1) > 0.015) {
    cancelAnimationFrame(again);
    again = requestAnimationFrame(() => { if (shown) drawMap(); });
  }
}

/** A press on a tile that may turn into moving it: it does once the pointer has gone a little way. The tile follows
 *  the pointer, its lines with it, and stays where it is let go. */
function grab(event: PointerEvent, id: string, spot: Spot) {
  if (event.button !== 0 || lone(id)) return;
  const host = el<HTMLElement>("map");
  const x0 = event.clientX;
  const y0 = event.clientY;
  let frame = 0;
  // With several projects on the map the tile's place is one within its project's part. That part keeps its upper
  // left corner: a tile dragged past the corner pushes the rest of the part, and the parts after it, along instead.
  // The view goes with what is pushed, so that the tile stays under the hand and its neighbours stay where they were.
  const off = shiftOf(id);
  const home = { x: spot.x - off.x, y: spot.y - off.y };
  const pushed = { x: 0, y: 0 };
  const whole = inView(); // the whole picture could be seen when the tile was taken up
  const follow = () => {
    const now = shiftOf(id);
    const dx = now.x - off.x - pushed.x;
    const dy = now.y - off.y - pushed.y;
    if (!zoom || (!dx && !dy)) return;
    pushed.x += dx;
    pushed.y += dy;
    d3.select(host).call(zoom.translateBy, -dx, -dy);
  };
  const move = (now: PointerEvent) => {
    const dx = now.clientX - x0;
    const dy = now.clientY - y0;
    if (!moving) {
      if (Math.hypot(dx, dy) < 5) return;
      moving = id;
      hidePeek();
      document.body.classList.add("moving");
    }
    const k = d3.zoomTransform(host).k;
    pins.set(id, { x: Math.round((home.x + dx / k) / SNAP) * SNAP, y: Math.round((home.y + dy / k) / SNAP) * SNAP });
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; drawMap(); follow(); });
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    if (!moving) return;
    moving = null;
    movedAt = Date.now();
    state.calm = movedAt + 1500; // the pointer rests on the tile it has just put down: no card pops up for that
    document.body.classList.remove("moving");
    cancelAnimationFrame(frame);
    settle(id);
    keepPins();
    drawMap();
    follow();
    // a part of the map that grew has pushed others along, perhaps out of the window: what could be seen whole before is fitted in again
    if (shifts.size && whole && !inView()) fitMap();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}

/** While a piece is being followed, the sessions and lines on its way stay lit and the rest steps back. */
function markTrace() {
  const world = el<HTMLElement>("world");
  const trace = state.trace;
  world.classList.toggle("tracing", Boolean(trace));
  world.querySelectorAll(".on-path").forEach((node) => node.classList.remove("on-path"));
  if (!trace) return;
  const top = (id: string) => owner(id)?.id ?? id;
  const ids = new Set([top(trace.piece.sessionId)]);
  const pairs = new Set<string>();
  for (const step of trace.steps) {
    const from = top(step.link.from.sessionId);
    const to = top(step.link.to.sessionId);
    ids.add(from).add(to);
    pairs.add(from + " " + to);
  }
  world.querySelectorAll<HTMLElement>(".tile").forEach((node) => node.classList.toggle("on-path", ids.has(node.dataset.id!)));
  world.querySelectorAll<HTMLElement>("[data-a]").forEach((node) => {
    if (node.classList.contains("tieline") || node.classList.contains("share")) return; // files both changed are not a way a piece went
    node.classList.toggle("on-path", node.dataset.b!.split(" ").some((other) => pairs.has(node.dataset.a + " " + other)));
  });
}
