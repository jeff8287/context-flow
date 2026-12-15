// The screen, laid out like a chat app: sessions in a sidebar, switched on and off there; the ones that are on drawn
// on a map with what ties them; a session's talk opened from the map.
import { readBundle, type Bundle } from "../../core/src/bundle.ts";
import type { Client, ItemKind, Piece, Project, Session, SessionContext, Snapshot, StartingClient, TraceStep } from "../../core/src/model.ts";
import type { Folder, Folders } from "../../core/src/folders.ts";
import { closeChat, drawChat, drawEdge, drawNew, drawOthers, drawTrace, othersAt, scrubTo, seen as sessionSeen } from "./chat.ts";
import { comparisonView, endComparison, focusComparison, minimizeBeside, showBeside, syncComparison, toggleComparisonTerminal } from "./comparison.ts";
import { startComparisonPane } from "./comparison-pane.ts";
import { focusTerminal } from "./terminal-pane.ts";
import { drawLanes, readAt as readLanes } from "./lanes.ts";
import { drawMap, fitMap, focusMap, focusZone, panToSession, spotsOf, stepZoom, tidyMap } from "./map.ts";
import { noticeLine, noticesOf, type Notice } from "./notice.ts";
import { act, ago, buildGraph, call, CLIENT, colorOf, el, h, ICON, labelBasket, loadBasket, many, net, orcaWords, owner, post, projectOf, projectsOn, projName, state, syncBasket, tops, type Span } from "./state.ts";
import { offerTour, settleTour, touring } from "./tour.ts";
import { drawWinDock, effectiveMode, initWindow, minimizeChat, restoreChat, syncWindowMode, toggleWindowMode, touchDock } from "./window.ts";
import { STARTING, starts, under } from "../../core/src/util.ts";
import "./style.css";

const GROUPS: [string, Session["activity"]][] = [["작업 중", "running"], ["답 기다림", "waiting"], ["이전", "idle"], ["보관됨", "archived"]];
const FIRST = 8; // how many sessions are on to begin with, at most
/** What is asked of the server: the ids of the projects on the map, with commas between; or the id an exported record goes by. */
let project = "";
/** The projects on the map, in the order they were put there. */
let chosen: string[] = [];
/** The exported records opened in this screen, by the id of the project each stands for. */
const bundles = new Map<string, Bundle>();
const two = (value: number) => String(value).padStart(2, "0");
const stamp = (at: number) => { const date = new Date(at); return two(date.getMonth() + 1) + "-" + two(date.getDate()) + " " + two(date.getHours()) + ":" + two(date.getMinutes()); };

/** What is on to begin with: the sessions at work, the ones tied to them, then the ones waiting for an answer, newest first. */
function defaults(): string[] {
  const live = tops().filter((session) => session.activity !== "archived");
  const picks = new Set(live.filter((session) => session.activity === "running").map((session) => session.id));
  const alive = new Set(live.map((session) => session.id));
  const cap = many() ? 16 : FIRST;
  const near = new Set<string>();
  for (const flow of state.graph.flows) {
    if (picks.has(flow.from)) near.add(flow.to);
    if (picks.has(flow.to)) near.add(flow.from);
  }
  for (const share of state.graph.shares) {
    if (picks.has(share.a)) near.add(share.b);
    if (picks.has(share.b)) near.add(share.a);
  }
  for (const id of near) if (picks.size < cap && alive.has(id)) picks.add(id);
  const recent = [...live].sort((a, b) => b.updatedAt - a.updatedAt);
  for (const session of recent) if (picks.size < cap && session.activity === "waiting") picks.add(session.id);
  for (const session of recent) if (picks.size < 3) picks.add(session.id);
  // with several projects on the map, each is seen on it: one that has fewer than three sessions on shows the ones it was last in
  if (many()) for (const one of projectsOn()) {
    const mine = recent.filter((session) => session.projectId === one.id);
    let on = mine.filter((session) => picks.has(session.id)).length;
    for (const session of mine) {
      if (on >= 3) break;
      if (picks.has(session.id)) continue;
      picks.add(session.id);
      on += 1;
    }
  }
  return [...picks];
}

function activeProjects(list: Project[], limit = 4): Project[] {
  const visible = list.filter((one) => !one.hidden);
  const now = Date.now();
  const twoWeeks = 14 * 24 * 60 * 60_000;
  const sorted = [...visible].sort(
    (a, b) => (state.projectActivity[b.id] ?? 0) - (state.projectActivity[a.id] ?? 0)
  );
  const recent = sorted.filter((one) => (state.projectActivity[one.id] ?? 0) > 0 && now - (state.projectActivity[one.id] ?? 0) <= twoWeeks);
  if (recent.length >= 2) return recent.slice(0, Math.min(5, Math.max(limit, recent.length)));
  return sorted.slice(0, Math.min(limit, sorted.length));
}

function toggle(id: string) {
  if (state.on.has(id)) state.on.delete(id);
  else state.on.add(id);
  render();
}

function row(session: Session, now: number): HTMLElement {
  const on = state.on.has(session.id);
  const shown = state.open === session.id || state.comparison?.beside === session.id;
  const made = h("div", "row " + session.activity + (on ? " on" : "") + (shown ? " open" : ""));
  made.dataset.id = session.id;
  made.tabIndex = 0;
  made.setAttribute("role", "checkbox");
  made.setAttribute("aria-checked", String(on));
  made.title = session.title + " · " + CLIENT[session.client] + (on ? " · 누르면 지도에서 뺍니다" : " · 누르면 지도에 올립니다");
  if (on) made.style.setProperty("--c", colorOf(session.id));
  made.append(h("span", "sw " + session.client), h("span", "row-title", session.title));
  // the task Orca ran it for, by the name the person gave the worktree there
  if (session.orca) {
    made.append(h("span", "row-task", session.orca.name));
    made.title = "Orca 작업 " + orcaWords(session.orca) + " · " + made.title;
  }
  const of = many() ? projectOf(session.id) : undefined;
  if (of) made.title = "프로젝트 " + projName(of) + " · " + made.title;
  if (session.activity === "running") made.append(session.needs ? h("span", "row-bang", "!") : h("span", "row-live"));
  if (session.activity === "running" && session.needs) made.title += session.needs === "approval" ? " · 허용을 기다리는 중" : " · 답을 기다리는 중";
  made.append(h("span", "row-age", ago(session.updatedAt, now)));
  const chat = h("button", "row-chat icon");
  chat.innerHTML = ICON.chat;
  chat.title = "대화 열기";
  chat.onclick = (event) => { event.stopPropagation(); act.openChat(session.id); };
  made.append(chat);
  made.onclick = () => toggle(session.id);
  made.onkeydown = (event) => {
    if (event.target !== made || (event.key !== " " && event.key !== "Enter")) return;
    event.preventDefault();
    toggle(session.id);
  };
  made.onpointerenter = () => act.hover(session.id);
  made.onpointerleave = () => act.hover(null);
  return made;
}

function drawSide() {
  const list = el<HTMLElement>("list");
  const keep = list.scrollTop;
  list.textContent = "";
  const now = state.snap!.madeAt;
  const query = state.query.trim().toLowerCase();
  const all = tops().filter((session) => !query || session.title.toLowerCase().includes(query));
  for (const [label, activity] of GROUPS) {
    const mine = all.filter((session) => session.activity === activity).sort((a, b) => b.updatedAt - a.updatedAt);
    if (!mine.length) continue;
    const fold = activity === "archived" && !query;
    const head = h("div", "group" + (fold ? " fold" : ""));
    head.append(label + (state.bundle && activity === "running" ? " · 내보낼 때" : ""), h("b", "", String(mine.length)));
    if (fold) {
      head.append(h("span", "caret", state.archived ? "접기" : "펴기"));
      head.onclick = () => { state.archived = !state.archived; drawSide(); };
    }
    list.append(head);
    if (fold && !state.archived) continue;
    if (!many()) {
      for (const session of mine) list.append(row(session, now));
      continue;
    }
    // with several projects on the map: the sessions of each together, under its name
    for (const one of projectsOn()) {
      const theirs = mine.filter((session) => session.projectId === one.id);
      if (!theirs.length) continue;
      list.append(h("div", "subgroup", projName(one)));
      for (const session of theirs) list.append(row(session, now));
    }
  }
  // where the words were said, under the sessions whose names hold them
  const listed = new Set(tops().map((session) => session.id));
  const hits = state.hitsFor === query ? state.hits.filter((hit) => listed.has(hit.sessionId)) : [];
  if (hits.length) {
    const head = h("div", "group");
    head.append("대화에서 찾은 곳", h("b", "", String(hits.length)));
    list.append(head);
    for (const hit of hits) {
      const made = h("div", "hit");
      made.dataset.id = hit.sessionId;
      const words = h("span", "hit-words");
      words.append(hit.before, h("mark", "", hit.match), hit.after);
      made.append(h("span", "hit-where", (hit.kind === "prompt" ? "요청 · " : "답 · ") + (state.sessions.get(hit.sessionId)?.title ?? "")), words);
      made.title = "이 대화의 그 자리 열기";
      made.onclick = () => act.openChat(hit.sessionId, hit.id);
      made.onpointerenter = () => act.hover(hit.sessionId);
      made.onpointerleave = () => act.hover(null);
      list.append(made);
    }
  }
  if (!all.length && !hits.length) list.append(h("div", "none", query ? "찾는 세션이 없습니다" : "이 프로젝트에는 아직 세션이 없습니다"));
  list.scrollTop = keep;
  const count = tops().length;
  el<HTMLElement>("foot").textContent = "";
  const sum = h("span", "", "세션 " + count + "개 중 " + [...state.on].filter((id) => state.sessions.has(id)).length + "개 켬");
  const notes = state.snap!.notes;
  el<HTMLElement>("foot").append(sum);
  if (notes.length) {
    const note = h("span", "note", "알아둘 것 " + notes.length);
    note.title = notes.join("\n");
    el<HTMLElement>("foot").append(note);
  }
}

