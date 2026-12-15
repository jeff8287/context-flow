// The Context Flow VS Code / Cursor Webview panel. Requests go to the extension host
// (lib/extension.mjs) over postMessage, which merges workspace Context Flow maps and terminals.
// The time flow and the way of a piece are worked out by the screen's own modules (web/, copied by integrations/sync.mjs).
import { cleanTitle, createGraph, orderProjects } from "./graph.js";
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
const vscode = typeof window.vscodeApi !== "undefined"
  ? window.vscodeApi
  : (typeof window.acquireVsCodeApi === "function" ? window.acquireVsCodeApi() : null);
let reqSeq = 0;
const pending = new Map();
let soon = 0;
let initialSelectSid = typeof window.__CF_INITIAL_SESSION__ === "string" ? window.__CF_INITIAL_SESSION__ : "";

const request = (name, input) => {
  if (!vscode) return Promise.reject(new Error("VS Code 웹뷰 브리지를 찾을 수 없습니다"));
  const id = "r" + (++reqSeq);
  const payload = JSON.parse(JSON.stringify(input ?? {}));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error("요청 시간이 초과되었습니다: " + name));
    }, 20_000);
    pending.set(id, { resolve, reject, timer });
    vscode.postMessage({ type: "request", id, name, input: payload });
  });
};

window.addEventListener("message", (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "response" && msg.id && pending.has(msg.id)) {
    const entry = pending.get(msg.id);
    pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.ok) entry.resolve(msg.result);
    else entry.reject(new Error(msg.error || "요청에 실패했습니다"));
    return;
  }
  if (msg.type === "event") {
    if (msg.name === "map.changed") {
      clearTimeout(soon);
      soon = setTimeout(() => void load({ background: true }), 300);
    } else if (msg.name === "selectSession" && msg.payload?.id) {
      const target = sessionById(msg.payload.id);
      if (target) selectSession(target);
      else {
        initialSelectSid = msg.payload.id;
        void load();
      }
    }
  }
});

const HOOKLESS = { absent: "이 클라이언트에 Context Flow 플러그인(훅)이 없어 걸어 둔 조각이 실리지 않습니다", untrusted: "Codex에서 Context Flow 훅을 승인해야 실립니다" };
const CHAT = "채팅 전용 탭에서 보낸 말은 CLI hook을 거치지 않아 걸어 둔 조각이 실리지 않을 수 있습니다. 터미널 세션을 골라 조각을 걸어 주세요";
/** A session's state in a word, and the colour of its dot. */
const stateOf = (session) => {
  if (session.activity === "running") {
    if (session.needs) return [session.needs === "approval" ? "허용 기다림" : "입력 기다림", "blocked"];
    return [session.quietMinutes >= 2 ? `${session.quietMinutes}분 조용` : "작업 중", "running"];
  }
  return session.activity === "waiting" ? ["답 기다림", "waiting"] : ["쉬는 중", "idle"];
};
const isNeeding = (session) => (session.activity === "running" && Boolean(session.needs)) || session.activity === "waiting";
const clock = (at) => new Date(at).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
const agoText = (at) => {
  const sec = Math.max(0, Math.floor((Date.now() - at) / 1000));
  if (sec < 60) return "방금 전";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}분 전`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}시간 전`;
  return `${Math.floor(hr / 24)}일 전`;
};

let map = null; // what the worker read: projects, sessions, links, waiting pieces, overlaps
let chosen = null; // the session picked on the map
let tab = "talk";
let pick = null; // the stretch of the talk selected now, as a piece
let scope = "all"; // "all" (all open workspaces) or "focused" (active workspace only)
let view = "graph"; // "graph" (2D map), "map" (vertical list), or "time" (time flow)
let needsOnly = false; // filter to sessions waiting for user approval/input/reply
let activeProjectFocus = null; // projectId highlighted in #proj-strip
let openingSid = null; // sessionId currently launching via session.resume
let activeEdge = null; // currently inspected edge/overlap descriptor from 2D graph
let activeEdgeIndex = 0; // item index within activeEdge.items
let activeEdgeSide = "to"; // "from" or "to"
let basketCache = []; // cached basket items for 2-click quick queue
let lastPickedId = null; // most recently added piece id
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
const titleOf = (id) => cleanTitle(known.everyone.get(known.owner(id) ?? id)?.title);
const sessionById = (id) => map?.sessions?.find((one) => one.id === id) ?? known.everyone.get(id) ?? null;
const projectOfSession = (session) => ({
  id: session?.projectId ?? map?.project?.id ?? "",
  name: session?.projectName ?? map?.project?.name ?? "",
});
const visibleSessions = () => {
  const list = map?.sessions ?? [];
  return needsOnly ? list.filter(isNeeding) : list;
};

function setFocusNote(text, tone = "") {
  const el = $("focused");
  el.textContent = text;
  el.className = tone ? tone : "quiet";
}

// ---- 2D Graph controller & instant hover peek

function drawPeek(session) {
  const peek = $("graph-peek");
  if (!session) {
    peek.hidden = true;
    return;
  }
  const [said] = stateOf(session);
  const hasTerm = Boolean(session.terminal || session.terminalName);
  const btnHint = hasTerm ? "[↗ 터미널]" : session.resumable ? "[▶ 열기]" : "[↗ 웹]";
  const stale = session.staleConclusion ? " · 지난 결론 주의" : "";
  peek.textContent = "";
  peek.append(
    h("div", "graph-peek-title", cleanTitle(session.title)),
    h("div", "graph-peek-sub", `[${session.projectName || "프로젝트"}] ${CLIENT[session.client] ?? session.client} · ${said}${stale} · ${agoText(session.updatedAt)} · 클릭: 미리보기 · ${btnHint}: 바로 열기`)
  );
  peek.hidden = false;
}

