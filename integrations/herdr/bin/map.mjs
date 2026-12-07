// The Context Flow map in a Herdr pane: the sessions of the Context Flow project the workspace's folder is in, what
// each is doing, the context that went between them (recorded ones drawn solid, pastes found drawn dashed) and the
// pieces waiting. A session an agent runs in a Herdr pane can be gone to. A piece is picked from a session's talk into
// the basket the Context Flow screen keeps too, and set to wait for a session (the hook in its agent's client takes
// it with the next prompt typed there), or sent to the agent now.
import { spawn } from "node:child_process";
import { ask, flowUrl, mapUrl, projectOf, tell } from "../lib/context-flow.mjs";
import { balanceLine } from "../lib/bizrouter.mjs";
import { agents, herdr, integrationFor, reportWaiting, sendNow, sessionOf, workspaceFolder } from "../lib/herdr.mjs";
import { readLast } from "./balance.mjs";

const CLIENT = { codex: "Codex", claude: "Claude Code", gemini: "Gemini CLI", antigravity: "Gemini 앱", agy: "agy CLI" };
const KIND = { prompt: "지시", answer: "답변", change: "변경" };
const HOOKLESS = { absent: "그 클라이언트에 Context Flow 플러그인(훅)이 없어 걸어 둔 조각이 실리지 않습니다", untrusted: "Codex에서 Context Flow 훅을 승인해야 실립니다" };
const LINE = { recorded: "━━▶", paste: "┄┄▶", waiting: "··▶" };
const [BOLD, DIM, INVERSE, GREEN, YELLOW, BLUE, RESET] = ["\x1b[1m", "\x1b[2m", "\x1b[7m", "\x1b[32m", "\x1b[33m", "\x1b[34m", "\x1b[0m"];

/** A session's state in a word, and the colour of its mark. */
function stateOf(session) {
  if (session.activity === "running") return session.needs ? [session.needs === "approval" ? "허용 기다림" : "입력 기다림", YELLOW] : ["작업 중", GREEN];
  return session.activity === "waiting" ? ["답 기다림", BLUE] : ["쉬는 중", DIM];
}
const clock = (at) => new Date(at).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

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

// ---- what is shown

const map = { folder: null, project: null, sessions: [], links: [], waiting: [], hooks: {}, note: "" };
let here = new Map(); // session id -> the agent of this workspace that runs it
let strangers = []; // agents of this workspace whose session Herdr does not know
let view = "map"; // map, talk, item, basket
let chosen = 0; // the session picked on the map, by its place in the list
let talk = { items: [], at: 0 }; // the talk of the session picked
let parts = { item: null, list: [], at: 0, marked: new Set() }; // the stretches of the item picked
let basket = { pieces: [], at: 0, marked: new Set() };
let typing = null; // a line being typed: { label, value, done(value) }
let said = ""; // what was done last, or what went wrong

const session = () => map.sessions[chosen] ?? null;

async function load() {
  map.folder = workspaceFolder();
  map.note = "";
  const project = map.folder ? await projectOf(map.folder) : null;
  if (!project) {
    Object.assign(map, { project: null, sessions: [], links: [], waiting: [], note: map.folder ? "이 폴더에서 돈 세션이 Context Flow에 아직 없습니다" : "이 workspace의 폴더를 알 수 없습니다" });
    return;
  }
  const snap = await ask("/api/snapshot?project=" + encodeURIComponent(project.id));
  const id = session()?.id;
  map.project = project;
  map.sessions = snap.sessions.filter((one) => one.activity !== "archived" && one.origin !== "subagent" && one.origin !== "side").sort((one, other) => other.updatedAt - one.updatedAt);
  map.links = snap.links.filter((one) => one.from.sessionId !== one.to.sessionId);
  map.waiting = snap.waiting;
  map.hooks = snap.hooks;
  chosen = Math.max(0, map.sessions.findIndex((one) => one.id === id));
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
    const way = ways.get(key) ?? { other, dir, kind, count: 0, text };
    way.count += 1;
    ways.set(key, way);
  };
  for (const link of map.links) {
    const kind = link.grade === "paste" ? "paste" : "recorded";
    if (link.to.sessionId === id) put(link.from.sessionId, "in", kind, link.excerpt);
    if (link.from.sessionId === id) put(link.to.sessionId, "out", kind, link.excerpt);
  }
  return [...ways.values()];
}
const titleOf = (id) => map.sessions.find((one) => one.id === id)?.title ?? "(지도에 없는 세션)";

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
    const right = CLIENT[one.client] + " · " + word + (agent ? " · " + agent.pane_id : "");
    const mark = start + at === chosen ? INVERSE : "";
    const title = fit(one.title || "(제목 없음)", Math.max(8, cols - columns(right) - 4));
    lines.push(mark + colour + "●" + RESET + mark + " " + title + "  " + DIM + fit(right, cols - columns(title) - 4) + RESET);
  });
  if (!map.sessions.length && !map.note) lines.push(DIM + "세션이 없습니다" + RESET);
  for (const agent of strangers) lines.push(YELLOW + fit(agent.pane_id + " " + agent.agent + ": Herdr가 이 에이전트의 세션을 모릅니다. " + (integrationFor(agent) ?? "Herdr integration이 없는 에이전트입니다"), cols) + RESET);
  if (picked) {
    lines.push("", BOLD + fit("‘" + picked.title + "’", cols) + RESET);
    for (const way of waysOf(picked.id)) {
      const what = way.kind === "paste" ? "붙여넣기(찾아낸 것)" : "전달";
      lines.push(fit("  " + (way.dir === "in" ? LINE[way.kind] + " ‘" + titleOf(way.other) + "’에서 " : "‘" + titleOf(way.other) + "’으로 " + LINE[way.kind] + " ") + what + (way.count > 1 ? " " + way.count : ""), cols));
    }
    const waiting = map.waiting.filter((one) => one.to.sessionId === picked.id);
    if (waiting.length) {
      lines.push(BLUE + fit("  걸어 둔 조각 " + waiting.length + " · " + (HOOKLESS[map.hooks[picked.client]] ?? "이 세션에 다음 말을 치면 함께 갑니다"), cols) + RESET);
      for (const one of waiting) lines.push(fit("  " + LINE.waiting + " ‘" + titleOf(one.from.sessionId) + "’: " + one.excerpt, cols));
    }
  }
  return "↑↓ 고르기  Enter 그 pane으로  t 대화에서 조각 고르기  b 바구니에서 걸기·보내기  o 브라우저로 전체 지도  r 다시 읽기  q 닫기";
}