/** What the lines mean. The line for pieces that wait is explained only while there is one. */
function drawLegend() {
  el<HTMLElement>("legend").innerHTML =
    '<span><svg width="30" height="10"><path d="M1 5 H22" stroke="currentColor" stroke-width="3"/><path d="M29 5 l-8 -4.5 v9 z" fill="currentColor"/></svg>맥락이 넘어감</span>' +
    (state.graph.flows.some((flow) => flow.waiting.length)
      ? '<span><svg width="30" height="10"><path d="M1 5 H20" stroke="currentColor" stroke-width="2.4" stroke-dasharray="2 5" stroke-linecap="round"/><path d="M28.5 5 l-7 -4 v8 z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>다음 말을 기다림</span>'
      : "") +
    (state.graph.flows.some((flow) => flow.links.some((link) => link.grade === "paste"))
      ? '<span><svg width="30" height="10"><path d="M1 5 H22" stroke="currentColor" stroke-width="2.4" stroke-dasharray="6 4"/><path d="M29 5 l-8 -4.5 v9 z" fill="currentColor"/></svg>붙여넣은 흔적</span>'
      : "") +
    (state.graph.flows.some((flow) => flow.links.some((link) => link.grade === "read"))
      ? '<span><svg width="30" height="10"><path d="M1 5 H22" stroke="currentColor" stroke-width="2.6" stroke-dasharray="9 2"/><path d="M29 5 l-8 -4.5 v9 z" fill="currentColor"/></svg>고친 파일을 읽음</span>'
      : "") +
    '<span><svg width="24" height="10"><path d="M1 5 H23" stroke="currentColor" stroke-width="1.6" stroke-dasharray="2 5" stroke-linecap="round"/></svg>같은 파일을 고침</span>' +
    (state.graph.shares.some((share) => share.now.length)
      ? '<span class="now"><svg width="24" height="10"><path d="M1 5 H23" stroke="currentColor" stroke-width="2.2" stroke-dasharray="2 5" stroke-linecap="round"/></svg>지금 함께 고치는 파일</span>'
      : "") +
    (state.graph.same.some((one) => one.members.filter((member) => state.on.has(member.sessionId)).length > 1)
      ? '<span><svg width="24" height="12"><rect x="1" y="1" width="22" height="10" rx="4" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>같은 요청</span>'
      : "") +
    // the shape at the end of a session's line says its client: the ones on the map
    (Object.keys(CLIENT) as Client[]).filter((client) => [...state.on].some((id) => state.sessions.get(id)?.client === client)).map((client) => '<span><i class="client-mark ' + client + '"></i>' + CLIENT[client] + "</span>").join("");
}

/** What is to be exported, and whether it can be: the sessions now on the map, of a project read from the clients' own records. */
function drawIo() {
  const ids = [...state.on].filter((id) => state.sessions.has(id));
  const can = !state.bundle && ids.length > 0;
  el<HTMLElement>("io-what").textContent = state.bundle ? "내보낸 기록을 보는 중입니다" : ids.length ? "지도에 켠 세션 " + ids.length + "개를 내보냅니다" : "내보낼 세션을 지도에 켜 주세요";
  el<HTMLButtonElement>("export-html").disabled = !can;
  el<HTMLButtonElement>("export-json").disabled = !can;
  el<HTMLElement>("mask-row").hidden = Boolean(state.bundle);
  el<HTMLElement>("mask-words").hidden = Boolean(state.bundle) || !el<HTMLInputElement>("mask").checked;
  // a record that was exported says so, and when: nothing in it moves, and nothing can be sent
  const frozen = el<HTMLElement>("frozen");
  frozen.hidden = !state.bundle;
  if (state.bundle) frozen.textContent = "내보낸 기록 · " + stamp(state.bundle.madeAt) + " · 읽기 전용";
  el<HTMLElement>("refresh").hidden = Boolean(state.bundle);
  el<HTMLElement>("notify").hidden = Boolean(state.bundle); // nothing in an exported record comes to an end
  el<HTMLElement>("app").classList.toggle("frozen", Boolean(state.bundle));
}

function exportAs(kind: "html" | "json") {
  const ids = [...state.on].filter((id) => state.sessions.has(id));
  if (state.bundle || !ids.length) return;
  const link = h("a");
  // the tiles that were put somewhere by hand go where they were put, for whoever opens the file
  const spots = spotsOf(ids).map(([id, x, y]) => id + ":" + x + ":" + y).join(",");
  const words = el<HTMLInputElement>("mask-words").value.trim();
  link.href = "/api/export?project=" + encodeURIComponent(project) + "&sessions=" + ids.join(",") + "&as=" + kind + "&theme=" + (document.documentElement.dataset.theme ?? "light")
    + (spots ? "&spots=" + encodeURIComponent(spots) : "") + (el<HTMLInputElement>("mask").checked ? "&mask=1" + (words ? "&words=" + encodeURIComponent(words) : "") : "");
  link.download = "";
  document.body.append(link);
  link.click();
  link.remove();
  el<HTMLElement>("io-menu").hidden = true;
}

let urgentCursor = 0;
const isUrgentSession = (session: Session) => session.activity !== "archived" && ((session.activity === "running" && Boolean(session.needs)) || session.activity === "waiting");

function drawHubBar() {
  const bar = el<HTMLElement>("hub-bar");
  if (!state.snap || touring()) {
    bar.hidden = true;
    return;
  }
  const liveTops = tops().filter((session) => session.activity !== "archived");
  const urgent = liveTops.filter(isUrgentSession).sort((a, b) => Number(Boolean(b.needs)) - Number(Boolean(a.needs)) || b.updatedAt - a.updatedAt);
  const running = liveTops.filter((session) => session.activity === "running" && !session.needs);
  const active = state.bundle ? [] : activeProjects(state.projects, 4);
  const loaded = projectsOn();
  if (!many() && active.length < 2 && !urgent.length && !running.length) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  bar.textContent = "";

  if (!state.bundle && active.length >= 2) {
    const hubBtn = h("button", "hub-chip hub-all" + (many() ? " on" : ""));
    hubBtn.type = "button";
    hubBtn.textContent = "활성 " + active.length + "개";
    hubBtn.title = many() ? "지금 보는 프로젝트 하나만 단독으로 보기" : "최근 활성 프로젝트 " + active.length + "개를 한 지도에 모아 보기";
    hubBtn.onclick = () => {
      if (many()) {
        const keep = loaded.find((one) => state.open && state.sessions.get(state.open)?.projectId === one.id) ?? loaded[0];
        if (keep) void show([keep.id]);
      } else {
        void show(active.map((one) => one.id));
      }
    };
    bar.append(hubBtn);
  }

  const needBtn = h("button", "hub-chip hub-need" + (urgent.length ? " hot" : ""));
  needBtn.type = "button";
  needBtn.disabled = !urgent.length;
  needBtn.append(h("i", "hub-dot" + (urgent.some((s) => Boolean(s.needs)) ? " alert" : "")), h("span", "", "응답 필요 " + urgent.length));
  needBtn.title = urgent.length ? "누를 때마다 답이나 허용을 기다리는 다음 세션으로 바로 갑니다" : "지금 응답을 기다리는 세션이 없습니다";
  needBtn.onclick = () => {
    if (!urgent.length) return;
    const target = urgent[urgentCursor % urgent.length];
    urgentCursor = (urgentCursor + 1) % urgent.length;
    state.on.add(owner(target.id)?.id ?? target.id);
    act.openChat(target.id);
    requestAnimationFrame(() => act.panToSession(target.id));
  };
  bar.append(needBtn);

  if (running.length) {
    const runBadge = h("span", "hub-stat", "작업 중 " + running.length);
    runBadge.title = running.map((s) => s.title).join("\n");
    bar.append(runBadge);
  }

  if (loaded.length > 1) {
    bar.append(h("span", "hub-sep"));
    const list = h("div", "hub-projects");
    for (const one of loaded) {
      const mine = liveTops.filter((s) => s.projectId === one.id);
      const u = mine.filter(isUrgentSession).length;
      const pill = h("button", "hub-proj" + (u ? " urgent" : ""));
      pill.type = "button";
      pill.append(h("span", "", projName(one)));
      if (u) pill.append(h("b", "", String(u)));
      pill.title = projName(one) + (u ? " · 응답 필요 " + u + "개" : "") + " · 누르면 이 프로젝트 영역을 맞춥니다";
      pill.onclick = () => act.focusZone(one.id);
      list.append(pill);
    }
    bar.append(list);
  }
}

function render() {
  if (!state.snap) return; // nothing read yet (no session anywhere): there is no list or map to draw, and the pane draws itself
  syncComparison();
  drawSide();
  drawIo();
  drawLegend();
  drawHubBar();
  drawWinDock();
  el<HTMLElement>("drawer").hidden = !state.lanes;
  el<HTMLElement>("lanes-toggle").classList.toggle("on", state.lanes);
  if (state.lanes) drawLanes();
  drawOthers(); // the sessions of the drawer, listed over the talk while it is open
  drawMap(); // last: it fits itself to the room the sidebar, the drawer and the talk leave
}

function hover(id: string | null) {
  document.querySelectorAll(".hot").forEach((node) => node.classList.remove("hot"));
  if (id) document.querySelectorAll('[data-id="' + CSS.escape(id) + '"]').forEach((node) => node.classList.add("hot"));
  focusMap(id);
}

