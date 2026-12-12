// The Context Flow map in a Herdr pane: the sessions of the Context Flow project the workspace's folder is in, what
// each is doing, the context that went between them (recorded ones drawn solid, pastes found drawn dashed) and the
// pieces waiting. A session an agent runs in a Herdr pane can be gone to. A piece is picked from a session's talk into
// the basket the Context Flow screen keeps too, and set to wait for a session (the hook in its agent's client takes
// it with the next prompt typed there), or sent to the agent now.
// A piece picked from a talk can be followed (r): where its text first appeared and where it went, as the screen's
// '조각의 길' lists it. And the sessions can be laid out over time (v), a line each, as the screen's time drawer
// does. Both are worked out by the screen's own modules, which integrations/sync.mjs copies into ../lib/web.
import { spawn } from "node:child_process";
import { ask, flowUrl, mapUrl, projectOf, tell, Unanswered } from "../lib/context-flow.mjs";
import { balanceLine } from "../lib/bizrouter.mjs";
import { agents, herdr, integrationFor, reportWaiting, sendNow, sessionOf, workspaceFolder } from "../lib/herdr.mjs";
import { Axis, fold, marks, MINUTE, unitFor } from "../lib/web/axis.mjs";
import { crowded, levelOf, runs as runsOf, runWords } from "../lib/web/digest.mjs";
import { crossingsOf, doingWords, marksOf, momentsOf, movedOf, SPLIT, stretchesOf as workOf } from "../lib/web/lanework.mjs";
import { rowAt, turn } from "../lib/web/playhead.mjs";
import { assignColours, colourHistory, paint, sessionOwner } from "../lib/web/session-colours.mjs";
import { turnsBySession } from "../lib/web/turns.mjs";
import { farNote, wayOf } from "../lib/web/way.mjs";
import { CLIENT, KIND, LINK } from "../lib/web/words.mjs";
import { readLast } from "./balance.mjs";

const HOOKLESS = { absent: "그 클라이언트에 Context Flow 플러그인(훅)이 없어 걸어 둔 조각이 실리지 않습니다", untrusted: "Codex에서 Context Flow 훅을 승인해야 실립니다" };
const LINE = { recorded: "━━▶", paste: "┄┄▶", waiting: "··▶" };
const [BOLD, DIM, INVERSE, GREEN, YELLOW, BLUE, RESET] = ["\x1b[1m", "\x1b[2m", "\x1b[7m", "\x1b[32m", "\x1b[33m", "\x1b[34m", "\x1b[0m"];
/** A client's shape, as on the screen: Codex a circle, Claude Code a square, Gemini CLI a diamond, the Gemini app a
 *  triangle, the agy CLI one upside down. */
const SHAPE = { codex: "●", claude: "■", gemini: "◆", antigravity: "▲", agy: "▼", orca: "⬡" };

