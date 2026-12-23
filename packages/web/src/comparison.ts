// The original chat stays mounted on the left. A second copy of the same chat UI runs on the right,
// sharing the map's snapshot and basket with the parent but keeping its own composer and streams.
import type { Snapshot } from "../../core/src/model.ts";
import { drawChat, refreshComparisonControls } from "./chat.ts";
import { COMPARISON_QUERY, type ComparisonPane, type ComparisonTarget, type ComparisonViewState, type ComparisonWindow } from "./comparison-bridge.ts";
import { connectApart } from "./apart.ts";
import { startCarry, type Spec } from "./drag.ts";
import type { Talks } from "./shown.ts";
import { act, el, h, ICON, keepBasket, onBasketEdited, projName, state, top } from "./state.ts";
import { touring } from "./tour.ts";

let panel: HTMLElement | undefined;
let picker: HTMLElement | undefined;
let select: HTMLSelectElement | undefined;
let frame: HTMLIFrameElement | undefined;
let companion: ComparisonPane | undefined;
let pending: ComparisonTarget | undefined;
let sentSnapshot: Snapshot | null = null;
let sentTheme: "light" | "dark" | undefined;
let wantsFocus = false;
let basketUpdate = false;
/** Last right-pane view captured right before closing comparison, so promoting it to the left pane restores it cleanly. */
let lastView: ComparisonViewState | undefined;
/** Which pair of sessions the "옆 창에 걸기" buttons were last drawn for. */
let controls = "";
/** Pieces dropped on the map for the right pane, attached once that pane can show them. */
const drops = new Map<string, Spec[]>();

function makePanel() {
  panel = h("section", "");
  panel.id = "comparison-pane";
  panel.setAttribute("aria-label", "오른쪽 비교 창");
  picker = h("div", "comparison-picker");
  const close = h("button", "icon comparison-close");
  close.type = "button";
  close.innerHTML = ICON.close;
  close.title = "나란히 보기 종료";
  close.setAttribute("aria-label", close.title);
  close.onclick = toggleComparison;
  const label = h("label", "", "비교할 세션");
  select = h("select", "");
  select.onchange = () => {
    if (select?.value) act.openChat(select.value);
  };
  label.append(select);
  picker.append(close, label, h("p", "", "지도나 세션 목록에서도 고를 수 있습니다."));
  panel.append(picker);
  el<HTMLElement>("app").append(panel);
}

function fillPicker(pinned: string) {
  if (!select) return;
  const nearby = [...state.sessions.values()].filter((session) => session.id !== pinned && top(session) && !session.hidden)
    .sort((a, b) => Number(b.activity === "running") - Number(a.activity === "running") || b.updatedAt - a.updatedAt);
  const names = new Map((state.snap?.projects ?? []).map((project) => [project.id, projName(project)]));
  const choices = nearby.map((session) => [session.id, [names.get(session.projectId ?? ""), session.title].filter(Boolean).join(" · ")]);
  const shown = JSON.stringify(choices);
  if (select.dataset.choices === shown) return;
  select.dataset.choices = shown;
  const first = h("option", "", choices.length ? "세션 선택" : "비교할 세션이 없습니다");
  first.value = "";
  select.replaceChildren(first, ...choices.map(([id, title]) => {
    const option = h("option", "", title);
    option.value = id;
    return option;
  }));
  select.disabled = !choices.length;
}

function makeFrame() {
  frame = h("iframe", "comparison-frame");
  const url = new URL(location.pathname, location.origin);
  url.searchParams.set(COMPARISON_QUERY, "1");
  frame.src = url.href;
  frame.title = "비교할 세션 대화";
  panel?.append(frame);
}

export function focusComparison(side: "pinned" | "beside") {
  if (!state.comparison) return;
  if (side === "pinned") wantsFocus = false;
  state.comparison.focus = side;
  el<HTMLElement>("chat").classList.toggle("compare-focused", side === "pinned");
  panel?.classList.toggle("compare-focused", side === "beside");
}

function redrawComparisonControls() {
  refreshComparisonControls();
  companion?.basketChanged();
}