const graph = createGraph($("graph-box"), $("graph"), {
  onSelect: (session) => selectSession(session),
  onAction: (session) => void actOnSession(session),
  onSelectEdge: (edgeObj) => void selectEdge(edgeObj),
  onHover: (session) => drawPeek(session),
  onZoomChange: (pct) => { $("g-fit").textContent = `맞춤 · ${pct}%`; },
  onOpenProject: (project) => {
    if (!project) return;
    activeProjectFocus = project.id;
    graph.focusProject(project.id);
    drawProjectStrip();
    setFocusNote(`✓ ‘${project.name}’ 구역으로 그래프를 맞췄습니다`, "info");
  },
});

function renderSessionHeader(session) {
  $("detail").hidden = false;
  document.body.classList.add("has-detail");
  const [said] = stateOf(session);
  const proj = projectOfSession(session);
  $("detail-proj").hidden = !proj.name;
  $("detail-proj").textContent = proj.name;
  $("title").textContent = cleanTitle(session.title);
  $("state").textContent =
    (CLIENT[session.client] ?? session.client)
    + " · "
    + said
    + (session.staleConclusion ? " · 지난 결론 주의" : "")
    + (session.counts ? " · 지시 " + session.counts.prompts + " · 답변 " + session.counts.answers : "");
  drawActions(session);
  $("tab-way").hidden = !way;
  for (const one of ["talk", "pieces", "way"]) {
    $("tab-" + one).classList.toggle("on", tab === one);
    $(one).hidden = tab !== one;
  }
  if (tab === "talk" && talkNow?.session !== session.id) {
    const items = $("items");
    items.textContent = "";
    items.append(h("li", "quiet", "대화 불러오는 중…"));
  }
}

function previewHintFor(session) {
  if (session.terminal || session.terminalName) return "미리보기 중 · VS Code/Cursor 터미널로 가려면 [↗ 터미널] 버튼을 누르세요";
  if (session.resumable) return "미리보기 중 · 새 터미널에서 이어 쓰려면 [▶ 열기] 버튼을 누르세요";
  if (session.web) {
    return session.activity === "running"
      ? "미리보기 중 · 이 창 밖(다른 터미널 앱이나 Orca)에서 작업 중인 세션입니다. 웹 관제 허브에서 보려면 [↗ 웹] 버튼을 누르세요"
      : "미리보기 중 · 이 클라이언트는 터미널에서 재개할 수 없습니다. 웹 관제 허브에서 보려면 [↗ 웹] 버튼을 누르세요";
  }
  return "대화 미리보기 중";
}

/** The web hub (/?projects=active), opened on the session when one is given: the extension opens it in the browser. */
async function openOnHub(session) {
  try {
    await request("hub.open", { session: session?.id ?? "" });
    setFocusNote(session ? "✓ ‘" + cleanTitle(session.title) + "’을 웹 관제 허브에서 열었습니다" : "✓ 웹 관제 허브를 열었습니다", "info");
  } catch (error) {
    setFocusNote(error.message, "warn");
  }
}

/** Card body click (and list tile click): pure preview in #detail, never jumps unexpectedly. */
function selectSession(session) {
  activeEdge = null;
  renderEdgeBar();
  const same = chosen === session.id;
  chosen = session.id;
  void request("select", { session: session.id }).catch(() => {});
  if (tab === "way") tab = "talk";
  if (view === "graph") graph.setSelected(chosen, onWay, null);
  else drawActiveVisual();
  renderSessionHeader(session);
  setFocusNote(previewHintFor(session), "info");
  requestAnimationFrame(() => graph.ensureVisible(session.id));
  if (!same || tab !== "talk") void drawDetail();
}

/** Explicit card action button ([↗ 터미널] / [▶ 열기] / [↗ 웹]) -> focuses/opens in IDE terminal or Web Hub. */
async function actOnSession(session) {
  activeEdge = null;
  renderEdgeBar();
  const same = chosen === session.id;
  chosen = session.id;
  if (tab === "way") tab = "talk";
  if (view === "graph") graph.setSelected(chosen, onWay, null);
  else drawActiveVisual();
  renderSessionHeader(session);
  requestAnimationFrame(() => graph.ensureVisible(session.id));
  if (!same || tab !== "talk") void drawDetail();

  if (session.terminal || session.terminalName) {
    try {
      const done = await request("focus", { session: session.id, sessionObj: session });
      setFocusNote(done.focused ? `✓ 터미널${done.terminalName ? ` (${done.terminalName})` : ""}로 이동했습니다` : done.resumed ? "✓ 터미널이 닫혀 있어 새 터미널에서 이어 열었습니다" : done.note ?? "터미널을 찾지 못했습니다", done.focused || done.resumed || done.opened ? "ok" : "warn");
    } catch (error) {
      setFocusNote(error.message, "warn");
    }
    return;
  }
  if (!session.chat && session.resumable) {
    await resumeSession(session);
    return;
  }
  await openOnHub(session);
}

// ---- Edge & Overlap Inspector (click any arrow/overlap to highlight source/target items)