function openChat(id: string, item?: string, span?: Span, atTop = false) {
  if (!state.sessions.has(id)) return;
  if (state.focus !== (owner(id)?.id ?? id)) state.focus = null; // the session looked at alone is looked at no more
  state.on.add(owner(id)?.id ?? id); // a subagent's own talk can be opened (a paste may come out of it), but on the map it is its owner's tile
  // While two sessions are side by side, the left one stays pinned and every other session opens on the right.
  if (state.comparison && id !== state.comparison.pinned) {
    touchDock(id);
    showBeside({ id, item, span, atTop });
    render();
    return;
  }
  if (state.trace) state.trace.shown = false; // the way stays on the map; the pane goes to the talk
  // A session moved over from the right pane keeps its tab, place in the talk and attached pieces.
  const restored = !item && !span && state.open !== id ? comparisonView(id) : undefined;
  if (item || span || state.open !== id) state.tab = restored?.tab ?? "talk";
  if (restored) state.attached = new Set(restored.attached.filter((piece) => state.basket.some((kept) => kept.id === piece)));
  state.open = id;
  state.edge = null;
  state.fresh = null;
  state.minimized = false;
  focusComparison("pinned");
  touchDock(id);
  el<HTMLElement>("chat").hidden = false; // before the map is drawn, so that the map fits the room the talk leaves it
  render();
  void drawChat(id, item, false, span, atTop).then(() => {
    if (!restored || state.open !== id || state.tab !== "talk") return;
    const talk = el<HTMLElement>("chat").querySelector<HTMLElement>(":scope > .talk");
    if (talk) talk.scrollTop = restored.atBottom ? talk.scrollHeight : restored.scrollTop;
  });
}

/** A line of the map was pressed: show what went along it. With no other end, the session's own context. */
function openEdge(from: string, to: string | null) {
  if (!state.sessions.has(from)) return;
  if (state.comparison && to === null) {
    // a session's own context opens in whichever pane shows that session
    state.on.add(from);
    if (from === state.comparison.pinned) {
      state.tab = "context";
      openChat(from);
    } else {
      touchDock(from);
      showBeside({ id: from, tab: "context" });
      render();
    }
    return;
  }
  endComparison();
  state.trace = null;
  state.fresh = null;
  state.minimized = false;
  syncWindowMode();
  el<HTMLElement>("chat").hidden = false;
  if (to === null) {
    state.on.add(from);
    state.open = from;
    state.edge = null;
    state.tab = "context";
    render();
    void drawChat(from);
    return;
  }
  state.open = null;
  state.edge = { from, to };
  render();
  drawEdge();
}

/** Follow a piece back to where it first appeared and onward to where it went, and show the way. */
async function openTrace(piece: Piece, text: string) {
  const query = "project=" + encodeURIComponent(project) + "&item=" + encodeURIComponent(piece.itemId) + "&start=" + piece.start + "&end=" + piece.end;
  const { steps, left } = await call<{ steps: TraceStep[]; left?: Record<string, { kind: ItemKind; at: number }> }>("/api/trace?" + query).catch(() => ({ steps: [] as TraceStep[], left: undefined }));
  state.trace = { piece, text, steps, shown: true, ...(left ? { left } : {}) };
  state.fresh = null;
  // every session on the way goes on the map, so that the way can be seen there
  for (const id of [piece.sessionId, ...steps.flatMap((step) => [step.link.from.sessionId, step.link.to.sessionId])]) {
    const top = owner(id)?.id;
    if (top && tops().some((session) => session.id === top)) state.on.add(top);
  }
  state.minimized = false;
  syncWindowMode();
  el<HTMLElement>("chat").hidden = false;
  render();
  drawTrace();
}

/** Open a session of another project: the project is put on the map beside what is there, so that what went between
 *  them is a line, and the session's talk is opened. */
async function openElsewhere(id: string, session: string, item?: string, span?: Span) {
  if (!state.sessions.has(session) && !(await withProject(id, true))) return;
  openChat(session, item, span);
}

const CARET = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4.5l3 3 3-3"/></svg>';
/** A folder, short enough for a list: the home folder as ~, and of a long way only the end. */
function shortPath(path: string): string {
  const home = path.replace(/^\/(?:Users|home)\/[^/]+/, "~");
  return home.length > 34 ? "…" + home.slice(-33) : home;
}
/** The address follows what is on the map, so that loading the page again comes back to it. */
const address = () => {
  history.replaceState(null, "", "?project=" + chosen.map(encodeURIComponent).join(","));
  remember();
};
/** Whether the projects on offer are the Codex app's sidebar projects, or were found from the folders the sessions worked in. */
let foundFrom: "sidebar" | "folders" = "sidebar";
/** Whether a project is one of the Codex app's sidebar: not one this screen put on the list, nor one found from the folders. */
const inSidebar = (project: Project) => foundFrom === "sidebar" && !project.kept && !project.found;

/** A first session begun from the empty screen: the project of its folder is opened as soon as its record is read,
 *  and then its talk. wake: asks again at once. */
let began: { session: string; cwd: string; at: number } | null = null;
let wake = () => {};

/** The project a folder is in: of those whose folder holds it, the one whose folder lies nearest above it. */
function projectOfFolder(folder: string, projects: Project[]): Project | undefined {
  let found: Project | undefined;
  let depth = -1;
  for (const one of projects) for (const root of one.roots) if (under(folder, root) && root.length > depth) { found = one; depth = root.length; }
  return found;
}

/** Where the server looked for a client's records, when it found no session there. */
interface Looked { client: Client; path: string; there: boolean }

/** With no session read anywhere, the map says so: where the records were looked for, and what to do. null: there
 *  are sessions, and the map is itself. */
function showNone(looked: Looked[] | null) {
  el<HTMLElement>("none").hidden = looked === null;
  el<HTMLElement>("legend").hidden = looked !== null; // no lines to read the marks of
  // with no project, a new session is the first one, begun in a folder chosen in its window
  const can = STARTING.some((client) => state.clients[client]);
  for (const id of ["new-session", "new-float"]) el<HTMLButtonElement>(id).disabled = looked !== null && !can;
  if (looked === null) return;
  const button = el<HTMLButtonElement>("project");
  button.textContent = "프로젝트 없음";
  button.disabled = true;
  const code = (text: string) => h("code", "", text);
  const where = h("ul");
  for (const one of looked) {
    const row = h("li");
    row.append(h("b", "", CLIENT[one.client]), " ", code(one.path), one.there ? " · 읽을 세션이 없습니다" : " · 폴더가 없습니다");
    where.append(row);
  }
  const elsewhere = h("p");
  elsewhere.append("기록이 다른 곳에 있으면 서버를 띄울 때 ", code("CONTEXT_FLOW_CODEX_HOME"), ", ", code("CONTEXT_FLOW_CLAUDE_HOME"), ", ", code("CONTEXT_FLOW_GEMINI_HOME"), "으로 알려 줍니다. 먼저 둘러보려면 저장소 폴더에서 ", code("npm run demo"), "를 돌립니다.");
  const start = h("button", "none-start", "폴더를 골라 첫 세션 시작");
  start.type = "button";
  start.onclick = openNew;
  el<HTMLElement>("none").replaceChildren(
    h("h2", "", "아직 읽을 세션이 없습니다"),
    h("p", "", "Codex, Claude Code, Gemini CLI, agy CLI 가운데 하나로 아무 폴더에서 세션을 하나 돌리면 그 폴더가 여기 프로젝트로 나옵니다. 여기서 폴더를 골라 첫 세션을 시작해도 됩니다. 이 화면은 그때 저절로 이어집니다."),
    can ? start : h("p", "", "다만 이 컴퓨터에서 " + STARTING.map((client) => CLIENT[client] + "도").join(" ") + " 찾지 못했습니다. 그 가운데 하나를 설치하면 여기서 시작할 수 있습니다."),
    h("p", "none-head", "찾아본 곳"),
    where,
    elsewhere,
  );
}
/** Whether the projects taken off the list are shown at its foot. The git work trees near the home folder, offered to
 *  be put on the list (asked for when the list is first opened). What was typed in the list's box when the folders on
 *  offer were last looked for, and which asking that was. Which of the rows the arrow keys are on. */
let showGone = false;
let nearRepos: Folder[] | null = null;
let offeredFor: string | null = null;
let offering = 0;
let picked = -1;
/** Where the folders on offer are drawn, under the projects: kept from one drawing of the list to the next. */
const offers = h("div", "proj-more");

/** Take a project off the list. One this screen put there (a folder put on the list here, or a session was begun in
 *  from here) goes: only the note of it, no record is touched. Any other (the Codex sidebar's, or one found from the
 *  folders) is set apart at the foot of the list, to be put back. Off the map first, if it is on it; if it was all
 *  there was on the map, the first other project is shown instead. */
async function forget(id: string) {
  const project = state.projects.find((one) => one.id === id);
  if (!project) return;
  const fail = (text: string) => card("‘" + project.name + "’ 프로젝트를 목록에서 빼지 못했습니다", text);
  const on = chosen.includes(id);
  const alone = on && chosen.length === 1;
  if (on) {
    if (chosen.length > 1) await withProject(id, false);
    else {
      const other = state.projects.find((one) => one.id !== id && !one.hidden);
      if (!other) return fail("지도에 올릴 다른 프로젝트가 없습니다");
      await show([other.id]);
    }
    if (chosen.includes(id)) return fail("지도에서 내리지 못했습니다. 서버가 답하는지 봐 주세요");
  }
  let gone: { root: string; at: number }[];
  try {
    const got = await post<{ projects: Project[]; gone?: { root: string; at: number }[] }>("/api/projects/forget", { project: id });
    state.projects = got.projects;
    gone = got.gone ?? [];
  } catch (error) {
    return fail((error as Error).message);
  }
  drawPicker();
  // a press that was not meant can be undone for a while: from the card that says what was done
  const line = project.kept ? "세션의 기록은 그대로입니다." : (inSidebar(project) ? "Codex 앱의 사이드바와 " : "") + "세션의 기록은 그대로이고, 목록 아래 '뺀 프로젝트'에서 다시 넣을 수 있습니다.";
  const undo = { label: "되돌리기", run: () => void unforget(id, project.kept ? gone : null, on, alone) };
  card("‘" + project.name + "’ 프로젝트를 목록에서 뺐습니다", line, project.kept && !gone.length ? {} : { action: undo });
}

/** Put a project taken off the list back as it was: on the list where it stood, and on the map if it was there (by
 *  itself, if that is how it was shown). gone: the folders let go of a project this screen had put there; null for
 *  one that was set apart. */