/** A session's state in a word, and the colour of its mark. */
function stateOf(session) {
  if (session.activity === "running") return session.needs ? [session.needs === "approval" ? "허용 기다림" : "입력 기다림", YELLOW] : ["작업 중", GREEN];
  return session.activity === "waiting" ? ["답 기다림", BLUE] : ["쉬는 중", DIM];
}
const clock = (at) => new Date(at).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
const hhmm = (at) => new Date(at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });
const day = (at) => { const date = new Date(at); return String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0"); };

/** How many columns a character takes in a terminal: two for Hangul, the CJK scripts and most emoji. The marks this
 *  pane prints whose width is ambiguous (· … ₩) are counted as two, as a terminal set for Korean draws them, so that a
 *  line never runs past the pane's edge. */
const AMBIGUOUS = new Set(["·", "…", "₩"]);
const width = (char) => {
  const code = char.codePointAt(0);
  return AMBIGUOUS.has(char) || (code >= 0x1100 && code <= 0x115f) || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff)
    || (code >= 0xfe30 && code <= 0xfe4f) || (code >= 0xff00 && code <= 0xff60) || (code >= 0xffe0 && code <= 0xffe6) || (code >= 0x1f300 && code <= 0x1faff) ? 2 : 1;
};
/** How many columns a text takes in a terminal. */
const columns = (text) => [...String(text)].reduce((sum, char) => sum + width(char), 0);
/** Text on one line of at most room columns, cut with … where it does not fit. */
function fit(text, room) {
  const flat = String(text).replace(/\s+/g, " ");
  let used = 0;
  let out = "";
  for (const char of flat) {
    if (used + width(char) > room - width("…")) return out + "…";
    out += char;
    used += width(char);
  }
  return out;
}
/** Text padded with spaces to room columns (cut first if longer). */
const pad = (text, room) => {
  const cut = columns(text) > room ? fit(text, room) : text;
  return cut + " ".repeat(Math.max(0, room - columns(cut)));
};
/** The end of a text that fits in room columns: a line being typed, with what was typed last in sight. */
function tail(text, room) {
  let used = 0;
  let out = "";
  for (const char of [...text].reverse()) {
    if (used + width(char) > room) break;
    out = char + out;
    used += width(char);
  }
  return out;
}
/** Text broken into lines of at most room columns, for showing a stretch whole. */
function wrap(text, room) {
  const lines = [];
  for (const said of String(text).split("\n")) {
    let line = "";
    let used = 0;
    for (const char of said) {
      if (used + width(char) > room) {
        lines.push(line);
        line = "";
        used = 0;
      }
      line += char;
      used += width(char);
    }
    lines.push(line);
  }
  return lines;
}
/** A colour of the screen's (#rrggbb) for the terminal's text. */
const ink = (hex) => (/^#[0-9a-f]{6}$/i.test(hex ?? "") ? "\x1b[38;2;" + [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(";") + "m" : "");

// ---- what is shown

const map = { folder: null, project: null, sessions: [], links: [], waiting: [], hooks: {}, note: "", snap: null };
/** The snapshot as the screen reads it: every session by id, whose line each is on, each one's colour, items by id. */
let known = { everyone: new Map(), owner: (id) => id, colour: () => "", heads: new Map() };
let here = new Map(); // session id -> the agent of this workspace that runs it
let strangers = []; // agents of this workspace whose session Herdr does not know
let view = "map"; // map, talk, item, basket, way, time
let chosen = 0; // the session picked on the map, by its place in the list
let talk = { items: [], at: 0, sessionId: null, back: "map" }; // a session's talk, and the view it was opened from
let parts = { item: null, list: [], at: 0, marked: new Set() }; // the stretches of the item picked
let basket = { pieces: [], at: 0, marked: new Set() };
let way = null; // the piece being followed: what /api/trace said of it, with the piece and its text
let onWay = new Set(); // the sessions on its way, by the session each is drawn on
let wayAt = 0; // the stop picked on the way
let lanes = { view: null, before: null, cursor: null, at: 0 }; // the time flow: what is seen, the white line, the lane picked
let typing = null; // a line being typed: { label, value, done(value) }
let said = ""; // what was done last, or what went wrong
// The server did not answer the last reading of the map, or what a key asked of it since: listen() reads the map again
// until the server answers.
let unread = false;

const session = () => map.sessions[chosen] ?? null;

async function load() {
  unread = true; // until the server answers
  map.folder = workspaceFolder();
  const project = map.folder ? await projectOf(map.folder) : null;
  const snap = project ? await ask("/api/snapshot?project=" + encodeURIComponent(project.id)) : null;
  // a file one session read after another changed it is not drawn here yet: the pane draws pieces, pastes and what the records say was made
  if (snap) snap.links = snap.links.filter((one) => one.kind !== "read");
  unread = false;
  if (!project) {
    Object.assign(map, { project: null, sessions: [], links: [], waiting: [], note: map.folder ? "이 폴더에서 돈 세션이 Context Flow에 아직 없습니다" : "이 workspace의 폴더를 알 수 없습니다", snap: null });
    return;
  }
  map.note = ""; // what went wrong before stays on show until the map is read
  const id = session()?.id;
  map.project = project;
  map.snap = snap;
  map.sessions = snap.sessions.filter((one) => one.activity !== "archived" && one.origin !== "subagent" && one.origin !== "side").sort((one, other) => other.updatedAt - one.updatedAt);
  map.links = snap.links.filter((one) => one.from.sessionId !== one.to.sessionId);
  map.waiting = snap.waiting;
  map.hooks = snap.hooks;
  chosen = Math.max(0, map.sessions.findIndex((one) => one.id === id));
  const everyone = new Map(snap.sessions.map((one) => [one.id, one]));
  const owner = (sessionId) => sessionOwner(everyone, sessionId)?.id;
  const palette = new Map();
  try {
    for (const [sessionId, { hue, step }] of assignColours(colourHistory(snap))) palette.set(sessionId, paint("dark", hue, step));
  } catch { /* no colours */ }
  known = { everyone, owner, colour: (sessionId) => ink(palette.get(owner(sessionId) ?? sessionId)), heads: new Map(snap.items.map((item) => [item.id, item])) };
  if (way) onWay = wayIds();
  readPanes();
}

function readPanes() {
  const workspace = process.env.HERDR_WORKSPACE_ID;
  here = new Map();
  strangers = [];
  for (const agent of agents()) {
    if (workspace && agent.workspace_id && agent.workspace_id !== workspace) continue;
    if (sessionOf(agent)) here.set(sessionOf(agent), agent);
    else if (agent.pane_id !== process.env.HERDR_PANE_ID) strangers.push(agent);
  }
}

/** The ways context went to or from a session, one line each for every other session and kind, with how many. */
function waysOf(id) {
  const ways = new Map();
  const put = (other, dir, kind, text) => {
    const key = other + dir + kind;
    const one = ways.get(key) ?? { other, dir, kind, count: 0, text };
    one.count += 1;
    ways.set(key, one);
  };
  for (const link of map.links) {
    const kind = link.grade === "paste" ? "paste" : "recorded";
    if (link.to.sessionId === id) put(link.from.sessionId, "in", kind, link.excerpt);
    if (link.from.sessionId === id) put(link.to.sessionId, "out", kind, link.excerpt);
  }
  return [...ways.values()];
}
const titleOf = (id) => known.everyone.get(known.owner(id) ?? id)?.title ?? map.sessions.find((one) => one.id === id)?.title ?? "(지도에 없는 세션)";

// ---- drawing

const out = process.stdout;
function draw() {
  const cols = out.columns || 80;
  const rows = out.rows || 30;
  const lines = [];
  const last = readLast();
  const money = balanceLine(last.balance, Boolean(last.failure));
  const name = fit("Context Flow · " + (map.project?.name ?? "지도"), Math.max(16, cols - columns(money) - 2));
  lines.push(BOLD + name + RESET + "  " + DIM + fit(money, cols - columns(name) - 2) + RESET);
  lines.push(DIM + fit(map.folder ?? "", cols) + RESET);
  if (map.note) lines.push(YELLOW + fit(map.note, cols) + RESET);
  let keys = "";
  if (view === "map") keys = drawMap(lines, cols, rows);
  else if (view === "talk") keys = drawTalk(lines, cols, rows);
  else if (view === "item") keys = drawItem(lines, cols, rows);
  else if (view === "way") keys = drawWay(lines, cols, rows);
  else if (view === "time") keys = drawTime(lines, cols, rows);
  else keys = drawBasket(lines, cols, rows);
  const foot = [DIM + fit(keys, cols) + RESET, typing ? tail(typing.label + typing.value + "▏", cols) : fit(said, cols)];
  const body = lines.slice(0, Math.max(0, rows - foot.length));
  while (body.length < rows - foot.length) body.push("");
  out.write("\x1b[H" + [...body, ...foot].map((line) => line + "\x1b[K").join("\r\n"));
}

/** A list cut to the rows there are, kept so that the line picked is shown. */
function inView(list, at, room) {
  const start = Math.max(0, Math.min(at - Math.floor(room / 2), list.length - room));
  return { start, shown: list.slice(start, start + room) };
}

function drawMap(lines, cols, rows) {
  const picked = session();
  const room = Math.max(3, Math.floor((rows - lines.length - 4) / 2));
  const { start, shown } = inView(map.sessions, chosen, room);
  shown.forEach((one, at) => {
    const [word, colour] = stateOf(one);
    const agent = here.get(one.id);
    // a session on the way of the piece being followed is marked at the start of its line
    const right = CLIENT[one.client] + " · " + word + (agent ? " · " + agent.pane_id : "");
    const mark = start + at === chosen ? INVERSE : "";
    const title = fit(one.title || "(제목 없음)", Math.max(8, cols - columns(right) - 6));
    lines.push((onWay.has(one.id) ? BOLD + "▸" : " ") + RESET + mark + colour + "●" + RESET + mark + (onWay.has(one.id) ? BOLD : "") + " " + title + RESET + mark + "  " + DIM + fit(right, cols - columns(title) - 6) + RESET);
  });
  if (!map.sessions.length && !map.note) lines.push(DIM + "세션이 없습니다" + RESET);
  for (const agent of strangers) lines.push(YELLOW + fit(agent.pane_id + " " + agent.agent + ": Herdr가 이 에이전트의 세션을 모릅니다. " + (integrationFor(agent) ?? "Herdr integration이 없는 에이전트입니다"), cols) + RESET);
  if (picked) {
    lines.push("", BOLD + fit("‘" + picked.title + "’", cols) + RESET);
    for (const one of waysOf(picked.id)) {
      const what = one.kind === "paste" ? "붙여넣기(찾아낸 것)" : "전달";
      lines.push(fit("  " + (one.dir === "in" ? LINE[one.kind] + " ‘" + titleOf(one.other) + "’에서 " : "‘" + titleOf(one.other) + "’으로 " + LINE[one.kind] + " ") + what + (one.count > 1 ? " " + one.count : ""), cols));
    }
    const waiting = map.waiting.filter((one) => one.to.sessionId === picked.id);
    if (waiting.length) {
      lines.push(BLUE + fit("  걸어 둔 조각 " + waiting.length + " · " + (HOOKLESS[map.hooks[picked.client]] ?? "이 세션에 다음 말을 치면 함께 갑니다"), cols) + RESET);
      for (const one of waiting) lines.push(fit("  " + LINE.waiting + " ‘" + titleOf(one.from.sessionId) + "’: " + one.excerpt, cols));
    }
  }
  return "↑↓ 고르기  Enter 그 pane으로  t 대화에서 조각 고르기  b 바구니에서 걸기·보내기  v 시간 흐름" + (way ? "  w 조각의 길" : "") + "  o 브라우저로 전체 지도  r 다시 읽기  q 닫기";
}

function drawTalk(lines, cols, rows) {
  lines.push(BOLD + fit("‘" + titleOf(talk.sessionId) + "’의 대화", cols) + RESET);
  const { start, shown } = inView(talk.items, talk.at, rows - lines.length - 3);
  shown.forEach((item, at) => lines.push((start + at === talk.at ? INVERSE : "") + fit(KIND[item.kind] + " " + clock(item.at) + "  " + item.text, cols) + RESET));
  if (!talk.items.length) lines.push(DIM + "대화가 없습니다" + RESET);
  return "↑↓ 고르기  Enter 이 말에서 고르기  Esc " + ({ way: "조각의 길로", time: "시간 흐름으로" }[talk.back] ?? "지도로");
}

function drawItem(lines, cols, rows) {
  const item = parts.item;
  lines.push(BOLD + fit("‘" + titleOf(item.sessionId) + "’ · " + KIND[item.kind] + " " + clock(item.at), cols) + RESET);
  const preview = Math.min(10, Math.floor((rows - lines.length) / 3));
  const { start, shown } = inView(parts.list, parts.at, rows - lines.length - preview - 4);
  shown.forEach((part, at) => {
    const index = start + at;
    lines.push((index === parts.at ? INVERSE : "") + (parts.marked.has(index) ? "[x] " : "[ ] ") + fit(item.text.slice(part.start, part.end), cols - 4) + RESET);
  });
  const current = parts.list[parts.at];
  if (current) {
    lines.push(DIM + "─".repeat(Math.min(cols, 40)) + RESET);
    lines.push(...wrap(item.text.slice(current.start, current.end), cols).slice(0, preview));
  }
  return "↑↓ 고르기  Space 표시  a 바구니에 담기  r 되짚기(표시한 첫 문단부터 끝 문단까지, 없으면 이 문단)  Esc 대화로";
}

function drawBasket(lines, cols, rows) {
  const target = session();
  const agent = target && here.get(target.id);
  lines.push(BOLD + fit("바구니 → 받을 세션 ‘" + (target?.title ?? "") + "’ " + (agent ? agent.pane_id : "(이 workspace에 pane 없음)"), cols) + RESET);
  const { start, shown } = inView(basket.pieces, basket.at, rows - lines.length - 3);
  shown.forEach((piece, at) => {
    const index = start + at;
    lines.push((index === basket.at ? INVERSE : "") + (basket.marked.has(index) ? "[x] " : "[ ] ") + fit("‘" + (piece.where?.title ?? "") + "’ " + KIND[piece.kind] + ": " + piece.text, cols - 4) + RESET);
  });
  if (!basket.pieces.length) lines.push(DIM + "대화에서 조각을 담으면 여기에 모입니다" + RESET);
  return "↑↓ 고르기  Space 표시  w 다음 말에 싣기  s 지금 보내기  r 되짚기  x 바구니에서 빼기  Esc 지도로";
}

// ---- the way of a piece, as the screen's '조각의 길' lists it: a stop each place its text was, a hop between

const wayRows = () => (way ? wayOf(way, known.heads, known.everyone.get(way.piece.sessionId)?.updatedAt ?? 0) : []);
/** The sessions on the way, by the session each is drawn on. Stops of a project not on the map are on no line. */
const wayIds = () => new Set(wayRows().filter((row) => row.stop && !row.far).map((row) => known.owner(row.sessionId) ?? row.sessionId));

function drawWay(lines, cols, rows) {
  const all = wayRows();
  const stops = all.filter((row) => row.stop);
  const back = way.steps.filter((step) => step.dir === "back").length;
  lines.push(BOLD + "조각이 지나온 길" + RESET + DIM + " · 온 길 " + back + " · 간 길 " + (way.steps.length - back) + RESET);
  // each stop takes up to three lines (who and when, what it is, its text), each hop one
  const drawn = [];
  for (const row of all) {
    const indent = " ".repeat(row.depth * 2);
    if (!row.stop) {
      drawn.push({ line: indent + "  " + (row.from ? known.colour(row.from) : DIM) + (row.found ? "┆ " : "│ ") + RESET + DIM + fit(row.words, cols - indent.length - 4) + RESET });
      continue;
    }
    const picked = stops.indexOf(row) === wayAt;
    const mark = picked ? INVERSE : "";
    const shape = (row.far ? DIM : known.colour(row.sessionId)) + (SHAPE[row.far?.client ?? known.everyone.get(row.sessionId)?.client] ?? "●") + RESET;
    const who = row.far ? row.far.title || "다른 프로젝트의 세션" : titleOf(row.sessionId);
    const pane = !row.far && here.get(known.owner(row.sessionId) ?? row.sessionId);
    // a long title is cut, and when it was said stays in sight
    const when = " · " + clock(row.at) + (pane ? " · " + pane.pane_id : "");
    drawn.push({ stop: true, picked, line: indent + shape + " " + mark + (row.self ? BOLD : "") + fit(who, Math.max(8, cols - indent.length - 2 - columns(when))) + when + RESET });
    drawn.push({ line: indent + "  " + DIM + fit(row.far ? farNote(row.far) : row.note, cols - indent.length - 2) + RESET });
    if (row.text) drawn.push({ line: indent + "  " + fit(row.text, cols - indent.length - 2) });
  }
  if (!way.steps.length) drawn.push({ line: DIM + "이 조각이 다른 세션에서 왔거나 다른 세션으로 간 흔적은 찾지 못했습니다." + RESET });
  const at = Math.max(0, drawn.findIndex((one) => one.picked));
  const { shown } = inView(drawn, at, rows - lines.length - 3);
  lines.push(...shown.map((one) => one.line));
  return "↑↓ 자리 고르기  Enter 그 대화의 그 자리 열기  g 그 세션의 pane으로  x 따라가기 끝내기  Esc 지도로";
}

/** Follow a piece: its way, read from the server, as the screen's '조각의 길'. */
async function follow(piece, text) {
  const query = new URLSearchParams({ project: map.project.id, item: piece.itemId, start: String(piece.start), end: String(piece.end) });
  const got = await ask("/api/trace?" + query);
  way = { piece: { sessionId: piece.sessionId, itemId: piece.itemId, start: piece.start, end: piece.end }, text: String(text).slice(0, 600), steps: got.steps, left: got.left };
  onWay = wayIds();
  wayAt = Math.max(0, wayRows().filter((row) => row.stop).findIndex((row) => row.self));
  view = "way";
  said = "";
}

/** Open a session's talk: at an item, or at the last thing said by a moment; back: the view Esc goes back to. */
async function openTalk(sessionId, { item, at, back = "map" } = {}) {
  const items = (await ask("/api/talk?session=" + encodeURIComponent(sessionId))).items;
  let index = item ? items.findIndex((one) => one.id === item) : -1;
  if (index === -1 && at !== undefined) index = items.indexOf(rowAt(items, at));
  talk = { items, at: index === -1 ? Math.max(0, items.length - 1) : index, sessionId, back };
  const owner = known.owner(sessionId) ?? sessionId;
  const onMap = map.sessions.findIndex((one) => one.id === owner);
  if (onMap !== -1) chosen = onMap;
  view = "talk";
}

// ---- the time flow, as the screen's time drawer: a line each session, time across, idle time folded

/** A column of the terminal is this many of the screen's pixels: the axis and the rules for how much of a lane to keep
 *  (digest.mjs) are the screen's, laid over columns. */
const CELL = 8;
const STEP = 1.6;
/** Room on the left for the names. */
const NAMES = 16;

/** The sessions laid out, by when they began. */
const laneSessions = () => [...map.sessions].sort((one, other) => one.startedAt - other.startedAt);

/** The axis over the room there is, and the moments seen at its two edges. */
function laneAxis(cols) {
  const shown = laneSessions();
  const spans = fold(momentsOf(map.snap?.items ?? [], shown, Date.now()));
  const room = Math.max(10, cols - NAMES - 1) * CELL;
  const whole = spans.length ? { from: spans[0].a, to: spans[spans.length - 1].a + spans[spans.length - 1].len } : null;
  if (lanes.view && (!whole || lanes.view.to < whole.from || lanes.view.from > whole.to)) lanes.view = null;
  const axis = new Axis(spans, 0, room, lanes.view);
  if (lanes.view && axis.fitted) lanes.view = null;
  return { axis, shown, spans, whole };
}

function drawTime(lines, cols, rows) {
  const { axis, shown, spans, whole } = laneAxis(cols);
  if (!shown.length || !whole) {
    lines.push(DIM + "세션이 없습니다" + RESET);
    return "Esc 지도로";
  }
  if (lanes.cursor === null) lanes.cursor = whole.to;
  const cells = Math.max(10, cols - NAMES - 1);
  const col = (at) => Math.floor(axis.x(at) / CELL);
  const cursorCol = col(lanes.cursor);
  const items = map.snap.items;
  const ids = new Set(shown.map((one) => one.id));
  // the clock, as the screen's: where each span begins and, between, marks in the finest step that leaves room for
  // its words, with the day where it changes; a word that would touch the one before, or say the same day again, is
  // left out
  const unit = unitFor(axis.k, 7 * CELL);
  const offset = (at) => new Date(at).getTimezoneOffset();
  const clockRow = Array(cells).fill(" ");
  let lastDay = "";
  let taken = -2;
  const label = (at) => {
    const from = col(at);
    const today = day(at);
    const text = unit >= 1440 * MINUTE ? today : today !== lastDay ? today + " " + hhmm(at) : hhmm(at);
    if (from < 0 || from <= taken + 1 || from + text.length > cells || text === lastDay) return;
    [...text].forEach((char, n) => (clockRow[from + n] = char));
    lastDay = today;
    taken = from + text.length - 1;
  };
  spans.forEach((span) => {
    label(span.a);
    for (const mark of marks(span, unit, offset)) label(mark);
  });
  const foldRow = Array(cells).fill(false);
  spans.forEach((span, n) => { if (n) { const at = Math.floor((axis.x(span.a) - axis.fold / 2) / CELL); if (at >= 0 && at < cells) foldRow[at] = true; } });
  lines.push(BOLD + "시간 흐름" + RESET + DIM + " · " + (axis.fitted ? "전체" : clock(axis.at(0)) + " – " + clock(axis.at(axis.room))) + " · 하얀 선 " + clock(lanes.cursor) + RESET);
  lines.push(" ".repeat(NAMES) + " " + DIM + clockRow.join("") + RESET);
  // each lane: what was said, the stretches of work, where context crossed, and what came in from another lane
  const turns = turnsBySession(items);
  const crossings = crossingsOf(map.snap.links, ids, known.owner, turns);
  const moved = movedOf(map.snap.links, ids, known.owner);
  const room = Math.max(3, rows - lines.length - 3 - Math.min(shown.length, 8) - 2);
  lanes.at = Math.min(lanes.at, shown.length - 1);
  const { start, shown: seen } = inView(shown, lanes.at, room);
  const rowOf = new Map(shown.map((one, n) => [one.id, n]));
  // how much of each lane is kept, by its own room (digest.mjs): worked out for every lane first, as the screen does,
  // since what came in from another lane is left out where either lane keeps only where it was split
  const seenAt = (at) => axis.x(at) >= 0 && axis.x(at) <= axis.room;
  const inside = (at) => Math.min(Math.max(axis.x(at), 0), axis.room);
  const lane = new Map();
  for (const one of shown) {
    const mine = items.filter((item) => item.sessionId === one.id && item.at).sort((a, b) => a.at - b.at);
    if (!mine.length) continue;
    const wide = inside(mine[mine.length - 1].at) - inside(mine[0].at);
    const stretches = workOf(mine);
    const places = crossings.get(one.id) ?? [];
    lane.set(one.id, { mine, wide, stretches, places, level: levelOf(wide, stretches.filter((stretch) => seenAt(stretch.a)).length, places.filter((place) => seenAt(place.at)).length) });
  }
  seen.forEach((one, n) => {
    const index = start + n;
    const colour = known.colour(one.id);
    const cell = Array.from({ length: cells }, (_, at) => (foldRow[at] ? DIM + "┊" + RESET : " "));
    const put = (at, char, paint = colour) => { const c = col(at); if (c >= 0 && c < cells) cell[c] = paint + char + RESET; };
    const drawn = lane.get(one.id);
    if (drawn) {
      const { mine, wide, stretches, places, level } = drawn;
      for (let at = Math.max(0, col(mine[0].at)); at <= Math.min(cells - 1, col(mine[mine.length - 1].at)); at += 1) if (!foldRow[at]) cell[at] = colour + DIM + "─" + RESET;
      if (level !== "turns") {
        const kept = level === "moves" ? places : places.filter((place) => SPLIT.has(place.link.kind));
        const quiet = level === "splits" && crowded(wide, kept.filter((place) => seenAt(place.at)).length);
        for (const run of runsOf(stretches, kept.map((place) => place.at))) {
          for (let at = Math.max(0, col(run.a)); at <= Math.min(cells - 1, col(run.b)); at += 1) cell[at] = colour + "━" + RESET;
          const words = runWords(run.turns, (col(run.b) - col(run.a) + 1) * CELL, quiet);
          if (words) [...words].forEach((char, n) => { const at = col(run.a) + n * (width(char) > 1 ? 2 : 1); if (at >= 0 && at < cells) cell[at] = DIM + char + RESET; });
        }
        for (const place of kept) put(place.at, SPLIT.has(place.link.kind) ? "◆" : "◇");
      } else {
        for (const stretch of stretches) for (let at = Math.max(0, col(stretch.a)); at <= Math.min(cells - 1, col(stretch.b)); at += 1) cell[at] = colour + "━" + RESET;
        const marks = marksOf(mine);
        for (const item of marks.answer) put(item.at, "●");
        for (const item of marks.change) put(item.at, "■");
        for (const item of marks.prompt) put(item.at, "│");
      }
    }
    // context that came in from another lane, where it arrived: an arrow pointing the way it came
    for (const came of moved) {
      if (came.to !== one.id) continue;
      if (!SPLIT.has(came.link.kind) && (lane.get(came.to)?.level === "splits" || lane.get(came.from)?.level === "splits")) continue;
      put(came.at, (rowOf.get(came.from) ?? 0) < index ? "↓" : "↑", known.colour(came.from) + (came.link.grade === "paste" ? DIM : BOLD));
    }
    if (cursorCol >= 0 && cursorCol < cells) cell[cursorCol] = INVERSE + cell[cursorCol] + RESET;
    const name = (onWay.has(one.id) ? BOLD : "") + colour + (SHAPE[one.client] ?? "●") + RESET + (index === lanes.at ? INVERSE : "") + (onWay.has(one.id) ? BOLD : "") + " " + pad(one.title || "(제목 없음)", NAMES - 3) + RESET;
    lines.push(name + " " + cell.join(""));
  });
  // what each session was doing at the white line
  lines.push(DIM + "─".repeat(Math.min(cols, 60)) + RESET);
  const listed = inView(shown, lanes.at, Math.max(1, rows - lines.length - 3)).shown;
  for (const one of listed) {
    const doing = doingWords(items, one.id, lanes.cursor);
    lines.push((one === shown[lanes.at] ? INVERSE : "") + known.colour(one.id) + (SHAPE[one.client] ?? "●") + RESET + " " + pad(one.title || "(제목 없음)", NAMES - 3) + " " + (doing ? fit(doing, cols - NAMES - 1) : DIM + "쉬는 중" + RESET) + RESET);
  }
  return "↑↓ 세션  ←→ 하얀 선  = 확대  - 축소  \\ 전체  Enter 그 세션의 그 시각 대화  Esc 지도로";
}

/** The white line moved by a column; past an edge, the lanes turn a page along time. */
function nudge(by) {
  const { axis, whole } = laneAxis(out.columns || 80);
  if (!whole) return;
  const from = lanes.cursor ?? whole.to;
  const start = axis.x(from);
  // a column into a fold wider than two columns is still the moment at its near edge: the line goes on until it is past
  let x = start + by * CELL;
  while (axis.at(x) === from && Math.abs(x - start) <= axis.fold + CELL) x += by * CELL;
  const dx = turn(x, 0, axis.room);
  const next = Math.min(Math.max(x, 0), axis.room);
  lanes.cursor = axis.at(next);
  if (dx && !axis.fitted) {
    lanes.view = axis.pan(dx);
    lanes.cursor = new Axis(axis.spans, 0, axis.room, lanes.view).at(next - dx);
  }
}

/** Zoom about the white line (or the middle, while it is not seen). */
function zoomLanes(factor) {
  const { axis, whole } = laneAxis(out.columns || 80);
  if (!whole) return;
  const x = axis.x(lanes.cursor ?? whole.to);
  lanes.view = axis.zoom(factor, x >= 0 && x <= axis.room ? x : axis.room / 2);
}

// ---- doing

const wire = (piece) => ({ sessionId: piece.sessionId, itemId: piece.itemId, start: piece.start, end: piece.end, ...(piece.summary ? { summary: piece.summary } : {}), ...(piece.where?.project && piece.where.project !== map.project?.id ? { project: piece.where.project } : {}) });

/** The stretches of an item a piece is picked from: its paragraphs, or its lines when it has one paragraph. */
function stretchesOf(text) {
  const cut = (pattern) => {
    const list = [];
    let start = 0;
    for (const found of text.matchAll(pattern)) {
      list.push({ start, end: found.index });
      start = found.index + found[0].length;
    }
    list.push({ start, end: text.length });
    return list.filter((one) => text.slice(one.start, one.end).trim());
  };
  const paragraphs = cut(/\n[ \t]*\n/g);
  return paragraphs.length > 1 ? paragraphs : cut(/\n/g);
}

async function readBasket() {
  basket.pieces = (await ask("/api/basket")).pieces;
  basket.at = Math.min(basket.at, Math.max(0, basket.pieces.length - 1));
}

/** The paragraphs marked in the item picked (from the first marked to the last), or the one picked, as a piece. */
function pickedPiece() {
  const item = parts.item;
  const marked = [...parts.marked].sort((a, b) => a - b);
  const [first, last] = marked.length ? [parts.list[marked[0]], parts.list[marked.at(-1)]] : [parts.list[parts.at], parts.list[parts.at]];
  return { sessionId: item.sessionId, itemId: item.id, start: first.start, end: last.end, text: item.text.slice(first.start, last.end), kind: item.kind };
}

async function keep() {
  const piece = pickedPiece();
  const from = known.everyone.get(piece.sessionId) ?? session();
  await readBasket();
  if (!basket.pieces.some((one) => one.itemId === piece.itemId && one.start === piece.start && one.end === piece.end && !one.summary)) {
    basket.pieces.push({ ...piece, id: Math.random().toString(36).slice(2, 10), at: Date.now(), where: { project: map.project.id, projectName: map.project.name, title: from.title, client: from.client } });
    await tell("/api/basket", { pieces: basket.pieces });
  }
  parts.marked.clear();
  said = "바구니에 담았습니다 (" + piece.text.length.toLocaleString("ko-KR") + "자)";
}

/** The pieces marked in the basket, or the one picked. A session is not sent its own words back. */
function going(target) {
  const marked = basket.marked.size ? [...basket.marked].map((at) => basket.pieces[at]) : [basket.pieces[basket.at]];
  return marked.filter((piece) => piece && (piece.sessionId !== target.id || piece.left));
}

async function setToWait() {
  const target = session();
  const pieces = going(target);
  if (!pieces.length) return void (said = "걸 조각이 없습니다");
  const done = await tell("/api/queue", { project: map.project.id, session: target.id, pieces: pieces.map(wire) });
  said = "조각 " + done.queued.length + "개를 ‘" + target.title + "’에 걸었습니다. " + (HOOKLESS[done.hook] ?? "그 세션에 다음 말을 치면 함께 갑니다");
  basket.marked.clear();
  const agent = here.get(target.id);
  if (agent) reportWaiting(agent);
  await load();
}

function sendTo(target) {
  const agent = here.get(target.id);
  if (!agent) return void (said = "이 세션을 돌리는 에이전트가 이 workspace의 pane에 없습니다. 걸어 두면(w) 그 세션에 다음 말을 칠 때 함께 갑니다");
  const pieces = going(target);
  typing = {
    label: "함께 보낼 말(비우면 조각만, Esc 그만두기): ",
    value: "",
    done: async (text) => {
      const sent = await sendNow({ pane: agent.pane_id, project: map.project.id, session: target.id, text, pieces: pieces.map(wire) });
      said = sent ? "조각 " + sent + "개를 ‘" + target.title + "’(" + agent.pane_id + ")에 보냈습니다" : "보낼 조각이 없습니다";
      basket.marked.clear();
      reportWaiting(agent);
      await load();
    },
  };
}

function open(url) {
  spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
}

const move = (at, by, length) => Math.max(0, Math.min(length - 1, at + by));

async function press(key) {
  if (typing) {
    // pasted words come in one piece, possibly with the Enter that ends them
    if (key.length > 1 && key.endsWith("\r") && !key.startsWith("\x1b")) {
      typing.value += key.slice(0, -1);
      key = "\r";
    }
    if (key === "\r") {
      const { done, value } = typing;
      typing = null;
      await done(value.trim());
    } else if (key === "\x1b") typing = null;
    else if (key === "\x7f") typing.value = [...typing.value].slice(0, -1).join("");
    else if (!key.startsWith("\x1b") && key >= " ") typing.value += key;
    return;
  }
  const up = key === "\x1b[A" || key === "k";
  const down = key === "\x1b[B" || key === "j";
  const back = key === "\x1b" || key === "\x1b[D" || key === "h";
  if (view === "map") {
    if (up || down) chosen = move(chosen, up ? -1 : 1, map.sessions.length);
    else if (key === "\r") {
      const agent = session() && here.get(session().id);
      if (!agent) said = "이 세션을 돌리는 에이전트가 이 workspace의 pane에 없습니다";
      else {
        herdr(["agent", "focus", agent.pane_id]);
        said = agent.pane_id + "로 옮겼습니다";
      }
    } else if (key === "t" && session()) await openTalk(session().id);
    else if (key === "b" && session()) {
      await readBasket();
      view = "basket";
    } else if (key === "v" && map.snap) view = "time";
    else if (key === "w" && way) view = "way";
    else if (key === "o" && map.project) open(mapUrl(map.project.id));
    else if (key === "r") await load();
    else if (key === "q") quit();
  } else if (view === "talk") {
    if (up || down) talk.at = move(talk.at, up ? -1 : 1, talk.items.length);
    else if ((key === "\r" || key === "\x1b[C" || key === "l") && talk.items[talk.at]) {
      const item = talk.items[talk.at];
      parts = { item, list: stretchesOf(item.text), at: 0, marked: new Set() };
      view = "item";
    } else if (back) view = talk.back;
  } else if (view === "item") {
    if (up || down) parts.at = move(parts.at, up ? -1 : 1, parts.list.length);
    else if (key === " ") parts.marked.has(parts.at) ? parts.marked.delete(parts.at) : parts.marked.add(parts.at);
    else if (key === "a" && parts.list.length) await keep();
    else if (key === "r" && parts.list.length) {
      const piece = pickedPiece();
      await follow(piece, piece.text);
    } else if (back) view = "talk";
  } else if (view === "way") {
    const stops = wayRows().filter((row) => row.stop);
    const stop = stops[wayAt];
    if (up || down) wayAt = move(wayAt, up ? -1 : 1, stops.length);
    else if (key === "\r" && stop && !stop.far) await openTalk(stop.sessionId, { item: stop.itemId, at: stop.at, back: "way" });
    else if (key === "\r" && stop?.far) said = farNote(stop.far) + " · 그 프로젝트의 폴더에서 연 지도에서 이어 따라갑니다";
    else if (key === "g" && stop && !stop.far) {
      const agent = here.get(known.owner(stop.sessionId) ?? stop.sessionId);
      if (!agent) said = "이 세션을 돌리는 에이전트가 이 workspace의 pane에 없습니다";
      else {
        herdr(["agent", "focus", agent.pane_id]);
        said = agent.pane_id + "로 옮겼습니다";
      }
    } else if (key === "x") {
      way = null;
      onWay = new Set();
      view = "map";
    } else if (key === "\x1b") view = "map";
  } else if (view === "time") {
    const shown = laneSessions();
    if (up || down) lanes.at = move(lanes.at, up ? -1 : 1, shown.length);
    else if (key === "\x1b[D") nudge(-1);
    else if (key === "\x1b[C") nudge(1);
    else if (key === "=" || key === "+") zoomLanes(STEP);
    else if (key === "-" || key === "_") zoomLanes(1 / STEP);
    else if (key === "\\") {
      if (lanes.view) { lanes.before = lanes.view; lanes.view = null; }
      else if (lanes.before) lanes.view = lanes.before;
    } else if (key === "\r" && shown[lanes.at]) await openTalk(shown[lanes.at].id, { at: lanes.cursor ?? undefined, back: "time" });
    else if (key === "\x1b") view = "map";
  } else {
    if (up || down) basket.at = move(basket.at, up ? -1 : 1, basket.pieces.length);
    else if (key === " ") basket.marked.has(basket.at) ? basket.marked.delete(basket.at) : basket.marked.add(basket.at);
    else if (key === "x" && basket.pieces[basket.at]) {
      const gone = basket.pieces[basket.at].id;
      basket.pieces = basket.pieces.filter((one) => one.id !== gone);
      basket.marked.clear();
      await tell("/api/basket", { pieces: basket.pieces });
    } else if (key === "w") await setToWait();
    else if (key === "s") sendTo(session());
    else if (key === "r" && basket.pieces[basket.at]) {
      // a piece of another project is followed in its own project, where its lines are; a summary is no stretch of anything said
      const piece = basket.pieces[basket.at];
      if (piece.summary || (piece.where?.project && piece.where.project !== map.project?.id)) said = "다른 프로젝트의 조각이나 요약은 여기서 되짚지 않습니다";
      else await follow(piece, piece.text);
    } else if (back) view = "map";
  }
}

// ---- running

function quit() {
  out.write("\x1b[?7h\x1b[?25h\x1b[?1049l");
  process.exit(0);
}

/** Read the map again whenever the server says the project's records changed (its /api/events), and the panes now
 *  and then: an agent started or gone in this workspace changes nothing in the records. A map the server did not
 *  answer for (it was away, or slow to answer) is read again every few seconds, so that it comes once the server
 *  answers, with no key pressed. When the server goes away, which ends what it tells, the map is read again at once,
 *  so that the pane says so then. */
async function listen() {
  for (;;) {
    try {
      if (unread) {
        await load().catch((error) => (map.note = error.message));
        draw();
      }
      if (unread || !map.project) throw new Error("no map to follow yet");
      const response = await fetch(flowUrl() + "/api/events?project=" + encodeURIComponent(map.project.id));
      const reader = response.body.getReader();
      // until the server goes away, or does not answer for the map when it says the records changed: then the map is
      // read again first
      while (!unread) {
        const { value, done } = await reader.read().catch(() => ({ done: true })); // ended, or broken off
        if (done) {
          await load().catch((error) => (map.note = error.message));
          draw();
          break;
        }
        if (Buffer.from(value).toString("utf8").includes('"t":"changed"')) {
          await load().catch((error) => (map.note = error.message));
          draw();
        }
      }
      await reader.cancel();
    } catch { /* the server is away, or there is no map to follow: try again in a while */ }
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
}

// The pane's own screen, without a cursor, and without wrapping: a line longer than the pane is cut at its edge
// instead of pushing the lines above it off the screen.
out.write("\x1b[?1049h\x1b[?25l\x1b[?7l");
process.on("SIGTERM", quit);
process.on("SIGHUP", quit);
out.on("resize", draw);
process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
/** The keys in what the terminal sent at once: a key held down, or keys pressed fast, come several to a piece. Words
 *  being typed go as they came, since a paste is one piece. */
const keysIn = (chunk) => (typing ? [chunk] : chunk.match(/\x1b\[[0-9;]*[~A-Za-z]|\x1bO.|\x1b|[^\x1b]/gsu) ?? []);
let pressing = Promise.resolve();
process.stdin.on("data", (chunk) => {
  for (const key of keysIn(chunk)) {
    if (key === "\x03") quit();
    pressing = pressing
      .then(() => press(key))
      .catch((error) => {
        if (error instanceof Unanswered) {
          // said above the map, as a reading that went wrong is, until the map is read again
          map.note = error.message;
          unread = true;
        } else said = error.message;
      })
      .finally(draw);
  }
});
// The first map of a big project takes the server a few seconds: the pane says it is being read meanwhile, and the
// note stays until the server answers (load()).
map.folder = workspaceFolder();
map.note = "지도를 읽는 중입니다";
draw();
await load().catch((error) => (map.note = error.message));
draw();
setInterval(() => {
  try {
    readPanes();
  } catch (error) {
    said = error.message;
  }
  draw();
}, 5000);
void listen();