function edgeSidesOf(edgeObj, index) {
  if (edgeObj.type === "overlap") {
    const fileLabel = edgeObj.nowFiles?.length ? edgeObj.nowFiles[0] : edgeObj.files?.[0] ?? "파일";
    return {
      kindTitle: edgeObj.nowFiles?.length ? `⚠ 지금 함께 수정 중 · ${fileLabel}` : `같은 파일 수정 · ${edgeObj.files.join(", ")}`,
      now: Boolean(edgeObj.nowFiles?.length),
      fromSessionId: edgeObj.from,
      toSessionId: edgeObj.to,
      fromLabel: `‘${cleanTitle(sessionById(edgeObj.from)?.title)}’ 변경`,
      toLabel: `‘${cleanTitle(sessionById(edgeObj.to)?.title)}’ 변경`,
      fromFocus: edgeObj.touchA ? { item: edgeObj.touchA.itemId, at: edgeObj.touchA.at } : {},
      toFocus: edgeObj.touchB ? { item: edgeObj.touchB.itemId, at: edgeObj.touchB.at } : {},
      hasTo: Boolean(edgeObj.touchB),
      summary: edgeObj.files.join(", "),
    };
  }
  const item = edgeObj.items?.[index] ?? edgeObj.items?.[0] ?? {};
  const kindTitles = {
    recorded: "기록된 맥락 전달",
    read: item.path ? `파일 읽음 · ${String(item.path).split("/").pop()}` : "파일 읽음",
    paste: "붙여넣기 흔적 (80자 이상 일치)",
    waiting: "걸어 둔 조각 (다음 말에 실림)",
  };
  const fromEnd = item.fromEnd ?? { sessionId: edgeObj.from };
  const toEnd = item.toEnd ?? { sessionId: edgeObj.to };
  const fromSpan = fromEnd.start !== undefined && fromEnd.end > fromEnd.start ? { start: fromEnd.start, end: fromEnd.end } : undefined;
  const toSpan = toEnd.start !== undefined && toEnd.end > toEnd.start ? { start: toEnd.start, end: toEnd.end } : undefined;
  return {
    kindTitle: kindTitles[edgeObj.kind] ?? "맥락 연결",
    now: false,
    fromSessionId: edgeObj.from,
    toSessionId: edgeObj.to,
    fromLabel: `보낸 자리 · ${cleanTitle(sessionById(edgeObj.from)?.title)}`,
    toLabel: edgeObj.kind === "waiting" ? `받을 세션 (대기 중) · ${cleanTitle(sessionById(edgeObj.to)?.title)}` : `받은 자리 · ${cleanTitle(sessionById(edgeObj.to)?.title)}`,
    fromFocus: { item: fromEnd.itemId, at: fromEnd.at, span: fromSpan },
    toFocus: edgeObj.kind === "waiting" ? {} : { item: toEnd.itemId, at: toEnd.at, span: toSpan },
    hasTo: edgeObj.kind !== "waiting",
    summary: item.excerpt || (item.path ? String(item.path) : ""),
  };
}

function renderEdgeBar() {
  const bar = $("edge-bar");
  bar.textContent = "";
  if (!activeEdge) {
    bar.hidden = true;
    return;
  }
  const info = edgeSidesOf(activeEdge, activeEdgeIndex);
  bar.hidden = false;

  const head = h("div", "edge-bar-head" + (info.now ? " now" : ""));
  head.append(h("b", "", info.kindTitle));
  head.append(h("span", "", info.summary));
  const total = activeEdge.items?.length ?? 0;
  if (total > 1) {
    const prev = h("button", "icon-close", "‹");
    prev.type = "button";
    prev.title = "이전 항목";
    prev.onclick = () => {
      activeEdgeIndex = (activeEdgeIndex - 1 + total) % total;
      void openEdgeSide(activeEdgeSide);
    };
    const next = h("button", "icon-close", "›");
    next.type = "button";
    next.title = "다음 항목";
    next.onclick = () => {
      activeEdgeIndex = (activeEdgeIndex + 1) % total;
      void openEdgeSide(activeEdgeSide);
    };
    head.append(h("span", "", `${activeEdgeIndex + 1}/${total}`), prev, next);
  }
  const close = h("button", "icon-close", "✕");
  close.type = "button";
  close.title = "연결선 보기 닫기";
  close.onclick = () => {
    activeEdge = null;
    renderEdgeBar();
    if (view === "graph") graph.setSelected(chosen, onWay, null);
  };
  head.append(close);

  const btns = h("div", "edge-bar-btns");
  const fromBtn = h("button", "edge-side-btn" + (activeEdgeSide === "from" ? " on" : ""), info.fromLabel);
  fromBtn.type = "button";
  fromBtn.onclick = () => void openEdgeSide("from");
  const toBtn = h("button", "edge-side-btn" + (activeEdgeSide === "to" ? " on" : ""), info.toLabel);
  toBtn.type = "button";
  toBtn.onclick = () => void openEdgeSide("to");
  btns.append(fromBtn, toBtn);
  bar.append(head, btns);
}

async function openEdgeSide(side) {
  if (!activeEdge) return;
  activeEdgeSide = side;
  const info = edgeSidesOf(activeEdge, activeEdgeIndex);
  const targetId = side === "from" ? info.fromSessionId : info.toSessionId;
  const focus = side === "from" ? info.fromFocus : info.toFocus;
  chosen = targetId;
  void request("select", { session: chosen ?? "" }).catch(() => {});
  tab = "talk";
  if (view === "graph") graph.setSelected(chosen, onWay, activeEdge.ekey);
  else drawActiveVisual();
  const session = sessionById(chosen);
  if (session) renderSessionHeader(session);
  renderEdgeBar();
  setFocusNote(
    side === "from" ? "선 기준 ‘보낸(변경) 자리’를 표시했습니다" : info.hasTo ? "선 기준 ‘받은(읽은) 자리’를 표시했습니다" : "받을 세션의 최근 대화입니다 (아직 조각 대기 중)",
    "info"
  );
  await drawDetail(focus);
}

async function selectEdge(edgeObj) {
  activeEdge = edgeObj;
  activeEdgeIndex = 0;
  const defaultSide = edgeObj.kind === "waiting" ? "from" : "to";
  await openEdgeSide(defaultSide);
}

function closeDetail() {
  chosen = null;
  void request("select", { session: "" }).catch(() => {});
  activeEdge = null;
  way = null;
  onWay = new Set();
  renderEdgeBar();
  $("detail").hidden = true;
  document.body.classList.remove("has-detail");
  if (view === "graph") graph.setSelected(null, onWay, null);
  else drawActiveVisual();
}

// ---- loading data from the worker

let loadSeq = 0;

