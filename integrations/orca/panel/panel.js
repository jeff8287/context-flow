// The Context Flow panel. Its frame has no network, so everything comes from the plugin's own worker
// (worker/main.mjs) through orca.plugin.request: the map of the focused workspace's folder, a session's talk, the
// basket, and setting pieces to wait for a session.
"use strict";

const $ = (id) => document.getElementById(id);
const h = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};
const request = (name, input) => orca.plugin.request(name, input ?? {}, { timeoutMs: 20_000 });
const CLIENT = { codex: "Codex", claude: "Claude Code", gemini: "Gemini CLI", antigravity: "Gemini 앱", agy: "agy CLI" };
const KIND = { prompt: "지시", answer: "답변", change: "변경" };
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

// ---- the map: one row a session, the oldest at the top; on the left, a line for each way context went

const ROW = 34; // a row's height with its gap
const LANE = 7; // between two lines side by side

async function load() {
  try {
    map = await request("map.read");
  } catch (error) {
    map = { note: error.message };
  }
  $("project").textContent = map.project?.name ?? "Context Flow";
  $("folder").textContent = map.folder ?? "";
  $("note").hidden = !map.note;
  $("note").textContent = map.note ?? "";
  $("full").disabled = !map.url;
  if (chosen && !map.sessions?.some((one) => one.id === chosen)) chosen = null;
  drawMap();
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
    const tile = h("button", "tile" + (session.id === chosen ? " on" : ""));
    tile.type = "button";
    tile.append(h("span", "dot " + colour), h("span", "name", session.title || "(제목 없음)"), h("span", "sub", CLIENT[session.client] + " · " + said + (session.terminal ? " · 탭" : session.chat ? " · 채팅" : "")));
    tile.title = session.title + "\n" + CLIENT[session.client] + " · " + said + "\n마지막 기록 " + clock(session.updatedAt);
    tile.onclick = () => {
      chosen = session.id;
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

// ---- the session picked: its talk, to pick pieces from, and the pieces to set to wait for it

async function drawDetail() {
  const session = map.sessions?.find((one) => one.id === chosen);
  $("detail").hidden = !session;
  if (!session) return;
  const [said] = stateOf(session);
  $("title").textContent = session.title || "(제목 없음)";
  $("state").textContent = CLIENT[session.client] + " · " + said + " · 지시 " + session.counts.prompts + " · 답변 " + session.counts.answers;
  $("tab-talk").classList.toggle("on", tab === "talk");
  $("tab-pieces").classList.toggle("on", tab === "pieces");
  $("talk").hidden = tab !== "talk";
  $("pieces").hidden = tab !== "pieces";
  if (tab === "talk") await drawTalk(session);
  else await drawPieces(session);
}

async function drawTalk(session) {
  const list = $("items");
  list.textContent = "";
  let items;
  try {
    items = await request("talk.read", { session: session.id });
  } catch (error) {
    list.append(h("li", "note", "대화를 읽지 못했습니다: " + error.message));
    return;
  }
  for (const item of items) {
    const li = h("li");
    li.append(h("span", "kind", KIND[item.kind] + " · " + clock(item.at)));
    const text = h("pre", "", item.text); // one text node: a selection in it is a stretch of the item's text
    text.dataset.item = item.id;
    text.dataset.kind = item.kind;
    li.append(text);
    if (item.more) li.append(h("span", "more", "…(" + item.more.toLocaleString("ko-KR") + "자 더 있음. 앞부분에서 고를 수 있습니다)"));
    list.append(li);
  }
  list.lastElementChild?.scrollIntoView({ block: "end" });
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
  $("keep").textContent = pick ? "고른 글 담기 (" + (pick.end - pick.start).toLocaleString("ko-KR") + "자)" : "고른 글 담기";
});
$("keep").onmousedown = (event) => event.preventDefault(); // pressing the button leaves the selection as it was
$("keep").onclick = async () => {
  if (!pick) return;
  const session = map.sessions.find((one) => one.id === pick.sessionId);
  const where = { project: map.project.id, projectName: map.project.name, title: session?.title ?? "", client: session?.client ?? "codex" };
  try {
    await request("basket.add", { piece: pick, where });
    document.getSelection()?.removeAllRanges();
    $("keep").textContent = "담았습니다";
  } catch (error) {
    $("keep").textContent = "담지 못했습니다: " + error.message;
  }
};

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
    const drop = h("button", "", "빼기");
    drop.type = "button";
    drop.onclick = async () => {
      await request("basket.remove", { id: piece.id });
      await drawPieces(session);
    };
    li.append(box, label, drop);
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
}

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

$("tab-talk").onclick = () => { tab = "talk"; void drawDetail(); };
$("tab-pieces").onclick = () => { tab = "pieces"; void drawDetail(); };
$("full").onclick = () => { if (map?.url) void orca.shell.openExternal(map.url); };
$("reload").onclick = () => void load();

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
