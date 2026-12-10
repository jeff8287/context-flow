// The Context Flow panel. Its frame has no network, so everything comes from the plugin's own worker
// (worker/main.mjs) through orca.plugin.request: the map of the focused workspace's folder, a session's talk, the
// basket, setting pieces to wait for a session, and the way of a piece. The time flow and the way of a piece are
// worked out by the screen's own modules (web/, copied by integrations/sync.mjs), so that they say what the screen says.
import { drawTime, fitAll, readAt, setTime, STEP, timeAt, zoomBy } from "./time.js";
import { doingWords } from "./web/lanework.js";
import { rowAt, topOf } from "./web/playhead.js";
import { assignColours, colourHistory, paint, sessionOwner } from "./web/session-colours.js";
import { farNote, wayOf } from "./web/way.js";
import { CLIENT, KIND } from "./web/words.js";

const $ = (id) => document.getElementById(id);
const h = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};
// Orca takes only JSON as a request's input: a field left undefined (a talk opened at no item or moment) is left out
const request = (name, input) => orca.plugin.request(name, JSON.parse(JSON.stringify(input ?? {})), { timeoutMs: 20_000 });
const HOOKLESS = { absent: "이 클라이언트에 Context Flow 플러그인(훅)이 없어 걸어 둔 조각이 실리지 않습니다", untrusted: "Codex에서 Context Flow 훅을 승인해야 실립니다" };
const CHAT = "Orca 채팅 화면에서 보낸 말은 어떤 hook도 거치지 않아 걸어 둔 조각이 실리지 않습니다. '터미널에서 계속'은 갈라진 새 세션을 만들므로, 터미널에 새로 생긴 세션을 골라 조각을 다시 걸어 주세요";
/** A session's state in a word, and the colour of its dot. */
const stateOf = (session) => {
  if (session.activity === "running") return session.needs ? [session.needs === "approval" ? "허용 기다림" : "입력 기다림", "blocked"] : ["작업 중", "running"];
  return session.activity === "waiting" ? ["답 기다림", "waiting"] : ["쉬는 중", "idle"];
};
const clock = (at) => new Date(at).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

let map = null; // what the worker read: the project, its sessions, the links between them, the pieces waiting
let chosen = null; // the session picked on the map
let tab = "talk";
let pick = null; // the stretch of the talk selected now, as a piece
let view = "map"; // the map, or the time flow
let way = null; // the piece being followed: what /api/trace said of it, with the piece and its text
let onWay = new Set(); // the sessions on its way, by the session each is drawn on
let known = { everyone: new Map(), heads: new Map(), owner: (id) => id, colour: () => "var(--muted)" };

// ---- what the map holds, as the screen reads it: whose line a session's is, its colour, the items by id

function derive() {
  const everyone = new Map((map.everyone ?? []).map((one) => [one.id, one]));
  const owner = (id) => sessionOwner(everyone, id)?.id;
  const palette = new Map();
  try {
    for (const [id, { hue, step }] of assignColours(colourHistory({ sessions: map.everyone ?? [], items: map.items ?? [], links: map.ways ?? [] }))) {
      palette.set(id, "light-dark(" + paint("light", hue, step) + ", " + paint("dark", hue, step) + ")");
    }
  } catch { /* no colours: the lanes are drawn in the muted colour */ }
  known = { everyone, heads: new Map((map.items ?? []).map((item) => [item.id, item])), owner, colour: (id) => palette.get(owner(id) ?? id) ?? "var(--muted)" };
}
const titleOf = (id) => known.everyone.get(known.owner(id) ?? id)?.title ?? "";

// ---- the map: one row a session, the oldest at the top; on the left, a line for each way context went

const ROW = 34; // a row's height with its gap
const LANE = 7; // between two lines side by side