async function load({ background = false } = {}) {
  const seq = ++loadSeq;
  if (!background) {
    $("reload").disabled = true;
    $("reload").classList.add("spinning");
  }
  try {
    const read = await request("map.read", { scope });
    if (seq !== loadSeq) return;
    if (read.away && map?.project && map.folder === read.folder) {
      map.note = read.note;
    } else {
      map = read;
      map.items = [];
      for (let from = map.made ? 0 : null; from !== null; ) {
        const part = await request("items.read", { made: map.made, from });
        if (seq !== loadSeq) return;
        map.items.push(...part.items);
        from = part.next;
      }
    }
    // the basket is the server's, shared with the web screen and the other plugins: read with every map
    if (!read.away) {
      const freshBasket = await request("basket.read").catch(() => basketCache);
      if (seq !== loadSeq) return;
      basketCache = freshBasket;
    }
  } catch (error) {
    if (seq !== loadSeq) return;
    map = { note: error.message };
  } finally {
    if (!background && seq === loadSeq) {
      $("reload").disabled = false;
      $("reload").classList.remove("spinning");
    }
  }
  derive();
  if (!chosen && initialSelectSid && known.everyone.has(initialSelectSid)) {
    chosen = initialSelectSid;
    initialSelectSid = "";
  }
  const projectList = map.projects ?? [];
  if (scope === "all" && projectList.length > 1) {
    $("project").textContent = `Context Flow · ${projectList.length}개 프로젝트`;
    $("folder").textContent = projectList.map((p) => p.name).join(" · ");
  } else {
    $("project").textContent = map.project?.name ?? "Context Flow";
    $("folder").textContent = map.folder ?? "";
  }
  $("note").hidden = !map.note;
  $("note").textContent = map.note ?? "";
  $("full").disabled = !map.url;

  const allSessions = map.sessions ?? [];
  const needsCount = allSessions.filter(isNeeding).length;
  const runCount = allSessions.filter((s) => s.activity === "running" && !s.needs).length;
  if (!needsCount) needsOnly = false;
  $("filter-needs").hidden = !needsCount;
  $("filter-needs").textContent = `응답 필요 ${needsCount}`;
  $("filter-needs").classList.toggle("on", needsOnly);
  $("stat-running").hidden = !runCount;
  $("stat-running").textContent = `작업 중 ${runCount}`;

  $("scope-all").classList.toggle("on", scope === "all");
  $("scope-focused").classList.toggle("on", scope === "focused");

  if (chosen && !known.everyone.has(chosen)) chosen = null;
  if (way) onWay = wayIds();
  drawView();
  await drawDetail(undefined, { background });
}

// ---- 2D graph & vertical list views

function drawProjectStrip() {
  const strip = $("proj-strip");
  strip.textContent = "";
  const list = map?.projects ?? [];
  if (scope !== "all" || list.length <= 1) {
    strip.hidden = true;
    return;
  }
  const ordered = orderProjects(list, visibleSessions());
  if (ordered.length <= 1) {
    strip.hidden = true;
    return;
  }
  strip.hidden = false;
  const allBtn = h("button", "proj-chip" + (!activeProjectFocus ? " on" : ""), "전체 맞춤");
  allBtn.type = "button";
  allBtn.onclick = () => {
    activeProjectFocus = null;
    graph.fit();
    drawProjectStrip();
  };
  strip.append(allBtn);

  for (const z of ordered) {
    const cls = ["proj-chip"];
    if (z.needsCount) cls.push("urgent");
    else if (z.meta.focused) cls.push("focused");
    if (activeProjectFocus === z.pid) cls.push("on");
    const btn = h("button", cls.join(" "));
    btn.type = "button";
    if (z.openCount > 0) btn.append(h("span", "chip-live"));
    btn.append(document.createTextNode(z.meta.name + (z.needsCount ? ` (${z.needsCount})` : "")));
    btn.title = `${z.meta.name} 구역으로 이동`;
    btn.onclick = () => {
      activeProjectFocus = z.pid;
      graph.focusProject(z.pid);
      drawProjectStrip();
    };
    strip.append(btn);
  }
}

function drawGraph() {
  drawProjectStrip();
  const shown = visibleSessions();
  const projects = map?.projects ?? (map?.project ? [{ id: map.project.id, name: map.project.name, folder: map.folder, focused: true }] : []);
  graph.render({
    projects,
    sessions: shown,
    links: map?.links ?? [],
    waiting: map?.waiting ?? [],
    overlaps: map?.overlaps ?? [],
    chosen,
    selectedEdgeKey: activeEdge?.ekey ?? null,
    openingSid,
    onWay,
    colour: known.colour,
    stateOf,
    scopeKey: `${scope}:${needsOnly ? "needs" : "all"}:${projects.map((p) => p.id).join(",")}`,
  });
}

const ROW = 34; // a row's height with its gap
const LANE = 7; // between two lines side by side

