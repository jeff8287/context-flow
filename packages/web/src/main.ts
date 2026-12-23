// The screen, laid out like a chat app: the projects in a sidebar, each with its sessions under it, switched on and off
// there; the ones that are on drawn on a map with what ties them; a session's talk opened from the list or the map.
import { readBundle, type Bundle } from "../../core/src/bundle.ts";
import type { Client, ItemKind, Piece, Pin, Project, SentNow, Session, SessionContext, Snapshot, StartingClient, TraceStep } from "../../core/src/model.ts";
import { hearBatches, inBatch } from "./batch.ts";
import { closeChat, drawChat, drawEdge, drawNew, drawOthers, drawTrace, lookAtFailure, othersAt, scrubTo, seen as sessionSeen, syncFollowUp } from "./chat.ts";
import { besideNow, comparisonView, compareAgain, endComparison, focusComparison, minimizeBeside, showBeside, syncComparison, toggleComparisonTerminal } from "./comparison.ts";
import { startComparisonPane } from "./comparison-pane.ts";
import { focusTerminal } from "./terminal-pane.ts";
import { drawLanes, laneLegend, readAt as readLanes } from "./lanes.ts";
import { drawMap, fitMap, focusMap, focusZone, panToSession, spotsOf, stepZoom, tidyMap } from "./map.ts";
import { noticeLine, noticesOf, noticesOfSent, type Notice } from "./notice.ts";
import { isApart, openApart, showApart, standAgain, standing, syncAparts } from "./apart.ts";
import { closeJump, jumpChanged, jumping, openJump, wireJump } from "./jump.ts";
import { asking, closeAsk } from "./ask.ts";
import { drawPickBar, wireMenus, type Marked } from "./menus.ts";
import { addPicked, clearPicked, keepPicked, markPicked, pressed } from "./picks.ts";
import { readShown, shownAgain, talksLeft, type Shown, type Talks } from "./shown.ts";
import { act, ago, buildGraph, call, CLIENT, clock, colorOf, el, empty, h, ICON, everyTop, failedWord, labelBasket, loadBasket, MAC, many, net, orcaWords, owner, post, projectOf, projectsOn, projName, state, syncBasket, top, tops, waitingFor, type Span } from "./state.ts";
import { arrange, atWork, calledBy, findable, fits, mine, ordered, plain, shownFirst, type Kind, type Listed } from "./tree.ts";
import { offerTour, settleTour, touring } from "./tour.ts";
import { hearUntaken } from "./untaken.ts";
import { chatPlace, drawWinDock, effectiveMode, initWindow, minimizeChat, putChat, restoreChat, syncWindowMode, toggleWindowMode, touchDock } from "./window.ts";
import { STARTING, starts, under } from "../../core/src/util.ts";
import "./style.css";

/** What the sessions behind a project's fold are listed under, once it is opened. */
/** How many of the sessions behind a project's fold one press shows. */
const PAGE = 12;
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

/** The sessions of a project that is not on the map, as the list last read them: by name and state alone. at: when
 *  (0: not yet). reading: they are being read now. failed: why they could not be. */
interface Other { sessions: Listed[]; at: number; reading?: Promise<void>; failed?: string }
const others = new Map<string, Other>();
/** How the list stands. shut: the projects on the map whose sessions are folded away. opened: the ones off it that
 *  are looked into. more: of each, how many of the sessions behind its fold are listed. far: whether the projects behind the fold are
 *  shown. kind: the state the list is narrowed to. hidden: the projects whose sessions left out of the list are shown. */
const tree = { shut: new Set<string>(), opened: new Set<string>(), more: new Map<string, number>(), far: false, kind: "all" as Kind, hidden: new Set<string>() };
/** Whether the server answers for a project's sessions alone (/api/sessions). One from before that was asked of it
 *  does not: it is asked for the whole map, and only the names are kept. */
let heads = true;
const DAY = 24 * 60 * 60_000;

/** Read the sessions of a project that is not on the map, for the list. They are not asked for again until a while
 *  after they were read (again: at once). The list and the box that goes anywhere are drawn again when they have come. */
function readOther(id: string, again = false): Promise<void> {
  if (state.bundle) return Promise.resolve(); // an exported record answers for itself alone
  const had = others.get(id);
  if (had?.reading) return had.reading;
  if (had && !had.failed && !again && Date.now() - had.at < 20_000) return Promise.resolve();
  const other: Other = had ?? { sessions: [], at: 0 };
  others.set(id, other);
  const where = "?project=" + encodeURIComponent(id);
  other.reading = (async () => {
    try {
      let rows: Listed[] | null = null;
      if (heads) {
        try {
          rows = (await call<{ sessions: Listed[] }>("/api/sessions" + where)).sessions;
        } catch (error) {
          if (net.down) throw error;
        }
      }
      if (!rows) {
        rows = (await call<Snapshot>("/api/snapshot" + where)).sessions.filter((session) => top(session) && !empty(session));
        heads = false;
      }
      other.sessions = layFailed(rows);
      other.at = Date.now();
      other.failed = undefined;
    } catch (error) {
      other.failed = (error as Error).message;
    }
    other.reading = undefined;
    if (state.snap && !hands) drawSide();
    jumpChanged();
  })();
  return other.reading;
}

/** The projects worked in lately that are not on the map are read ahead, one after another: the list can then say
 *  which of them waits on the person, and the box that goes anywhere finds their sessions. */
let warming = false;
async function warm() {
  if (warming || state.bundle || state.alone) return;
  warming = true;
  try {
    const worked = (one: Project) => state.projectActivity[one.id] ?? 0;
    // (and the ones that have a session kept at the top of the list: it is then told of as it is now)
    const kept = new Set((state.pins ?? []).map((one) => one.projectId));
    const lately = state.projects.filter((one) => !chosen.includes(one.id) && (kept.has(one.id) || (!one.hidden && Date.now() - worked(one) < 2 * DAY))).sort((a, b) => Number(kept.has(b.id)) - Number(kept.has(a.id)) || worked(b) - worked(a)).slice(0, Math.max(6, Math.min(kept.size, 10)));
    for (const one of lately) await readOther(one.id);
  } finally {
    warming = false;
  }
}

/** The projects off the map that have a session kept at the top of the list, and that the list knows nothing of as they
 *  are now (one that was on the map until just now, say): read, one after another. From then on lookAround sees to them. */
async function readPinned() {
  if (state.bundle || state.alone) return;
  for (const id of new Set((state.pins ?? []).map((pin) => pin.projectId))) {
    if (!chosen.includes(id) && !others.has(id) && state.projects.some((one) => one.id === id)) await readOther(id);
  }
}

/** What there is to choose from is read again, and with it when each project was last worked in: a project the list
 *  has read the sessions of, and that was worked in since, is read again (no oftener than once a minute). */
async function lookAround() {
  if (state.bundle || state.alone || !state.snap) return;
  const got = await call<{ projects: Project[]; pins?: Pin[]; activity?: Record<string, number> }>("/api/projects").catch(() => null);
  if (!got || state.bundle) return;
  state.projects = got.projects;
  state.pins = got.pins ? layFailed(got.pins) : null;
  state.projectActivity = got.activity ?? {};
  const now = Date.now();
  for (const [id, other] of others) {
    if (chosen.includes(id) || other.reading) continue;
    if ((state.projectActivity[id] ?? 0) > other.at && now - other.at > 60_000) void readOther(id, true);
  }
  void readPinned();
  if (!hands) drawSide();
}