async function load() {
  try {
    const read = await request("map.read");
    if (read.away && map?.project && map.folder === read.folder) {
      // the server did not answer: the map of this folder read last stays, with why above it, until the worker says the
      // server is back
      map.note = read.note;
    } else {
      map = read;
      // the heads of what was said come in parts, since a big project's are more than one answer holds
      map.items = [];
      for (let from = map.made ? 0 : null; from !== null; ) {
        const part = await request("items.read", { made: map.made, from });
        map.items.push(...part.items);
        from = part.next;
      }
    }
  } catch (error) {
    map = { note: error.message };
  }
  derive();
  $("project").textContent = map.project?.name ?? "Context Flow";
  $("folder").textContent = map.folder ?? "";
  $("note").hidden = !map.note;
  $("note").textContent = map.note ?? "";
  $("full").disabled = !map.url;
  if (chosen && !known.everyone.has(chosen)) chosen = null;
  if (way) onWay = wayIds();
  drawMap();
  drawView();
  await drawDetail();
}

function drawMap() {
  const box = $("map");
  box.textContent = "";
  const sessions = [...(map.sessions ?? [])].sort((one, other) => one.startedAt - other.startedAt);
  if (!sessions.length) return;
  const row = new Map(sessions.map((one, at) => [one.id, at]));
  // one line for each way context went, of each kind: several pieces sent the same way are one line
  const lines = new Map();
  const put = (from, to, kind, text) => {
    const key = from + ">" + to + ">" + kind;
    const line = lines.get(key) ?? { from: row.get(from), to: row.get(to), kind, texts: [] };
    if (text) line.texts.push(text);
    lines.set(key, line);
  };
  for (const link of map.links) put(link.from, link.to, link.grade === "paste" ? "paste" : "recorded", link.excerpt);
  for (const piece of map.waiting) if (row.has(piece.from)) put(piece.from, piece.to, "waiting", piece.excerpt);
  // each line its own lane, the short ones nearest the rows, so that lines side by side never cross over a row
  const placed = [...lines.values()].sort((one, other) => Math.abs(one.to - one.from) - Math.abs(other.to - other.from));
  const lanes = [];
  for (const line of placed) {
    const [top, bottom] = [Math.min(line.from, line.to), Math.max(line.from, line.to)];
    let lane = lanes.findIndex((taken) => taken.every(([a, b]) => b < top || a > bottom));
    if (lane === -1) lane = lanes.push([]) - 1;
    lanes[lane].push([top, bottom]);
    line.lane = lane;
  }
  const gutter = 14 + lanes.length * LANE;
  box.style.setProperty("--gutter", gutter + "px");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", String(gutter));
  svg.setAttribute("height", String(sessions.length * ROW));
  for (const line of placed) {
    const y1 = line.from * ROW + 15;
    const y2 = line.to * ROW + 15;
    const x = gutter - 10 - line.lane * LANE;
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("class", "edge " + line.kind);
    path.setAttribute("d", "M" + gutter + " " + y1 + " H" + x + " V" + y2 + " H" + (gutter - 1));
    const tip = document.createElementNS(svg.namespaceURI, "path");
    tip.setAttribute("class", "edge " + line.kind + " tip");
    tip.setAttribute("d", "M" + (gutter - 5) + " " + (y2 - 3.5) + " L" + gutter + " " + y2 + " L" + (gutter - 5) + " " + (y2 + 3.5));
    const title = document.createElementNS(svg.namespaceURI, "title");
    title.textContent = { recorded: "기록된 전달", paste: "붙여넣은 흔적(찾아낸 것)", waiting: "걸어 둔 조각" }[line.kind] + (line.texts.length ? ": " + line.texts[0] : "");
    path.append(title);
    svg.append(path, tip);
  }
  box.append(svg);
  for (const session of sessions) {
    const [said, colour] = stateOf(session);
    // a session on the way of the piece being followed stands out
    const tile = h("button", "tile" + (session.id === chosen ? " on" : "") + (onWay.has(session.id) ? " way" : ""));
    tile.type = "button";
    tile.style.setProperty("--c", known.colour(session.id));
    tile.append(h("span", "dot " + colour), h("span", "name", session.title || "(제목 없음)"), h("span", "sub", CLIENT[session.client] + " · " + said + (session.terminal ? " · 탭" : session.chat ? " · 채팅" : "")));
    tile.title = session.title + "\n" + CLIENT[session.client] + " · " + said + "\n마지막 기록 " + clock(session.updatedAt) + (onWay.has(session.id) ? "\n따라가는 조각의 길 위에 있습니다" : "");
    tile.onclick = () => {
      chosen = session.id;
      if (tab === "way") tab = "talk";
      drawMap();
      void drawDetail();
      void goTo(session);
    };
    box.append(tile);
  }
}