function drawListMap() {
  const box = $("map");
  box.textContent = "";
  const multiProject = (map?.projects?.length ?? 0) > 1;
  const sessions = [...visibleSessions()].sort((one, other) => one.startedAt - other.startedAt);
  if (!sessions.length) return;
  const row = new Map(sessions.map((one, at) => [one.id, at]));
  const lines = new Map();
  const put = (from, to, kind, text) => {
    if (!row.has(from) || !row.has(to)) return;
    const key = from + ">" + to + ">" + kind;
    const line = lines.get(key) ?? { from: row.get(from), to: row.get(to), kind, texts: [] };
    if (text) line.texts.push(text);
    lines.set(key, line);
  };
  for (const link of map.links ?? []) {
    const k = link.grade === "read" || link.kind === "read" ? "read" : link.grade === "paste" ? "paste" : "recorded";
    put(link.from, link.to, k, link.path ? String(link.path).split("/").pop() : link.excerpt);
  }
  for (const piece of map.waiting ?? []) if (row.has(piece.from)) put(piece.from, piece.to, "waiting", piece.excerpt);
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
    title.textContent = { recorded: "기록된 전달", read: "파일 읽음", paste: "붙여넣은 흔적(찾아낸 것)", waiting: "걸어 둔 조각" }[line.kind] + (line.texts.length ? ": " + line.texts[0] : "");
    path.append(title);
    svg.append(path, tip);
  }
  box.append(svg);
  for (const session of sessions) {
    const [said, colour] = stateOf(session);
    const tile = h("button", "tile" + (session.id === chosen ? " on" : "") + (onWay.has(session.id) ? " way" : ""));
    tile.type = "button";
    tile.style.setProperty("--c", known.colour(session.id));
    tile.append(h("span", "dot " + colour));
    if (multiProject && session.projectName) tile.append(h("span", "proj-tag", session.projectName));
    const cleaned = cleanTitle(session.title);
    tile.append(
      h("span", "name", cleaned),
      h("span", "sub", (CLIENT[session.client] ?? session.client) + " · " + said + ((session.terminal || session.terminalName) ? " · 터미널" : session.chat ? " · 채팅" : ""))
    );
    tile.title = (session.projectName ? "[" + session.projectName + "] " : "") + cleaned + "\n" + (CLIENT[session.client] ?? session.client) + " · " + said + "\n마지막 기록 " + clock(session.updatedAt) + (onWay.has(session.id) ? "\n따라가는 조각의 길 위에 있습니다" : "");
    tile.onclick = () => selectSession(session);
    box.append(tile);
  }
}

function drawActiveVisual() {
  if (view === "graph") drawGraph();
  else if (view === "map") drawListMap();
  else drawLanes();
}

// ---- the time flow: the sessions on the map, one lane each (time.js), and what each was doing at the white line

function drawView() {
  $("view-graph").classList.toggle("on", view === "graph");
  $("view-map").classList.toggle("on", view === "map");
  $("view-time").classList.toggle("on", view === "time");
  $("graph-view").hidden = view !== "graph";
  $("map-view").hidden = view !== "map";
  $("time-view").hidden = view !== "time";
  drawActiveVisual();
}

function drawLanes() {
  const shown = visibleSessions().map((one) => ({ ...one, ...known.everyone.get(one.id) })).sort((one, other) => one.startedAt - other.startedAt);
  drawTime({ shown, items: map?.items ?? [], links: map?.ways ?? [], owner: known.owner, colour: known.colour, title: titleOf, onWay, now: Date.now() });
  drawDoing();
}

function drawDoing() {
  const at = timeAt();
  const list = $("doing");
  list.textContent = "";
  $("time-at").textContent = at === null ? "레인을 누르면 하얀 선이 그 시각에 섭니다" : "하얀 선 " + clock(at);
  const others = visibleSessions().filter((one) => one.id !== chosen).sort((one, other) => one.startedAt - other.startedAt);
  $("others-count").textContent = String(others.length);
  for (const session of others) {
    const li = h("li");
    const button = h("button");
    button.type = "button";
    button.append(h("span", "sw " + session.client), h("b", "", cleanTitle(session.title)), h("span", "doing", at === null ? "" : doingWords(map.items, session.id, at)));
    button.title = at === null ? "그 대화를 엽니다" : "그 대화를 하얀 선의 시각에 한 말에서 엽니다";
    button.onclick = () => void openTalk(session.id, { at: at ?? undefined });
    li.append(button);
    list.append(li);
  }
}

// ---- the session picked: its talk, to pick pieces from, the pieces to set to wait for it, and the way of a piece

let talkNow = null; // { session, updatedAt, items, before, after }
let steered = NaN; // where the talk was scrolled to by this panel

function eligibleQuickPiece(session) {
  if (!session || session.chat || !basketCache.length) return { piece: null, count: 0 };
  const eligible = basketCache.filter((p) => p.sessionId !== session.id || p.left);
  if (!eligible.length) return { piece: null, count: 0 };
  const preferred = (lastPickedId && eligible.find((p) => p.id === lastPickedId)) ?? eligible[eligible.length - 1];
  return { piece: preferred, count: eligible.length };
}

function drawActions(session) {
  const showFocus = Boolean(session.terminal || session.terminalName);
  const showResume = Boolean(!showFocus && !session.chat && session.resumable);
  const showOpenWs = !showFocus;
  const { piece: quickPiece, count: quickCount } = eligibleQuickPiece(session);

  $("act-focus").hidden = !showFocus;
  $("act-resume").hidden = !showResume;
  $("act-resume").disabled = openingSid === session.id;
  $("act-resume").textContent = openingSid === session.id ? "터미널 여는 중…" : "터미널로 열기 (재개)";
  $("act-open-ws").hidden = !showOpenWs;

  const qBtn = $("act-quick-queue");
  qBtn.hidden = !quickPiece;
  qBtn.disabled = false;
  if (quickPiece) {
    qBtn.textContent = quickPiece.id === lastPickedId ? "📥 방금 담은 조각 걸기" : `📥 바구니 조각 걸기 (${quickCount}개)`;
    qBtn.title = String(quickPiece.text || "").slice(0, 140);
  }
  $("session-actions").hidden = !(showFocus || showResume || showOpenWs || quickPiece);
}

