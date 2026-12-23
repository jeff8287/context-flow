// How much is shown goes by how far in the map is zoomed. From far off: the sessions by name and state, and the lines
// between them. In between: what each line is (its label), and each session's state in words. Close up: what was
// last asked of a session, and the pieces that went along a line. Letters keep their size on the screen whatever the
// zoom, so that what is shown can be read; it is the room around them that grows.
// The map: the sessions that are switched on, as tiles, and what ties them. Context that moved is a coloured line
// with beads running the way it went; a file one session read after another changed it is a line of long dashes, no
// beads running; a paste that was only found by matching text is a dashed line; pieces set to
// go and not yet gone are a dotted line with a hollow head; files two sessions both changed are a grey dotted line.
// Sessions given the same request stand together in a frame that has the beginning of the request on its edge.
// Sessions nothing ties stand by the folder they worked in, a frame for each folder when there is more than one, and
// those that were at work at the same time side by side on a band (place.ts).
// A tile can be dragged to another place; it stays there (kept for the project) until the map is tidied again.
// With several projects on the map, each has a part of it to itself, framed and named; what went between two
// projects is then a line from one frame into another. Where the tiles stand is worked out in place.ts; a line that
// would run behind a tile is led round the tiles (route.ts).
// Close up, a tile also shows its talk going down its right side, as dots: only the turns of its session that context
// left or came into, in their order. The lines of context then leave and enter the tile at the height of those dots
// (turns.ts says which turn); the further in, the more dots there is room for, and the more the lines come apart.
import * as d3 from "d3";
import type { Link, Session, Waiting } from "../../core/src/model.ts";
import { apartGroups, apartOf, clearOf, GX, GY, H, W, layout, orcaOfFolder, placeZones, planZones, untied, zoneOrder, type Frame, type Plan, type Spot, type Zone } from "./place.ts";
import { behind, drawn, field, restsOn, rounded, route, sampled, type Field, type Rect, type Way } from "./route.ts";
import { isApart, openApart } from "./apart.ts";
import { menuPress } from "./menu.ts";
import { meets, partOf, pickMore } from "./pick.ts";
import { clearPicked, isPicked, markPicked, pressed, setPicked } from "./picks.ts";
import { sameBoxes } from "./same.ts";
import { act, ago, branchWords, CLIENT, clock, colorOf, el, failedWord, flowLabel, h, ICON, many, orcaWords, owner, projectOf, projectsOn, projName, quietFor, state, stateWord, tops, waitingFor, type Flow, type Share } from "./state.ts";
import { dotsOf, flowTurns, turnsBySession, turnsWithLines, type Dot, type Turn } from "./turns.ts";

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
/** The tiles that go along when this one is dragged: it alone, or, when it is one of several that are picked, all of
 *  those that stand in its own part of the map. */
const along = (id: string): string[] => (isPicked(id) ? [...placed.keys()].filter((one) => one === id || (isPicked(one) && state.on.has(one) && zoneOf.get(one) === zoneOf.get(id))) : [id]);
/** Whether a tile cannot be moved within its part of the map: it is alone there, or all that stand there would go
 *  along (the part keeps its upper left corner, so nothing would be seen to move). */
const fixed = (id: string) => lone(id) || (shifts.size > 0 && along(id).length === [...zoneOf.values()].filter((zone) => zone === zoneOf.get(id)).length);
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
/** All the tiles that go with it. */
let going = new Set<string>();
let movedAt = 0;
const SNAP = 11; // half the board's dot grid
/** How far the frame round sessions given the same request stands off their tiles: with its name on its edge, it
 *  stays inside the room between two tiles one over the other (GY). */
const SAME_PAD = 7;
/** Where each tile now on the map stands, as last drawn. */
let placed = new Map<string, Spot>();