/** Pressing a session on the map shows its agent's tab too, when an Orca terminal runs it. */
async function goTo(session) {
  if (!session.terminal) {
    $("focused").textContent = session.chat ? "Orca의 채팅 탭은 플러그인이 옮길 수 없습니다. 탭을 직접 눌러 주세요" : "이 세션을 돌리는 Orca 터미널이 이 작업 공간에 없습니다";
    return;
  }
  try {
    const done = await request("focus", { session: session.id });
    $("focused").textContent = done.focused ? "에이전트 탭으로 옮겼습니다" : done.note ?? "탭으로 옮기지 못했습니다";
  } catch (error) {
    $("focused").textContent = error.message;
  }
}

// ---- the time flow: the sessions on the map, one lane each (time.js), and what each was doing at the white line

function drawView() {
  $("view-map").classList.toggle("on", view === "map");
  $("view-time").classList.toggle("on", view === "time");
  $("map-view").hidden = view !== "map";
  $("time-view").hidden = view !== "time";
  if (view === "time") drawLanes();
}

function drawLanes() {
  const shown = (map?.sessions ?? []).map((one) => ({ ...one, ...known.everyone.get(one.id) })).sort((one, other) => one.startedAt - other.startedAt);
  drawTime({ shown, items: map?.items ?? [], links: map?.ways ?? [], owner: known.owner, colour: known.colour, title: titleOf, onWay, now: Date.now() });
  drawDoing();
}

/** What each other session on the lanes was doing at the white line: pressed, it opens there. */
function drawDoing() {
  const at = timeAt();
  const list = $("doing");
  list.textContent = "";
  $("time-at").textContent = at === null ? "레인을 누르면 하얀 선이 그 시각에 섭니다" : "하얀 선 " + clock(at);
  const others = (map?.sessions ?? []).filter((one) => one.id !== chosen).sort((one, other) => one.startedAt - other.startedAt);
  $("others-count").textContent = String(others.length);
  for (const session of others) {
    const li = h("li");
    const button = h("button");
    button.type = "button";
    button.append(h("span", "sw " + session.client), h("b", "", session.title || "(제목 없음)"), h("span", "doing", at === null ? "" : doingWords(map.items, session.id, at)));
    button.title = at === null ? "그 대화를 엽니다" : "그 대화를 하얀 선의 시각에 한 말에서 엽니다";
    button.onclick = () => void openTalk(session.id, { at: at ?? undefined });
    li.append(button);
    list.append(li);
  }
}

// ---- the session picked: its talk, to pick pieces from, the pieces to set to wait for it, and the way of a piece

let talkNow = null; // the talk shown: whose, and what of it was read
let steered = NaN; // where the talk was scrolled to by this panel, so that it is not taken for reading

async function drawDetail(focus) {
  const session = map?.sessions?.find((one) => one.id === chosen) ?? known.everyone.get(chosen);
  $("detail").hidden = !session;
  if (!session) return;
  const [said] = stateOf(session);
  $("title").textContent = session.title || "(제목 없음)";
  $("state").textContent = CLIENT[session.client] + " · " + said + (session.counts ? " · 지시 " + session.counts.prompts + " · 답변 " + session.counts.answers : "");
  $("tab-way").hidden = !way;
  for (const one of ["talk", "pieces", "way"]) {
    $("tab-" + one).classList.toggle("on", tab === one);
    $(one).hidden = tab !== one;
  }
  if (tab === "talk") await drawTalk(session, focus);
  else if (tab === "pieces") await drawPieces(session);
  else drawWay();
}

/** Open a session's talk: at an item (and a stretch of it), or at what was said by a moment. */
async function openTalk(sessionId, focus = {}) {
  chosen = sessionId;
  tab = "talk";
  drawMap();
  if (view === "time") drawDoing();
  await drawDetail(focus);
}