/** Put a session of a project that is not on the map on it: the project beside what is there, and the session switched on. */
async function putOn(projectId: string, session: string) {
  if (!(await withProject(projectId, true)) || !state.sessions.has(session)) return;
  state.on.add(owner(session)?.id ?? session);
  render();
}

/** A session's row. Its box puts the session on the map or takes it off; the rest of the row opens its talk; with ⌘
 *  or Shift held a press on either picks it (picks.ts). far: the project it is of, when that is not on the map: the
 *  project is put there first, beside what is there. of: the project's name is said on it. */
function row(session: Listed, now: number, far?: Project, of?: Project): HTMLElement {
  const on = !far && state.on.has(session.id);
  const shown = !far && (state.open === session.id || state.comparison?.beside === session.id || isApart(session.id));
  const made = h("div", "row " + session.activity + (on ? " on" : "") + (shown ? " open" : "") + (session.hidden ? " away" : ""));
  made.dataset.id = session.id;
  if (far) made.dataset.of = far.id;
  if (on) made.style.setProperty("--c", colorOf(session.id));
  const box = h("button", "sw");
  box.type = "button";
  box.setAttribute("role", "checkbox");
  box.setAttribute("aria-checked", String(on));
  box.setAttribute("aria-label", session.title + (on ? " 지도에서 내리기" : " 지도에 올리기"));
  box.title = on ? "지도에서 내리기" : far ? "‘" + projName(far) + "’ 프로젝트와 함께 지도에 올리기" : "지도에 올리기";
  box.onclick = (event) => {
    event.stopPropagation();
    if (event.metaKey || event.ctrlKey || event.shiftKey) pressed(event, session.id, "list");
    else if (far) void putOn(far.id, session.id);
    else toggle(session.id);
  };
  // the name as the map's tile has it, on up to two lines; under it, in small: its client, what it is at, when it
  // last moved, and the task Orca ran it for
  const open = h("button", "row-open");
  open.type = "button";
  open.append(h("span", "row-title", session.title));
  if (session.pinned) {
    const pin = h("i", "row-pin");
    pin.innerHTML = ICON.pin;
    open.firstElementChild!.prepend(pin);
  }
  const meta = h("span", "row-meta");
  const mark = h("i", "client-mark " + session.client);
  meta.append(mark);
  let says = session.title + (session.given ? " (원래 이름: " + session.given + ")" : "") + " · " + CLIENT[session.client];
  if (session.pinned) says = "고정함 · " + says;
  if (session.activity === "running") {
    meta.append(session.needs ? h("span", "row-bang", "!") : h("span", "row-live"), h("b", "row-state", session.needs ? (session.needs === "approval" ? "허용 기다림" : "입력 기다림") : "작업 중"));
    if (session.needs) says += session.needs === "approval" ? " · 허용을 기다리는 중" : " · 답을 기다리는 중";
  }
  // (what it waits on the person for now comes before what came of what was said before)
  if (session.failed && !(session.activity === "running" && session.needs)) {
    meta.append(h("span", "row-bang bad", "!"), h("b", "row-state bad", failedWord(session.failed)));
    says += " · " + failedWord(session.failed) + ": " + session.failed.error;
  } else if (session.activity === "waiting") meta.append(h("b", "row-state", "답 기다림"));
  const reserved = waitingFor(session.id);
  if (reserved) {
    const badge = h("span", "row-reserved");
    badge.innerHTML = ICON.clock;
    badge.append("예약");
    badge.title = "턴이 끝나면 보낼 말이 예약되어 있습니다 (" + clock(reserved.said) + ") · 대화를 열면 말이 보입니다";
    meta.append(badge);
    says += " · 예약됨 (" + clock(reserved.said) + ")";
  }
  const moved = ago(session.updatedAt, now);
  meta.append(h("span", "row-age", moved === "방금" ? moved : moved + " 전"));
  if (session.hidden) meta.append(h("span", "row-task", "숨김"));
  if (of) {
    meta.append(h("span", "row-of", projName(of)));
    says += " · " + of.name;
  }
  if (session.orca) {
    meta.append(h("span", "row-task", session.orca.name));
    says = "Orca 작업 " + orcaWords(session.orca) + " · " + says;
  }
  open.append(meta);
  open.title = says + "\n누르면 대화를 엽니다. " + (MAC ? "⌘나" : "Ctrl이나") + " Shift를 누른 채 누르면 여러 개를 고르고, " + (MAC ? "⌥을" : "Alt를") + " 누른 채 누르면 따로 뜨는 창으로 엽니다. 오른쪽 단추를 누르면 할 수 있는 일이 나옵니다";
  const go = (event: MouseEvent) => {
    event.stopPropagation();
    const how = pressed(event, session.id, "list");
    if (!how) return;
    if (how === "window" && !far && openApart(session.id)) return;
    if (how === "window" && far) void withProject(far.id, true).then((there) => { if (there && !openApart(session.id)) act.openChat(session.id); });
    else if (far) act.openElsewhere(far.id, session.id);
    else act.openChat(session.id);
  };
  open.onclick = go;
  made.onclick = go; // (a press on the row's own edge, beside the two)
  made.onmousedown = (event) => { if (event.shiftKey) event.preventDefault(); }; // no text of the page is chosen with it
  made.append(box, open);
  markPicked(made);
  if (!far) {
    made.onpointerenter = () => act.hover(session.id);
    made.onpointerleave = () => act.hover(null);
  }
  return made;
}

const CHIPS: [Exclude<Kind, "all">, string, string][] = [
  ["mine", "내 차례", "허용이나 답을 기다리는 세션과, 보낸 말이 실패한 세션만 봅니다"],
  ["work", "작업 중", "지금 작업 중인 세션만 봅니다"],
  ["waiting", "답 기다림", "다음 말을 기다리는 세션만 봅니다"],
];
/** The states the list can be narrowed to, each with how many sessions the list knows of in it: the map's, and the
 *  ones read of the projects that are not on it. A press narrows the list; another on the same one widens it again. */
function drawChips() {
  const box = el<HTMLElement>("chips");
  box.textContent = "";
  const beside = state.bundle ? [] : state.projects.filter((one) => !one.hidden && !chosen.includes(one.id)).flatMap((one) => (others.get(one.id)?.sessions ?? []).filter((session) => !session.hidden));
  const known: Listed[] = [...tops(), ...beside];
  // (one kept at the top of the list is listed whatever its project is: taken off the list, or not read yet)
  const counted = new Set(known.map((session) => session.id));
  for (const pin of state.bundle ? [] : state.pins ?? []) {
    if (counted.has(pin.id) || isRead(pin.projectId) || !state.projects.some((one) => one.id === pin.projectId)) continue;
    const session = others.get(pin.projectId)?.sessions.find((one) => one.id === pin.id) ?? pin;
    if (!session.hidden) known.push(session);
  }
  for (const [kind, label, says] of CHIPS) {
    const count = known.filter((session) => fits(session, kind)).length;
    const on = tree.kind === kind;
    const chip = h("button", "chip" + (on ? " on" : "") + (kind === "mine" && count ? " hot" : ""));
    chip.type = "button";
    chip.setAttribute("aria-pressed", String(on));
    chip.disabled = !count && !on;
    chip.title = on ? "다시 누르면 모두 봅니다" : says;
    chip.append(label, h("b", "", String(count)));
    chip.onclick = () => { tree.kind = on ? "all" : kind; drawSide(); };
    box.append(chip);
  }
}