/** Bring the comparison to the snapshot already read by the map. The individual turn streams stay in each chat. */
export function syncComparison() {
  // the left pane was closed or its session is gone: what is left is a single window again
  if (state.comparison && (state.open !== state.comparison.pinned || (state.snap && !state.sessions.has(state.comparison.pinned)))) {
    state.comparison = null;
    pending = undefined;
    drops.clear();
    companion?.clear();
  }
  const pair = state.comparison;
  el<HTMLElement>("app").classList.toggle("chat-compare", Boolean(pair));
  const controlsKey = pair?.beside && !pair.besideMinimized && !state.minimized ? pair.pinned + "|" + pair.beside : "";
  if (controlsKey !== controls) {
    controls = controlsKey;
    queueMicrotask(redrawComparisonControls);
  }
  if (!pair) {
    el<HTMLElement>("chat").classList.remove("compare-focused");
    if (panel) panel.hidden = true;
    return;
  }
  if (!panel) makePanel();
  if (!panel || !picker) return;
  if (pair.beside && !state.sessions.has(pair.beside)) {
    pair.beside = null;
    pair.besideMinimized = false;
    pair.focus = "pinned";
    pending = undefined;
    drops.clear();
    companion?.clear();
  }
  panel.hidden = pair.besideMinimized;
  picker.hidden = Boolean(pair.beside);
  if (!pair.beside) fillPicker(pair.pinned);
  if (pair.beside && !frame) makeFrame();
  if (frame) {
    frame.hidden = !pair.beside;
    frame.dataset.session = pair.beside ?? "";
    frame.title = state.sessions.get(pair.beside ?? "")?.title ?? "비교할 세션 대화";
  }
  focusComparison(pair.focus);
  if (!pair.beside || !companion || !state.snap) return;
  const theme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  if (sentSnapshot !== state.snap || sentTheme !== theme) {
    sentSnapshot = state.snap;
    sentTheme = theme;
    companion.update(state.snap, state.projects, theme);
  }
  if (pending) {
    companion.show(pending);
    pending = undefined;
  }
  const incoming = drops.get(pair.beside);
  if (incoming) {
    drops.delete(pair.beside);
    companion.attach(incoming);
  }
  if (wantsFocus && !pair.besideMinimized) {
    wantsFocus = false;
    companion.focus();
  }
}

export function showBeside(target: ComparisonTarget) {
  const pair = state.comparison;
  if (!pair || target.id === pair.pinned) return;
  const changed = pair.beside !== target.id;
  pair.beside = target.id;
  pair.besideMinimized = false;
  pair.focus = "beside";
  if (drops.has(target.id)) target = { ...target, tab: "talk" };
  if (changed || target.item !== undefined || target.tab || pending) pending = target;
  wantsFocus = true;
  syncComparison();
}

export function focusBeside() {
  const id = state.comparison?.beside;
  if (!id) return;
  showBeside({ id });
}

export function minimizeBeside() {
  const pair = state.comparison;
  if (!pair?.beside) return;
  companion?.hush(); // (its box is out of sight: nothing is listened for behind it)
  pair.besideMinimized = true;
  pair.focus = "pinned";
  syncComparison();
  act.render();
  if (!state.minimized) act.restoreChat(); // keyboard focus leaves the folded frame for the left pane
}

export function closeBeside() {
  const pair = state.comparison;
  if (!pair) return;
  pair.beside = null;
  pair.besideMinimized = false;
  pair.focus = "pinned";
  pending = undefined;
  wantsFocus = false;
  drops.clear();
  companion?.clear();
  syncComparison();
  act.render();
}

export function comparisonView(id: string): ComparisonViewState | undefined {
  const view = companion?.view();
  if (view?.id === id) return view;
  if (lastView?.id === id) {
    const saved = lastView;
    lastView = undefined;
    return saved;
  }
  return undefined;
}

export const hasComparisonTerminal = (id: string) => companion?.hasTerminal(id) ?? false;
export const disposeComparisonTerminal = (id: string) => companion?.disposeTerminal(id);
export const toggleComparisonTerminal = () => companion?.toggleTerminal();

export function endComparison(forgetViews = false) {
  if (!state.comparison) {
    if (forgetViews) companion?.clear(true);
    return;
  }
  lastView = forgetViews ? undefined : companion?.view();
  state.comparison = null;
  pending = undefined;
  wantsFocus = false;
  drops.clear();
  companion?.clear(forgetViews);
  syncComparison();
}

