// Floating, draggable, resizable, minimizable session window manager and bottom session dock.
// Keeps the 2D multi-project map full-width behind floating windows, while automatically yielding to
// right-docked mode during the guided tour, exported bundles, or narrow viewports.
import { canApart, openApart, syncAparts } from "./apart.ts";
import { act, CLIENT, el, h, ICON, many, owner, projName, state } from "./state.ts";
import { mine } from "./tree.ts";
import { disposeTerminalSession, focusTerminal, hasLiveTerminal } from "./terminal-pane.ts";
import type { Place } from "./shown.ts";
import { touring } from "./tour.ts";
import { dockSlot } from "./comparison-bridge.ts";
import { stopDictation } from "./dictate.ts";
import { closeBeside, disposeComparisonTerminal, focusBeside, focusComparison, hasComparisonTerminal, initComparison, syncComparison, toggleComparison } from "./comparison.ts";

const MODE_KEY = "cf-chat-mode";
const MAX_DOCK = 6;
const DEFAULT_W = 488;
const MIN_W = 360;
const MAX_W = 880;
const MIN_H = 320;

const WIN_ICON = {
  float: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><rect x="3" y="4" width="14" height="12" rx="2.5"/><rect x="7" y="7" width="8" height="7" rx="1.5" fill="var(--surface)"/></svg>',
  dock: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><rect x="2.5" y="3.5" width="15" height="13" rx="2.5"/><path d="M12.5 3.5v13"/></svg>',
  apart: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="10" height="10" rx="2"/><path d="M8 4h7a2 2 0 0 1 2 2v7"/></svg>',
  compare: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><rect x="2.5" y="4" width="6" height="12" rx="1.5"/><rect x="11.5" y="4" width="6" height="12" rx="1.5"/></svg>',
  wide: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12.5 4h3.5v3.5M7.5 16H4v-3.5M16 4l-4.5 4.5M4 16l4.5-4.5"/></svg>',
  min: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M5 14h10"/></svg>',
  terminal: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 6.5L8.5 10l-4 3.5M10.5 13.5h5"/></svg>',
};

type Box = Place;
let box: Box | null = null;
let wired = false;

/** Effective presentation mode for #chat ("float" over the map vs classic "dock" column). */
export function effectiveMode(): "float" | "dock" {
  if (state.comparison || state.embedded || touring() || state.alone || window.innerWidth <= 900) return "dock";
  return state.windowMode;
}

function dockClearance(): number {
  return !touring() && !state.alone && state.docked.length ? 88 : 24;
}

function defaultBox(): Box {
  const dockPad = dockClearance();
  const w = Math.min(DEFAULT_W, Math.max(MIN_W, window.innerWidth - 320));
  const hPx = Math.min(760, Math.max(MIN_H, window.innerHeight - 62 - dockPad));
  return {
    x: Math.max(16, window.innerWidth - w - 18),
    y: 58,
    w,
    h: hPx,
  };
}

function clampBox(current: Box): Box {
  const dockPad = dockClearance();
  const maxW = Math.min(MAX_W, Math.max(MIN_W, window.innerWidth - 36));
  const maxH = Math.min(Math.round(window.innerHeight * 0.86), Math.max(MIN_H, window.innerHeight - 54 - dockPad));
  const w = Math.max(MIN_W, Math.min(maxW, current.w));
  const hPx = Math.max(MIN_H, Math.min(maxH, current.h));
  const x = Math.max(12, Math.min(window.innerWidth - w - 12, current.x));
  const y = Math.max(54, Math.min(window.innerHeight - hPx - dockPad, current.y));
  return { x, y, w, h: hPx };
}

function applyBox() {
  const pane = el<HTMLElement>("chat");
  if (effectiveMode() !== "float") {
    pane.style.left = "";
    pane.style.top = "";
    pane.style.width = "";
    pane.style.height = "";
    return;
  }
  box = clampBox(box ?? defaultBox());
  pane.style.left = box.x + "px";
  pane.style.top = box.y + "px";
  pane.style.width = box.w + "px";
  pane.style.height = box.h + "px";
}

/** Where the talk floats over the map, for a page loaded again to put it there (shown.ts). null: it has not yet. */
export const chatPlace = (): Place | null => box;
export function putChat(at: Place | null) { box = at; } // (kept to the screen when it is applied)