async function drawTalk(session, focus) {
  const list = $("items");
  list.textContent = "";
  CSS.highlights?.delete("piece");
  let got;
  try {
    got = await request("talk.read", { session: session.id, item: focus?.item, at: focus?.at });
  } catch (error) {
    list.append(h("li", "note", "대화를 읽지 못했습니다: " + error.message));
    return;
  }
  talkNow = { session: session.id, ...got };
  if (got.before) list.append(h("li", "quiet", "앞의 " + got.before.toLocaleString("ko-KR") + "개는 줄였습니다"));
  for (const item of got.items) {
    const li = h("li");
    li.dataset.at = String(item.at);
    li.dataset.item = item.id;
    li.append(h("span", "kind", KIND[item.kind] + " · " + clock(item.at)));
    const text = h("pre", "", item.text); // one text node: a selection in it is a stretch of the item's text
    text.dataset.item = item.id;
    text.dataset.kind = item.kind;
    li.append(text);
    if (item.more) li.append(h("span", "more", "…(" + item.more.toLocaleString("ko-KR") + "자 더 있음. 앞부분에서 고를 수 있습니다)"));
    list.append(li);
  }
  if (got.after) list.append(h("li", "quiet", "뒤의 " + got.after.toLocaleString("ko-KR") + "개는 줄였습니다"));
  // where it opens: the item asked for, or the last thing said by the moment asked for (as the screen's talk does), or its end
  const asked = focus?.item ? got.items.find((item) => item.id === focus.item) : undefined;
  const target = asked ?? (focus?.at !== undefined ? rowAt(got.items, focus.at) : null);
  if (!target) {
    list.scrollTop = list.scrollHeight;
    steered = list.scrollTop;
    return;
  }
  const li = list.querySelector('li[data-item="' + CSS.escape(target.id) + '"]');
  if (!li) return;
  // the end of a short talk can stop it short of the item: where it stopped is kept, so that this scroll is not taken for reading
  list.scrollTop = li.offsetTop;
  steered = list.scrollTop;
  if (asked && focus.span && "highlights" in CSS) {
    const node = li.querySelector("pre")?.firstChild;
    if (node) {
      const range = new Range();
      range.setStart(node, Math.min(focus.span.start, node.data.length));
      range.setEnd(node, Math.min(focus.span.end, node.data.length));
      CSS.highlights.set("piece", new Highlight(range));
    }
  }
  // a stop of a way opens at its item, and the white line goes there; opened at a moment, the line stays at that moment
  if (view === "time") {
    if (asked) readAt(target.at);
    drawDoing();
  }
}

/** The talk is read: in the time flow, the white line goes to the moment of what is at its top. */
$("items").addEventListener("scroll", () => {
  const list = $("items");
  if (Math.abs(list.scrollTop - steered) < 2) return;
  steered = NaN;
  if (view !== "time") return;
  const rows = [...list.querySelectorAll("li[data-at]")].map((li) => ({ top: li.offsetTop, bottom: li.offsetTop + li.offsetHeight, at: Number(li.dataset.at) }));
  const at = topOf(rows, list.scrollTop);
  if (at === null) return;
  readAt(at);
  drawDoing();
}, { passive: true });

/** The white line was put somewhere on the lanes: the talk goes to what was said by then. */
function moveTalkTo(at) {
  drawDoing();
  if (!chosen || tab !== "talk" || !talkNow || talkNow.session !== chosen) return;
  const items = talkNow.items;
  const inside = items.length && (at >= items[0].at || !talkNow.before) && (at <= items[items.length - 1].at || !talkNow.after);
  if (!inside) return void drawDetail({ at });
  const target = rowAt(items, at);
  const li = target && $("items").querySelector('li[data-item="' + CSS.escape(target.id) + '"]');
  if (!li) return;
  $("items").scrollTop = li.offsetTop;
  steered = $("items").scrollTop;
}