/** A project's line in the list. here: it is on the map. open: its sessions are listed under it. sessions: the ones
 *  known of it (null: not read yet). A press on its name opens or folds it; ‘지도’ puts it on the map beside what is
 *  there, or takes it off; ‘이것만’ shows it alone; the × takes it off the list. */
function projectHead(one: Project, here: boolean, open: boolean, sessions: Listed[] | null): HTMLElement {
  const made = h("div", "ph" + (here ? " on" : "") + (open ? " exp" : ""));
  made.dataset.project = one.id;
  if (!here && one.found) made.dataset.beside = "";
  const fold = h("button", "ph-fold");
  fold.type = "button";
  fold.disabled = !here && Boolean(state.bundle); // (what is not on the map cannot be read while an exported record is)
  fold.setAttribute("aria-expanded", String(open));
  fold.title = one.roots.join("\n");
  const caret = h("span", "ph-caret");
  caret.innerHTML = CARET;
  fold.append(caret, h("span", "ph-name", state.bundle && here ? one.name : projName(one)));
  if (sessions) {
    sessions = sessions.filter((session) => !session.hidden);
    const need = sessions.filter(mine).length;
    const work = sessions.filter(atWork).length;
    if (need) {
      const bang = h("span", "row-bang", String(need));
      bang.title = "허용이나 답을 기다리거나, 보낸 말이 실패한 세션 " + need + "개";
      fold.append(bang);
    }
    if (work) {
      const live = h("span", "row-live");
      live.title = "작업 중인 세션 " + work + "개";
      fold.append(live);
    }
    if (!open) fold.append(h("span", "ph-count", String(sessions.length)));
  } else {
    const worked = state.projectActivity[one.id];
    if (worked) fold.append(h("span", "ph-count", ago(worked, Date.now())));
  }
  fold.onclick = () => {
    if (here) {
      if (!tree.shut.delete(one.id)) tree.shut.add(one.id);
    } else if (!tree.opened.delete(one.id)) {
      tree.opened.add(one.id);
      void readOther(one.id);
    }
    drawSide();
  };
  made.append(fold);
  if (state.alone) return made; // the record in the page is all there is
  if (!state.bundle) {
    if (!(here && chosen.length === 1)) {
      const only = h("button", "ph-only", "이것만");
      only.type = "button";
      only.title = "이 프로젝트만 지도에 둡니다";
      only.setAttribute("aria-label", one.name + " 프로젝트만 지도에 두기");
      only.onclick = () => void show([one.id]);
      made.append(only);
    }
    const drop = h("button", "ph-drop");
    drop.type = "button";
    drop.innerHTML = ICON.close;
    drop.title = one.kept ? "목록에서 빼기. 이 화면에서 더한 프로젝트이고, 세션의 기록은 그대로입니다" : "목록에서 빼기. 이 목록에서만 빠지고 " + (inSidebar(one) ? "Codex 앱의 사이드바와 " : "") + "세션의 기록은 그대로입니다";
    drop.setAttribute("aria-label", one.name + " 목록에서 빼기");
    drop.onclick = () => void forget(one.id);
    made.append(drop);
  }
  const map = h("button", "ph-map" + (here ? " on" : ""), "지도");
  map.type = "button";
  map.setAttribute("role", "switch");
  map.setAttribute("aria-checked", String(here));
  map.setAttribute("aria-label", one.name + (here ? " 지도에서 내리기" : " 지도에 올리기"));
  map.disabled = here && (chosen.length < 2 || Boolean(state.bundle));
  map.title = here ? (map.disabled ? "지금 지도에 있는 프로젝트입니다" : "지도에서 내리기") : state.bundle ? "이 프로젝트의 지도 보기" : "지금 지도에 함께 올리기";
  map.onclick = () => void (state.bundle ? show([one.id]) : withProject(one.id, !here));
  made.append(map);
  return made;
}

/** A project's sessions under its line. far: the project, when it is not on the map. all: every one given is listed
 *  (the list is narrowed to them). Otherwise the ones that stand before the fold, and behind it the rest: a page of
 *  them (PAGE) with each press, the one that moved last first. */
function projectBody(list: HTMLElement, one: Project, given: Listed[], now: number, far: Project | undefined, all: boolean) {
  const away = given.filter((session) => session.hidden);
  const sessions = given.filter((session) => !session.hidden && !above.has(session.id)); // (the ones above stand at the top of the list)
  if (all) {
    for (const session of [...ordered(sessions), ...ordered(away)]) list.append(row(session, now, far));
    return;
  }
  const up = given.filter((session) => above.has(session.id)).length;
  if (!sessions.length) list.append(h("div", "none sub", up ? "고정한 세션 " + up + "개는 목록 맨 위에 있습니다" : away.length ? "모두 숨겼습니다" : "아직 세션이 없습니다"));
  else shownBody(list, one, sessions, now, far);
  if (away.length) hiddenBody(list, one, away, now, far);
}

/** The sessions of a project that the person left out of the list: how many there are, and, when that is pressed, the
 *  sessions themselves. One among them that waits on the person says so: it is out of sight, not at an end. */
function hiddenBody(list: HTMLElement, one: Project, away: Listed[], now: number, far: Project | undefined) {
  const open = tree.hidden.has(one.id);
  const fold = h("button", "rest-fold hidden-fold" + (open ? " open" : ""), "숨긴 세션 " + away.length + "개" + (open ? " · 접기" : ""));
  fold.type = "button";
  fold.setAttribute("aria-expanded", String(open));
  const need = away.filter(mine).length;
  if (need) {
    const bang = h("span", "row-bang", String(need));
    bang.title = "숨긴 세션 가운데 허용이나 답을 기다리거나, 보낸 말이 실패한 세션 " + need + "개";
    fold.append(bang);
  } else if (away.some(atWork)) {
    const live = h("span", "row-live");
    live.title = "숨긴 세션 가운데 작업 중인 것이 있습니다";
    fold.append(live);
  }
  fold.onclick = () => { if (!tree.hidden.delete(one.id)) tree.hidden.add(one.id); drawSide(); };
  list.append(fold);
  if (open) for (const session of ordered(away)) list.append(row(session, now, far));
}

/** The sessions that stand at the top of the list as it is drawn now: they are not listed under their projects too. */
const above = new Set<string>();
/** The sessions kept at the top of the list, whichever project each is of: in the order they were put there. */
function pinnedBody(list: HTMLElement, wanted: (session: Listed) => boolean, now: number): number {
  above.clear();
  const rows: HTMLElement[] = [];
  for (const pin of state.bundle ? [] : state.pins ?? []) {
    const here = state.sessions.get(pin.id);
    const project = here ? projectOf(pin.id) : state.projects.find((one) => one.id === pin.projectId);
    if (!project || (!here && isRead(pin.projectId))) continue; // (of no project there is now, or gone from the one on the map)
    const session: Listed = here ?? others.get(project.id)?.sessions.find((one) => one.id === pin.id) ?? pin;
    if (session.hidden || !wanted(session)) continue;
    rows.push(row({ ...session, pinned: pin.pinned }, now, here ? undefined : project, project));
    above.add(pin.id);
  }
  if (!rows.length) return 0;
  const head = h("div", "group");
  head.append("고정한 세션", h("b", "", String(rows.length)));
  const box = h("div", "pins");
  box.append(...rows);
  list.append(head, box);
  return rows.length;
}