async function unforget(id: string, gone: { root: string; at: number }[] | null, on: boolean, alone: boolean) {
  try {
    const got = await (gone ? post<{ projects: Project[] }>("/api/projects/keep", { folders: gone }) : post<{ projects: Project[] }>("/api/projects/unhide", { project: id }));
    state.projects = got.projects;
  } catch (error) {
    card("되돌리지 못했습니다", (error as Error).message);
    return;
  }
  if (on && state.projects.some((one) => one.id === id)) await (alone ? show([id]) : withProject(id, true));
  drawPicker();
}

/** Put a folder on the list as a project, and show it: the project it is of already when there is one (put back on
 *  the list if it was taken off), or a project of its own (its git work tree, or the folder itself). */
async function addFolder(path: string) {
  let got: { project: Project; known: boolean; projects: Project[] };
  try {
    got = await post<{ project: Project; known: boolean; projects: Project[] }>("/api/projects/add", { folder: path });
  } catch (error) {
    offers.replaceChildren(h("p", "proj-note", (error as Error).message));
    offeredFor = null; // the next thing typed looks again
    return;
  }
  state.projects = got.projects;
  await show([got.project.id]);
  if (got.known) card("‘" + got.project.name + "’ 프로젝트를 열었습니다", "고른 폴더는 이미 이 프로젝트의 것입니다.");
  else card("‘" + got.project.name + "’ 프로젝트를 더했습니다", "세션이 아직 없으면 '새 세션'으로 시작합니다.");
}

/** Which projects are on the map, kept for the next time the screen is opened without being told (as an app is). */
const remember = () => { try { localStorage.setItem("cf-last", chosen.join(",")); } catch { /* storage may be shut off */ } };
const remembered = () => { try { return localStorage.getItem("cf-last") ?? ""; } catch { return ""; } };

/** Words as they are compared in the list's box. A Korean name read from a folder on macOS may have its letters taken
 *  apart (NFD) while the same name typed has them whole (NFC): both are made whole. */
const plain = (text: string) => text.normalize("NFC").toLowerCase();
/** What a project is found by in the list's box: its name, and its folders as they are and with the home folder as ~. */
const findable = (one: Project) => plain([one.name, ...one.roots, ...one.roots.map((root) => root.replace(/^\/(?:Users|home)\/[^/]+/, "~"))].join("\n"));
const folderName = (one: Folder) => one.path.split("/").pop() || one.shown;

/** The button that says which projects are on the map, and the list they are chosen from. A press on a name shows
 *  that project alone; a press on the box before it puts it on the map beside what is there, or takes it off; a press
 *  on the × after it takes it off the list. The box at the top of the list narrows it, and finds folders to put on it. */
function drawPicker() {
  const button = el<HTMLButtonElement>("project");
  const on = state.bundle ? [state.bundle.snapshot.project] : chosen.map((id) => state.projects.find((one) => one.id === id)).filter((one): one is Project => Boolean(one));
  button.textContent = "";
  button.append(h("span", "proj-name", on.map((one) => (state.bundle ? one.name : projName(one))).join(" + ") || "프로젝트"));
  if (on.length > 1) button.append(h("b", "proj-count", String(on.length)));
  if (!state.alone) {
    const caret = h("span", "proj-caret");
    caret.innerHTML = CARET;
    button.append(caret);
  }
  button.title = on.map((one) => one.name + " · " + one.roots.join(", ")).join("\n");
  button.disabled = state.alone; // the record in the page is all there is
  const list = el<HTMLElement>("project-list");
  list.textContent = "";
  if (state.alone) return;
  if (!state.bundle) list.append(h("div", "proj-hint", "이름을 누르면 그 프로젝트만 봅니다. 앞의 네모는 지금 지도에 함께 올리고, 뒤의 ×는 목록에서 뺍니다." + (foundFrom === "folders" ? " Codex 앱의 프로젝트가 없어서, 세션이 일한 폴더를 최근 순으로 보입니다." : "")));
  if (!state.bundle && !touring()) {
    const active = activeProjects(state.projects, 5);
    if (active.length >= 2) {
      const allBtn = h("button", "proj-active-btn");
      allBtn.type = "button";
      allBtn.textContent = "활성 프로젝트 한눈에 보기 (" + active.length + "개)";
      allBtn.title = active.map((one) => one.name).join(", ");
      allBtn.onclick = () => void show(active.map((one) => one.id));
      list.append(allBtn);
    }
  }
  // the ones on the map first, in the order they were put there; then the rest, as the Codex sidebar has them (or,
  // found from the folders, the one worked in last first); then, under a line that says so, the ones found from the
  // folders that the sidebar does not have, the one worked in last first; the ones taken off the list at its foot
  const rest = state.bundle ? [] : state.projects.filter((one) => !chosen.includes(one.id) && !one.hidden);
  const listed = state.bundle ? state.projects : [...on, ...rest.filter((one) => !one.found)];
  const beside = rest.filter((one) => one.found);
  const rowOf = (one: Project) => {
    const here = !state.bundle && chosen.includes(one.id);
    const row = h("div", "proj-row" + (here ? " on" : ""));
    row.dataset.find = findable(one);
    const box = h("button", "proj-with");
    box.setAttribute("role", "checkbox");
    box.setAttribute("aria-checked", String(here));
    box.setAttribute("aria-label", one.name + (here ? " 지도에서 내리기" : " 지도에 함께 올리기"));
    box.title = here ? (chosen.length > 1 ? "지도에서 내리기" : "지금 보는 프로젝트입니다") : "지도에 함께 올리기";
    box.disabled = here && chosen.length < 2;
    box.onclick = () => void (state.bundle ? show([one.id]) : withProject(one.id, !here));
    const only = h("button", "proj-only");
    only.dataset.pick = "";
    only.append(h("span", "proj-title", one.name), h("span", "proj-path", shortPath(one.roots[0] ?? "")));
    only.title = one.roots.join("\n");
    only.onclick = () => void show([one.id]);
    row.append(box, only);
    if (!state.bundle) {
      const drop = h("button", "proj-drop");
      drop.type = "button";
      drop.innerHTML = ICON.close;
      drop.title = one.kept ? "목록에서 빼기. 이 화면에서 더한 프로젝트이고, 세션의 기록은 그대로입니다" : "목록에서 빼기. 이 목록에서만 빠지고 " + (inSidebar(one) ? "Codex 앱의 사이드바와 " : "") + "세션의 기록은 그대로입니다";
      drop.setAttribute("aria-label", one.name + " 목록에서 빼기");
      drop.onclick = () => void forget(one.id);
      row.append(drop);
    }
    return row;
  };
  for (const one of listed) list.append(rowOf(one));
  if (beside.length) list.append(h("div", "proj-sep proj-beside", "사이드바에 없는 폴더 · 최근에 일한 순"));
  for (const one of beside) {
    const row = rowOf(one);
    row.dataset.beside = "";
    list.append(row);
  }
  const gone = state.bundle ? [] : state.projects.filter((one) => one.hidden);
  if (gone.length) {
    const fold = h("button", "proj-fold", "목록에서 뺀 프로젝트 " + gone.length + "개");
    fold.type = "button";
    fold.setAttribute("aria-expanded", String(showGone));
    fold.onclick = () => { showGone = !showGone; drawPicker(); };
    list.append(fold);
  }
  for (const one of gone) {
    const row = h("div", "proj-row gone");
    row.dataset.find = findable(one);
    row.dataset.gone = "";
    const name = h("div", "proj-only");
    name.append(h("span", "proj-title", one.name), h("span", "proj-path", shortPath(one.roots[0] ?? "")));
    name.title = one.roots.join("\n");
    const back = h("button", "proj-back", "다시 넣기");
    back.type = "button";
    back.dataset.pick = "";
    back.onclick = () => void unforget(one.id, null, false, false);
    row.append(name, back);
    list.append(row);
  }
  if (!state.bundle) list.append(offers);
  if (bundles.size) list.append(h("div", "proj-sep", "내보낸 기록"));
  for (const [id, bundle] of bundles) {
    const row = h("div", "proj-row" + (state.bundle === bundle ? " on" : ""));
    const only = h("button", "proj-only");
    only.dataset.pick = "";
    only.append(h("span", "proj-title", bundle.snapshot.project.name), h("span", "proj-path", stamp(bundle.madeAt) + "에 내보냄 · 읽기 전용"));
    only.onclick = () => void showBundle(id);
    row.append(only);
    list.append(row);
  }
  narrow();
}

/** The list narrowed to what is typed in its box: the projects whose name or folder has it (the ones taken off the
 *  list too), and the folders that may be put on it. */
function narrow() {
  const typed = plain(el<HTMLInputElement>("project-find").value.trim());
  const list = el<HTMLElement>("project-list");
  for (const row of list.querySelectorAll<HTMLElement>(".proj-row[data-find]")) row.hidden = typed ? !row.dataset.find!.includes(typed) : row.dataset.gone !== undefined && !showGone;
  for (const part of list.querySelectorAll<HTMLElement>(".proj-hint, .proj-fold")) part.hidden = Boolean(typed);
  // (the line over the ones found from the folders stays while any of them does)
  const besideLine = list.querySelector<HTMLElement>(".proj-beside");
  if (besideLine) besideLine.hidden = ![...list.querySelectorAll<HTMLElement>(".proj-row[data-beside]")].some((row) => !row.hidden);
  void offer();
  pick(0);
}

/** The folders that may be put on the list, for what is typed in its box. A way (~/… or /…): the folders in the folder
 *  it names that begin with what follows its last /, and that folder itself. A word: the git work trees near the home
 *  folder whose name or folder has it. Nothing: the way to begin. */