function ensureResizeHandles() {
  const pane = el<HTMLElement>("chat");
  if (effectiveMode() !== "float") {
    for (const handle of pane.querySelectorAll(":scope > .win-resize")) handle.remove();
    return;
  }
  if (pane.querySelector(":scope > .win-resize")) return;
  for (const kind of ["w", "n", "nw", "sw"] as const) {
    const handle = h("div", "win-resize win-resize-" + kind);
    handle.dataset.dir = kind;
    handle.onpointerdown = (event) => startResize(event, kind);
    pane.append(handle);
  }
}

function startResize(event: PointerEvent, kind: "w" | "n" | "nw" | "sw") {
  if (event.button !== 0 || effectiveMode() !== "float") return;
  event.preventDefault();
  event.stopPropagation();
  const pane = el<HTMLElement>("chat");
  const base = clampBox(box ?? defaultBox());
  const x0 = event.clientX;
  const y0 = event.clientY;
  pane.classList.add("resizing");
  const move = (ev: PointerEvent) => {
    const dx = ev.clientX - x0;
    const dy = ev.clientY - y0;
    const next: Box = { ...base };
    if (kind === "w" || kind === "nw" || kind === "sw") {
      const wantW = base.w - dx;
      const clampedW = Math.max(MIN_W, Math.min(Math.min(MAX_W, window.innerWidth - 36), wantW));
      next.x = base.x + (base.w - clampedW);
      next.w = clampedW;
    }
    if (kind === "n" || kind === "nw") {
      const wantH = base.h - dy;
      const maxH = Math.round(window.innerHeight * 0.9);
      const clampedH = Math.max(MIN_H, Math.min(maxH, wantH));
      next.y = Math.max(54, base.y + (base.h - clampedH));
      next.h = clampedH;
    }
    if (kind === "sw") {
      const maxH = Math.round(window.innerHeight * 0.9);
      next.h = Math.max(MIN_H, Math.min(maxH, base.h + dy));
    }
    box = clampBox(next);
    applyBox();
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    pane.classList.remove("resizing");
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}

function wireDrag(head: HTMLElement) {
  head.ondblclick = (event) => {
    if (effectiveMode() !== "float") return;
    if ((event.target as Element).closest("button, input, select, textarea, a, .edge-end")) return;
    toggleWide();
  };
  head.onpointerdown = (event) => {
    if (event.button !== 0 || effectiveMode() !== "float") return;
    if ((event.target as Element).closest("button, input, select, textarea, a, .edge-end")) return;
    event.preventDefault();
    const pane = el<HTMLElement>("chat");
    const base = clampBox(box ?? defaultBox());
    const x0 = event.clientX;
    const y0 = event.clientY;
    pane.classList.add("dragging");
    const move = (ev: PointerEvent) => {
      box = clampBox({ ...base, x: base.x + (ev.clientX - x0), y: base.y + (ev.clientY - y0) });
      applyBox();
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      pane.classList.remove("dragging");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
}

/** Sync #app / #chat classes, dimensions, resize handles, and bottom dock. */
export function syncWindowMode() {
  if (state.embedded) return;
  const mode = effectiveMode();
  const app = el<HTMLElement>("app");
  const pane = el<HTMLElement>("chat");
  app.classList.toggle("chat-float", mode === "float");
  pane.classList.toggle("minimized", Boolean(state.minimized && !pane.hidden));
  applyBox();
  ensureResizeHandles();
  syncComparison();
  drawWinDock();
}

/** Inject float/dock, wide, and minimize buttons into any #chat .chat-head before its close button. */
export function syncWindowChrome(head: HTMLElement) {
  syncWindowMode();
  if (touring() || state.alone) return;
  head.querySelector(":scope > .win-controls")?.remove();
  const wrap = h("div", "win-controls");
  const closeBtn = head.querySelector(':scope > [title="닫기"], :scope > [title="따라가기 끝내기"]');
  const canCompare = Boolean(state.open && !state.edge && !state.trace?.shown && !state.fresh && !state.bundle);
  const minimizing = () => {
    const button = h("button", "icon win-btn");
    button.type = "button";
    button.innerHTML = WIN_ICON.min;
    button.title = "아래 독으로 최소화 (Esc)";
    button.setAttribute("aria-label", button.title);
    button.onclick = () => act.minimizeChat();
    return button;
  };
  const floating = effectiveMode() === "float";

  // the right pane of two sessions side by side is laid out by the page around it
  if (!state.comparison && !state.embedded) {
    const modeBtn = h("button", "icon win-btn");
    modeBtn.type = "button";
    modeBtn.innerHTML = floating ? WIN_ICON.dock : WIN_ICON.float;
    modeBtn.title = floating ? "오른쪽 고정 패널로 전환" : "지도 위 플로팅 창으로 전환";
    modeBtn.setAttribute("aria-label", modeBtn.title);
    modeBtn.onclick = () => act.toggleWindowMode();
    wrap.append(modeBtn);
  }
  if (canCompare && !state.embedded) {
    const compare = h("button", "icon win-btn win-compare-btn");
    compare.type = "button";
    compare.innerHTML = WIN_ICON.compare;
    compare.title = state.comparison ? "나란히 보기 종료" : "나란히 보기";
    compare.setAttribute("aria-label", compare.title);
    compare.setAttribute("aria-pressed", String(Boolean(state.comparison)));
    compare.onclick = toggleComparison;
    wrap.append(compare);
  }

  if (canCompare && !state.comparison && !state.embedded && canApart()) {
    const apart = h("button", "icon win-btn");
    apart.type = "button";
    apart.innerHTML = WIN_ICON.apart;
    apart.title = "따로 뜨는 창으로 떼어 두기 (다른 세션을 함께 열 수 있습니다)";
    apart.setAttribute("aria-label", apart.title);
    apart.onclick = () => { if (state.open) openApart(state.open); };
    wrap.append(apart);
  }

  if (floating) {
    const wideBtn = h("button", "icon win-btn");
    wideBtn.type = "button";
    wideBtn.innerHTML = WIN_ICON.wide;
    wideBtn.title = "창 너비 넓게 / 기본으로 전환";
    wideBtn.setAttribute("aria-label", wideBtn.title);
    wideBtn.onclick = () => toggleWide();
    wrap.append(wideBtn);
  }
  if (floating || state.comparison || (state.embedded && canCompare)) wrap.append(minimizing());

  if (state.open && !state.edge && !state.trace?.shown && !state.fresh) {
    const termBtn = h("button", "icon win-btn win-term-btn" + (state.tab === "terminal" ? " on" : ""));
    termBtn.type = "button";
    termBtn.innerHTML = WIN_ICON.terminal;
    termBtn.title = "대화 ↔ 터미널 탭 전환 (Alt+T)";
    termBtn.setAttribute("aria-label", termBtn.title);
    termBtn.onclick = () => act.toggleTerminalTab();
    wrap.prepend(termBtn);
  }
  if (closeBtn) head.insertBefore(wrap, closeBtn);
  else head.append(wrap);
  wireDrag(head);
}

/** Record an opened session inside the bottom dock in stable order (capped at MAX_DOCK). */
export function touchDock(sessionId: string) {
  if (touring() || state.alone || !state.sessions.has(sessionId)) return;
  if (!state.docked.includes(sessionId)) {
    if (state.docked.length >= MAX_DOCK) {
      const dropAt = state.docked.findIndex((id) => id !== state.open && id !== state.comparison?.beside);
      state.docked.splice(dropAt >= 0 ? dropAt : 0, 1);
    }
    state.docked.push(sessionId);
  }
  if (!state.comparison || sessionId === state.comparison.pinned) state.minimized = false;
  syncWindowMode();
}

export function toggleWide() {
  if (effectiveMode() !== "float") return;
  const current = clampBox(box ?? defaultBox());
  const wideW = Math.min(780, Math.round(window.innerWidth * 0.7));
  const nextW = current.w > 560 ? DEFAULT_W : wideW;
  const rightEdge = current.x + current.w;
  box = clampBox({ ...current, x: Math.max(16, rightEdge - nextW), w: nextW });
  applyBox();
}

export function minimizeChat() {
  const pane = el<HTMLElement>("chat");
  if (pane.hidden) return;
  stopDictation(); // (its box is out of sight: nothing is listened for behind it)
  state.minimized = true;
  syncWindowMode();
  syncAparts(); // (windows stood side by side take the room it leaves)
  if (state.comparison?.beside && !state.comparison.besideMinimized) focusBeside();
}

export function restoreChat(id = state.open) {
  if (id && id === state.comparison?.beside) {
    focusBeside();
    return;
  }
  state.minimized = false;
  focusComparison("pinned");
  syncWindowMode();
  syncAparts();
  const pane = el<HTMLElement>("chat");
  if (state.tab === "terminal") focusTerminal(state.open);
  else {
    const area = pane.querySelector<HTMLTextAreaElement>(".composer textarea");
    if (area && area.offsetParent) area.focus();
    else {
      pane.tabIndex = -1;
      pane.focus({ preventScroll: true });
    }
  }
}

export function toggleWindowMode() {
  const next = state.windowMode === "float" ? "dock" : "float";
  state.windowMode = next;
  state.minimized = false;
  try {
    localStorage.setItem(MODE_KEY, next);
  } catch { /* storage disabled */ }
  syncWindowMode();
  act.render();
}

function focusDock(slot: number) {
  const target = state.docked[slot];
  if (!target || !state.sessions.has(target)) return;
  act.openChat(target);
  restoreChat(target);
  requestAnimationFrame(() => act.panToSession(owner(target)?.id ?? target));
}

/** Draw the bottom floating session dock for fast switching, minimizing, and restoring sessions. */
export function drawWinDock() {
  const dock = el<HTMLElement>("win-dock");
  if (!dock) return;
  if (touring() || state.alone || !state.snap) {
    dock.hidden = true;
    return;
  }
  state.docked = state.docked.filter((id) => state.sessions.has(id));
  if (!state.docked.length) {
    dock.hidden = true;
    return;
  }
  dock.hidden = false;
  dock.textContent = "";
  const showProj = many();
  state.docked.forEach((id, idx) => {
    const session = state.sessions.get(id);
    if (!session) return;
    const onRight = state.comparison?.beside === id;
    const isCurrent = onRight || (state.open === id && !el<HTMLElement>("chat").hidden);
    const isVisible = isCurrent && (onRight ? !state.comparison?.besideMinimized : !state.minimized);
    const item = h("div", "dock-item" + (isVisible ? " on" : isCurrent ? " min" : ""));
    item.title = `${session.title} (${CLIENT[session.client]})` + (hasLiveTerminal(id) || hasComparisonTerminal(id) ? " · 터미널 실행 중" : "") + ` · Alt+${idx + 1}`;
    item.dataset.session = owner(id)?.id ?? id;
    const btn = h("button", "dock-go");
    btn.type = "button";
    btn.append(h("span", "sw " + session.client));
    if (mine(session)) btn.append(h("i", "dock-dot needs", "!"));
    else if (session.activity === "waiting") btn.append(h("i", "dock-dot wait"));
    else if (session.activity === "running") btn.append(h("i", "dock-dot live"));
    const nameWrap = h("span", "dock-text");
    nameWrap.append(h("b", "", session.title));
    if (showProj) {
      const pName = session.projectId ? projName(state.snap!.projects?.find((p) => p.id === session.projectId) ?? state.snap!.project) : "";
      if (pName) nameWrap.append(h("small", "", pName));
    }
    btn.append(nameWrap);
    btn.onclick = () => {
      if (isVisible && effectiveMode() === "float") minimizeChat();
      else focusDock(idx);
    };
    const drop = h("button", "dock-x");
    drop.type = "button";
    drop.innerHTML = ICON.close;
    drop.title = "독에서 닫기";
    drop.setAttribute("aria-label", session.title + " 독에서 닫기");
    drop.onclick = (event) => {
      event.stopPropagation();
      disposeTerminalSession(id);
      disposeComparisonTerminal(id);
      state.docked = state.docked.filter((one) => one !== id);
      if (onRight) closeBeside();
      else if (state.open === id) act.closeChat();
      else drawWinDock();
    };
    item.append(btn, drop);
    dock.append(item);
  });
}

export function initWindow() {
  try {
    const saved = localStorage.getItem(MODE_KEY);
    if (saved === "dock" || saved === "float") state.windowMode = saved;
  } catch { /* storage disabled */ }

  if (!wired) {
    wired = true;
    initComparison(focusDock);
    window.addEventListener("resize", () => syncWindowMode());
    window.addEventListener("keydown", (event) => {
      if (touring() || state.alone) return;
      const slot = dockSlot(event);
      if (slot !== undefined) {
        if (state.docked[slot]) {
          event.preventDefault();
          focusDock(slot);
        }
        return;
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && (event.code === "KeyT" || event.key === "t" || event.key === "T")) {
        if (state.open) {
          event.preventDefault();
          act.toggleTerminalTab();
        }
        return;
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && (event.code === "KeyN" || event.key === "n" || event.key === "N")) {
        const needBtn = document.querySelector<HTMLButtonElement>("#hub-bar .hub-need:not(:disabled)");
        if (needBtn) {
          event.preventDefault();
          needBtn.click();
        }
      }
    });
  }
  syncWindowMode();
}