async function drawDetail(focus, { background = false } = {}) {
  const session = sessionById(chosen);
  $("detail").hidden = !session;
  document.body.classList.toggle("has-detail", Boolean(session));
  if (!session) return;
  const [said] = stateOf(session);
  const proj = projectOfSession(session);
  $("detail-proj").hidden = !proj.name;
  $("detail-proj").textContent = proj.name;
  $("title").textContent = cleanTitle(session.title);
  $("state").textContent =
    (CLIENT[session.client] ?? session.client)
    + " · "
    + said
    + (session.staleConclusion ? " · 지난 결론 주의" : "")
    + (session.counts ? " · 지시 " + session.counts.prompts + " · 답변 " + session.counts.answers : "");
  drawActions(session);
  renderEdgeBar();
  $("tab-way").hidden = !way;
  for (const one of ["talk", "pieces", "way"]) {
    $("tab-" + one).classList.toggle("on", tab === one);
    $(one).hidden = tab !== one;
  }
  if (tab === "talk") {
    if (background) {
      if (pick !== null) return;
      if (talkNow?.session === session.id && talkNow?.updatedAt === session.updatedAt && !focus?.item && focus?.at === undefined) return;
    }
    await drawTalk(session, focus, { preserveScroll: background });
  } else if (tab === "pieces") {
    await drawPieces(session);
  } else {
    drawWay();
  }
}

async function openTalk(sessionId, focus = {}) {
  chosen = sessionId;
  void request("select", { session: chosen ?? "" }).catch(() => {});
  tab = "talk";
  drawActiveVisual();
  if (view === "time") drawDoing();
  await drawDetail(focus);
}