async function offer() {
  const find = el<HTMLInputElement>("project-find");
  const typed = find.value.trim();
  if (state.bundle || typed === offeredFor) return;
  offeredFor = typed;
  const asked = ++offering;
  const rows: HTMLElement[] = [];
  if (!typed) {
    const begin = addRow("폴더를 프로젝트로 더하기…", "", () => { find.value = "~/"; narrow(); find.focus(); });
    begin.title = "경로를 적어 폴더를 고릅니다. ~는 홈 폴더입니다";
    rows.push(begin);
  } else if (/^[~/]/.test(typed)) {
    const cut = typed.lastIndexOf("/");
    const start = plain(typed.slice(cut + 1));
    let got: Folders;
    try {
      got = await call<Folders>("/api/folders?path=" + encodeURIComponent(cut < 0 ? typed : typed.slice(0, cut + 1)));
    } catch (error) {
      if (asked === offering) offers.replaceChildren(h("p", "proj-note", (error as Error).message));
      return;
    }
    if (asked !== offering) return;
    rows.push(h("div", "proj-sep", "폴더"));
    if (!start) rows.push(addRow("이 폴더를 프로젝트로", got.shown, () => void addFolder(got.path)));
    const inside = got.folders.filter((one) => plain(folderName(one)).startsWith(start)).slice(0, 50);
    for (const one of inside) {
      // a press goes into the folder (it is typed in the box); its own button puts it on the list
      const row = h("div", "proj-row");
      const into = h("button", "proj-into");
      into.type = "button";
      into.dataset.pick = "";
      into.title = one.shown + " 안으로";
      into.append(h("span", "proj-title", folderName(one)));
      if (one.git) into.append(h("span", "proj-git", "git"));
      into.onclick = () => { find.value = one.shown + "/"; narrow(); find.focus(); };
      const add = h("button", "proj-back", "더하기");
      add.type = "button";
      add.title = one.shown + " 폴더를 프로젝트로 더합니다";
      add.onclick = () => void addFolder(one.path);
      row.append(into, add);
      rows.push(row);
    }
    if (got.shut) rows.push(h("p", "proj-note", "이 폴더를 읽지 못했습니다. macOS에서는 서버를 띄운 앱(터미널이나 node)에 이 폴더를 볼 권한이 있어야 합니다."));
    else if (!inside.length) rows.push(h("p", "proj-note", start ? "‘" + start + "’(으)로 시작하는 폴더가 없습니다." : "안에 폴더가 없습니다."));
  } else {
    // (the folders of projects on the list are not offered again)
    const roots = new Set(state.projects.flatMap((one) => one.roots));
    const word = plain(typed);
    const near = (nearRepos ?? []).filter((one) => !roots.has(one.path) && plain(folderName(one) + "\n" + one.shown).includes(word));
    if (near.length) rows.push(h("div", "proj-sep", "더할 수 있는 git 저장소"));
    for (const one of near) rows.push(addRow(folderName(one), one.shown, () => void addFolder(one.path)));
  }
  offers.replaceChildren(...rows);
  pick(Math.max(picked, 0));
}

/** A row offering a folder (or the way to one) to be put on the list. */
function addRow(title: string, path: string, run: () => void): HTMLElement {
  const row = h("button", "proj-add");
  row.type = "button";
  row.dataset.pick = "";
  row.innerHTML = ICON.plus;
  row.append(h("span", "proj-title", title));
  if (path) {
    row.append(h("span", "proj-path", path));
    row.title = path + " 폴더를 프로젝트로 더합니다";
  }
  row.onclick = run;
  return row;
}

/** Put the arrow keys' mark on one of the rows that can be chosen (counted round), and bring it into view. */
function pick(index: number) {
  const list = el<HTMLElement>("project-list");
  for (const one of list.querySelectorAll(".picked")) one.classList.remove("picked");
  const rows = [...list.querySelectorAll<HTMLElement>("[data-pick]")].filter((one) => one.offsetParent !== null);
  picked = rows.length ? (index + rows.length) % rows.length : -1;
  rows[picked]?.classList.add("picked");
  rows[picked]?.scrollIntoView({ block: "nearest" });
}

/** Show these projects and nothing else, as when the screen is opened on them. */
async function show(ids: string[]) {
  el<HTMLElement>("project-menu").hidden = true;
  const before = { bundle: state.bundle, chosen };
  state.bundle = null;
  chosen = ids;
  address();
  drawPicker();
  try {
    await load(ids.join(","));
  } catch {
    // they could not be read (the server does not answer): what was on the screen stays, and is still what is named
    state.bundle = before.bundle;
    chosen = before.chosen;
    address();
    drawPicker();
  }
}

/** Show an exported record that was opened here. */
async function showBundle(id: string) {
  const bundle = bundles.get(id);
  if (!bundle) return;
  el<HTMLElement>("project-menu").hidden = true;
  state.bundle = bundle;
  drawPicker();
  await load(id); // answered by the bundle itself: no server is asked
}

/** Put a project on the map beside what is there, or take it off: what is on, and what is open, stays as it is.
 *  False when it cannot be done (no such project; an exported record is being read). */
async function withProject(id: string, on: boolean): Promise<boolean> {
  if (state.bundle) return false;
  if (on && !state.projects.some((one) => one.id === id)) {
    // a project there is since the list was read (a folder a session was just begun in from here): read it again
    try {
      state.projects = (await call<{ projects: Project[] }>("/api/projects")).projects;
    } catch { /* the server does not answer: there is nothing new to put on */ }
  }
  if (!state.projects.some((one) => one.id === id)) return false;
  const next = on ? (chosen.includes(id) ? chosen : [...chosen, id]) : chosen.filter((one) => one !== id);
  if (!next.length) return false;
  if (next.length === chosen.length) return true; // it is there already
  const before = chosen;
  chosen = next;
  address();
  drawPicker();
  try {
    await load(next.join(","), "widen", on ? id : undefined);
  } catch {
    chosen = before; // it could not be read: the map stays as it was
    address();
    drawPicker();
    return false;
  }
  return true;
}

/** After a project came on the map or went off it: what is gone with a project is let go, and of a project that
 *  came, the sessions worth seeing first are switched on. */
function widen(added?: string) {
  const has = (id: string) => state.sessions.has(id);
  for (const id of [...state.on]) if (!has(id)) state.on.delete(id);
  if (state.open && !has(state.open)) state.open = null;
  if (state.edge && (!has(state.edge.from) || !has(state.edge.to))) state.edge = null;
  if (state.trace && !has(state.trace.piece.sessionId)) state.trace = null;
  if (!state.open && !state.edge && !state.trace?.shown && !state.fresh) el<HTMLElement>("chat").hidden = true;
  labelBasket();
  if (!added) return;
  const fresh = tops().filter((session) => session.projectId === added && session.activity !== "archived");
  const mine = new Set(fresh.map((session) => session.id));
  const picks = new Set(fresh.filter((session) => session.activity === "running").map((session) => session.id));
  // what went between the project that came and the ones that were there is what it was put here to show: both ends go on
  for (const flow of state.graph.flows.filter((flow) => mine.has(flow.from) !== mine.has(flow.to)).sort((a, b) => b.at - a.at).slice(0, 6)) picks.add(flow.from).add(flow.to);
  for (const session of [...fresh].sort((a, b) => b.updatedAt - a.updatedAt)) {
    if ([...picks].filter((id) => mine.has(id)).length >= 3) break;
    picks.add(session.id);
  }
  for (const id of picks) state.on.add(id);
}

/** The pane in which a new session is begun. Which client it was begun with last is kept. */
function openNew() {
  if (state.bundle) return; // nothing is begun from an exported record
  // the client chosen last time; before any was chosen, the client of the session of this map that was at work last
  const last = [...state.sessions.values()].filter((session) => session.origin !== "subagent" && session.origin !== "side").sort((a, b) => b.updatedAt - a.updatedAt)[0];
  let client: StartingClient = last && starts(last.client) ? last.client : "codex";
  try {
    const chose = localStorage.getItem("cf-new-client");
    if (chose && starts(chose as Client)) client = chose as StartingClient;
  } catch { /* storage may be shut off */ }
  // a client that cannot be started here is not the one offered
  if (!state.clients[client]) client = STARTING.find((one) => state.clients[one]) ?? client;
  if (state.trace) state.trace.shown = false;
  endComparison();
  state.open = null;
  state.edge = null;
  state.minimized = false;
  syncWindowMode();
  state.fresh = state.fresh ?? { client };
  el<HTMLElement>("chat").hidden = false;
  render();
  drawNew();
}

/** Read the records of what is on the map and draw. again: a refresh of the same, which keeps what is on and what
 *  is open. widen: a project came on the map (added) or went off it; the rest stays as it is. */
let asked = 0; // counts the projects asked for: the answer for one asked for earlier may come later, and is then dropped
async function load(id: string, how: "fresh" | "again" | "widen" = "fresh", added?: string) {
  const again = how === "again";
  const turn = again ? asked : ++asked;
  // a project read for the first time can take some seconds: the button that names the projects says it is being read
  const button = el<HTMLElement>("project");
  if (!again) button.classList.add("busy");
  let snap: Snapshot;
  try {
    snap = await call<Snapshot>("/api/snapshot?project=" + encodeURIComponent(id));
  } finally {
    if (!again && turn === asked) button.classList.remove("busy");
  }
  if (how === "fresh") await loadBasket(snap.project.id);
  else await syncBasket();
  if (turn !== asked || (again && id !== project)) return; // another project was chosen meanwhile
  // what the same sessions were doing at the last reading, set beside what they are doing now
  const news = again && state.snap && !state.bundle && state.snap.project.id === snap.project.id ? noticesOf(state.snap, snap) : [];
  project = id;
  state.snap = snap;
  state.sessions = new Map(snap.sessions.map((session) => [session.id, session]));
  state.graph = buildGraph(snap);
  if (how === "widen") widen(added);
  if (how === "fresh") {
    endComparison(true);
    state.on = new Set();
    state.open = null;
    state.edge = null;
    state.trace = null;
    state.fresh = null;
    state.focus = null;
    state.tab = "talk";
    labelBasket();
    state.query = "";
    state.hits = [];
    state.hitsFor = "";
    el<HTMLInputElement>("find").value = "";
    el<HTMLElement>("chat").hidden = true;
    // an exported record opens the way it was when it was exported, the same for everyone who opens it
    const set = (state.bundle?.view.on ?? []).filter((one) => state.sessions.has(one));
    for (const one of set.length ? set : defaults()) state.on.add(one);
  }
  render();
  if (state.trace?.shown) drawTrace();
  else if (state.edge) drawEdge();
  else if (state.open) void drawChat(state.open, undefined, true);
  announce(news);
  listen();
}
// ---------- kept up to date, and telling the person ----------