/** The selection, as a piece of one item: null when it is not inside one item's text. */
function selected() {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount || $("talk").hidden) return null;
  const range = selection.getRangeAt(0);
  const itemOf = (node) => (node.nodeType === Node.TEXT_NODE ? node.parentElement : node)?.closest?.("pre[data-item]") ?? null;
  const pre = itemOf(range.startContainer);
  if (!pre || pre !== itemOf(range.endContainer) || !pre.firstChild) return null;
  const node = pre.firstChild;
  const start = range.startContainer === node ? range.startOffset : 0;
  const end = range.endContainer === node ? range.endOffset : node.data.length;
  const text = node.data.slice(start, end);
  return end > start && text.trim() ? { sessionId: chosen, itemId: pre.dataset.item, kind: pre.dataset.kind, start, end, text } : null;
}

document.addEventListener("selectionchange", () => {
  pick = selected();
  $("keep").disabled = !pick;
  $("follow").disabled = !pick;
  $("keep").textContent = pick ? "고른 글 담기 (" + (pick.end - pick.start).toLocaleString("ko-KR") + "자)" : "고른 글 담기";
});
// pressing a button leaves the selection as it was
$("keep").onmousedown = (event) => event.preventDefault();
$("follow").onmousedown = (event) => event.preventDefault();
$("keep").onclick = async () => {
  if (!pick) return;
  const session = known.everyone.get(pick.sessionId);
  const where = { project: map.project.id, projectName: map.project.name, title: session?.title ?? "", client: session?.client ?? "codex" };
  try {
    await request("basket.add", { piece: pick, where });
    document.getSelection()?.removeAllRanges();
    $("keep").textContent = "담았습니다";
  } catch (error) {
    $("keep").textContent = "담지 못했습니다: " + error.message;
  }
};
$("follow").onclick = () => { if (pick) void follow(pick, pick.text); };

async function drawPieces(session) {
  const list = $("basket");
  list.textContent = "";
  let basket = [];
  try {
    basket = await request("basket.read");
  } catch (error) {
    list.append(h("li", "note", "바구니를 읽지 못했습니다: " + error.message));
  }
  const check = () => ($("queue").disabled = !list.querySelector("input:checked"));
  for (const piece of basket) {
    const li = h("li");
    const box = h("input");
    box.type = "checkbox";
    box.value = piece.id;
    box.id = "piece-" + piece.id;
    // a session is not sent its own words back
    box.disabled = piece.sessionId === session.id && !piece.left;
    box.onchange = check;
    const label = h("label");
    label.htmlFor = box.id;
    label.append(h("span", "excerpt", piece.text), h("span", "from", "‘" + (piece.where?.title ?? "") + "’ " + (CLIENT[piece.where?.client] ?? "") + " · " + KIND[piece.kind]));
    const buttons = h("span", "buttons");
    // a piece of another project is followed in its own project, where its lines are; a summary is no stretch of anything said
    if (!piece.summary && (!piece.where?.project || piece.where.project === map.project?.id)) buttons.append(followButton(piece, piece.text));
    const drop = h("button", "", "빼기");
    drop.type = "button";
    drop.onclick = async () => {
      await request("basket.remove", { id: piece.id });
      await drawPieces(session);
    };
    buttons.append(drop);
    li.append(box, label, buttons);
    list.append(li);
  }
  if (!basket.length) list.append(h("li", "quiet", "대화 탭에서 글을 골라 담으면 여기에 모입니다"));
  check();
  $("hook").textContent = session.chat ? CHAT : HOOKLESS[map.hooks?.[session.client]] ?? "이 세션에 다음 말을 치면(어디서 치든) 함께 갑니다";
  const waiting = $("waiting");
  waiting.textContent = "";
  for (const piece of map.waiting.filter((one) => one.to === session.id)) {
    const li = h("li");
    const from = map.sessions.find((one) => one.id === piece.from);
    const text = h("label");
    text.append(h("span", "excerpt", piece.excerpt), h("span", "from" + (piece.missed ? " missed" : ""), (from ? "‘" + from.title + "’에서" : "다른 프로젝트에서") + (piece.missed ? " · 말을 했는데 실리지 않았습니다" : "")));
    const cancel = h("button", "", "거두기");
    cancel.type = "button";
    cancel.onclick = async () => {
      await request("queue.cancel", { session: session.id, id: piece.id });
      await load();
    };
    li.append(text, cancel);
    waiting.append(li);
  }
  if (!waiting.childElementCount) waiting.append(h("li", "quiet", "없습니다"));
  // what came into this session from another one: a piece sent, or a paste found
  const received = $("received");
  received.textContent = "";
  const came = (map.ways ?? []).filter((link) => (link.kind === "transfer" || link.kind === "paste") && known.owner(link.to.sessionId) === session.id && known.owner(link.from.sessionId) !== session.id).sort((one, other) => other.to.at - one.to.at);
  for (const link of came) {
    const li = h("li");
    const text = h("label");
    text.append(h("span", "excerpt", link.excerpt ?? ""), h("span", "from", "‘" + titleOf(link.from.sessionId) + "’에서 · " + (link.kind === "paste" ? "붙여넣기(찾아낸 것)" : "전달") + " · " + clock(link.to.at)));
    li.append(text);
    if (link.from.itemId && !link.summary) li.append(followButton({ sessionId: link.from.sessionId, itemId: link.from.itemId, start: link.from.start ?? 0, end: link.from.end ?? 1e9 }, link.excerpt ?? ""));
    received.append(li);
  }
  if (!came.length) received.append(h("li", "quiet", "없습니다"));
}