/** The sessions of a project that are neither pinned nor left out. */
function shownBody(list: HTMLElement, one: Project, sessions: Listed[], now: number, far: Project | undefined) {
  const kept = (id: string) => !far && (state.on.has(id) || state.open === id || state.comparison?.beside === id || isApart(id));
  const { first, rest } = shownFirst(sessions, kept);
  for (const session of first) list.append(row(session, now, far));
  if (!rest.length) return;
  // the rest, a page at a time: the line above them folds them away again, and so does the one below
  const shown = Math.min(rest.length, tree.more.get(one.id) ?? 0);
  const fold = (label: string, open: boolean, to: number) => {
    const made = h("button", "rest-fold" + (open ? " open" : ""), label);
    made.type = "button";
    made.setAttribute("aria-expanded", String(open));
    made.onclick = () => {
      if (to) tree.more.set(one.id, to);
      else tree.more.delete(one.id);
      drawSide();
    };
    return made;
  };
  if (!shown) {
    list.append(fold("이전 세션 " + rest.length + "개", false, Math.min(rest.length, PAGE)));
    return;
  }
  const head = fold("이전 세션 " + rest.length + "개 · 접기", true, 0);
  head.classList.add("head");
  list.append(head);
  for (const session of rest.slice(0, shown)) list.append(row(session, now, far));
  const left = rest.length - shown;
  if (left) list.append(fold(Math.min(left, PAGE) + "개 더 보기 · 남은 " + left + "개", false, shown + PAGE));
  if (shown > 6) list.append(fold("접기", true, 0));
}

/** The list: the projects on the map, each with its sessions under it; then the projects that are not on it, which
 *  are looked into where they stand (their sessions are read when one is opened) and put on the map from there. A
 *  word typed, or a state chosen, narrows it to the sessions that fit, and to the projects the word names. */