function drawTalk(lines, cols, rows) {
  lines.push(BOLD + fit("‘" + (session()?.title ?? "") + "’의 대화", cols) + RESET);
  const { start, shown } = inView(talk.items, talk.at, rows - lines.length - 3);
  shown.forEach((item, at) => lines.push((start + at === talk.at ? INVERSE : "") + fit(KIND[item.kind] + " " + clock(item.at) + "  " + item.text, cols) + RESET));
  if (!talk.items.length) lines.push(DIM + "대화가 없습니다" + RESET);
  return "↑↓ 고르기  Enter 이 말에서 고르기  Esc 지도로";
}

function drawItem(lines, cols, rows) {
  const item = parts.item;
  lines.push(BOLD + fit("‘" + (session()?.title ?? "") + "’ · " + KIND[item.kind] + " " + clock(item.at), cols) + RESET);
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
  return "↑↓ 고르기  Space 표시  a 바구니에 담기(표시한 첫 문단부터 끝 문단까지, 없으면 이 문단)  Esc 대화로";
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
  return "↑↓ 고르기  Space 표시  w 다음 말에 싣기  s 지금 보내기  x 바구니에서 빼기  Esc 지도로";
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

async function keep() {
  const item = parts.item;
  const marked = [...parts.marked].sort((a, b) => a - b);
  const [first, last] = marked.length ? [parts.list[marked[0]], parts.list[marked.at(-1)]] : [parts.list[parts.at], parts.list[parts.at]];
  const piece = { sessionId: item.sessionId, itemId: item.id, start: first.start, end: last.end, text: item.text.slice(first.start, last.end), kind: item.kind };
  const from = session();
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
    } else if (key === "t" && session()) {
      talk = { items: (await ask("/api/talk?session=" + encodeURIComponent(session().id))).items, at: 0 };
      talk.at = Math.max(0, talk.items.length - 1);
      view = "talk";
    } else if (key === "b" && session()) {
      await readBasket();
      view = "basket";
    } else if (key === "o" && map.project) open(mapUrl(map.project.id));
    else if (key === "r") await load();
    else if (key === "q") quit();
  } else if (view === "talk") {
    if (up || down) talk.at = move(talk.at, up ? -1 : 1, talk.items.length);
    else if ((key === "\r" || key === "\x1b[C" || key === "l") && talk.items[talk.at]) {
      const item = talk.items[talk.at];
      parts = { item, list: stretchesOf(item.text), at: 0, marked: new Set() };
      view = "item";
    } else if (back) view = "map";
  } else if (view === "item") {
    if (up || down) parts.at = move(parts.at, up ? -1 : 1, parts.list.length);
    else if (key === " ") parts.marked.has(parts.at) ? parts.marked.delete(parts.at) : parts.marked.add(parts.at);
    else if (key === "a" && parts.list.length) await keep();
    else if (back) view = "talk";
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
    else if (back) view = "map";
  }
}

// ---- running

function quit() {
  out.write("\x1b[?7h\x1b[?25h\x1b[?1049l");
  process.exit(0);
}

/** Read the map again whenever the server says the project's records changed (its /api/events), and the panes now
 *  and then: an agent started or gone in this workspace changes nothing in the records. */
async function listen() {
  for (;;) {
    try {
      if (!map.project) throw new Error("no project yet");
      const response = await fetch(flowUrl() + "/api/events?project=" + encodeURIComponent(map.project.id));
      const reader = response.body.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (Buffer.from(value).toString("utf8").includes('"t":"changed"')) {
          await load().catch((error) => (said = error.message));
          draw();
        }
      }
    } catch { /* the server is away, or there is no project to listen to: try again in a while */ }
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
process.stdin.on("data", (key) => {
  if (key === "\x03") quit();
  press(key).catch((error) => (said = error.message)).finally(draw);
});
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