export function toggleComparison() {
  if (state.comparison) endComparison();
  else {
    if (!state.open || state.fresh || state.edge || state.trace?.shown || state.alone || state.bundle || touring()) return;
    state.minimized = false;
    state.comparison = { pinned: state.open, beside: null, besideMinimized: false, focus: "pinned" };
  }
  syncComparison();
  act.render();
  if (state.open) void drawChat(state.open, undefined, true);
  if (state.comparison) select?.focus();
}

/** Two sessions side by side again, as they were before the page was loaded again; the left one is open. */
export function compareAgain(was: NonNullable<Talks["beside"]>) {
  if (!state.open) return;
  state.comparison = { pinned: state.open, beside: was.id, besideMinimized: was.folded, focus: "pinned" };
  if (was.id) pending = { id: was.id, tab: was.side };
  syncComparison();
}
/** The right one of the two, to be kept for that. null: nothing stands side by side. */
export function besideNow(): Talks["beside"] {
  const pair = state.comparison;
  return pair && { id: pair.beside, side: (companion?.view()?.tab ?? pending?.tab) === "context" ? "context" : "talk", folded: pair.besideMinimized };
}

export function initComparison(dock: (slot: number) => void) {
  const primary = el<HTMLElement>("chat");
  primary.addEventListener("pointerdown", () => focusComparison("pinned"), true);
  primary.addEventListener("focusin", () => focusComparison("pinned"));
  act.comparisonTarget = () => {
    const pair = state.comparison;
    return pair?.beside && !pair.besideMinimized && !state.minimized && state.open === pair.pinned && !state.trace?.shown ? pair.beside : null;
  };
  act.routeComparisonDrop = (id, pieces) => {
    if (!state.comparison || id === state.comparison.pinned) return false;
    drops.set(id, [...(drops.get(id) ?? []), ...pieces]);
    act.openChat(id);
    return true;
  };
  onBasketEdited(() => {
    if (!state.comparison || basketUpdate) return;
    basketUpdate = true;
    queueMicrotask(() => {
      basketUpdate = false;
      if (state.comparison) redrawComparisonControls();
    });
  });
  (window as ComparisonWindow).connectContextFlowPane = (source, pane) => {
    const apart = connectApart(source, pane, dock); // a session's own window over the map
    if (apart) return apart;
    if (source !== frame?.contentWindow) return undefined;
    companion = pane;
    sentSnapshot = null;
    queueMicrotask(syncComparison);
    const current = () => companion === pane && Boolean(state.comparison?.beside && !state.comparison.besideMinimized);
    return {
      basket: { get: () => state.basket, set: (pieces) => { state.basket = pieces; }, keep: keepBasket },
      drafts: state.drafts,
      untaken: state.untaken,
      otherSession: () => current() && !state.minimized ? state.comparison?.pinned ?? null : null,
      focus: () => { if (current()) focusComparison("beside"); },
      minimize: () => { if (current()) minimizeBeside(); },
      close: () => { if (current()) closeBeside(); },
      open: ({ id, item, span, atTop, tab }) => {
        if (!current()) return;
        if (tab && id === state.comparison?.beside) showBeside({ id, item, span, atTop, tab });
        else act.openChat(id, item, span, atTop);
      },
      openElsewhere: (project, { id, item, span }) => { if (current()) act.openElsewhere(project, id, item, span); },
      openNew: () => { if (current()) act.openNew(); },
      addProject: async (project) => current() && act.addProject(project),
      refresh: () => (current() ? act.refresh() : Promise.resolve()),
      hover: (id) => { if (current()) act.hover(id); },
      turnOn: (ids) => {
        if (!current()) return;
        for (const id of ids) state.on.add(id);
        act.render();
      },
      carry: (pieces) => {
        const carry = startCarry(pieces);
        const offset = () => frame?.getBoundingClientRect() ?? { left: 0, top: 0 };
        return {
          to(x, y) { const box = offset(); carry.to(box.left + x, box.top + y); },
          drop(x, y) { const box = offset(); carry.drop(box.left + x, box.top + y); },
          cancel() { carry.cancel(); },
        };
      },
      dock: (slot) => { if (companion === pane) dock(slot); },
      nextWaiting: () => { if (companion === pane) document.querySelector<HTMLButtonElement>("#hub-bar .hub-need:not(:disabled)")?.click(); },
      trace: (piece, text) => { if (current()) act.openTrace(piece, text); },
    };
  };
}