const followButton = (piece, text) => {
  const button = h("button", "", "되짚기");
  button.type = "button";
  button.title = "이 조각이 처음 나온 곳까지 거슬러 가고, 그 뒤 어디로 갔는지 봅니다";
  button.onclick = () => void follow(piece, text);
  return button;
};

$("queue").onclick = async () => {
  const ids = [...$("basket").querySelectorAll("input:checked")].map((box) => box.value);
  $("queue").disabled = true;
  try {
    const done = await request("queue", { project: map.project.id, session: chosen, ids });
    const chat = map.sessions.find((one) => one.id === chosen)?.chat;
    $("hook").textContent = "조각 " + done.queued.length + "개를 걸었습니다. " + (chat ? CHAT : HOOKLESS[done.hook] ?? "이 세션에 다음 말을 치면 함께 갑니다");
    await load();
  } catch (error) {
    $("hook").textContent = "걸지 못했습니다: " + error.message;
  }
};

// ---- the way of a piece (the screen's '조각의 길'): read from the server, listed in the rows the screen draws

/** The sessions on the way, by the session each is drawn on. Stops of a project not on the map are on no tile. */
const wayIds = () => new Set(wayOf(way, known.heads, 0).filter((row) => row.stop && !row.far).map((row) => known.owner(row.sessionId) ?? row.sessionId));

async function follow(piece, text) {
  try {
    const got = await request("trace.read", { project: map.project.id, item: piece.itemId, start: piece.start, end: piece.end });
    way = { piece: { sessionId: piece.sessionId, itemId: piece.itemId, start: piece.start, end: piece.end }, text: String(text).slice(0, 600), steps: got.steps, left: got.left };
  } catch (error) {
    $("focused").textContent = "되짚지 못했습니다: " + error.message;
    return;
  }
  onWay = wayIds();
  tab = "way";
  drawMap();
  if (view === "time") drawLanes();
  await drawDetail();
}