/** Tiles let go on top of others are moved, all by the same way, to the nearest place where they lie on none. */
function settle(ids: string[]) {
  const spots = ids.map((id) => pins.get(id)).filter((spot): spot is Spot => Boolean(spot));
  if (!spots.length) return;
  // (with several projects on the map: among the tiles of their own project, by their places within that project's part)
  const off = shiftOf(ids[0]);
  const others = [...placed].filter(([other]) => !ids.includes(other) && zoneOf.get(other) === zoneOf.get(ids[0])).map(([, at]) => ({ x: at.x - off.x, y: at.y - off.y }));
  const by = clearOf(spots, others, SNAP * 2);
  if (by.x || by.y) ids.forEach((id) => { const spot = pins.get(id); if (spot) pins.set(id, { x: spot.x + by.x, y: spot.y + by.y }); });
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

/** A folder the sessions nothing ties worked in, as its frame names it: from the project's folder on; for one outside
 *  the projects, its last two parts. */
function folderLabel(where: string): string {
  if (!where) return "프로젝트 폴더";
  const root = projectsOn().flatMap((one) => one.roots).filter((one) => where.startsWith(one + "/")).sort((a, b) => b.length - a.length)[0];
  return root ? where.slice(root.length + 1) + "/" : "…/" + where.split("/").slice(-2).join("/");
}
let fitted = d3.zoomIdentity;
let shown = "";
let again = 0;
let lastFrames = new Map<string, Frame>();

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

/** Light up the frames and tiles of one same-request group while the pointer is on its label. */
function focusSame(sameKey: string, memberIds: string[]) {
  const world = el<HTMLElement>("world");
  world.querySelectorAll(".lit").forEach((node) => node.classList.remove("lit"));
  const lit = new Set(memberIds.filter((id) => state.on.has(id)));
  world.querySelectorAll<HTMLElement>(".tile").forEach((node) => node.classList.toggle("lit", lit.has(node.dataset.id!)));
  world.querySelectorAll<HTMLElement>(".same, .same-name").forEach((node) => node.classList.toggle("lit", node.dataset.same === sameKey));
  world.classList.toggle("focus", lit.size > 0);
}

let resting = 0;
export function hidePeek() {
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
    if (session.orca) {
      const row = h("div", "peek-row");
      row.append(h("i", "", "Orca 작업"), orcaWords(session.orca));
      card.append(row);
    }
    const items = state.snap!.items;
    let asked = "";
    for (let at = items.length - 1; at >= 0 && !asked; at -= 1) if (items[at].sessionId === session.id && items[at].kind === "prompt") asked = items[at].label;
    if (asked) {
      const row = h("div", "peek-row");
      row.append(h("i", "", "마지막 요청"), asked);
      card.append(row);
    }
    if (session.failed) {
      const row = h("div", "peek-row");
      row.append(h("i", "", failedWord(session.failed)), session.failed.error ?? "");
      card.append(row);
    }
    const reserved = waitingFor(session.id);
    if (reserved) {
      const row = h("div", "peek-row");
      row.append(h("i", "", "예약됨"), clock(reserved.said) + "에 예약 · 턴이 끝나면 보냅니다 (대화를 열면 말이 보입니다)");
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
    // the files changed with another session, those being changed with it right now first
    const shares = state.graph.shares.filter((share) => share.a === session.id || share.b === session.id).sort((one, other) => other.now.length - one.now.length);
    for (const share of shares.slice(0, 3)) {
      const named = share.now.length ? share.now : share.files;
      const row = h("div", "peek-row" + (share.now.length ? " now" : ""));
      row.append(h("i", "", (share.now.length ? "지금 함께 고침 " : "≈ ") + named.slice(0, 2).join(", ") + (named.length > 2 ? " 외 " + (named.length - 2) : "")), name(share.a === session.id ? share.b : share.a));
      card.append(row);
    }
    for (const one of (state.snap!.conclusions ?? []).filter((conclusion) => !conclusion.replacedBy && conclusion.old.includes(session.id))) {
      const row = h("div", "peek-row stale");
      row.append(h("i", "", "지난 결론만 받음 · 새 결론"), "‘" + one.text.slice(0, 50) + (one.text.length > 50 ? "…" : "") + "’");
      card.append(row);
    }
    for (const one of state.graph.same.filter((group) => group.members.some((member) => member.sessionId === session.id))) {
      const row = h("div", "peek-row");
      row.append(h("i", "", "같은 요청 · " + one.excerpt.slice(0, 24) + (one.excerpt.length > 24 ? "…" : "")), one.members.filter((member) => member.sessionId !== session.id).map((member) => name(member.sessionId)).join(", "));
      card.append(row);
    }
    const kids = state.graph.kids.get(session.id)?.length ?? 0;
    const of = many() ? projectOf(session.id) : undefined;
    card.append(h("div", "peek-foot", [of ? "프로젝트 " + projName(of) : "", CLIENT[session.client], session.model, "요청 " + session.counts.prompts, "변경 " + session.counts.changes, kids ? "서브에이전트·곁가지 " + kids : ""].filter(Boolean).join(" · ")));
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

/** Smoothly pan and zoom to frame a specific project's zone (or all tiles if only one project is loaded). */
export function focusZone(projectId: string) {
  if (!zoom) return;
  const host = el<HTMLElement>("map");
  const frame = lastFrames.get(projectId);
  if (!frame) return fitMap();
  const box = host.getBoundingClientRect();
  if (!box.width || !box.height) return;
  const chatEl = el<HTMLElement>("chat");
  const chatVisible = !chatEl.hidden && !chatEl.classList.contains("minimized") && el<HTMLElement>("app").classList.contains("chat-float");
  const rightPad = chatVisible ? Math.min(box.width * 0.45, chatEl.getBoundingClientRect().width + 24) : 28;
  const availW = Math.max(220, box.width - 28 - rightPad);
  const availH = Math.max(180, box.height - 116);
  const k = Math.max(0.45, Math.min(1.25, availW / (frame.w + 24), availH / (frame.h + 28)));
  const tx = 28 + (availW - frame.w * k) / 2 - frame.x * k;
  const ty = 62 + (availH - frame.h * k) / 2 - frame.y * k;
  d3.select(host).transition().duration(260).call(zoom.transform, d3.zoomIdentity.translate(tx, ty).scale(k));
}

/** Smoothly center a specific session tile inside the comfortable viewport area. */
export function panToSession(sessionId: string) {
  if (!zoom) return;
  const spot = placed.get(sessionId);
  if (!spot) return;
  const host = el<HTMLElement>("map");
  const box = host.getBoundingClientRect();
  if (!box.width || !box.height) return;
  const chatEl = el<HTMLElement>("chat");
  const chatVisible = !chatEl.hidden && !chatEl.classList.contains("minimized") && el<HTMLElement>("app").classList.contains("chat-float");
  const rightReserve = chatVisible ? Math.min(box.width * 0.42, chatEl.getBoundingClientRect().width + 16) : 0;
  const k = Math.max(0.85, Math.min(1.4, d3.zoomTransform(host).k));
  const cx = spot.x + W / 2;
  const cy = spot.y + H / 2;
  const targetX = (box.width - rightReserve) / 2;
  const targetY = box.height * 0.48;
  d3.select(host).transition().duration(260).call(zoom.transform, d3.zoomIdentity.translate(targetX - cx * k, targetY - cy * k).scale(k));
}

/** Below FAR only names and lines are shown; from NEAR on, what was asked and what went along the lines. */
const FAR = 0.75;
const NEAR = 1.35;
/** From CLOSE on a tile lists the last things asked of the session and answered, and says what it is run with: the
 *  further in, the more of them (logAt: how many fit in what is left of the tile's height once its other lines have
 *  theirs, each on up to two lines). */
const CLOSE = 2;
const logAt = (k: number) => (k < CLOSE ? 0 : Math.max(2, Math.floor((H * k - 96) / 34)));
/** Close up, the column of turns down a tile's right side, in the map's units: the room its dots have about the
 *  tile's middle, and at most how far apart two stand. Two dots must stand DOT_PX apart on the screen, room for a dot
 *  and its number: the further in, the more fit (dotsAt), and the map is drawn again when that changes. EDGE: the
 *  tile's border, inside which the column is placed. */
const COLUMN = { room: H - 22, most: 22 };
const DOT_PX = 14;
const EDGE = 1.5;
/** Close up, how long an arrowhead is on the screen; WING: half its width, as a share of its length. Its width stays
 *  under the room between two dots (DOT_PX), so that heads that meet one tile at different heights stand apart. */
const TIP_PX = 10;
const WING = 0.6;
/** Close up, how many lines besides its own a label of a line may lie on before it comes down a size. */
const CROWD = 1;
/** How many dots a tile's column holds at zoom k: none from further off than NEAR. */
const dotsAt = (k: number) => (k < NEAR ? 0 : Math.floor((COLUMN.room * k) / DOT_PX) + 1);
/** How wide the list in a label may be, close up: it must fit in the room between two columns. */
const MORE = 64;
const levelOf = (k: number) => (k < FAR ? "far" : k < NEAR ? "mid" : "near");

/** One step in or out: to the middle of the next level, about the middle of the window. */
export function stepZoom(dir: 1 | -1) {
  if (!zoom) return;
  const host = el<HTMLElement>("map");
  const k = d3.zoomTransform(host).k;
  const stops = [0.55, 1, 1.6, 2.4];
  const next = dir > 0 ? stops.find((stop) => stop > k + 0.02) ?? 3.2 : [...stops].reverse().find((stop) => stop < k - 0.02) ?? 0.35;
  d3.select(host).transition().duration(240).call(zoom.scaleTo, next);
}

export function drawMap() {
  const host = el<HTMLElement>("map");
  const world = el<HTMLElement>("world");
  const svg = d3.select<SVGSVGElement, unknown>("#links");
  const sessions = [...state.on].map((id) => state.sessions.get(id)).filter((session): session is Session => Boolean(session));
  el<HTMLElement>("empty").hidden = sessions.length > 0;
  world.querySelectorAll(".tile, .pill, .zone, .zone-name, .same, .same-name, .apart, .apart-name, .apart-run").forEach((node) => node.remove());
  world.classList.remove("focus"); // the tile the pointer was on is gone with the rest, and with it the reason to dim
  hidePeek();
  svg.selectAll("*").remove();
  if (!zoom) {
    // (a press that slips a little is a click still, as it is where a tile is taken hold of)
    zoom = d3.zoom<HTMLElement, unknown>().scaleExtent([0.35, 3.2]).clickDistance(5).on("zoom", (event) => {
      hidePeek();
      world.style.transform = "translate(" + event.transform.x + "px," + event.transform.y + "px) scale(" + event.transform.k + ")";
      world.style.setProperty("--k", String(event.transform.k)); // letters are sized against it, to stay the same on the screen
      if (event.transform.k >= CLOSE) world.dataset.close = "";
      else delete world.dataset.close;
      const level = levelOf(event.transform.k);
      const dots = dotsAt(event.transform.k) + " " + logAt(event.transform.k);
      if (world.dataset.level === level && world.dataset.dots === dots) return;
      const first = !world.dataset.level;
      world.dataset.level = level;
      world.dataset.dots = dots;
      // labels are other sizes at another level, so where they go is worked out again; so are the lines, when more
      // or fewer dots fit in a tile's column of turns
      if (!first) { cancelAnimationFrame(again); again = requestAnimationFrame(() => { if (shown) drawMap(); }); }
    });
    // a press on a tile moves that tile, not the map (the wheel still zooms over it)
    zoom.filter((event) => {
      // (with Shift held, a press draws a frame round the tiles to be picked: sweep, below)
      if (((event.ctrlKey || event.shiftKey) && event.type !== "wheel") || event.button) return false;
      const tile = event.type === "wheel" ? null : (event.target as Element).closest?.<HTMLElement>(".tile");
      return !tile || fixed(tile.dataset.id ?? "");
    });
    d3.select(host).call(zoom).on("dblclick.zoom", null);
    host.addEventListener("pointerdown", sweep);
    host.addEventListener("mousedown", (event) => { if (event.shiftKey) event.preventDefault(); }, true); // no text is chosen with it
    host.addEventListener("click", (event) => {
      // a press on the map beside everything on it lets go of what is picked
      if (pressesOther(event) || (event.target as Element).closest(".tile, .pill, .zone-name, .same-name, path.press")) return;
      clearPicked();
    });
  }
  if (!sessions.length) { shown = ""; return; }
  const ids = new Set(sessions.map((session) => session.id));
  const flows = state.graph.flows.filter((flow) => ids.has(flow.from) && ids.has(flow.to));
  const shares = state.graph.shares.filter((share) => ids.has(share.a) && ids.has(share.b));
  // Sessions given the same request stand together, as sessions that changed the same file do (place.ts). Nothing
  // went from one to another, so no line is drawn between them: a frame goes round them below.
  const same = state.graph.same
    .map((one, idx) => ({ one, idx, members: one.members.filter((member) => ids.has(member.sessionId)), off: one.members.filter((member) => !ids.has(member.sessionId) && !state.sessions.get(member.sessionId)?.hidden) }))
    .filter((entry) => entry.members.length > 1);
  const together: Share[] = [...shares, ...same.flatMap((entry) => entry.members.slice(1).map((member) => ({ a: entry.members[0].sessionId, b: member.sessionId, files: [], now: [] })))];
  // where and when each session worked: the sessions nothing ties stand by these
  const roots = projectsOn().flatMap((one) => one.roots);
  const apart = apartOf(sessions, state.snap?.items ?? [], roots);
  const box = host.getBoundingClientRect();
  const above = 54;
  const below = 46;
  const zones = many();
  const project = (state.snap?.project.id ?? "").split(",").sort().join(","); // the same projects are the same map, in whatever order they were put on it
  if (pinsOf !== project) readPins(project);
  // (the projects on the map are of it: one put on with no session shown yet changes how the map is set out)
  const key = project + "|" + [...ids].sort().join(",") + "|" + flows.map((flow) => flow.from + ">" + flow.to).sort().join(",") + "|" + together.length + "|" + Math.round(box.width) + "x" + Math.round(box.height);
  // Each project's part of the map, in the order they stand; with one project, the whole map is the one part.
  const known = new Set(projectsOn().map((one) => one.id));
  const partOf = (session: Session) => (!zones ? "" : session.projectId && known.has(session.projectId) ? session.projectId : projectsOn()[0].id);
  const parts: Zone[] = zones ? zoneOrder(projectsOn().map((one) => ({ id: one.id, sessions: sessions.filter((session) => partOf(session) === one.id) })), flows) : [{ id: "", sessions }];
  if (planned?.key !== key) planned = { key, plan: planZones(parts, flows, together, { w: box.width - 48, h: box.height - above - below - 14 }, apart) };
  let spots: Map<string, Spot>;
  let frames = new Map<string, Frame>();
  zoneOf = new Map(sessions.map((session) => [session.id, partOf(session)]));
  if (zones) {
    const set = placeZones(parts, flows, together, planned.plan, pins, undefined, apart);
    spots = set.spots;
    frames = set.frames;
    shifts = set.shift;
  } else {
    spots = layout(sessions, flows, together, planned.plan.each, apart);
    for (const [id, spot] of pins) if (spots.has(id)) spots.set(id, spot);
    shifts = new Map();
  }
  placed = spots;
  lastFrames = new Map(frames);
  el<HTMLElement>("tidy").hidden = ![...pins.keys()].some((id) => ids.has(id));
  // the frame round each set of sessions given the same request: of each project's on its own, when several are on the map;
  // never enclosing a tile that did not receive the request (same.ts)
  const sameFrames = same.flatMap(({ one, idx, members, off }) => {
    const byZone = [...d3.group(members, (member) => zoneOf.get(member.sessionId)).values()];
    const memberById = new Map(members.map((member) => [member.sessionId, member]));
    const boxes = byZone.flatMap((part) => sameBoxes(part.map((member) => member.sessionId), spots, SAME_PAD))
      .sort((a, b) => a.y - b.y || a.x - b.x);
    return boxes.map((box, at) => ({
      one,
      idx,
      allOn: members,
      off,
      part: box.ids.map((id) => memberById.get(id)!),
      primary: at === 0,
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
    }));
  });
  // Of the sessions nothing ties, in each project's part of the map: a frame round each folder they worked in, when
  // there is more than one, and a band under each run of them at work at the same time.
  const around = (ids: string[], pad: number): Frame => {
    const corners = ids.map((id) => spots.get(id)!);
    const x = Math.min(...corners.map((spot) => spot.x)) - pad;
    const y = Math.min(...corners.map((spot) => spot.y)) - pad;
    return { x, y, w: Math.max(...corners.map((spot) => spot.x)) + W + pad - x, h: Math.max(...corners.map((spot) => spot.y)) + H + pad - y };
  };
  const folderFrames: (Frame & { label: string; about: string })[] = [];
  const runBands: (Frame & { run: Session[] })[] = [];
  for (const part of parts) {
    const mine = new Set(part.sessions.map((session) => session.id));
    const alone = untied(part.sessions, flows.filter((flow) => mine.has(flow.from) && mine.has(flow.to)), together.filter((share) => mine.has(share.a) && mine.has(share.b)));
    const folders = apartGroups(alone, apart);
    for (const folder of folders) {
      const runs = folder.runs.flat();
      // a worktree Orca made for a task is named as the person named it there, and framed even when it is the only folder
      const orca = orcaOfFolder(folder);
      const about = orca ? "Orca 작업 " + orcaWords(orca) + ". 선이 없는 세션 " + runs.length + "개가 이 worktree에서 일했습니다" : "선이 없는 세션 " + runs.length + "개가 이 폴더에서 일했습니다";
      if (folders.length > 1 || orca) folderFrames.push({ ...around(runs.map((session) => session.id), SAME_PAD + 3), label: orca ? "Orca · " + orca.name : folderLabel(folder.where), about });
      for (const run of folder.runs) if (run.length > 1) runBands.push({ ...around(run.map((session) => session.id), 5), run });
    }
  }
  // Fit the whole picture in the window; it is set again only when the sessions shown, what ties them, or the window
  // changed, so that a refresh does not undo where the user moved to. (Worked out before the lines are drawn: how
  // wide a label is on the map goes by the zoom.)
  const all = [...spots.values()].map((spot): Frame => ({ x: spot.x, y: spot.y, w: W, h: H })); // a tile may have been dragged up or to the left of where the layout begins
  // the frames of the projects and of what was asked alike, and their names, are part of the picture
  const bounds = zones ? [...frames.values()].map((frame): Frame => ({ x: frame.x - 4, y: frame.y - 10, w: frame.w + 8, h: frame.h + 14 })) : [...all, ...[...sameFrames, ...folderFrames].map((frame): Frame => ({ x: frame.x, y: frame.y - 10, w: frame.w, h: frame.h + 10 }))];
  const left = Math.min(...bounds.map((one) => one.x));
  const top = Math.min(...bounds.map((one) => one.y));
  const wide = Math.max(...bounds.map((one) => one.x + one.w)) - left;
  const tall = Math.max(...bounds.map((one) => one.y + one.h)) - top;
  pictured = { x: left, y: top, w: wide, h: tall };
  const fit = Math.max(0.45, Math.min(1, (box.width - 40) / wide, (box.height - above - below) / tall)); // from far off only names are shown, in letters that can still be read at this
  const free = box.height - above - below - tall * fit;
  fitted = d3.zoomIdentity.translate(Math.max(20, (box.width - wide * fit) / 2) - left * fit, above + Math.max(0, free) * 0.35 - top * fit).scale(fit);
  const scale = key !== shown ? fit : d3.zoomTransform(host).k;
  const level = levelOf(scale);
  const zoomed = Math.max(FAR, scale); // labels are not shown below FAR
  const name = (id: string) => state.sessions.get(id)?.title ?? "";
  const at = (id: string) => { const spot = spots.get(id)!; return { x: spot.x, y: spot.y, r: spot.x + W, b: spot.y + H, cx: spot.x + W / 2, cy: spot.y + H / 2 }; };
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
  // the name on the edge of each frame of the same request has one place only: no other label is put on it
  const sameNames = sameFrames.map((frame) => {
    const away = frame.off.length;
    const label = frame.primary
      ? "같은 요청 · " + short(frame.one.excerpt, away ? 20 : 22) + (away ? " · 지도 밖 " + away : "")
      : "= 같은 요청";
    const room = { w: (label.length * 10.5 + 16) / zoomed, h: 18 / zoomed };
    taken.push({ x: frame.x + 14 / zoomed + room.w / 2, y: frame.y, ...room });
    return { frame, label };
  });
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
      // close up: the heights lines leave and enter their tiles at, by the dots
      for (const strand of strands) for (const y of [strand.fromY, strand.toY]) if (y !== undefined) ys.push(y);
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
  /** How long an arrowhead is on the map. From further off it is a size on the map, as the lines are; close up it keeps
   *  its size on the screen, as the lines then do too (style.css), so that zoomed further in, the heads and lines that
   *  meet a tile at the heights of its dots come apart instead of growing with the room between them. */
  const headSize = level === "near" ? TIP_PX / scale : 10;
  /** An arrowhead with its point at (x, y), pointing the way it goes into a tile: by its left side, its right, its top or its foot. */
  const arrow = (x: number, y: number, into: "left" | "right" | "top" | "bottom") => {
    const wing = headSize * WING;
    return into === "left" ? "M" + x + " " + y + " l" + -headSize + " " + -wing + " v" + 2 * wing + " z"
      : into === "right" ? "M" + x + " " + y + " l" + headSize + " " + -wing + " v" + 2 * wing + " z"
      : into === "top" ? "M" + x + " " + y + " l" + -wing + " " + -headSize + " h" + 2 * wing + " z"
      : "M" + x + " " + y + " l" + -wing + " " + headSize + " h" + 2 * wing + " z";
  };
  const headOf = (way: Way, into: Rect) => {
    const [x, y] = way.points[way.points.length - 1];
    return way.into === "left" ? arrow(into.x - 1, y, "left") : way.into === "right" ? arrow(into.r + 1, y, "right")
      : way.into === "top" ? arrow(x, into.y - 1, "top") : arrow(x, into.b + 1, "bottom");
  };
  /** Whether a label put there would keep off every tile. */
  const clear = (x: number, y: number, room: { w: number; h: number }) => !tiles.some((tile) => x + room.w / 2 > tile.x + 1 && x - room.w / 2 < tile.r - 1 && y + room.h / 2 > tile.y + 1 && y - room.h / 2 < tile.b - 1);
  /** Whether another tile stands between two that are one over the other. */
  const blocked = (a: ReturnType<typeof at>, b: ReturnType<typeof at>) => tiles.some((tile) => tile.cy > Math.min(a.b, b.b) && tile.cy < Math.max(a.y, b.y) && tile.r > Math.min(a.x, b.x) && tile.x < Math.max(a.r, b.r));
  /** One over the other (their widths overlap), with this much room between them from top to bottom. */
  const stacked = (a: ReturnType<typeof at>, b: ReturnType<typeof at>) => a.x < b.r + 12 && b.x < a.r + 12;
  const gap = (a: ReturnType<typeof at>, b: ReturnType<typeof at>) => Math.max(b.y - a.b, a.y - b.b);

  // Close up, each tile has a column of dots down its right side: the turns of its session that context left or came
  // into, from the first at the top, the same distance apart (turns.ts) about the tile's middle. Where they do not all
  // fit, neighbours are one dot; the further in, the more fit. A line of context leaves its tile at the height of the
  // dot of the turn it left and enters the other at the height of the dot of the turn it came into: one line for each
  // such pair of dots, the label on the first. Lines of one turn meet at one height. Pieces set to wait have no turn to
  // come into yet: they enter at the tile's middle. Files both changed are no context that moved: their lines stay at
  // the tiles' middles. From further off, a flow is one line between the middles of two tiles, as before.
  const close = level === "near";
  const turnsBy = close ? turnsBySession(state.snap!.items) : new Map<string, Turn[]>();
  const turnsIn = (id: string) => turnsBy.get(id) ?? [];
  const dots = new Map<string, Dot[]>();
  if (close) for (const [id, turns] of turnsWithLines(flows, turnsBy)) dots.set(id, dotsOf(turns, COLUMN.room, DOT_PX / scale, COLUMN.most));
  /** The dot of this turn of a session, and the height on the map a line leaves or enters the tile at by it; none when the turn has no dot. */
  const dotAt = (id: string, turn: number): { dot: number; y: number } | undefined => {
    const dot = (dots.get(id) ?? []).findIndex((one) => one.turns.includes(turn));
    return dot === -1 ? undefined : { dot, y: at(id).cy + dots.get(id)![dot].at };
  };
  /** What is drawn as one line: all of a flow from further off; close up, what of it went from one dot to another.
   *  fromY, toY: the heights it leaves and enters its tiles at, by its dots (none: the middle). */
  interface Strand { flow: Flow; links: Link[]; waiting: Waiting[]; fromY?: number; toY?: number; labelled: boolean }
  const strands: Strand[] = [];
  /** By session and dot: the sides of the tile lines leave or enter by at that dot's height. */
  const sides = new Map<string, Set<"left" | "right">>();
  const mark = (id: string, dot: number, side: "left" | "right") => sides.set(id + " " + dot, (sides.get(id + " " + dot) ?? new Set<"left" | "right">()).add(side));
  for (const flow of flows) {
    if (!close) {
      strands.push({ flow, links: flow.links, waiting: flow.waiting, labelled: true });
      continue;
    }
    const mine = new Map<string, Strand>();
    // (a line goes out by the side facing the other tile, and in by the side facing the one it came from)
    const onward = at(flow.to).cx >= at(flow.from).cx;
    const strandOf = (from: number, to: number | null) => {
      const out = dotAt(flow.from, from);
      const into = to === null ? undefined : dotAt(flow.to, to);
      const key = (out?.dot ?? "middle") + ">" + (into?.dot ?? "middle");
      let strand = mine.get(key);
      if (!strand) {
        strand = { flow, links: [], waiting: [], fromY: out?.y, toY: into?.y, labelled: mine.size === 0 };
        mine.set(key, strand);
        strands.push(strand);
        if (out) mark(flow.from, out.dot, onward ? "right" : "left");
        if (into) mark(flow.to, into.dot, onward ? "left" : "right");
      }
      return strand;
    };
    const turns = flowTurns(flow, turnsBy);
    flow.links.forEach((link, n) => strandOf(turns.links[n][0], turns.links[n][1]).links.push(link));
    flow.waiting.forEach((piece, n) => strandOf(turns.waiting[n], null).waiting.push(piece));
  }

  // files two sessions both changed: a dotted line without a head, since it does not say context moved. Files the two
  // are changing at once right now turn it the colour of a warning, and are what its label names.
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
    const named = share.now.length ? share.now : share.files;
    const label = named.length === 1 ? named[0] : "파일 " + named.length;
    let my = stacked(a, b) && b.y - a.b > 0 && !blocked(a, b) ? (a.b + b.y) / 2 : (a.cy + b.cy) / 2;
    let d = drawn([curve]);
    let rests: [number, number][] = [[mx, my], ...[0.35, 0.65, 0.25, 0.75].map((t) => onCurve(curve, t))]; // where its label may sit, the best first
    if (astray(sampled([curve]), share.a, share.b)) {
      // it would run behind a tile: round the tiles instead
      const way = route(grid(), a, b, { home: homeOf(share.a, share.b) });
      if (way) {
        d = rounded(way.points);
        rests = restsOn(way.points);
      }
    }
    // The label keeps off the tiles and the labels before it; where the whole of it has no room, its icon stands for it.
    const full = size(label, named.length > 1 ? named.length : 0, true);
    const brief = named.length > 1 ? String(named.length) : "";
    const small = tiny(brief, true);
    const fits = (room: { w: number; h: number }) => rests.find(([x, y]) => open(x, y, room) && clear(x, y, room));
    let room = full;
    let spot = fits(full);
    if (!spot) { room = small; spot = fits(small) ?? rests.find(([x, y]) => open(x, y, small)) ?? rests[0]; }
    [mx, my] = spot;
    taken.push({ x: mx, y: my, ...room });
    return { share, named, d, mx, my, label, brief: room === small ? brief : undefined };
  });

  // Context that moved: a line in the colour of the session it came from, an arrowhead where it arrived. The line and
  // its label can be pressed: they open the list of what went along it.
  // Close up, where the lines arrive at the tiles is kept clear of labels: a label put there would hide which head is whose.
  if (close) {
    for (const strand of strands) {
      const a = at(strand.flow.from);
      const b = at(strand.flow.to);
      const x = b.cx >= a.cx ? b.x - headSize / 2 : b.r + headSize / 2; // (the side it comes in by: the one facing where it came from)
      taken.push({ x, y: strand.toY ?? b.cy + liftOf(strand.flow), w: headSize + 8 / scale, h: 2 * WING * headSize + 4 / scale });
    }
  }
  const fan = d3.group(flows, (flow) => flow.from + " " + flowLabel(flow));
  const said = new Set<string>();
  // The labels are put on once every line is drawn: close up, where a label goes depends on where all the lines run.
  const runs = new Map<Strand, [number, number][]>();
  const labels: (() => void)[] = [];
  /** How many lines other than this one run through a label put there. */
  const crowd = ([x, y]: [number, number], room: { w: number; h: number }, self: Strand) => {
    let count = 0;
    for (const [other, along] of runs) if (other !== self && along.some(([px, py]) => Math.abs(px - x) < room.w / 2 + 2 && Math.abs(py - y) < room.h / 2 + 2)) count += 1;
    return count;
  };
  for (const strand of strands) {
    const { flow } = strand;
    const a = at(flow.from);
    const b = at(flow.to);
    const color = colorOf(flow.from);
    const label = flowLabel(flow);
    const waits = !strand.links.length; // nothing has gone along it yet
    const found = !waits && strand.links.every((link) => link.grade === "paste"); // nothing recorded: only text that matches
    // nothing sent: a file one changed and the other read (with, maybe, text that matches)
    const read = !waits && !found && strand.links.every((link) => link.grade !== "recorded");
    const look = waits ? " wait" : found ? " found" : read ? " read" : "";
    const tip = "‘" + name(flow.from) + "’ → ‘" + name(flow.to) + "’ · " + label + (waits ? " · 받는 세션에 다음 말을 치면 함께 갑니다" : found ? " · 기록에는 없고 글자를 견줘 찾았습니다 · 누르면 근거를 봅니다" : read ? " · 한 세션이 고친 파일을 다른 세션이 읽었다고 기록에 있습니다. 읽은 것을 썼는지는 모릅니다 · 누르면 읽은 파일을 봅니다" : " · 누르면 넘어간 것을 봅니다");
    const lift = liftOf(flow);
    // close up, at the heights of the dots of its turns (two lines between the same tiles then keep apart by those)
    const y1 = strand.fromY ?? a.cy + lift;
    const y2 = strand.toY ?? b.cy + lift;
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
    const dotted = strand.fromY !== undefined || strand.toY !== undefined; // it must meet a tile by its side, at a dot's height
    if (over && gap(a, b) >= 40 && !blocked(a, b) && !dotted) {
      // one over the other with room between them (a tile was moved there): straight down, or up, from the one into the other
      const turn = b.y >= a.b ? 1 : -1;
      const xa = a.cx + lift;
      const xb = b.cx + lift;
      const ya = turn > 0 ? a.b + 2 : a.y - 2;
      const yb = turn > 0 ? b.y - headSize : b.b + headSize;
      const pull = Math.max(16, Math.abs(yb - ya) / 2);
      d = "M" + xa + " " + ya + " C" + xa + " " + (ya + turn * pull) + " " + xb + " " + (yb - turn * pull) + " " + xb + " " + yb;
      bend = [xa, ya, xa, ya + turn * pull, xb, yb - turn * pull, xb, yb];
      head = turn > 0 ? arrow(xb, b.y - 1, "top") : arrow(xb, b.b + 1, "bottom");
      mx = (xa + xb) / 2;
    } else if (!over && b.x > a.x) {
      const x1 = a.r + 2;
      const x2 = b.x - headSize;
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
      const x2 = b.r + headSize;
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
        const x2 = b.x - headSize;
        const out = leftmost - 56;
        bend = [x1, y1, out, y1, out, y2, x2, y2];
        head = arrow(b.x - 1, y2, "left");
        mx = (x1 + x2) / 8 + out * 0.75;
      } else {
        const x1 = a.r + 2;
        const x2 = b.r + headSize;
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
    let along = sampled(curves.length ? curves : [bend]); // where the line runs, close enough together that no label fits between
    if (astray(along, flow.from, flow.to)) {
      const way = route(grid(), a, b, { lift, head: headSize, home: homeOf(flow.from, flow.to), fromY: strand.fromY, toY: strand.toY });
      if (way) {
        d = rounded(way.points);
        head = headOf(way, b);
        places = restsOn(way.points);
        along = sampled(way.points.slice(1).map((point, at) => [...way.points[at], ...point]));
      }
    }
    // along the curve: its middle first, then further and further towards either end (close up, nearer the ends too:
    // where the lines come together at a tile, a label may have to go further from it)
    if (!places.length) places = [0.5, 0.4, 0.6, 0.3, 0.7, 0.22, 0.78, ...(close ? [0.14, 0.86] : [])].map((t) => onCurve(bend, t));
    runs.set(strand, along);
    const group = svg.append("g").attr("class", "link" + look).attr("data-a", flow.from).attr("data-b", flow.to).style("--c", color);
    group.append("path").attr("class", "pipe").attr("d", d);
    if (!look) group.append("path").attr("class", "beads").attr("d", d);
    group.append("path").attr("class", "head").attr("d", head);
    group.append("path").attr("class", "press").attr("d", d).on("click", () => act.openEdge(flow.from, flow.to)).append("title").text(tip);
    if (!strand.labelled) continue; // close up, a flow drawn as several lines has its label on the first
    labels.push(() => {
      // Several sessions that came out of the same one the same way share one label, where the lines leave it. (Close up,
      // only while they all leave by one dot: lines that leave by different dots have a label each, on its own line.)
      const together = fan.get(flow.from + " " + label)!;
      const plain = together.every((one) => !one.waiting.length && one.links.every((link) => link.kind !== "transfer" && link.kind !== "paste") && at(one.to).x > a.x + 1);
      const heights = new Set(strands.filter((one) => together.includes(one.flow)).map((one) => one.fromY ?? a.cy));
      if (together.length > 1 && plain && heights.size === 1) {
        if (said.has(flow.from + " " + label)) return;
        said.add(flow.from + " " + label);
        taken.push({ x: a.r + 36, y: y1, ...size(label) });
        pill(a.r + 36, y1, "flow", color, label, "‘" + name(flow.from) + "’에서 " + together.length + "개 세션으로 · " + label, flow.from, together.map((one) => one.to).join(" "), "", () => act.openEdge(flow.from, null));
      } else {
        const went = [...flow.links.filter((link) => link.kind === "transfer" || link.kind === "paste" || link.kind === "read").map((link) => (link.kind === "read" ? (link.path ?? "").split("/").pop() ?? "" : link.excerpt ?? "")), ...flow.waiting.map((piece) => piece.excerpt)].filter(Boolean);
        // A label stays on its own line (off it, nobody could tell whose it is) and keeps off the other labels and off
        // the tiles. Where there is no room for that, what it lists gives way first; then the label comes down to a
        // mark (how many pieces went, or a bare dot) that says the rest when the pointer is on it. Only a mark may
        // touch a tile, and it is put on another label only when its line has no free place at all.
        const full = size(label, went.length);
        const bare = size(label, 0);
        const count = flow.links.filter((link) => link.kind === "transfer" || link.kind === "paste" || link.kind === "read").length + flow.waiting.length;
        const brief = count ? String(count) : "";
        const small = tiny(brief);
        // Close up, of the places where it fits, the one that the fewest other lines run through: in front of a tile that
        // many lines come into, a label would hide which line goes where.
        const fits = (room: { w: number; h: number }, strict: boolean) => {
          const free = places.filter(([x, y]) => open(x, y, room) && (!strict || clear(x, y, room)));
          if (!close) return free[0];
          return free.reduce<[number, number] | undefined>((best, spot) => (best === undefined || crowd(spot, room, strand) < crowd(best, room, strand) ? spot : best), undefined);
        };
        let room = full;
        let spot: [number, number] | undefined;
        if (close) {
          // Close up, the label comes down a size rather than lie on more than CROWD lines besides its own (a short line
          // between two tiles that many lines come into has no place off them); where none does, the size and place
          // with the fewest lines under it.
          const tries = [full, bare, small].map((one) => ({ room: one, spot: fits(one, true) }));
          const under = (one: (typeof tries)[number]) => (one.spot ? crowd(one.spot, one.room, strand) : Infinity);
          const pick = tries.find((one) => under(one) <= CROWD) ?? tries.reduce((best, one) => (under(one) < under(best) ? one : best));
          room = pick.spot ? pick.room : small;
          spot = pick.spot ?? fits(small, false) ?? places[0];
        } else {
          spot = fits(full, true);
          if (!spot) { room = bare; spot = fits(bare, true); }
          if (!spot) { room = small; spot = fits(small, true) ?? fits(small, false) ?? places[0]; }
        }
        const [px, py] = spot;
        taken.push({ x: px, y: py, ...room });
        pill(px, py, "flow" + look, color, label, tip, flow.from, flow.to, "", () => act.openEdge(flow.from, flow.to), room === full ? went.map((text) => (read ? short(text, 24) : "“" + short(text, 24) + "”")) : [], room === small ? brief : undefined);
      }
    });
  }
  for (const place of labels) place();
  for (const tie of ties) {
    const now = tie.share.now.length > 0;
    const tip = (now ? "지금 함께 고치는 파일: " + tie.share.now.join(", ") + ". 두 세션이 30분 안에 서로 이어 고쳤고, 하나가 작업 중입니다.\n" : "") + "둘 다 고친 파일: " + tie.share.files.join(", ");
    svg.append("path").attr("class", "link tieline" + (now ? " now" : "")).attr("data-a", tie.share.a).attr("data-b", tie.share.b).attr("d", tie.d);
    pill(tie.mx, tie.my, "share" + (now ? " now" : ""), "", tie.label, tip, tie.share.a, tie.share.b, ICON.file, undefined, tie.named.length > 1 && tie.brief === undefined ? tie.named : [], tie.brief);
  }

  // Sessions given the same request: a frame round their tiles, with the beginning of the request on its upper edge.
  // A press on the name opens the request in the first of them; the pane steps on from there to the others' answers.
  for (const { frame, label } of sameNames) {
    const key = String(frame.idx);
    const ring = h("div", "same");
    ring.dataset.same = key;
    ring.style.left = frame.x + "px";
    ring.style.top = frame.y + "px";
    ring.style.width = frame.w + "px";
    ring.style.height = frame.h + "px";
    const first = frame.part[0];
    const named = h("button", "same-name" + (frame.primary ? "" : " part"), label);
    named.type = "button";
    named.dataset.same = key;
    named.dataset.sameIdx = key;
    named.style.left = frame.x + 14 / zoomed + "px";
    named.style.top = frame.y + "px";
    const total = frame.allOn.length + frame.off.length;
    const allNames = [...frame.allOn, ...frame.off].map((member) => "‘" + name(member.sessionId) + "’").join(", ");
    named.title = "같은 요청을 세션 " + total + "개에 30분 안에 보냈습니다" + (frame.off.length ? " (지도 밖 " + frame.off.length + "개)" : "") + ": " + allNames + "\n“" + frame.one.excerpt + (frame.one.chars > frame.one.excerpt.length ? "…" : "") + "”\n누르면 이 세션의 그 요청이 열리고, 대화창에서 ‹ › 로 다른 세션의 답을 넘겨 봅니다";
    const onIds = frame.allOn.map((member) => member.sessionId);
    named.onpointerenter = () => focusSame(key, onIds);
    named.onpointerleave = () => focusMap(null);
    named.onclick = () => act.openChat(first.sessionId, first.itemId);
    world.append(ring, named);
  }

  // the folders the sessions nothing ties worked in, and the runs of them that were at work at the same time
  for (const frame of folderFrames) {
    const ring = h("div", "apart");
    const caption = h("span", "apart-name", frame.label);
    caption.title = frame.about;
    for (const [node, x, y] of [[ring, frame.x, frame.y], [caption, frame.x + 14, frame.y]] as const) {
      node.style.left = x + "px";
      node.style.top = y + "px";
    }
    ring.style.width = frame.w + "px";
    ring.style.height = frame.h + "px";
    world.append(ring, caption);
  }
  for (const band of runBands) {
    const made = h("div", "apart-run");
    made.style.left = band.x + "px";
    made.style.top = band.y + "px";
    made.style.width = band.w + "px";
    made.style.height = band.h + "px";
    made.title = "같은 때 작업한 세션 " + band.run.length + "개: " + band.run.map((session) => "‘" + session.title + "’").join(", ");
    world.append(made);
  }

  // each project's frame, around wherever its tiles stand, with its name and urgency badges on its upper edge
  for (const one of zones ? projectsOn() : []) {
    const frame = frames.get(one.id);
    if (!frame) continue;
    const projectTops = tops().filter((s) => s.projectId === one.id && s.activity !== "archived");
    const needsCount = projectTops.filter((s) => s.activity === "running" && s.needs).length;
    const failedCount = projectTops.filter((s) => s.failed).length;
    const waitingCount = projectTops.filter((s) => s.activity === "waiting" && !s.failed).length;
    const runningCount = projectTops.filter((s) => s.activity === "running" && !s.needs).length;
    const zone = h("div", "zone" + (needsCount + failedCount + waitingCount > 0 ? " has-urgent" : ""));
    zone.style.left = frame.x + "px";
    zone.style.top = frame.y + "px";
    zone.style.width = frame.w + "px";
    zone.style.height = frame.h + "px";
    const name = h("button", "zone-name");
    name.type = "button";
    name.title = projName(one) + " · 누르면 이 프로젝트 영역을 한눈에 맞춥니다";
    name.append(h("span", "zone-title", projName(one)));
    if (needsCount) name.append(h("b", "zone-badge needs", "허용 " + needsCount));
    if (failedCount) name.append(h("b", "zone-badge needs", "실패 " + failedCount));
    if (waitingCount) name.append(h("b", "zone-badge wait", "답 기다림 " + waitingCount));
    if (runningCount) name.append(h("b", "zone-badge live", "작업 " + runningCount));
    name.dataset.project = one.id;
    name.onclick = () => act.focusZone(one.id);
    name.style.left = frame.x + 16 + "px";
    name.style.top = frame.y + "px";
    world.append(zone, name);
  }

  const now = state.snap!.madeAt;
  const asked = new Map<string, string>(); // what was last asked of each session: shown on its tile close up
  const most = logAt(scale);
  const log = new Map<string, { ask: boolean; says: string }[]>(); // the last things asked of each and answered: listed from closer still
  for (const item of state.snap!.items) {
    if (item.kind === "prompt") asked.set(item.sessionId, item.label);
    if (!most || (item.kind !== "prompt" && item.kind !== "answer") || !item.label) continue;
    const kept = log.get(item.sessionId) ?? [];
    const last = kept[kept.length - 1];
    // of the answers to one request, the last (what it came to)
    if (last && !last.ask && item.kind === "answer") last.says = item.label;
    else kept.push({ ask: item.kind === "prompt", says: item.label });
    log.set(item.sessionId, kept);
  }
  for (const session of sessions) {
    const spot = spots.get(session.id)!;
    const shown = state.open === session.id || state.comparison?.beside === session.id || isApart(session.id);
    const tile = h("button", "tile " + session.activity + (shown ? " open" : ""));
    tile.dataset.id = session.id;
    markPicked(tile);
    tile.style.left = spot.x + "px";
    tile.style.top = spot.y + "px";
    tile.style.setProperty("--c", colorOf(session.id));
    const received = state.graph.received.get(session.id);
    if (received?.length) {
      const bands = h("span", "tile-received");
      const labels: string[] = [];
      for (const { from, recorded, inferred } of received) {
        const band = h("span", "received-band");
        const count = recorded + inferred;
        const sources = [recorded ? "전달 " + recorded : "", inferred ? "붙여넣기 추정 " + inferred : ""].filter(Boolean);
        band.title = (state.sessions.get(from)?.title ?? "") + " · " + sources.join(" · ");
        band.style.setProperty("--c", colorOf(from));
        band.style.width = 16 + 10 * (count - 1) + "px";
        if (recorded) {
          const fill = h("i", "received-fill");
          fill.style.width = recorded / count * 100 + "%";
          band.append(fill);
        }
        bands.append(band);
        labels.push(band.title);
      }
      bands.setAttribute("role", "img");
      bands.setAttribute("aria-label", "받은 맥락 · " + labels.join(", "));
      tile.append(bands);
    }
    tile.append(h("span", "tile-title", session.title));
    const ask = asked.get(session.id);
    if (ask && ask.slice(0, 30) !== session.title.slice(0, 30)) tile.append(h("span", "tile-ask", ask)); // a session asked one thing is named after it already
    const recent = (log.get(session.id) ?? []).slice(-most);
    if (recent.length) {
      const list = h("span", "tile-log");
      for (const one of recent) {
        const line = h("span", one.ask ? "tile-q" : "");
        line.append(h("i", "", one.ask ? "요청" : "답"), one.says);
        list.append(line);
      }
      tile.append(list);
    }
    tile.append(h("span", "tile-facts", [CLIENT[session.client], session.model, "시작 " + ago(session.startedAt, now) + " 전", session.activity === "running" && session.nowFile ? "지금 " + session.nowFile.split("/").pop() : ""].filter(Boolean).join(" · ")));
    const meta = h("span", "tile-meta");
    const status = h("span", "tile-status");
    const quiet = quietFor(session, now);
    if (session.activity === "running" && session.needs) {
      // it has stopped to be allowed something, or to be answered: the one state that will not pass by itself
      tile.classList.add("needs");
      status.append(h("i", "bang", "!"), h("span", "", stateWord(session) + (quiet >= 2 ? " · " + quiet + "분째" : "")));
    } else if (session.failed) {
      // the last thing said to it from here came to nothing: nor does that pass by itself
      tile.classList.add("failed");
      tile.title = failedWord(session.failed) + ": " + session.failed.error;
      status.append(h("i", "bang bad", "!"), h("span", "bad", (session.activity === "running" ? "작업 중 · " : "") + failedWord(session.failed)));
      const farBang = h("i", "tile-far-bad", "!");
      farBang.setAttribute("aria-hidden", "true");
      tile.append(farBang);
    } else if (session.activity === "running") status.append(h("i", "pulse"), h("span", "", "작업 중" + (quiet >= 2 ? " · " + quiet + "분째 조용" : session.nowFile ? " · " + session.nowFile.split("/").pop() : "")));
    else if (session.activity === "waiting") status.append(h("i", "wait-dot"), h("span", "", "답 기다림"));
    else status.append(h("span", "", ago(session.updatedAt, now) + " 전"));
    meta.append(status);
    // the task Orca ran it for, by the name the person gave its worktree there; else the branch of the worktree it
    // worked in: sessions of one repository side by side are told apart by it
    if (session.orca) {
      const task = h("span", "tile-branch task", session.orca.name);
      task.title = "Orca 작업 " + orcaWords(session.orca);
      meta.append(task);
    } else if (session.worktree) {
      const branch = h("span", "tile-branch", session.worktree.branch ?? session.worktree.name);
      branch.title = branchWords(session.worktree);
      meta.append(branch);
    }
    // The small marks share one pill, and say how many only when there are more than one (the number is in their tip).
    const marks = h("span", "tile-marks");
    const changing = state.graph.shares.filter((share) => share.now.length && (share.a === session.id || share.b === session.id));
    if (changing.length) {
      // files another session is changing too, right now: the most pressing of the marks, so it comes first
      const files = [...new Set(changing.flatMap((share) => share.now))];
      const chip = h("span", "chipx now");
      chip.innerHTML = ICON.file;
      if (files.length > 1) chip.append(String(files.length));
      chip.title = "다른 세션도 지금 고치고 있는 파일: " + files.join(", ") + " (" + changing.map((share) => "‘" + (state.sessions.get(share.a === session.id ? share.b : share.a)?.title ?? "") + "’").join(", ") + ")";
      marks.append(chip);
    }
    const reserved = waitingFor(session.id);
    if (reserved) {
      const chip = h("span", "chipx reserved");
      chip.innerHTML = ICON.clock;
      chip.append("예약");
      chip.title = "턴이 끝나면 보낼 말이 예약되어 있습니다 (" + clock(reserved.said) + ") · 대화를 열면 말이 보입니다";
      marks.append(chip);
    }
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
    const off = [...(state.graph.near.get(session.id) ?? [])].filter((id) => !state.on.has(id) && !state.sessions.get(id)?.hidden);
    // a conclusion this session took in that the person has since said another takes the place of, and the new one it has not
    const stale = (state.snap!.conclusions ?? []).filter((one) => !one.replacedBy && one.old.includes(session.id));
    if (stale.length) {
      const chip = h("span", "chipx stale", "지난 결론");
      chip.title = "이 세션은 지난 결론만 받았습니다. 새 결론: " + stale.map((one) => "‘" + one.text.slice(0, 40) + (one.text.length > 40 ? "…" : "") + "’ (" + (state.sessions.get(one.sessionId)?.title ?? "") + ")").join(", ") + ". 누르면 새 결론을 엽니다.";
      chip.onclick = (event) => { event.stopPropagation(); act.openChat(stale[0].sessionId, stale[0].itemId); };
      marks.prepend(chip);
    }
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
    // which client: the same shape as in the talk header
    const client = h("i", "tile-client client-mark " + session.client);
    client.title = CLIENT[session.client];
    client.setAttribute("role", "img");
    client.setAttribute("aria-label", CLIENT[session.client]);
    meta.append(client);
    tile.append(meta);
    // close up: the turns context left or came into, as dots down a short line at the right side, each with its
    // number; a dot that stands for several neighbouring turns says how many. A short stroke at the side a line
    // leaves or enters by marks its height there. A dot opens the talk at its turn.
    const marked = dots.get(session.id);
    if (marked?.length) {
      tile.classList.add("has-turns");
      const column = h("span", "tile-turns");
      const turns = turnsIn(session.id);
      const y = (dot: Dot) => H / 2 + dot.at - EDGE; // (within the border)
      const rail = h("i", "turn-rail");
      rail.style.top = y(marked[0]) - 7 + "px";
      rail.style.height = y(marked[marked.length - 1]) - y(marked[0]) + 14 + "px"; // a little past the first dot and the last
      column.append(rail);
      marked.forEach((dot, index) => {
        const numbers = dot.turns.map((turn) => turns[turn].n);
        const first = turns[dot.turns[0]];
        for (const side of sides.get(session.id + " " + index) ?? []) {
          const stroke = h("i", "turn-side " + side);
          stroke.style.top = y(dot) + "px";
          column.append(stroke);
        }
        const mark = h("span", "turn-dot" + (numbers.length > 1 ? " many" : ""), numbers.length > 1 ? String(numbers.length) : "");
        mark.style.top = y(dot) + "px";
        const request = state.snap!.items.find((item) => item.id === first.id && item.kind === "prompt")?.label;
        mark.title = numbers.length > 1
          ? "턴 " + numbers.join(", ") + " · 더 확대하면 나뉩니다 · 누르면 대화가 그중 첫 턴으로 갑니다"
          : (numbers[0] ? "턴 " + numbers[0] : "첫 요청 전") + (request ? " · " + short(request, 40) : "") + " · 누르면 대화가 이 턴으로 갑니다";
        mark.setAttribute("role", "button");
        mark.onclick = (event) => { event.stopPropagation(); hidePeek(); act.openChat(session.id, first.id); };
        column.append(mark);
        if (numbers.length === 1) {
          const number = h("span", "turn-n", String(numbers[0]));
          number.style.top = y(dot) + "px";
          column.append(number);
        }
      });
      tile.append(column);
    }
    if (moving && going.has(session.id)) tile.classList.add("moving");
    tile.onpointerdown = (event) => grab(event, session.id, spot);
    tile.onclick = (event) => {
      if (Date.now() - movedAt < 350) return;
      hidePeek();
      // with ⌘ or Shift held it is picked; with ⌥ or Alt, opened in a window of its own, the talk that is open left as it is
      const how = pressed(event, session.id, "map");
      if (!how || (how === "window" && openApart(session.id))) return;
      act.openChat(session.id);
    };
    tile.onpointerenter = () => { if (moving) return; act.hover(session.id); if (Date.now() > state.calm) peek(session, tile); };
    tile.onpointerleave = () => { if (moving) return; act.hover(null); hidePeek(); };
    world.append(tile);
  }

  if (key !== shown) {
    d3.select(host).call(zoom.transform, fitted);
    shown = key;
  }
  markTrace();
  if (moving && going.size < 2) focusMap(moving); // the tile under the hand, and its lines, stay lit while everything is drawn again
}

/** Whether a press was meant for something else than opening or letting go: keys that pick are held. */
const pressesOther = (event: MouseEvent) => event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;

/** Shift held, a press that is dragged over the map draws a frame, and the tiles it touches are picked as well as what
 *  was picked before. Escape gives it up. The corner where it began stays where it is on the map while the wheel zooms. */
function sweep(event: PointerEvent) {
  if (event.button !== 0 || !event.shiftKey || menuPress(event)) return;
  const host = el<HTMLElement>("map");
  const at = (x: number, y: number) => { const box = host.getBoundingClientRect(); return d3.zoomTransform(host).invert([x - box.left, y - box.top]); };
  const [x0, y0] = at(event.clientX, event.clientY);
  const before = state.picked;
  let frame: HTMLElement | null = null;
  let touched = "";
  const move = (now: PointerEvent) => {
    if (!frame) {
      if (Math.hypot(now.clientX - event.clientX, now.clientY - event.clientY) < 5) return;
      frame = h("div");
      frame.id = "sweep";
      host.append(frame);
      host.setPointerCapture(event.pointerId); // (the tiles are made anew while it goes on; the map is not)
      hidePeek();
      act.hover(null);
    }
    const [x1, y1] = at(now.clientX, now.clientY);
    const part = partOf(x0, y0, x1, y1);
    const view = d3.zoomTransform(host);
    frame.style.left = view.applyX(part.left) + "px";
    frame.style.top = view.applyY(part.top) + "px";
    frame.style.width = (part.right - part.left) * view.k + "px";
    frame.style.height = (part.bottom - part.top) * view.k + "px";
    const under = [...placed].filter(([id, spot]) => state.on.has(id) && meets(part, { left: spot.x, top: spot.y, right: spot.x + W, bottom: spot.y + H })).map(([id]) => id);
    if (under.join() === touched) return;
    touched = under.join();
    setPicked(pickMore(before, under));
  };
  const key = (now: KeyboardEvent) => {
    if (now.key !== "Escape" || !frame) return;
    now.preventDefault();
    now.stopImmediatePropagation();
    setPicked(before);
    // (the button is still down: when it is let go, end sees to it that this is no press on what lies there)
    frame.remove();
    window.removeEventListener("pointermove", move);
    window.removeEventListener("keydown", key, true);
  };
  const end = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
    window.removeEventListener("keydown", key, true);
    if (!frame) return;
    frame.remove();
    state.calm = Date.now() + 1500;
    // the press that ends the frame is not also one on what lies under it
    const eat = (click: MouseEvent) => { click.stopPropagation(); click.preventDefault(); };
    window.addEventListener("click", eat, { capture: true, once: true });
    window.setTimeout(() => window.removeEventListener("click", eat, true), 0);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);
  window.addEventListener("keydown", key, true);
}

/** A press on a tile that may turn into moving it: it does once the pointer has gone a little way. The tile follows
 *  the pointer, its lines with it, and stays where it is let go. One of several picked takes the others along. */
function grab(event: PointerEvent, id: string, spot: Spot) {
  if (event.button !== 0 || event.shiftKey || menuPress(event) || fixed(id)) return;
  const host = el<HTMLElement>("map");
  const x0 = event.clientX;
  const y0 = event.clientY;
  let frame = 0;
  // With several projects on the map the tile's place is one within its project's part. That part keeps its upper
  // left corner: a tile dragged past the corner pushes the rest of the part, and the parts after it, along instead.
  // The view goes with what is pushed, so that the tile stays under the hand and its neighbours stay where they were.
  const off = shiftOf(id);
  const home = { x: spot.x - off.x, y: spot.y - off.y };
  const homes = new Map(along(id).map((one) => { const its = placed.get(one) ?? spot; return [one, { x: its.x - off.x, y: its.y - off.y }] as const; }));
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
      going = new Set(homes.keys());
      hidePeek();
      document.body.classList.add("moving");
    }
    const k = d3.zoomTransform(host).k;
    // the tile under the hand stands on the grid; the others keep how they stand to it
    const by = { x: Math.round((home.x + dx / k) / SNAP) * SNAP - home.x, y: Math.round((home.y + dy / k) / SNAP) * SNAP - home.y };
    for (const [one, its] of homes) pins.set(one, { x: its.x + by.x, y: its.y + by.y });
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
    settle([...homes.keys()]);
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

/** While a piece is being followed, the sessions and lines on its way stay lit and the rest steps back. So it is with
 *  a session the address asked to be looked at alone: it, the sessions a line ties it to, and those lines. */
function markTrace() {
  const world = el<HTMLElement>("world");
  const trace = state.trace;
  const focus = trace ? null : state.focus;
  world.classList.toggle("tracing", Boolean(trace || focus));
  world.querySelectorAll(".on-path").forEach((node) => node.classList.remove("on-path"));
  if (focus) {
    const tied = new Set([focus, ...(state.graph.near.get(focus) ?? []), ...state.graph.shares.flatMap((share) => (share.a === focus ? [share.b] : share.b === focus ? [share.a] : []))]);
    world.querySelectorAll<HTMLElement>(".tile").forEach((node) => node.classList.toggle("on-path", tied.has(node.dataset.id!)));
    world.querySelectorAll<HTMLElement>("[data-a]").forEach((node) => node.classList.toggle("on-path", node.dataset.a === focus || node.dataset.b!.split(" ").includes(focus)));
    return;
  }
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