// The server says when the records change (it watches them), and the screen then reads them again at once, whether
// or not it is in view: a screen nobody looks at is the one that has something to tell. With an older server, or
// where the records cannot be watched, nothing is said and the screen asks at its own pace (the timer at the end).
let source: EventSource | null = null;
let sourceFor = "";
let readAt = 0; // when the records were last read because the server said they had changed
let owed = 0; // the timer of a reading that is owed
let hands = false; // a pointer is held down: something is being dragged, and is not drawn again under the hand

function soon() {
  const wait = readAt + (document.visibilityState === "visible" ? 1500 : 4000) - Date.now();
  if (wait <= 0 && !hands) {
    window.clearTimeout(owed);
    owed = 0;
    readAt = Date.now();
    void load(project, "again").catch(() => {});
  } else if (!owed) owed = window.setTimeout(() => { owed = 0; soon(); }, Math.max(wait, 300));
}

function listen() {
  if (state.bundle || state.alone || typeof EventSource === "undefined") {
    source?.close();
    source = null;
    state.live = false;
    return;
  }
  if (source && sourceFor === project && source.readyState !== EventSource.CLOSED) return;
  source?.close();
  sourceFor = project;
  const made = new EventSource("/api/events?project=" + encodeURIComponent(project));
  source = made;
  made.onmessage = (message) => {
    if (source !== made) return;
    let event: { t?: string; watching?: boolean };
    try {
      event = JSON.parse(message.data);
    } catch {
      return;
    }
    if (event.t === "hello") state.live = Boolean(event.watching);
    else if (event.t === "changed") soon();
  };
  // The server went away (the browser asks for it again by itself), or it knows nothing of this (asked again at the next reading).
  made.onerror = () => { if (source === made) state.live = false; };
}

/** How the person is told that a session stopped or waits for them. page: a card on the map. system: a notice of
 *  the system's as well, while this window is not the one being looked at. */
const tells = { page: true, system: false };
let unseen = 0;
let plainTitle = "";
const away = () => document.visibilityState !== "visible" || !document.hasFocus();
const allowed = () => typeof Notification !== "undefined" && Notification.permission === "granted";

/** A card over the map, newest on top. It goes by itself after a while of being seen; pressed, it does what it is for.
 *  action: a button of its own, for what can be done about what it says (undone, as a rule). */
function card(title: string, line: string, more: { tone?: string; color?: string; open?: () => void; action?: { label: string; run: () => void } } = {}) {
  const box = el<HTMLElement>("toasts");
  const made = h("div", "toast" + (more.tone ? " " + more.tone : ""));
  if (more.color) made.style.setProperty("--c", more.color);
  const close = h("button", "", "×");
  close.title = "닫기";
  close.onclick = (event) => { event.stopPropagation(); made.remove(); };
  made.append(h("b", "", title), h("span", "", line), close);
  const action = more.action;
  if (action) {
    const button = h("button", "toast-act", action.label);
    button.type = "button";
    button.onclick = (event) => { event.stopPropagation(); made.remove(); action.run(); };
    made.append(button);
  }
  const open = more.open;
  if (open) {
    made.classList.add("go");
    made.title = "누르면 이 세션의 대화를 엽니다";
    made.onclick = () => { made.remove(); open(); };
  }
  box.prepend(made);
  while (box.children.length > 4) box.lastElementChild?.remove();
  if (away()) made.dataset.kept = "1"; // nobody is looking: it waits to be seen before its time begins
  else window.setTimeout(() => made.remove(), 12_000);
}

function announce(list: Notice[]) {
  if (!tells.page && !tells.system) return;
  const gone = away();
  for (const notice of list) {
    if (!gone && (state.open === notice.sessionId || (state.comparison?.beside === notice.sessionId && !state.comparison.besideMinimized))) continue; // the person is looking at that very talk
    const open = () => act.openChat(notice.sessionId);
    if (tells.page) card(notice.title, noticeLine(notice), { tone: notice.kind, color: colorOf(notice.sessionId), open });
    if (!gone) continue;
    unseen += 1;
    if (!tells.system || !allowed()) continue;
    try {
      const made = new Notification(notice.title, { body: noticeLine(notice), tag: "context-flow:" + notice.sessionId });
      made.onclick = () => { window.focus(); made.close(); open(); };
    } catch { /* this browser shows none: the card and the title say it */ }
  }
  if (!unseen) return;
  if (!plainTitle) plainTitle = document.title;
  document.title = "(" + unseen + ") " + plainTitle;
  void badge(unseen);
}

/** The count on the app's icon in the Dock, when the screen is installed as an app (elsewhere there is no such thing). */
function badge(count: number) {
  const dock = navigator as Navigator & { setAppBadge?: (count?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  return (count ? dock.setAppBadge?.(count) : dock.clearAppBadge?.())?.catch(() => {});
}

/** The person is looking again: the count in the title has done its work, and the cards kept for them begin their time. */
function seen() {
  if (away()) return;
  if (unseen) {
    unseen = 0;
    document.title = plainTitle;
    plainTitle = "";
    void badge(0);
  }
  document.querySelectorAll<HTMLElement>("#toasts .toast[data-kept]").forEach((made) => {
    delete made.dataset.kept;
    window.setTimeout(() => made.remove(), 12_000);
  });
}

function drawBell() {
  const bell = el<HTMLElement>("notify");
  const system = tells.system && allowed();
  bell.innerHTML = !tells.page && !tells.system ? ICON.bellOff : system ? ICON.bellOn : ICON.bell;
  bell.setAttribute("aria-label", "알림: " + (!tells.page && !tells.system ? "끔" : system ? "시스템 알림까지" : "화면 안에서"));
  el<HTMLInputElement>("notify-page").checked = tells.page;
  el<HTMLInputElement>("notify-system").checked = tells.system;
  const blocked = typeof Notification === "undefined" ? "이 브라우저에는 시스템 알림이 없습니다." : Notification.permission === "denied" ? "브라우저가 이 주소의 알림을 막고 있습니다. 주소창의 사이트 설정에서 허용해 주세요." : "";
  const why = el<HTMLElement>("notify-why");
  why.textContent = tells.system && blocked ? blocked : "작업 중이던 세션이 끝나거나, 허용이나 답을 기다리기 시작하면 알립니다.";
  why.classList.toggle("warn", Boolean(tells.system && blocked));
}

function wireBell() {
  tells.page = localStorage.getItem("cf-notify-page") !== "0";
  tells.system = localStorage.getItem("cf-notify-system") === "1";
  el<HTMLInputElement>("notify-page").onchange = (event) => {
    tells.page = (event.target as HTMLInputElement).checked;
    localStorage.setItem("cf-notify-page", tells.page ? "1" : "0");
    drawBell();
  };
  el<HTMLInputElement>("notify-system").onchange = async (event) => {
    tells.system = (event.target as HTMLInputElement).checked;
    localStorage.setItem("cf-notify-system", tells.system ? "1" : "0");
    // the browser asks the person once; this is the press of a button it wants to see before it does
    if (tells.system && typeof Notification !== "undefined" && Notification.permission === "default") await Notification.requestPermission().catch(() => {});
    drawBell();
  };
  document.addEventListener("visibilitychange", seen);
  window.addEventListener("focus", seen);
  window.addEventListener("pointerdown", () => { hands = true; }, true);
  for (const end of ["pointerup", "pointercancel"]) window.addEventListener(end, () => { hands = false; }, true);
  drawBell();
}

function theme(next?: "light" | "dark") {
  let wanted = next;
  try {
    if (next) localStorage.setItem("cf-theme", next);
    else wanted = (localStorage.getItem("cf-theme") as "light" | "dark" | null) ?? undefined;
  } catch { /* storage may be shut off; the choice then lasts for this page only */ }
  document.documentElement.dataset.theme = wanted ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  frame();
  syncComparison();
}
/** The bar over the app's own window takes the colour of what lies under it. */
function frame() {
  const side = getComputedStyle(document.documentElement).getPropertyValue("--side").trim();
  if (side) document.querySelector('meta[name="theme-color"]')?.setAttribute("content", side);
}

/** The screen as an app: a window of its own with an icon in the Dock, made by the browser from what the page says
 *  of itself (manifest.webmanifest). Chrome and Edge let the page offer it; Safari has it in its own menu. While the
 *  server is not up, a page kept by sw.js says so in that window, since it has no address bar to say it. */
function wireApp(close: () => void) {
  const button = el<HTMLElement>("install");
  const menu = el<HTMLElement>("install-menu");
  const how = el<HTMLElement>("install-how");
  if (state.bundle || state.alone || !location.protocol.startsWith("http")) return; // an exported record is a file: there is no server to be an app of
  if ("serviceWorker" in navigator) void navigator.serviceWorker.register("/sw.js").catch(() => {});
  const own = () => matchMedia("(display-mode: standalone)").matches || matchMedia("(display-mode: minimal-ui)").matches;
  button.innerHTML = ICON.install;
  menu.onclick = (event) => event.stopPropagation();
  // Chrome and Edge say when the page can be installed, and hand over the question to put to the person
  let offer: (Event & { prompt: () => Promise<unknown>; userChoice?: Promise<{ outcome: string }> }) | null = null;
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault(); // the browser's own bar is not shown: the button in the page asks
    offer = event as typeof offer;
    button.hidden = own();
  });
  window.addEventListener("appinstalled", () => { offer = null; button.hidden = true; menu.hidden = true; });
  // Safari makes an app of any page from its menu, and tells the page nothing of it
  const safari = /Safari\//.test(navigator.userAgent) && !/Chrom(e|ium)\/|Edg\/|OPR\/|Firefox\//.test(navigator.userAgent);
  if (safari && !own()) button.hidden = false;
  button.onclick = async (event) => {
    event.stopPropagation();
    if (offer) {
      const asked = offer;
      await asked.prompt().catch(() => {});
      const chose = await asked.userChoice?.catch(() => null);
      if (chose?.outcome === "accepted") { offer = null; button.hidden = true; }
      return;
    }
    const shown = !menu.hidden;
    close();
    how.innerHTML = "Safari의 메뉴 막대에서 <b>파일 → Dock에 추가…</b>를 고릅니다. Dock에 아이콘이 생기고, 누르면 주소창 없는 제 창으로 열립니다.";
    menu.hidden = shown;
  };
}