function drawSide() {
  const list = el<HTMLElement>("list");
  const keep = list.scrollTop;
  list.textContent = "";
  drawChips();
  const now = state.snap!.madeAt;
  const query = state.query.trim().toLowerCase();
  const typed = plain(state.query.trim());
  const narrowed = Boolean(typed) || tree.kind !== "all";
  const wanted = (session: Listed) => fits(session, tree.kind) && (!typed || calledBy(session, typed));
  /** Whether a project is itself what was typed (its name or folder has it): it is then listed as with nothing typed. */
  const named = (one: Project) => Boolean(typed) && tree.kind === "all" && findable(one).includes(typed);
  const label = (text: string, count: number) => {
    const head = h("div", "group");
    head.append(text, h("b", "", String(count)));
    return head;
  };
  // (one left out of the list is found by a word typed, and by nothing else)
  const found = (session: Listed) => wanted(session) && !above.has(session.id) && (!session.hidden || Boolean(typed));
  let shown = pinnedBody(list, wanted, now);
  const all = everyTop();
  // the projects on the map, in the order they were put there
  for (const one of projectsOn()) {
    const theirs = many() ? all.filter((session) => session.projectId === one.id) : all;
    const fit = narrowed ? theirs.filter(found) : theirs;
    if (narrowed && !fit.length && !named(one)) continue;
    shown += 1;
    const asItIs = narrowed && !fit.length; // found by its own name: its sessions as they are
    const open = narrowed || !tree.shut.has(one.id);
    list.append(projectHead(one, true, open, theirs));
    if (open) projectBody(list, one, asItIs ? theirs : fit, now, undefined, narrowed && !asItIs);
  }
  if (!state.alone) {
    const { near, far, gone, recent } = arrange(state.projects, state.bundle ? [] : chosen, state.projectActivity, Date.now());
    const section = (one: Project) => {
      const other = state.bundle ? undefined : others.get(one.id);
      const read = other?.at ? other.sessions : null;
      const fit = read && narrowed ? read.filter(found) : read;
      const asItIs = narrowed && !fit?.length;
      const open = !state.bundle && (tree.opened.has(one.id) || (narrowed && Boolean(fit?.length)));
      list.append(projectHead(one, false, open, read));
      if (!open) return;
      if (!read) list.append(h("div", "none sub", other?.failed ? "읽지 못했습니다: " + other.failed : "세션을 읽는 중…"));
      else projectBody(list, one, asItIs ? read : fit!, now, one, narrowed && !asItIs);
    };
    /** Listed in the order given: the ones found from the folders, which the sidebar does not have, under a line that says so. */
    const inOrder = (part: Project[]) => {
      let lined = false;
      for (const one of part) {
        if (one.found && !lined) {
          list.append(h("div", "proj-sep proj-beside", "사이드바에 없는 폴더 · 최근에 일한 순"));
          lined = true;
        }
        section(one);
      }
    };
    const goneRow = (one: Project) => {
      const made = h("div", "ph gone");
      made.dataset.project = one.id;
      const name = h("span", "ph-name", one.name);
      name.title = one.roots.join("\n");
      const back = h("button", "proj-back", "다시 넣기");
      back.type = "button";
      back.onclick = () => void unforget(one.id, null, false, false);
      made.append(name, back);
      return made;
    };
    if (narrowed) {
      // every project the word names (the ones taken off the list too), and the ones read that have a session that fits
      const hit = [...near, ...far, ...(typed && !state.bundle ? gone : [])].filter((one) => named(one) || (!state.bundle && (others.get(one.id)?.sessions ?? []).some(found)));
      if (hit.length) list.append(label("다른 프로젝트", hit.length));
      for (const one of hit) {
        shown += 1;
        if (one.hidden) list.append(goneRow(one));
        else section(one);
      }
    } else {
      if (near.length + far.length) list.append(label(recent ? "다른 프로젝트 · 최근에 일한 순" : "다른 프로젝트", near.length + far.length));
      if (recent) for (const one of near) section(one);
      else inOrder(near);
      if (far.length) {
        const fold = h("button", "proj-fold", "프로젝트 " + far.length + "개 더");
        fold.type = "button";
        fold.setAttribute("aria-expanded", String(tree.far));
        fold.onclick = () => { tree.far = !tree.far; drawSide(); };
        list.append(fold);
        if (tree.far) inOrder(far);
      }
      if (gone.length && !state.bundle) {
        const fold = h("button", "proj-fold", "목록에서 뺀 프로젝트 " + gone.length + "개");
        fold.type = "button";
        fold.setAttribute("aria-expanded", String(showGone));
        fold.onclick = () => { showGone = !showGone; drawSide(); };
        list.append(fold);
        if (showGone) for (const one of gone) list.append(goneRow(one));
      }
      if (!state.bundle) {
        const add = h("button", "proj-add");
        add.type = "button";
        add.innerHTML = ICON.plus;
        add.append(h("span", "", "폴더를 프로젝트로 더하기…"));
        add.title = "경로를 적어 폴더를 고릅니다. ~는 홈 폴더입니다";
        add.onclick = (event) => { event.stopPropagation(); openJump("~/"); };
        list.append(add);
        if (foundFrom === "folders") list.append(h("p", "proj-note", "Codex 앱의 프로젝트가 없어서, 세션이 일한 폴더를 프로젝트로 보입니다."));
      }
      if (bundles.size) list.append(h("div", "proj-sep", "내보낸 기록"));
      for (const [id, bundle] of bundles) {
        const made = h("button", "ph-bundle" + (state.bundle === bundle ? " on" : ""));
        made.type = "button";
        made.append(h("span", "proj-title", bundle.snapshot.project.name), h("span", "proj-path", stamp(bundle.madeAt) + "에 내보냄 · 읽기 전용"));
        made.onclick = () => void showBundle(id);
        list.append(made);
      }
    }
  }
  // where the words were said, under the sessions whose names hold them
  const listed = new Set(all.map((session) => session.id));
  const hits = state.hitsFor === query ? state.hits.filter((hit) => listed.has(hit.sessionId)) : [];
  if (hits.length) {
    list.append(label("대화에서 찾은 곳", hits.length));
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
  if (!shown && !hits.length) list.append(h("div", "none", typed ? "찾는 프로젝트나 세션이 없습니다" : tree.kind !== "all" ? "지금은 그런 세션이 없습니다" : "아직 세션이 없습니다"));
  list.scrollTop = keep;
  el<HTMLElement>("foot").textContent = "";
  const sum = h("span", "", "세션 " + all.length + "개 중 " + [...state.on].filter((id) => state.sessions.has(id)).length + "개 켬" + (state.bundle && all.some((session) => session.activity === "running") ? " · 내보낼 때" : ""));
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
    (Object.keys(CLIENT) as Client[]).filter((client) => [...state.on].some((id) => state.sessions.get(id)?.client === client)).map((client) => '<span><i class="client-mark ' + client + '"></i>' + CLIENT[client] + "</span>").join("") +
    // while the time drawer is open, explain only the marks currently drawn inside it
    (() => {
      if (!state.lanes) return "";
      const leg = laneLegend();
      const items = [
        leg.prompt ? '<span class="lane-leg"><svg width="8" height="12"><path d="M4 1 V11" stroke="currentColor" stroke-width="1.8"/></svg>요청</span>' : "",
        leg.answer ? '<span class="lane-leg"><svg width="10" height="10"><circle cx="5" cy="5" r="3.4" fill="var(--surface)" stroke="currentColor" stroke-width="1.8"/></svg>답</span>' : "",
        leg.change ? '<span class="lane-leg"><svg width="10" height="10"><rect x="2.5" y="2.5" width="5" height="5" fill="var(--surface)" stroke="currentColor" stroke-width="1.2"/></svg>변경</span>' : "",
        leg.move ? '<span class="lane-leg"><svg width="12" height="12"><path d="M6 1 l5 5 l-5 5 l-5 -5 z" fill="var(--surface)" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>오간 자리</span>' : "",
        leg.split ? '<span class="lane-leg"><svg width="12" height="12"><path d="M6 1 l5 5 l-5 5 l-5 -5 z" fill="currentColor"/></svg>갈라진 자리</span>' : "",
        leg.fold ? '<span class="lane-leg"><svg width="8" height="12"><path d="M4 1 V11" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2 2"/></svg>접힌 쉼</span>' : "",
      ].filter(Boolean);
      return items.length ? '<span class="leg-sep" aria-hidden="true"></span>' + items.join("") : "";
    })();
}

/** The sessions the export menu was opened for, when it was opened for the ones picked and not for what is on the map. */
let exporting: string[] | null = null;
const toExport = () => (exporting ?? [...state.on]).filter((id) => state.sessions.has(id));
/** What is to be exported, and whether it can be: the sessions now on the map, of a project read from the clients' own records. */
function drawIo() {
  if (el<HTMLElement>("io-menu").hidden) exporting = null;
  const ids = toExport();
  const can = !state.bundle && ids.length > 0;
  el<HTMLElement>("io-what").textContent = state.bundle ? "내보낸 기록을 보는 중입니다" : ids.length ? (exporting ? "고른 세션 " : "지도에 켠 세션 ") + ids.length + "개를 내보냅니다" : "내보낼 세션을 지도에 켜 주세요";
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
  const ids = toExport();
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

/** The sessions that need the person which the button took them to in this round of it. */
const visited = new Set<string>();
const isUrgentSession = (session: Session) => session.activity !== "archived" && (mine(session) || session.activity === "waiting");

function drawHubBar() {
  const bar = el<HTMLElement>("hub-bar");
  if (!state.snap || touring()) {
    bar.hidden = true;
    return;
  }
  const liveTops = tops().filter((session) => session.activity !== "archived");
  const urgent = liveTops.filter(isUrgentSession).sort((a, b) => Number(mine(b)) - Number(mine(a)) || b.updatedAt - a.updatedAt);
  const running = liveTops.filter(atWork);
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
  needBtn.append(h("i", "hub-dot" + (urgent.some(mine) ? " alert" : "")), h("span", "", "응답 필요 " + urgent.length));
  needBtn.title = urgent.length ? "누를 때마다 답이나 허용을 기다리거나, 보낸 말이 실패한 다음 세션으로 바로 갑니다" : "지금 응답을 기다리는 세션이 없습니다";
  needBtn.onclick = () => {
    if (!urgent.length) return;
    // (by name, not by place: one that failed is out of the line once it was looked at)
    if (urgent.every((session) => visited.has(session.id))) visited.clear();
    const target = urgent.find((session) => !visited.has(session.id))!;
    visited.add(target.id);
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
      const u = liveTops.filter((s) => s.projectId === one.id && isUrgentSession(s)).length;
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
  syncAparts();
  drawSide();
  drawIo();
  drawHubBar();
  drawWinDock();
  el<HTMLElement>("drawer").hidden = !state.lanes;
  el<HTMLElement>("lanes-toggle").classList.toggle("on", state.lanes);
  if (state.lanes) drawLanes();
  drawLegend();
  drawOthers(); // the sessions of the drawer, listed over the talk while it is open
  drawMap(); // last: it fits itself to the room the sidebar, the drawer and the talk leave
  drawPickBar();
  keepShown();
}

function hover(id: string | null) {
  document.querySelectorAll(".hot").forEach((node) => node.classList.remove("hot"));
  if (id) document.querySelectorAll('[data-id="' + CSS.escape(id) + '"]').forEach((node) => node.classList.add("hot"));
  focusMap(id);
}

/** folded: its pane is left folded away, as it was when the page was loaded again: it is read, and not looked at. */
function openChat(id: string, item?: string, span?: Span, atTop = false, folded = false) {
  if (!state.sessions.has(id)) return;
  if (state.focus !== (owner(id)?.id ?? id)) state.focus = null; // the session looked at alone is looked at no more
  state.on.add(owner(id)?.id ?? id); // a subagent's own talk can be opened (a paste may come out of it), but on the map it is its owner's tile
  // A session that has a window of its own over the map is shown there.
  if (showApart({ id, item, span, atTop })) {
    render();
    return;
  }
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
  if (folded) {
    state.minimized = true; // before it is drawn: what failed in a talk nobody sees stays to be told of
    syncWindowMode();
  }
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
    if (top && everyTop().some((session) => session.id === top)) state.on.add(top);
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
  if (!state.sessions.has(session)) {
    // (one kept at the top of the list is told of by its mark, also when its record is there no more)
    const action = state.pins?.some((pin) => pin.id === session) ? { label: "고정 풀기", run: () => void post<Marked>("/api/sessions/mark", { sessions: [session], pin: false }).then(marked).catch((error: Error) => card("고정을 풀지 못했습니다", error.message)) } : undefined;
    card("세션의 기록을 찾지 못했습니다", "기록이 지워졌을 수 있습니다.", { action });
    return;
  }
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
  for (const id of ["find", "jump"]) el<HTMLButtonElement | HTMLInputElement>(id).disabled = looked !== null; // no project: nothing to find or go to
  if (looked === null) return;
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
  start.onclick = () => openNew();
  el<HTMLElement>("none").replaceChildren(
    h("h2", "", "아직 읽을 세션이 없습니다"),
    h("p", "", "Codex, Claude Code, Gemini CLI, agy CLI 가운데 하나로 아무 폴더에서 세션을 하나 돌리면 그 폴더가 여기 프로젝트로 나옵니다. 여기서 폴더를 골라 첫 세션을 시작해도 됩니다. 이 화면은 그때 저절로 이어집니다."),
    can ? start : h("p", "", "다만 이 컴퓨터에서 " + STARTING.map((client) => CLIENT[client] + "도").join(" ") + " 찾지 못했습니다. 그 가운데 하나를 설치하면 여기서 시작할 수 있습니다."),
    h("p", "none-head", "찾아본 곳"),
    where,
    elsewhere,
  );
}
/** Whether the projects taken off the list are shown at its foot. */
let showGone = false;
/** The list drawn again after what there is to choose from changed (a project put on it or taken off), once there is
 *  a map to draw it beside. */
const drawProjects = () => { if (state.snap) drawSide(); };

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
  drawProjects();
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
  drawProjects();
}

/** Put a folder on the list as a project, and show it: the project it is of already when there is one (put back on
 *  the list if it was taken off), or a project of its own (its git work tree, or the folder itself). */
async function addFolder(path: string) {
  let got: { project: Project; known: boolean; projects: Project[] };
  try {
    got = await post<{ project: Project; known: boolean; projects: Project[] }>("/api/projects/add", { folder: path });
  } catch (error) {
    card("폴더를 프로젝트로 더하지 못했습니다", (error as Error).message);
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

/** What this window shows, kept with it for when its page is loaded again (shown.ts). An exported record opens as it
 *  was exported, and the tour goes its own way: neither is kept. */
const SHOWN = "cf-shown";
let keptLast = "";
function keepShown() {
  if (!state.snap || state.bundle || state.alone || touring()) return;
  const talks: Talks = {
    open: state.open,
    side: state.tab === "context" ? "context" : "talk",
    folded: state.minimized,
    focus: state.focus,
    at: chatPlace(),
    beside: besideNow(),
    docked: state.docked,
    ...standing(),
  };
  const now = JSON.stringify({ projects: projectsOn().map((one) => one.id), on: [...state.on], picked: [...state.picked.ids], talks } satisfies Shown);
  if (now === keptLast) return;
  keptLast = now;
  try { sessionStorage.setItem(SHOWN, now); } catch { /* storage may be shut off: the page then opens as a new one does */ }
}
/** What the window showed before its page was loaded again, until the first map is read. null: it was opened anew, or
 *  sent here by an address. */
let cameBack = null as Shown | null;
function takeUpShown() {
  const [how] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  if (state.alone || touring() || how?.type === "navigate") return;
  try { cameBack = readShown(sessionStorage.getItem(SHOWN)); } catch { /* as above */ }
}
/** Open the talks again that were open, as they stood. What is on the map is as it was already: a talk may be open of
 *  a session that was taken off it. */
function openAgain(kept: Talks) {
  const was = talksLeft(kept, (id) => state.sessions.has(id));
  const on = new Set(state.on);
  state.docked = was.docked;
  putChat(was.at);
  if (was.open) {
    state.open = was.open;
    state.tab = was.side;
    state.focus = was.focus;
    openChat(was.open, undefined, undefined, false, was.folded);
    if (was.beside) compareAgain(was.beside);
    syncWindowMode();
  }
  standAgain(was);
  state.on = on;
  render();
}

/** Show these projects and nothing else, as when the screen is opened on them. */
async function show(ids: string[]) {
  closeJump(false);
  const before = { bundle: state.bundle, chosen };
  state.bundle = null;
  chosen = ids;
  address();
  drawProjects();
  try {
    await load(ids.join(","));
    void readPinned();
  } catch {
    // they could not be read (the server does not answer): what was on the screen stays, and is still what is named
    state.bundle = before.bundle;
    chosen = before.chosen;
    address();
    drawProjects();
  }
}

/** Show an exported record that was opened here. */
async function showBundle(id: string) {
  const bundle = bundles.get(id);
  if (!bundle) return;
  closeJump(false);
  state.bundle = bundle;
  drawProjects();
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
  if (next.length === chosen.length) return on ? readWith(id) : true; // it is there already
  const before = chosen;
  chosen = next;
  address();
  drawProjects();
  try {
    await load(next.join(","), "widen", on ? id : undefined);
    void readPinned();
  } catch {
    chosen = before; // it could not be read: the map stays as it was
    address();
    drawProjects();
    return false;
  }
  return on ? readWith(id) : true;
}
/** Whether a project that was put on the map has been read with it. While the map is still being read (for this one,
 *  or for another put on it since, whose answer has both) it is waited for. */
async function readWith(id: string): Promise<boolean> {
  for (let last: Promise<void> | null = null; !isRead(id) && chosen.includes(id) && reading !== last;) {
    last = reading;
    await last;
  }
  return isRead(id);
}
/** Whether the map as it was last read has a project in it (one just put on it does not until its sessions have come). */
const isRead = (id: string) => Boolean(state.snap && (state.snap.projects ?? [state.snap.project]).some((one) => one.id === id));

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
  // (not where one end was left out of the list: it stays off the map, and the line with it)
  const away = (id: string) => Boolean(state.sessions.get(id)?.hidden);
  for (const flow of state.graph.flows.filter((flow) => mine.has(flow.from) !== mine.has(flow.to) && !away(flow.from) && !away(flow.to)).sort((a, b) => b.at - a.at).slice(0, 6)) picks.add(flow.from).add(flow.to);
  for (const session of [...fresh].sort((a, b) => b.updatedAt - a.updatedAt)) {
    if ([...picks].filter((id) => mine.has(id)).length >= 3) break;
    picks.add(session.id);
  }
  for (const id of picks) state.on.add(id);
}

/** The pane in which a new session is begun. Which client it was begun with last is kept. cwd: the folder it is to
 *  be begun in, when it was asked for from a project. */
function openNew(cwd?: string) {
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
  if (cwd) state.fresh = { ...state.fresh, cwd, like: undefined, away: false };
  el<HTMLElement>("chat").hidden = false;
  render();
  drawNew();
}

/** The last reading of the map that was not a refresh, to its end. */
let reading: Promise<void> | null = null;
/** Read the records of what is on the map and draw. again: a refresh of the same, which keeps what is on and what
 *  is open. widen: a project came on the map (added) or went off it; the rest stays as it is. */
function load(id: string, how: "fresh" | "again" | "widen" = "fresh", added?: string): Promise<void> {
  const run = readMap(id, how, added);
  if (how !== "again") reading = run.catch(() => {});
  return run;
}
let asked = 0; // counts the projects asked for: the answer for one asked for earlier may come later, and is then dropped
async function readMap(id: string, how: "fresh" | "again" | "widen", added?: string) {
  const again = how === "again";
  const turn = again ? asked : ++asked;
  // a project read for the first time can take some seconds: the head of the list says it is being read
  const button = el<HTMLElement>("side");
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
  if (snap.sent) news.push(...takeSent(snap.sent));
  state.graph = buildGraph(snap);
  keepPicked((one) => state.sessions.has(one) || (!state.bundle && Boolean(state.pins?.some((pin) => pin.id === one))) || (how !== "fresh" && [...others.values()].some((other) => other.sessions.some((session) => session.id === one))));
  // (a project on the map is read with the map: what the list read of it while it was off is let go)
  if (!state.bundle) for (const one of chosen) { others.delete(one); tree.opened.delete(one); }
  if (!state.bundle) layFailures();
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
    tree.kind = "all";
    el<HTMLInputElement>("find").value = "";
    el<HTMLElement>("chat").hidden = true;
    // an exported record opens the way it was when it was exported, the same for everyone who opens it
    const set = (state.bundle?.view.on ?? []).filter((one) => state.sessions.has(one));
    const fresh = set.length ? set : defaults();
    for (const one of cameBack ? shownAgain(cameBack, fresh, (id) => projectOf(id)?.id) : fresh) state.on.add(one);
    if (cameBack) addPicked(cameBack.picked.filter((one) => state.sessions.has(one)));
    cameBack = null;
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
  let broke = false;
  made.onmessage = (message) => {
    if (source !== made) return;
    let event: { t?: string; watching?: boolean; server?: string; sent?: SentNow | SentNow["sent"] } & Partial<Marked>;
    try {
      event = JSON.parse(message.data);
    } catch {
      return;
    }
    if (event.t === "hello") {
      state.live = Boolean(event.watching);
      if (event.sent && !Array.isArray(event.sent)) sentElsewhere(event.sent);
      if (broke) soon(); // (what the records came to meanwhile nobody told)
      broke = false;
    } else if (event.t === "sent" && event.at && event.server && Array.isArray(event.sent)) sentElsewhere({ at: event.at, server: event.server, sent: event.sent });
    else if (event.t === "changed") soon();
    else if (event.t === "marked" && event.sessions && event.pins) markedElsewhere({ at: event.at, sessions: event.sessions, pins: event.pins });
  };
  // The server went away (the browser asks for it again by itself), or it knows nothing of this (asked again at the next reading).
  made.onerror = () => { if (source === made) { state.live = false; broke = true; } };
}

/** When what is known of what was said from here was so: what is heard late does not take the place of what is newer. */
let sentAt = 0;
/** Of these the person is to see that what was last said to them from here came to nothing. */
const failures = () => (state.sent?.sent ?? []).filter((one) => one.state === "failed" && !one.seen);
/** Reservations waiting for a turn to end: shown on rows and tiles everywhere. */
const waitings = () => (state.sent?.sent ?? []).filter((one) => one.state === "waiting");
/** What the server says became of what was said from here: what is new in it that the person is to be told of. The first
 *  time nothing is: the rows and tiles say what stands. */
function takeSent(got: SentNow): Notice[] {
  if (got.at <= sentAt) return [];
  const before = state.sent;
  sentAt = got.at;
  state.sent = got;
  hearBatches();
  hearUntaken(state.untaken, got.sent);
  return before ? noticesOfSent(before.sent, got.sent, (id) => state.sessions.has(id)) : [];
}
/** Say on each of these whether the last thing said to it from here came to nothing. */
function layFailed<T extends Listed>(sessions: T[]): T[] {
  const failed = new Map(failures().map((one) => [one.session, one]));
  for (const session of sessions) {
    const one = failed.get(session.id);
    if (one) session.failed = one;
    else delete session.failed;
  }
  return sessions;
}
/** Say it on every row and tile there is. A project that is neither on the map nor read for the list is read now: what
 *  failed in it would stand nowhere. */
function layFailures() {
  layFailed(state.snap?.sessions ?? []);
  for (const other of others.values()) layFailed(other.sessions);
  layFailed(state.pins ?? []);
  for (const { session, project: of } of failures()) {
    if (!state.sessions.has(session) && !chosen.includes(of) && !others.has(of) && state.projects.some((one) => one.id === of)) void readOther(of);
  }
}
/** Told of it between two readings: the list and the map say it at once. Not under the hand: while something is dragged
 *  it waits. */
function sentElsewhere(got: SentNow) {
  if (hands) return void window.setTimeout(() => sentElsewhere(got), 300);
  if (state.bundle) return; // (an exported record is read: it is taken with the next reading of the clients' own)
  const was = JSON.stringify([failures(), waitings()]);
  const hadWait = JSON.stringify(waitings());
  const news = takeSent(got);
  if (JSON.stringify([failures(), waitings()]) !== was) {
    layFailures();
    render();
    jumpChanged();
  }
  if (JSON.stringify(waitings()) !== hadWait && state.open) syncFollowUp(state.open);
  if (state.open) lookAtFailure(state.open);
  announce(news);
}

/** When what is known of the pinned ones, and of each session's marks, was so: what is heard late does not take the
 *  place of what is newer. */
const markedAt = { pins: 0, sessions: new Map<string, number>() };
/** Sessions were marked, here or on another screen: the list and the map say so. */
function marked(got: Marked) {
  const at = got.at ?? Date.now();
  const now = new Map(got.sessions.filter((one) => at >= (markedAt.sessions.get(one.id) ?? 0)).map((one) => [one.id, one]));
  for (const id of now.keys()) markedAt.sessions.set(id, at);
  let news = false;
  if (at >= markedAt.pins) {
    layFailed(got.pins);
    news = JSON.stringify(state.pins) !== JSON.stringify(got.pins);
    markedAt.pins = at;
    state.pins = got.pins;
  }
  for (const session of [...(state.snap?.sessions ?? []), ...[...others.values()].flatMap((other) => other.sessions)]) {
    const one = now.get(session.id);
    if (!one || (one.title === session.title && one.given === session.given && one.pinned === session.pinned && one.hidden === session.hidden)) continue;
    Object.assign(session, { title: one.title, given: one.given, pinned: one.pinned, hidden: one.hidden });
    news = true;
  }
  if (!news) return; // (the screen it was done on is told of it twice: by the answer, and with all the others)
  render();
  jumpChanged();
  if (state.open && now.has(state.open)) void drawChat(state.open, undefined, true);
}
/** Not under the hand: while something is dragged it waits. */
function markedElsewhere(got: Marked) {
  if (hands) window.setTimeout(() => markedElsewhere(got), 300);
  else marked(got);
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
  // four at a time, besides the ones that follow what was said to several (batch.ts): the oldest goes first, and before
  // the ones that wait on the person
  for (;;) {
    const cards = [...box.querySelectorAll<HTMLElement>(":scope > .toast:not(.batch)")];
    if (cards.length <= 4) break;
    (cards.findLast((one, at) => at > 0 && !one.matches(".approval, .input, .failed, .unsent")) ?? cards[cards.length - 1]).remove();
  }
  if (away()) made.dataset.kept = "1"; // nobody is looking: it waits to be seen before its time begins
  else window.setTimeout(() => made.remove(), 12_000);
}

function announce(list: Notice[]) {
  if (!tells.page && !tells.system) return;
  const gone = away();
  for (const notice of list) {
    if (state.sessions.get(notice.sessionId)?.hidden) continue; // it was left out of the list so as not to be told of
    if (!gone && ((state.open === notice.sessionId && !state.minimized && !state.trace?.shown) || (state.comparison?.beside === notice.sessionId && !state.comparison.besideMinimized))) continue; // the person is looking at that very talk
    const far = notice.project;
    if (far && others.get(far)?.sessions.find((one) => one.id === notice.sessionId)?.hidden) continue;
    const open = () => (far && !state.sessions.has(notice.sessionId) ? act.openElsewhere(far, notice.sessionId) : act.openChat(notice.sessionId));
    // (what was said to several has a card of its own, which says how it ended with each)
    const told = notice.kind !== "approval" && inBatch(notice.sessionId, notice.of);
    if (tells.page && !told) card(notice.title, noticeLine(notice), { tone: notice.kind, color: colorOf(notice.sessionId), open });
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
  if (state.open) lookAtFailure(state.open);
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
  why.textContent = tells.system && blocked ? blocked : "작업 중이던 세션이 끝나거나, 허용이나 답을 기다리기 시작하거나, 여기서 보낸 말이 실패하면 알립니다.";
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
  syncAparts();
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
  act.legend = drawLegend;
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
  icon("new-session", ICON.fresh);
  el<HTMLElement>("new-session").onclick = () => openNew();
  el<HTMLElement>("new-float").onclick = () => openNew();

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

  // the box that goes to any project or session
  wireJump({
    chosen: () => chosen,
    others: () => others,
    warm: () => void warm(),
    show,
    withProject,
    addFolder,
    putBack: (id) => unforget(id, null, false, false),
    active: () => (touring() ? [] : activeProjects(state.projects, 5)),
    bundles: () => bundles,
    showBundle,
    shortPath,
    stamp,
  });

  // exporting, and opening what was exported
  const menu = el<HTMLElement>("io-menu");
  const bells = el<HTMLElement>("notify-menu");
  const app = el<HTMLElement>("install-menu");
  el<HTMLElement>("io").onclick = (event) => { event.stopPropagation(); bells.hidden = true; app.hidden = true; menu.hidden = !menu.hidden; exporting = null; if (state.snap) drawIo(); }; // (its own button is for what is on the map, not for what was picked)
  el<HTMLElement>("notify").onclick = (event) => { event.stopPropagation(); menu.hidden = true; app.hidden = true; bells.hidden = !bells.hidden; };
  bells.onclick = (event) => event.stopPropagation();
  wireBell();
  wireApp(() => { menu.hidden = true; bells.hidden = true; });
  wireUpdate();
  menu.onclick = (event) => event.stopPropagation();
  const shut = () => { menu.hidden = true; bells.hidden = true; app.hidden = true; if (state.snap) drawIo(); };
  document.addEventListener("click", shut);
  // what a right press opens a menu of, and the bar of what is picked (menus.ts)
  wireMenus({
    chosen: () => chosen,
    find: (id) => {
      const here = state.sessions.get(id);
      if (here) return { session: here, far: undefined };
      const pin = state.pins?.find((one) => one.id === id);
      for (const [of, other] of others) {
        const session = other.sessions.find((one) => one.id === id);
        if (session) return { session, far: of };
      }
      return pin && { session: pin, far: pin.projectId };
    },
    show,
    withProject,
    forget,
    putBack: (id) => unforget(id, null, false, false),
    opened: (id) => (state.query.trim() || tree.kind !== "all" ? null : chosen.includes(id) ? !tree.shut.has(id) : tree.opened.has(id)),
    fold: (id) => el<HTMLElement>("list").querySelector<HTMLElement>('.ph[data-project="' + CSS.escape(id) + '"] .ph-fold')?.click(),
    marked,
    exportThese: (ids) => {
      shut();
      if (el<HTMLElement>("app").classList.contains("side-off")) el<HTMLElement>("side-toggle").click(); // the menu is in the list's head
      exporting = ids;
      menu.hidden = false;
      drawIo();
      el<HTMLElement>("export-html").focus();
    },
    shut,
  });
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
  act.tell = (title, line, action) => card(title, line, action ? { action } : {});
  act.picked = () => { drawPickBar(); keepShown(); };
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
  el<HTMLElement>("refresh").onclick = () => {
    void load(project, "again").catch(() => {});
    for (const id of tree.opened) void readOther(id, true); // and the projects looked into where they stand in the list
  };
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
  takeUpShown();
  if (cameBack?.talks) sessionAsked = null; // (what the window showed since it was sent to that session comes before it)
  window.addEventListener("pagehide", keepShown); // as it is left: where a window was put, or folded, draws nothing
  const open = async () => {
    const { projects, pins, activity, from, clients, looked } = await call<{ projects: Project[]; pins?: Pin[]; activity?: Record<string, number>; from?: "sidebar" | "folders"; clients?: Record<StartingClient, boolean>; looked?: Looked[] }>("/api/projects");
    state.projects = projects;
    state.pins = pins ?? null;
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
    const wanted = address.get("project") ?? opening?.project.id ?? (cameBack?.projects.join(",") || remembered());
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
    const talks = cameBack?.talks;
    await load(chosen.join(","));
    remember();
    if (talks) openAgain(talks);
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
  window.setTimeout(() => void warm(), 1500); // behind the first map: the projects worked in lately, for the list
  let timer = 0;
  window.addEventListener("resize", () => { clearTimeout(timer); timer = window.setTimeout(render, 120); });
  window.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
    const target = event.target as Element | null;
    if (target?.closest?.(".xterm")) return;
    if (asking()) closeAsk();
    else if (jumping()) closeJump();
    else if (!menu.hidden || !bells.hidden || !app.hidden) { menu.hidden = true; bells.hidden = true; app.hidden = true; drawIo(); }
    else if (target?.closest?.("#find")) return; // search field keeps its own Escape to clear query without dropping picked sessions or folding a talk
    else if (!target?.closest?.("input, textarea, select, [contenteditable]") && clearPicked()) return; // (what is picked is let go before a talk is folded, unless typing in a field)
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
    // (every half minute while the page is in view: which projects there are, and which of them were worked in since)
    if (beat % 5 === 2 && document.visibilityState === "visible" && !net.down) void lookAround();
    const busy = state.snap?.sessions.some((session) => session.activity === "running");
    // (and at every beat while the server does not answer, so that the screen is itself again soon after the server is)
    if (net.down || (document.visibilityState === "visible" && (beat % 5 === 0 || (!state.live && (state.snap?.waiting?.length || (busy && beat % 2 === 0)))))) void load(project, "again").catch(() => {});
  }, 6_000);
})().catch((error) => { document.body.append("기록을 읽지 못했습니다: " + error.message); });