function drawWay() {
  const list = $("way-rows");
  list.textContent = "";
  if (!way) return;
  const back = way.steps.filter((step) => step.dir === "back").length;
  $("way-sum").textContent = "온 길 " + back + " · 간 길 " + (way.steps.length - back);
  const self = known.everyone.get(way.piece.sessionId);
  for (const row of wayOf(way, known.heads, self?.updatedAt ?? 0)) {
    if (!row.stop) {
      const hop = h("li", "hop" + (row.found ? " found" : "") + (row.onward ? " on" : ""), row.words);
      hop.style.marginLeft = 14 + row.depth * 12 + "px";
      hop.style.setProperty("--c", row.from ? known.colour(row.from) : "var(--muted)");
      list.append(hop);
      continue;
    }
    const stop = h("li", "stop" + (row.self ? " self" : "") + (row.far ? " far" : ""));
    stop.style.marginLeft = row.depth * 12 + "px";
    stop.style.setProperty("--c", row.far ? "var(--muted)" : known.colour(row.sessionId));
    const meta = h("div", "meta");
    meta.append(h("span", "sw " + (row.far?.client ?? known.everyone.get(row.sessionId)?.client ?? "codex")), h("b", "", row.far ? row.far.title || "다른 프로젝트의 세션" : titleOf(row.sessionId) || "(제목 없음)"), h("span", "when", clock(row.at)));
    stop.append(meta, h("span", "note", row.far ? farNote(row.far) : row.note));
    if (row.text) stop.append(h("span", "text", row.text));
    if (!row.far) {
      const buttons = h("div", "row");
      const open = h("button", "", "그 자리 열기");
      open.type = "button";
      open.onclick = () => void openTalk(row.sessionId, { item: row.itemId, at: row.at, span: row.span });
      buttons.append(open);
      const tile = map.sessions?.find((one) => one.id === (known.owner(row.sessionId) ?? row.sessionId));
      if (tile?.terminal) {
        const go = h("button", "", "터미널로");
        go.type = "button";
        go.title = "이 세션을 돌리는 Orca 터미널로 옮깁니다";
        go.onclick = () => void goTo(tile);
        buttons.append(go);
      }
      stop.append(buttons);
    }
    list.append(stop);
  }
  if (!way.steps.length) list.append(h("li", "quiet", "이 조각이 다른 세션에서 왔거나 다른 세션으로 간 흔적은 찾지 못했습니다."));
}

$("way-end").onclick = () => {
  way = null;
  onWay = new Set();
  tab = "talk";
  drawMap();
  if (view === "time") drawLanes();
  void drawDetail();
};

$("tab-talk").onclick = () => { tab = "talk"; void drawDetail(); };
$("tab-pieces").onclick = () => { tab = "pieces"; void drawDetail(); };
$("tab-way").onclick = () => { tab = "way"; void drawDetail(); };
$("view-map").onclick = () => { view = "map"; drawView(); };
$("view-time").onclick = () => { view = "time"; drawView(); };
$("zoom-in").onclick = () => zoomBy(STEP);
$("zoom-out").onclick = () => zoomBy(1 / STEP);
$("zoom-all").onclick = () => fitAll();
$("full").onclick = () => { if (map?.url) void orca.shell.openExternal(map.url); };
$("reload").onclick = () => void load();
setTime($("lanes"), { open: (session, item, at) => void openTalk(session, { item, at }), moment: (at) => moveTalkTo(at) });
let laid = 0;
window.addEventListener("resize", () => {
  clearTimeout(laid);
  laid = setTimeout(() => { if (view === "time" && map) drawLanes(); }, 150);
});

// ---- BizRouter: the key is handed to the worker, which keeps it in the plugin's secrets and never gives it back

async function drawBalance() {
  try {
    const state = await request("bizrouter.state");
    $("balance").textContent = state.line;
    $("balance-why").textContent = state.failure ? "마지막 조회 실패: " + state.failure : "";
    $("key-state").textContent = (state.keyed ? "키가 저장돼 있습니다." : "사용량 조회 전용 키를 넣어 주세요.") + (state.protection === "os-keyring" ? " 키는 OS 키체인으로 보호됩니다." : " 이 컴퓨터에는 키를 보호할 OS 키 저장소가 없습니다.");
  } catch (error) {
    $("balance").textContent = "";
    $("key-state").textContent = error.message;
  }
}
$("key-form").onsubmit = async (event) => {
  event.preventDefault();
  try {
    await request("bizrouter.key", { key: $("key").value });
    $("key").value = "";
  } catch (error) {
    $("key-state").textContent = error.message;
    return;
  }
  await drawBalance();
};
$("forget").onclick = async () => {
  await request("bizrouter.key", { key: null });
  await drawBalance();
};
$("bizrouter").ontoggle = () => { if ($("bizrouter").open) void drawBalance(); };

let soon = 0;
orca.plugin.on("map.changed", () => {
  clearTimeout(soon);
  soon = setTimeout(() => void load(), 300);
});
void load();