/** The server and the screen brought up to the code they come from (core's update.ts), from here. The button is there
 *  when there is something to bring: commits on the branch's upstream not taken yet, code changed after the server
 *  started or the screen was built, or a build newer than the one this page was loaded from. Pressed, the server takes
 *  and builds what is needed and, when launchd keeps it, starts again; the page then loads itself anew. */
type UpdateState = { upstream: string | null; behind: number; screen: boolean; server: boolean; service: boolean; built: number; started: number };
function wireUpdate() {
  const button = el<HTMLButtonElement>("update");
  const why = el<HTMLElement>("update-why");
  if (state.bundle || state.alone || !location.protocol.startsWith("http")) return; // an exported record has no server, and no code
  let first: UpdateState | null = null; // as the server was when this page was loaded
  let busy = false;
  let checked = 0;
  const draw = (label: string, detail = "") => {
    button.innerHTML = busy ? '<i class="spin"></i>' : ICON.update;
    button.append(h("span", "", label));
    if (detail) button.append(h("small", "", detail));
  };
  const check = async () => {
    checked = Date.now();
    const now = await call<UpdateState>("/api/update").catch(() => null);
    if (!now || busy) return; // a server that does not offer it (the demo's), or none that answers
    first ??= now;
    const page = now.built !== first.built;
    button.hidden = !(now.behind || now.screen || now.server || page);
    if (button.hidden) return;
    draw("업데이트", now.behind ? "새 커밋 " + now.behind + "개" : now.screen || now.server ? "고친 코드" : "새 화면");
    button.title = [
      now.behind ? (now.upstream ?? "upstream") + "에 아직 받지 않은 커밋이 " + now.behind + "개 있습니다." : "",
      now.screen || now.server ? "서버가 뜬 뒤나 화면을 빌드한 뒤에 고친 코드가 있습니다." : "",
      page ? "이 창을 연 뒤에 화면이 다시 빌드됐습니다." : "",
      now.server && !now.service ? "누르면 받고 빌드합니다. 서버의 코드는 서버를 직접 다시 띄워야 반영됩니다." : "누르면 필요한 만큼 받고 빌드해 반영한 뒤 이 창을 새로 엽니다.",
    ].filter(Boolean).join(" ");
  };
  button.onclick = async () => {
    if (busy) return;
    busy = true;
    button.disabled = true;
    why.hidden = true;
    draw("업데이트하는 중…");
    try {
      const done = await post<{ restart: "now" | "by-hand" | "no"; started: number }>("/api/update", {});
      if (done.restart === "no") return location.reload();
      if (done.restart === "by-hand") {
        why.textContent = "서버의 코드가 바뀌어서 서버를 다시 띄워야 반영됩니다. 서버를 띄운 터미널에서 끄고 npm run serve로 다시 띄운 뒤 이 창을 새로 고쳐 주세요.";
        why.hidden = false;
      } else {
        // launchd stops the server and starts it again: the page loads itself anew once the new one answers
        draw("서버를 다시 띄우는 중…");
        for (let waited = 0; waited < 90; waited += 1) {
          await new Promise((resolve) => window.setTimeout(resolve, 1000));
          const now = await call<UpdateState>("/api/update").catch(() => null);
          if (now && now.started !== done.started) return location.reload();
        }
        why.textContent = "서버가 다시 뜨지 않았습니다. 터미널에서 npm run service -- status 로 확인해 주세요.";
        why.hidden = false;
      }
    } catch (error) {
      why.textContent = (error as Error).message;
      why.hidden = false;
    }
    busy = false;
    button.disabled = false;
    await check();
  };
  // asked when the page opens, when its window is come back to, and every five minutes
  const look = () => { if (!busy && Date.now() - checked > 20_000) void check(); };
  window.addEventListener("focus", look);
  window.setInterval(look, 300_000);
  look();
}