async function drawTalk(session, focus, { preserveScroll = false } = {}) {
  const list = $("items");
  const prevTop = list.scrollTop;
  const wasAtBottom = list.scrollHeight - list.scrollTop - list.clientHeight <= 24;
  if (!preserveScroll) list.textContent = "";
  CSS.highlights?.delete("piece");
  let got;
  try {
    got = await request("talk.read", { session: session.id, item: focus?.item, at: focus?.at });
  } catch (error) {
    list.textContent = "";
    list.append(h("li", "note", "대화를 읽지 못했습니다: " + error.message));
    return;
  }
  if (chosen !== session.id) return;
  list.textContent = "";
  talkNow = { session: session.id, updatedAt: session.updatedAt, ...got };
  if (got.before) list.append(h("li", "quiet", "앞의 " + got.before.toLocaleString("ko-KR") + "개는 줄였습니다"));
  for (const item of got.items) {
    const li = h("li");
    li.dataset.at = String(item.at);
    li.dataset.item = item.id;
    li.append(h("span", "kind", KIND[item.kind] + " · " + clock(item.at)));
    const text = h("pre", "", item.text);
    text.dataset.item = item.id;
    text.dataset.kind = item.kind;
    li.append(text);
    if (item.more) li.append(h("span", "more", "…(" + item.more.toLocaleString("ko-KR") + "자 더 있음. 앞부분에서 고를 수 있습니다)"));
    list.append(li);
  }
  if (got.after) list.append(h("li", "quiet", "뒤의 " + got.after.toLocaleString("ko-KR") + "개는 줄였습니다"));
  const asked = focus?.item ? got.items.find((item) => item.id === focus.item) : undefined;
  const target = asked ?? (focus?.at !== undefined ? rowAt(got.items, focus.at) : null);
  if (!target) {
    if (preserveScroll && !wasAtBottom) list.scrollTop = prevTop;
    else list.scrollTop = list.scrollHeight;
    steered = list.scrollTop;
    return;
  }
  const li = list.querySelector('li[data-item="' + CSS.escape(target.id) + '"]');
  if (!li) return;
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
  } else if (asked || focus?.at !== undefined) {
    li.classList.add("marked-item");
  }
  if (view === "time") {
    if (asked) readAt(target.at);
    drawDoing();
  }
}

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
$("keep").onmousedown = (event) => event.preventDefault();
$("follow").onmousedown = (event) => event.preventDefault();
$("keep").onclick = async () => {
  if (!pick) return;
  const session = sessionById(pick.sessionId);
  const proj = projectOfSession(session);
  const where = { project: proj.id, projectName: proj.name, title: cleanTitle(session?.title), client: session?.client ?? "codex" };
  try {
    const kept = await request("basket.add", { piece: pick, where });
    basketCache = Array.isArray(kept) ? kept : basketCache;
    const added = basketCache.find((one) => one.itemId === pick.itemId && one.start === pick.start && one.end === pick.end);
    if (added) lastPickedId = added.id;
    document.getSelection()?.removeAllRanges();
    $("keep").textContent = "담았습니다 · 받을 세션을 누르세요";
    setFocusNote(`✓ 바구니에 담았습니다 (${basketCache.length}개) — 받을 세션을 누르면 바로 걸기 버튼이 뜹니다`, "ok");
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
    basketCache = basket;
  } catch (error) {
    list.append(h("li", "note", "바구니를 읽지 못했습니다: " + error.message));
  }
  const check = () => ($("queue").disabled = !list.querySelector("input:checked"));
  const loadedProjects = new Set((map?.projects ?? []).map((p) => p.id));
  if (map?.project?.id) loadedProjects.add(map.project.id);
  for (const piece of basket) {
    const li = h("li");
    const box = h("input");
    box.type = "checkbox";
    box.value = piece.id;
    box.id = "piece-" + piece.id;
    box.disabled = piece.sessionId === session.id && !piece.left;
    box.onchange = check;
    const label = h("label");
    label.htmlFor = box.id;
    label.append(h("span", "excerpt", piece.text), h("span", "from", "‘" + cleanTitle(piece.where?.title) + "’ " + (CLIENT[piece.where?.client] ?? "") + " · " + KIND[piece.kind]));
    const buttons = h("span", "buttons");
    if (!piece.summary && (!piece.where?.project || loadedProjects.has(piece.where.project))) buttons.append(followButton(piece, piece.text, piece.where?.project));
    const drop = h("button", "", "빼기");
    drop.type = "button";
    drop.onclick = async () => {
      const next = await request("basket.remove", { id: piece.id });
      basketCache = Array.isArray(next) ? next : basketCache.filter((one) => one.id !== piece.id);
      if (lastPickedId === piece.id) lastPickedId = null;
      drawActions(session);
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
  for (const piece of (map.waiting ?? []).filter((one) => one.to === session.id)) {
    const li = h("li");
    const from = map.sessions.find((one) => one.id === piece.from);
    const text = h("label");
    text.append(h("span", "excerpt", piece.excerpt), h("span", "from" + (piece.missed ? " missed" : ""), (from ? "‘" + cleanTitle(from.title) + "’에서" : "다른 프로젝트에서") + (piece.missed ? " · 말을 했는데 실리지 않았습니다" : "")));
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
  const received = $("received");
  received.textContent = "";
  const came = (map.ways ?? []).filter((link) => (link.kind === "transfer" || link.kind === "paste") && known.owner(link.to.sessionId) === session.id && known.owner(link.from.sessionId) !== session.id).sort((one, other) => other.to.at - one.to.at);
  for (const link of came) {
    const li = h("li");
    const text = h("label");
    text.append(h("span", "excerpt", link.excerpt ?? ""), h("span", "from", "‘" + titleOf(link.from.sessionId) + "’에서 · " + (link.kind === "paste" ? "붙여넣기(찾아낸 것)" : "전달") + " · " + clock(link.to.at)));
    li.append(text);
    if (link.from.itemId && !link.summary) li.append(followButton({ sessionId: link.from.sessionId, itemId: link.from.itemId, start: link.from.start ?? 0, end: link.from.end ?? 1e9 }, link.excerpt ?? "", projectOfSession(sessionById(link.from.sessionId)).id));
    received.append(li);
  }
  if (!came.length) received.append(h("li", "quiet", "없습니다"));
}

const followButton = (piece, text, projectId) => {
  const button = h("button", "", "되짚기");
  button.type = "button";
  button.title = "이 조각이 처음 나온 곳까지 거슬러 가고, 그 뒤 어디로 갔는지 봅니다";
  button.onclick = () => void follow(piece, text, projectId);
  return button;
};

$("queue").onclick = async () => {
  const ids = [...$("basket").querySelectorAll("input:checked")].map((box) => box.value);
  $("queue").disabled = true;
  const session = sessionById(chosen);
  const proj = projectOfSession(session);
  try {
    const done = await request("queue", { project: proj.id, session: chosen, ids });
    $("hook").textContent = "조각 " + done.queued.length + "개를 걸었습니다. " + (session?.chat ? CHAT : HOOKLESS[done.hook] ?? "이 세션에 다음 말을 치면 함께 갑니다");
    await load();
  } catch (error) {
    $("hook").textContent = "걸지 못했습니다: " + error.message;
  }
};

// ---- the way of a piece (the screen's '조각의 길')

const wayIds = () => new Set(wayOf(way, known.heads, 0).filter((row) => row.stop && !row.far).map((row) => known.owner(row.sessionId) ?? row.sessionId));

async function follow(piece, text, projectId) {
  const proj = projectId || projectOfSession(sessionById(piece.sessionId)).id;
  try {
    const got = await request("trace.read", { project: proj, item: piece.itemId, start: piece.start, end: piece.end });
    way = { piece: { sessionId: piece.sessionId, itemId: piece.itemId, start: piece.start, end: piece.end }, text: String(text).slice(0, 600), steps: got.steps, left: got.left };
  } catch (error) {
    setFocusNote("되짚지 못했습니다: " + error.message, "warn");
    return;
  }
  onWay = wayIds();
  tab = "way";
  drawActiveVisual();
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
    meta.append(h("span", "sw " + (row.far?.client ?? known.everyone.get(row.sessionId)?.client ?? "codex")), h("b", "", row.far ? cleanTitle(row.far.title || "다른 프로젝트의 세션") : titleOf(row.sessionId)), h("span", "when", clock(row.at)));
    stop.append(meta, h("span", "note", row.far ? farNote(row.far) : row.note));
    if (row.text) stop.append(h("span", "text", row.text));
    if (!row.far) {
      const buttons = h("div", "row");
      const open = h("button", "", "그 자리 열기");
      open.type = "button";
      open.onclick = () => void openTalk(row.sessionId, { item: row.itemId, at: row.at, span: row.span });
      buttons.append(open);
      const tile = map.sessions?.find((one) => one.id === (known.owner(row.sessionId) ?? row.sessionId));
      if (tile?.terminal || tile?.terminalName) {
        const go = h("button", "", "터미널로");
        go.type = "button";
        go.title = "이 세션을 돌리는 VS Code/Cursor 터미널로 옮깁니다";
        go.onclick = () => void actOnSession(tile);
        buttons.append(go);
      }
      stop.append(buttons);
    }
    list.append(stop);
  }
  if (!way.steps.length) list.append(h("li", "quiet", "이 조각이 다른 세션에서 왔거나 다른 세션으로 간 흔적은 찾지 못했습니다."));
}

// ---- Session action buttons

async function resumeSession(session) {
  if (!session) return;
  openingSid = session.id;
  if (view === "graph") drawGraph();
  drawActions(session);
  try {
    const done = await request("session.resume", { session: session.id, sessionObj: session });
    openingSid = null;
    if (done.resumed || done.focused) {
      setFocusNote(done.started ? "✓ VS Code/Cursor 터미널에서 세션을 열었습니다" : "✓ 이미 열려 있는 터미널 탭으로 이동했습니다", "ok");
      await load({ background: true });
    } else {
      setFocusNote(done.note ?? "세션을 재개하지 못했습니다", done.opened ? "info" : "warn");
      if (view === "graph") drawGraph();
      drawActions(session);
    }
  } catch (error) {
    openingSid = null;
    setFocusNote("재개 실패: " + error.message, "warn");
    if (view === "graph") drawGraph();
    drawActions(session);
  }
}

$("act-focus").onclick = () => {
  const session = sessionById(chosen);
  if (session) void actOnSession(session);
};

$("act-resume").onclick = () => {
  const session = sessionById(chosen);
  if (session) void resumeSession(session);
};

$("act-open-ws").onclick = () => {
  const session = sessionById(chosen);
  if (session) void openOnHub(session);
};

$("act-quick-queue").onclick = async () => {
  const session = sessionById(chosen);
  const { piece } = eligibleQuickPiece(session);
  if (!session || !piece) return;
  const proj = projectOfSession(session);
  $("act-quick-queue").disabled = true;
  $("act-quick-queue").textContent = "거는 중…";
  try {
    await request("queue", { project: proj.id, session: session.id, ids: [piece.id] });
    lastPickedId = null;
    setFocusNote("✓ 조각을 걸었습니다 — 이 세션의 다음 말에 자동 첨부됩니다", "ok");
    await load({ background: true });
  } catch (error) {
    setFocusNote("걸지 못했습니다: " + error.message, "warn");
    drawActions(session);
  }
};

$("detail-close").onclick = () => closeDetail();

// ---- Graph box vertical resize handle

{
  let resizing = false;
  let startY = 0;
  let startH = 360;
  $("graph-resize").addEventListener("pointerdown", (event) => {
    resizing = true;
    startY = event.clientY;
    startH = $("graph-box").getBoundingClientRect().height;
    $("graph-resize").setPointerCapture?.(event.pointerId);
  });
  $("graph-resize").addEventListener("pointermove", (event) => {
    if (!resizing) return;
    const next = Math.max(180, Math.min(760, startH + (event.clientY - startY)));
    const prop = document.body.classList.contains("has-detail") ? "--graph-h-detail" : "--graph-h";
    document.body.style.setProperty(prop, next + "px");
  });
  const stopResize = () => { resizing = false; };
  $("graph-resize").addEventListener("pointerup", stopResize);
  $("graph-resize").addEventListener("pointercancel", stopResize);
}

// ---- Keyboard shortcuts

document.addEventListener("keydown", (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.target?.closest?.("input, textarea, select, [contenteditable]")) return;
  if (event.key === "Escape") {
    if (way && tab === "way") {
      $("way-end").onclick();
      return;
    }
    if (chosen) {
      closeDetail();
      return;
    }
  }
  if (view !== "graph") return;
  if (event.key === "f" || event.key === "F" || event.key === "0") {
    activeProjectFocus = null;
    graph.fit();
    drawProjectStrip();
  } else if (event.key === "=" || event.key === "+") {
    graph.zoomBy(1.22);
  } else if (event.key === "-") {
    graph.zoomBy(1 / 1.22);
  }
});

// ---- Navigation & controls

$("way-end").onclick = () => {
  way = null;
  onWay = new Set();
  tab = "talk";
  drawActiveVisual();
  void drawDetail();
};

$("scope-all").onclick = () => { if (scope !== "all") { scope = "all"; activeProjectFocus = null; void load(); } };
$("scope-focused").onclick = () => { if (scope !== "focused") { scope = "focused"; activeProjectFocus = null; void load(); } };
$("filter-needs").onclick = () => {
  needsOnly = !needsOnly;
  $("filter-needs").classList.toggle("on", needsOnly);
  drawActiveVisual();
};
$("tab-talk").onclick = () => { tab = "talk"; void drawDetail(); };
$("tab-pieces").onclick = () => { tab = "pieces"; void drawDetail(); };
$("tab-way").onclick = () => { tab = "way"; void drawDetail(); };
$("view-graph").onclick = () => { view = "graph"; drawView(); };
$("view-map").onclick = () => { view = "map"; drawView(); };
$("view-time").onclick = () => { view = "time"; drawView(); };
$("g-in").onclick = () => graph.zoomBy(1.25);
$("g-out").onclick = () => graph.zoomBy(1 / 1.25);
$("g-fit").onclick = () => { activeProjectFocus = null; graph.fit(); drawProjectStrip(); };
$("zoom-in").onclick = () => zoomBy(STEP);
$("zoom-out").onclick = () => zoomBy(1 / STEP);
$("zoom-all").onclick = () => fitAll();
$("full").onclick = () => {
  const session = sessionById(chosen);
  if (scope === "all") {
    void openOnHub(session);
    return;
  }
  const chosenProj = session?.projectId && map?.projects?.find((p) => p.id === session.projectId);
  const baseUrl = chosenProj?.url ?? map?.url;
  if (!baseUrl) return;
  const fullUrl = session?.id
    ? baseUrl + (baseUrl.includes("?") ? "&" : "?") + "session=" + encodeURIComponent(session.id)
    : baseUrl;
  void request("openExternal", { url: fullUrl });
};
$("reload").onclick = () => void load();
setTime($("lanes"), { open: (session, item, at) => void openTalk(session, { item, at }), moment: (at) => moveTalkTo(at) });
let laid = 0;
let lastBoxW = 0;
if (typeof ResizeObserver === "function") {
  new ResizeObserver((entries) => {
    const w = entries[0]?.contentRect?.width ?? 0;
    if (!w || Math.abs(w - lastBoxW) <= 6) return;
    lastBoxW = w;
    if (map && view === "graph") requestAnimationFrame(() => drawGraph());
  }).observe($("graph-box"));
}
window.addEventListener("resize", () => {
  clearTimeout(laid);
  laid = setTimeout(() => {
    if (!map) return;
    if (view === "time") drawLanes();
    else if (view === "graph") drawGraph();
  }, 150);
});

// ---- BizRouter: the key is handed to the worker, which keeps it in the plugin's secrets and never gives it back

async function drawBalance() {
  try {
    const state = await request("bizrouter.state");
    $("balance").textContent = state.line;
    $("balance-why").textContent = state.failure ? "마지막 조회 실패: " + state.failure : "";
    $("key-state").textContent = state.keyed
      ? "키가 저장돼 있습니다 (VS Code SecretStorage 보호)."
      : "사용량 조회 전용 키를 넣어 주세요 (VS Code SecretStorage 저장).";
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

void load();