(async function start() {
  if (startComparisonPane()) return; // the right pane of two sessions side by side: the page around it draws the rest
  settleTour(); // before the screen's settings are read: the person's own are put back once a tour is over
  theme();
  // in a very narrow window the list of sessions would leave the map no room: it starts folded away, behind its button
  if (window.innerWidth < 600) el<HTMLElement>("app").classList.add("side-off");
  act.render = render;
  act.hover = hover;
  act.openChat = openChat;
  act.reading = readLanes;
  act.scrub = scrubTo;
  act.moment = othersAt;
  act.openEdge = openEdge;
  act.openTrace = (piece, text) => void openTrace(piece, text);
  act.openNew = openNew;
  act.openElsewhere = (id, session, item, span) => void openElsewhere(id, session, item, span);
  act.addProject = (id) => withProject(id, true);
  act.focusZone = focusZone;
  act.panToSession = panToSession;
  act.minimizeChat = minimizeChat;
  act.restoreChat = restoreChat;
  act.toggleWindowMode = toggleWindowMode;
  act.toggleTerminalTab = () => {
    if (state.comparison?.focus === "beside" && !state.comparison.besideMinimized) {
      toggleComparisonTerminal();
      return;
    }
    if (!state.open || state.bundle || state.alone) return;
    if (state.trace) state.trace.shown = false;
    state.minimized = false;
    state.tab = state.tab === "terminal" ? "talk" : "terminal";
    syncWindowMode();
    const opened = state.open;
    void drawChat(opened).then(() => {
      if (state.tab === "terminal" && state.open === opened) focusTerminal(opened);
    });
  };
  act.closeChat = () => {
    // closing the left of two sessions leaves the right one open by itself
    const pair = state.comparison;
    endComparison();
    closeChat();
    syncWindowMode();
    if (pair?.beside && !pair.besideMinimized) openChat(pair.beside);
  };
  initWindow();
  act.refresh = () => (project ? load(project, "again").catch(() => {}) : Promise.resolve()); // with no project yet there is nothing to read again
  act.began = (session, cwd) => {
    began = { session, cwd, at: Date.now() };
    wake();
  };
  // when the server stops answering, the screen says so and keeps trying; what was read stays on it meanwhile
  net.changed = () => { el<HTMLElement>("offline").hidden = !net.down; };
  el<HTMLElement>("retry").onclick = () => { if (project) void load(project, "again").catch(() => {}); };
  const icon = (id: string, svg: string) => { el<HTMLElement>(id).innerHTML = svg; };
  icon("side-toggle", ICON.side);
  icon("io", ICON.io);
  icon("refresh", ICON.refresh);
  icon("new-float", ICON.fresh);
  icon("tour", ICON.help);
  el<HTMLElement>("new-session").innerHTML = ICON.fresh + "<span>새 세션</span>";
  el<HTMLElement>("new-session").onclick = openNew;
  el<HTMLElement>("new-float").onclick = openNew;

  // An exported record in the page itself (a screen that was exported), or named in the address (?bundle=file.json,
  // beside the page): the screen then reads from it alone and asks no server anything.
  const inPage = document.getElementById("cf-bundle");
  const named = new URLSearchParams(location.search).get("bundle");
  if (inPage || named) {
    state.bundle = readBundle(inPage ? JSON.parse(inPage.textContent ?? "") : await (await fetch(named!)).json());
    state.alone = true;
    bundles.set(state.bundle.snapshot.project.id, state.bundle);
    document.documentElement.dataset.theme = state.bundle.view.theme; // everyone starts from the same look; it can still be changed
    document.title = "맥락 흐름 · " + state.bundle.snapshot.project.name;
    el<HTMLElement>("io").hidden = true;
  }
  if (!state.alone) void offerTour(); // first of all until it was walked through or skipped (tour.ts)
  icon("theme", ICON.theme);
  icon("fit", ICON.fit);
  icon("zoom-in", ICON.plus);
  icon("zoom-out", ICON.minus);
  el<HTMLElement>("lanes-toggle").innerHTML = ICON.time + "<span>시간 흐름</span>";
  el<HTMLElement>("tidy").innerHTML = ICON.tidy + "<span>자동 배치</span>";
  el<HTMLElement>("tidy").onclick = tidyMap;

  // which projects are on the map
  const picker = el<HTMLElement>("project-menu");
  el<HTMLElement>("project").onclick = (event) => {
    event.stopPropagation();
    picker.hidden = !picker.hidden;
    el<HTMLElement>("project").setAttribute("aria-expanded", String(!picker.hidden));
    if (picker.hidden) return;
    // it opens as it was first: the whole list, from its top, ready to be typed in
    showGone = false;
    offeredFor = null;
    find.value = "";
    drawPicker();
    picker.scrollTop = 0;
    find.focus();
    if (!nearRepos && !state.bundle) {
      void call<{ near?: Folder[] }>("/api/folders").then((got) => {
        nearRepos = got.near ?? [];
        offeredFor = null;
        void offer();
      }).catch(() => {});
    }
  };
  picker.onclick = (event) => event.stopPropagation();
  const find = el<HTMLInputElement>("project-find");
  find.oninput = narrow;
  find.onkeydown = (event) => {
    if (event.isComposing) return; // a Korean word still being put together
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      pick(picked + (event.key === "ArrowDown" ? 1 : -1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      el<HTMLElement>("project-list").querySelector<HTMLElement>(".picked")?.click();
    }
  };

  // exporting, and opening what was exported
  const menu = el<HTMLElement>("io-menu");
  const bells = el<HTMLElement>("notify-menu");
  const app = el<HTMLElement>("install-menu");
  el<HTMLElement>("io").onclick = (event) => { event.stopPropagation(); picker.hidden = true; bells.hidden = true; app.hidden = true; menu.hidden = !menu.hidden; };
  el<HTMLElement>("notify").onclick = (event) => { event.stopPropagation(); picker.hidden = true; menu.hidden = true; app.hidden = true; bells.hidden = !bells.hidden; };
  bells.onclick = (event) => event.stopPropagation();
  wireBell();
  wireApp(() => { menu.hidden = true; picker.hidden = true; bells.hidden = true; });
  wireUpdate();
  menu.onclick = (event) => event.stopPropagation();
  document.addEventListener("click", () => { menu.hidden = true; picker.hidden = true; bells.hidden = true; app.hidden = true; });
  // whether the name of this machine's user is covered in what is exported, and which words besides: kept for the next time
  const mask = el<HTMLInputElement>("mask");
  const words = el<HTMLInputElement>("mask-words");
  try {
    mask.checked = localStorage.getItem("cf-mask") === "1";
    words.value = localStorage.getItem("cf-mask-words") ?? "";
  } catch { /* storage may be shut off; the choice then lasts for this page only */ }
  const keepMask = () => {
    words.hidden = !mask.checked;
    try {
      localStorage.setItem("cf-mask", mask.checked ? "1" : "");
      localStorage.setItem("cf-mask-words", words.value);
    } catch { /* as above */ }
  };
  mask.onchange = keepMask;
  words.onchange = keepMask;
  el<HTMLElement>("export-html").onclick = () => exportAs("html");
  el<HTMLElement>("export-json").onclick = () => exportAs("json");
  const file = el<HTMLInputElement>("bundle-file");
  el<HTMLElement>("import").onclick = () => file.click();
  file.onchange = async () => {
    const picked = file.files?.[0];
    file.value = ""; // so that the same file can be opened again
    if (!picked) return;
    menu.hidden = true;
    try {
      const bundle = readBundle(JSON.parse(await picked.text()));
      bundles.set(bundle.snapshot.project.id, bundle);
      await showBundle(bundle.snapshot.project.id);
    } catch (error) {
      window.alert("묶음 파일을 열지 못했습니다: " + (error instanceof SyntaxError ? "JSON이 아닙니다" : (error as Error).message));
    }
  };

  let finding = 0;
  el<HTMLInputElement>("find").oninput = (event) => {
    state.query = (event.target as HTMLInputElement).value;
    drawSide();
    // names are matched at once; what was said is asked of the server a moment after the typing stops
    clearTimeout(finding);
    const query = state.query.trim().toLowerCase();
    if (query.length < 2) return;
    finding = window.setTimeout(async () => {
      const { hits } = await call<{ hits: typeof state.hits }>("/api/find?project=" + encodeURIComponent(project) + "&q=" + encodeURIComponent(query)).catch(() => ({ hits: [] }));
      if (state.query.trim().toLowerCase() !== query) return;
      state.hits = hits;
      state.hitsFor = query;
      drawSide();
    }, 250);
  };
  el<HTMLElement>("only-active").onclick = () => { state.on = new Set(defaults()); render(); };
  el<HTMLElement>("all-off").onclick = () => { state.on = new Set(); render(); };
  el<HTMLElement>("side-toggle").onclick = () => { el<HTMLElement>("app").classList.toggle("side-off"); window.setTimeout(render, 0); };
  el<HTMLElement>("lanes-toggle").onclick = () => { state.lanes = !state.lanes; render(); };
  el<HTMLElement>("fit").onclick = fitMap;
  el<HTMLElement>("zoom-in").onclick = () => stepZoom(1);
  el<HTMLElement>("zoom-out").onclick = () => stepZoom(-1);
  el<HTMLElement>("refresh").onclick = () => void load(project, "again").catch(() => {});
  el<HTMLElement>("theme").onclick = () => theme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");

  // What there is to choose from, and what the address asks for: a project (its id, its name or a folder of it), or
  // several with commas between; or a session (its id, its record's path or the folder it worked in), whose project
  // is opened and whose talk then is, it alone and what is tied to it standing forward with focus=1. Should the
  // server not answer yet, this is tried again until it does.
  // It says whether there was anything to open: with no session read anywhere yet, the screen says where it looked
  // and is asked again a little later, so that the first session there comes up by itself.
  const address = new URLSearchParams(location.search);
  let sessionAsked = state.alone ? null : address.get("session");
  const askActive = !state.alone && !touring() && (address.get("projects") === "active" || address.get("hub") === "1");
  const open = async () => {
    const { projects, activity, from, clients, looked } = await call<{ projects: Project[]; activity?: Record<string, number>; from?: "sidebar" | "folders"; clients?: Record<StartingClient, boolean>; looked?: Looked[] }>("/api/projects");
    state.projects = projects;
    state.projectActivity = activity ?? {};
    if (clients) state.clients = clients;
    foundFrom = from ?? "sidebar";
    let opening: SessionContext["session"] | null = null;
    if (sessionAsked) {
      try {
        opening = (await call<SessionContext>("/api/context?session=" + encodeURIComponent(sessionAsked))).session;
      } catch (error) {
        if (net.down) throw error; // the server is not up yet: asked again with the rest
        card("주소의 세션을 찾지 못했습니다", (error as Error).message);
      }
      sessionAsked = null;
    }
    const wanted = address.get("project") ?? opening?.project.id ?? remembered();
    const named = (name: string) => projects.find((one) => one.id === name || one.name === name || one.roots.includes(name));
    const whole = named(wanted);
    const asked = whole ? [whole] : [...new Set(wanted.split(",").map((part) => named(part.trim())).filter((one): one is Project => Boolean(one)))];
    if (opening && asked.length && !asked.some((p) => p.id === opening.project.id)) {
      const op = named(opening.project.id);
      if (op) asked.push(op);
    }
    const activeSet = askActive ? activeProjects(projects, 5) : [];
    if (opening && activeSet.length && !activeSet.some((p) => p.id === opening.project.id)) {
      const op = named(opening.project.id);
      if (op) activeSet.push(op);
    }
    // a first session begun here: the project its folder is in, once its record is read (a session that wrote none
    // in a minute is waited for no longer)
    const theirs = began ? projectOfFolder(began.cwd, projects) : undefined;
    if (began && !theirs && Date.now() - began.at > 60_000) began = null;
    const visible = projects.filter((one) => !one.hidden);
    const activeCount = visible.filter((one) => (state.projectActivity[one.id] ?? 0) > 0).length;
    const multiDefault = !touring() && !state.alone && activeCount >= 2 ? activeProjects(projects, 4) : [];
    const first = theirs ? [theirs] : began ? [] : askActive ? activeSet : asked.length ? asked : (multiDefault.length >= 2 ? multiDefault : visible.slice(0, 1));
    if (!first.length) {
      if (!projects.length) showNone(looked ?? []);
      return false;
    }
    showNone(null);
    chosen = first.map((one) => one.id);
    drawPicker();
    await load(chosen.join(","));
    remember();
    if (opening && state.sessions.has(opening.id)) {
      const top = owner(opening.id)?.id ?? opening.id;
      if (address.get("focus") === "1") {
        state.focus = top;
        for (const id of state.graph.near.get(top) ?? []) state.on.add(id);
        for (const share of state.graph.shares) if (share.a === top || share.b === top) state.on.add(share.a === top ? share.b : share.a);
      }
      openChat(opening.id);
    }
    if (began) {
      const id = began.session;
      began = null;
      void sessionSeen(id).then((found) => { if (found) openChat(id); });
    }
    return true;
  };
  for (;;) {
    try {
      if (await open()) break;
    } catch (error) {
      if (state.alone || !net.down) throw error;
    }
    // asked again a little later; soon after a first session was begun here, and at once when it was just begun
    await new Promise<void>((resolve) => {
      wake = resolve;
      window.setTimeout(resolve, began ? 1000 : 4000);
    });
  }
  let timer = 0;
  window.addEventListener("resize", () => { clearTimeout(timer); timer = window.setTimeout(render, 120); });
  window.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if ((event.target as Element | null)?.closest?.(".xterm")) return;
    if (!menu.hidden || !picker.hidden || !bells.hidden || !app.hidden) { menu.hidden = true; picker.hidden = true; bells.hidden = true; app.hidden = true; }
    else if (state.comparison && state.trace?.shown) {
      state.trace = null;
      render();
      if (state.open) void drawChat(state.open, undefined, true);
    }
    else if (state.comparison) {
      if (!state.comparison.beside && (event.target as Element | null)?.closest?.("#comparison-pane")) {
        endComparison();
        render();
        if (state.open) void drawChat(state.open, undefined, true);
      }
      else if (state.comparison.focus === "beside" && !state.comparison.besideMinimized) minimizeBeside();
      else if (!state.minimized) minimizeChat();
    }
    else if (state.open || state.edge || state.trace || state.fresh) {
      if (effectiveMode() === "float" && !state.minimized && state.open && !state.edge && !state.trace && !state.fresh) minimizeChat();
      else closeChat();
    }
  });
  // What is at work changes while the page is open. The server says when the records change (listen, above); what no
  // record says (a client that died, a turn gone quiet) is found by reading them again every half minute while the
  // page is in view. When the server says nothing, the page asks oftener: every twelve seconds while some session
  // is at work, so that one that stops to be allowed something is seen soon; every six seconds while a piece waits,
  // so that its line is drawn soon after its session is spoken to elsewhere.
  let beat = 0;
  window.setInterval(() => {
    beat += 1;
    if (state.bundle) return; // an exported record does not change
    const busy = state.snap?.sessions.some((session) => session.activity === "running");
    // (and at every beat while the server does not answer, so that the screen is itself again soon after the server is)
    if (net.down || (document.visibilityState === "visible" && (beat % 5 === 0 || (!state.live && (state.snap?.waiting?.length || (busy && beat % 2 === 0)))))) void load(project, "again").catch(() => {});
  }, 6_000);
})().catch((error) => { document.body.append("기록을 읽지 못했습니다: " + error.message); });
