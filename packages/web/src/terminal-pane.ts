// Real-time interactive PTY terminal tab inside the floating session window using xterm.js + FitAddon.
// Preserves per-session terminal instances and WebSocket PTY connections across tab switches, session switches,
// and floating window minimize/restore, while keeping one-click CLI resume and output capture into the chat composer.
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import type { Session } from "../../core/src/model.ts";
import { dockSlot } from "./comparison-bridge.ts";
import { CLIENT, h, ICON, post, projectOf, state } from "./state.ts";

interface PtySummaryResponse {
  id: string;
  sessionId: string | null;
  cwd: string;
  cols: number;
  rows: number;
  mode: "pty" | "pipe";
  alive: boolean;
  exitCode: number | null;
  exitSignal: string | null;
  reused?: boolean;
}

interface PtyView {
  sessionId: string;
  cwd: string;
  term: Terminal;
  fit: FitAddon;
  hostEl: HTMLElement;
  stageEl: HTMLElement | null;
  statusEl: HTMLElement | null;
  toggleBtn: HTMLButtonElement | null;
  opened: boolean;
  ptyId: string | null;
  hydratedPtyId: string | null;
  alive: boolean;
  mode: "pty" | "pipe";
  exitCode: number | null;
  ws: WebSocket | null;
  connecting: Promise<void> | null;
  observer: ResizeObserver | null;
  fitFrame: number;
}

const viewsBySession = new Map<string, PtyView>();
const QUICK_COMMANDS = ["git status -sb", "git diff --stat", "git log -n 5 --oneline"];

const shellQuote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
const shortCwd = (cwd: string) => cwd.replace(/^\/(?:Users|home)\/[^/]+/, "~");

const XTERM_THEME = {
  background: "#12151C",
  foreground: "#E6EAF2",
  cursor: "#7CC4FF",
  cursorAccent: "#12151C",
  selectionBackground: "rgba(124, 196, 255, 0.28)",
  black: "#1D222D",
  red: "#FF7B72",
  green: "#56D364",
  yellow: "#E3B341",
  blue: "#79C0FF",
  magenta: "#D2A8FF",
  cyan: "#56D4DD",
  white: "#D0D7DE",
  brightBlack: "#6E7681",
  brightRed: "#FFA198",
  brightGreen: "#7EE787",
  brightYellow: "#F2CC60",
  brightBlue: "#A5D6FF",
  brightMagenta: "#E2C5FF",
  brightCyan: "#76E3EA",
  brightWhite: "#F0F6FC",
};

export function resumePreview(session: Pick<Session, "id" | "client" | "cwd">): { cli: string | null; full: string } {
  const qCwd = shellQuote(session.cwd);
  if (session.client === "claude") {
    const cli = "claude --resume " + shellQuote(session.id);
    return { cli, full: "cd " + qCwd + " && " + cli };
  }
  if (session.client === "codex") {
    const cli = "codex resume " + shellQuote(session.id);
    return { cli, full: "cd " + qCwd + " && " + cli };
  }
  if (session.client === "gemini") {
    const cli = "gemini --resume " + shellQuote(session.id);
    return { cli, full: "cd " + qCwd + " && " + cli };
  }
  if (session.client === "agy") {
    return { cli: "agy", full: "cd " + qCwd + " && agy" };
  }
  return { cli: null, full: "cd " + qCwd };
}

function recentBufferText(term: Terminal, maxLines = 60, maxChars = 6000): string {
  const buf = term.buffer.active;
  const end = buf.length;
  const start = Math.max(0, end - maxLines);
  const lines: string[] = [];
  for (let i = start; i < end; i += 1) {
    lines.push(buf.getLine(i)?.translateToString(true) ?? "");
  }
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  while (lines.length && !lines[0].trim()) lines.shift();
  const joined = lines.join("\n");
  return joined.length > maxChars ? "… (앞부분 생략)\n" + joined.slice(-maxChars) : joined;
}

function capturedText(term: Terminal): string {
  if (term.hasSelection()) {
    const sel = term.getSelection();
    if (sel.trim()) return sel;
  }
  return recentBufferText(term, 60, 6000);
}

function syncTabIndicator(sessionId: string) {
  if (state.open !== sessionId) return;
  const chat = document.getElementById("chat");
  const termTab = chat?.querySelector<HTMLElement>(":scope > .tabs > .tab.t-terminal");
  if (!termTab) return;
  const alive = hasLiveTerminal(sessionId);
  const existing = termTab.querySelector(".tab-live");
  if (alive && !existing) {
    const dot = h("i", "tab-live");
    dot.setAttribute("aria-label", "실행 중");
    termTab.append(dot);
  } else if (!alive && existing) {
    existing.remove();
  }
}

function updateViewChrome(view: PtyView) {
  if (view.statusEl) {
    view.statusEl.className = "term-status";
    if (view.alive) {
      if (!view.ws && !view.connecting) {
        view.statusEl.classList.add("pipe");
        view.statusEl.textContent = "연결 끊김";
      } else {
        view.statusEl.classList.add(view.mode === "pty" ? "live" : "pipe");
        view.statusEl.textContent = view.mode === "pty" ? "PTY 실행 중" : "기본 셸";
      }
    } else if (view.exitCode !== null) {
      view.statusEl.classList.add("exited");
      view.statusEl.textContent = "종료 " + String(view.exitCode);
    } else if (view.connecting) {
      view.statusEl.textContent = "연결 중…";
    } else {
      view.statusEl.classList.add("exited");
      view.statusEl.textContent = "대기";
    }
  }
  if (view.toggleBtn) {
    view.toggleBtn.textContent = view.alive ? "종료" : "새 셸 시작";
    view.toggleBtn.title = view.alive ? "실행 중인 터미널 셸을 종료합니다" : "이 폴더에서 새 대화형 셸을 시작합니다";
  }
  syncTabIndicator(view.sessionId);
}

function syncPtySize(view: PtyView) {
  if (!view.alive || !view.ptyId) return;
  const cols = view.term.cols;
  const rows = view.term.rows;
  if (view.ws && view.ws.readyState === WebSocket.OPEN) {
    view.ws.send(JSON.stringify({ t: "resize", c: cols, r: rows }));
  } else {
    void post("/api/pty/resize", { id: view.ptyId, cols, rows }).catch(() => {});
  }
}

function fitView(view: PtyView) {
  if (!view.opened || !view.stageEl || !view.stageEl.isConnected) return;
  const rect = view.stageEl.getBoundingClientRect();
  if (rect.width <= 40 || rect.height <= 40) return;
  const prevCols = view.term.cols;
  const prevRows = view.term.rows;
  try {
    view.fit.fit();
  } catch {
    return;
  }
  if (view.term.cols !== prevCols || view.term.rows !== prevRows) {
    syncPtySize(view);
  }
}

function scheduleFit(view: PtyView) {
  if (view.fitFrame) cancelAnimationFrame(view.fitFrame);
  view.fitFrame = requestAnimationFrame(() => {
    view.fitFrame = 0;
    fitView(view);
  });
}

function openSocket(view: PtyView, ptyId: string) {
  try { view.ws?.close(); } catch { /* ignore */ }
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(`${proto}//${location.host}/api/pty/ws?id=${encodeURIComponent(ptyId)}`);
  ws.binaryType = "arraybuffer";
  view.ws = ws;
  const decoder = new TextDecoder();

  ws.onopen = () => {
    syncPtySize(view);
    updateViewChrome(view);
  };

  ws.onmessage = (event) => {
    if (view.ws !== ws) return;
    if (event.data instanceof ArrayBuffer) {
      const text = decoder.decode(new Uint8Array(event.data), { stream: true });
      if (text) view.term.write(text);
      return;
    }
    if (typeof event.data === "string") {
      try {
        const msg = JSON.parse(event.data);
        if (msg?.t === "ready" && msg.pty) {
          if (view.hydratedPtyId === ptyId) view.term.reset();
          view.hydratedPtyId = ptyId;
          view.alive = Boolean(msg.pty.alive);
          view.mode = msg.pty.mode === "pipe" ? "pipe" : "pty";
          view.exitCode = msg.pty.exitCode ?? null;
          updateViewChrome(view);
          syncPtySize(view);
        } else if (msg?.t === "exit") {
          const tail = decoder.decode();
          if (tail) view.term.write(tail);
          view.alive = false;
          view.exitCode = typeof msg.code === "number" ? msg.code : 0;
          view.term.write("\r\n\x1b[90m[프로세스 종료: " + String(view.exitCode) + "]\x1b[0m\r\n");
          updateViewChrome(view);
        }
      } catch { /* ignore */ }
    }
  };

  ws.onerror = () => {
    if (view.ws !== ws) return;
    updateViewChrome(view);
  };

  ws.onclose = () => {
    if (view.ws !== ws) return;
    view.ws = null;
    updateViewChrome(view);
  };
}

async function ensureConnected(view: PtyView, opts?: { reuse?: boolean; initialCommand?: string | null }): Promise<void> {
  if (view.connecting) return view.connecting;
  if (opts?.reuse !== false && view.alive && view.ptyId && view.ws && view.ws.readyState <= WebSocket.OPEN) {
    return;
  }
  view.connecting = (async () => {
    updateViewChrome(view);
    const cols = view.opened && view.term.cols >= 20 ? view.term.cols : 90;
    const rows = view.opened && view.term.rows >= 5 ? view.term.rows : 24;
    try {
      const res = await post<PtySummaryResponse>("/api/pty", {
        session: view.sessionId,
        cwd: view.cwd,
        cols,
        rows,
        reuse: opts?.reuse !== false,
        ...(opts?.initialCommand ? { command: opts.initialCommand } : {}),
      });
      if (view.ptyId && view.ptyId !== res.id && !res.reused) {
        view.term.write("\r\n\x1b[90m── 새 셸 ──\x1b[0m\r\n");
      }
      view.ptyId = res.id;
      view.mode = res.mode;
      view.alive = res.alive;
      view.exitCode = res.exitCode;
      updateViewChrome(view);
      openSocket(view, res.id);
    } catch (error) {
      view.alive = false;
      view.term.write("\r\n\x1b[31m[터미널을 열지 못했습니다: " + (error instanceof Error ? error.message : String(error)) + "]\x1b[0m\r\n");
      updateViewChrome(view);
    } finally {
      view.connecting = null;
      updateViewChrome(view);
    }
  })();
  return view.connecting;
}

async function sendToPty(view: PtyView, text: string) {
  if (!view.alive || !view.ptyId || !view.ws || view.ws.readyState !== WebSocket.OPEN) {
    if (view.alive && view.ptyId && (!view.ws || view.ws.readyState > WebSocket.OPEN)) {
      openSocket(view, view.ptyId);
    } else {
      await ensureConnected(view, { reuse: false, initialCommand: text.replace(/[\r\n]+$/, "") });
      view.term.focus();
      return;
    }
  }
  if (view.ws?.readyState === WebSocket.OPEN) {
    view.ws.send(JSON.stringify({ t: "in", d: text }));
  } else {
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && view.ws && view.ws.readyState === WebSocket.CONNECTING) {
      await new Promise((r) => setTimeout(r, 30));
    }
    if (view.ws?.readyState === WebSocket.OPEN) view.ws.send(JSON.stringify({ t: "in", d: text }));
  }
  view.term.focus();
}

function getOrCreateView(session: Session): PtyView {
  const existing = viewsBySession.get(session.id);
  if (existing && existing.cwd === session.cwd) return existing;
  if (existing) disposeTerminalSession(session.id);

  const term = new Terminal({
    cursorBlink: true,
    cursorStyle: "bar",
    fontSize: 12.5,
    lineHeight: 1.38,
    fontFamily: 'ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace',
    scrollback: 5000,
    macOptionIsMeta: false,
    theme: XTERM_THEME,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);

  const hostEl = h("div", "term-host");
  const view: PtyView = {
    sessionId: session.id,
    cwd: session.cwd,
    term,
    fit,
    hostEl,
    stageEl: null,
    statusEl: null,
    toggleBtn: null,
    opened: false,
    ptyId: null,
    hydratedPtyId: null,
    alive: false,
    mode: "pty",
    exitCode: null,
    ws: null,
    connecting: null,
    observer: null,
    fitFrame: 0,
  };

  term.attachCustomKeyEventHandler((event) => {
    if (event.type !== "keydown") return true;
    if (event.altKey && !event.ctrlKey && !event.metaKey) {
      if (dockSlot(event) !== undefined || event.code === "KeyT" || event.code === "KeyN" || /^[tn]$/i.test(event.key)) {
        return false;
      }
    }
    if (event.metaKey && !event.ctrlKey && !event.altKey) {
      const k = event.key.toLowerCase();
      if (k === "c" && term.hasSelection()) return false;
      if (k === "v") return false;
    }
    return true;
  });

  term.onData((data) => {
    if (view.ws?.readyState === WebSocket.OPEN) {
      view.ws.send(JSON.stringify({ t: "in", d: data }));
    }
  });

  viewsBySession.set(session.id, view);
  return view;
}

/** Whether `sessionId` currently owns a live PTY process in this tab. */
export function hasLiveTerminal(sessionId: string): boolean {
  return Boolean(viewsBySession.get(sessionId)?.alive);
}

/** Fit and focus the active session's xterm instance if mounted cleanly. */
export function focusTerminal(sessionId: string | null) {
  if (!sessionId) return;
  const view = viewsBySession.get(sessionId);
  if (!view) return;
  requestAnimationFrame(() => {
    fitView(view);
    view.term.focus();
  });
}

/** Terminate the PTY and release all DOM/WebSocket resources for `sessionId`. */
export function disposeTerminalSession(sessionId: string) {
  const view = viewsBySession.get(sessionId);
  if (!view) return;
  if (view.fitFrame) cancelAnimationFrame(view.fitFrame);
  view.observer?.disconnect();
  view.observer = null;
  try { view.ws?.close(); } catch { /* ignore */ }
  view.ws = null;
  if (view.ptyId && view.alive) {
    void post("/api/pty/close", { id: view.ptyId }).catch(() => {});
  }
  view.alive = false;
  try { view.term.dispose(); } catch { /* ignore */ }
  viewsBySession.delete(sessionId);
  syncTabIndicator(sessionId);
}

/** Release local xterm/WebSocket views without closing the server PTY, so another pane can reattach cleanly. */
export function detachAllTerminals() {
  for (const [sessionId, view] of [...viewsBySession]) {
    if (view.fitFrame) cancelAnimationFrame(view.fitFrame);
    view.observer?.disconnect();
    view.observer = null;
    try { view.ws?.close(); } catch { /* ignore */ }
    view.ws = null;
    try { view.term.dispose(); } catch { /* ignore */ }
    viewsBySession.delete(sessionId);
    syncTabIndicator(sessionId);
  }
}

/** Render the interactive xterm.js + PTY terminal tab inside `#chat > .term-pane`. */
export function drawTerminalPane(container: HTMLElement, session: Session, onAttach: (snippet: string) => void) {
  const view = getOrCreateView(session);
  if (container.dataset.session === session.id && view.stageEl && container.contains(view.stageEl) && view.hostEl.isConnected) {
    updateViewChrome(view);
    scheduleFit(view);
    return;
  }

  container.dataset.session = session.id;
  container.textContent = "";

  const header = h("div", "term-native");
  const info = h("div", "term-info");
  const cwdRow = h("div", "term-cwd");
  cwdRow.innerHTML = ICON.branch;
  cwdRow.append(h("code", "", shortCwd(session.cwd)));
  const statusEl = h("span", "term-status");
  view.statusEl = statusEl;
  cwdRow.append(statusEl);
  cwdRow.title = session.cwd;

  const resume = resumePreview(session);
  const cliLine = h("div", "term-cli", resume.cli ? resume.cli : CLIENT[session.client] + " 세션 (작업 폴더 셸)");
  info.append(cwdRow, cliLine);

  const actions = h("div", "term-native-acts");
  if (resume.cli) {
    const resumeBtn = h("button", "term-btn primary", "여기서 CLI 재개");
    resumeBtn.type = "button";
    resumeBtn.title = "내장 PTY 터미널에서 " + resume.cli + " 를 바로 실행합니다";
    resumeBtn.onclick = () => void sendToPty(view, resume.cli + "\r");
    actions.append(resumeBtn);
  }

  const openBtn = h("button", "term-btn" + (resume.cli ? "" : " primary"), "외부 터미널");
  openBtn.type = "button";
  openBtn.title = "macOS Terminal.app에서 이 세션 폴더를 열고 CLI를 재개합니다";
  openBtn.onclick = async () => {
    openBtn.disabled = true;
    const prevLabel = "외부 터미널";
    try {
      const res = await post<{ opened: boolean; app: string; command: string }>("/api/terminal/open", {
        session: session.id,
        project: projectOf(session.id)?.id ?? state.snap?.project.id,
        cwd: session.cwd,
        resume: true,
      });
      if (res.opened) {
        openBtn.textContent = res.app + "에서 열림";
      } else {
        await navigator.clipboard?.writeText(res.command).catch(() => {});
        openBtn.textContent = "명령 복사됨";
      }
    } catch {
      await navigator.clipboard?.writeText(resume.full).catch(() => {});
      openBtn.textContent = "명령 복사됨";
    }
    window.setTimeout(() => {
      openBtn.disabled = false;
      openBtn.textContent = prevLabel;
    }, 1800);
  };

  const copyCmdBtn = h("button", "term-btn", "명령 복사");
  copyCmdBtn.type = "button";
  copyCmdBtn.title = resume.full;
  copyCmdBtn.onclick = () => {
    void navigator.clipboard?.writeText(resume.full).then(() => {
      copyCmdBtn.textContent = "복사됨";
      window.setTimeout(() => { copyCmdBtn.textContent = "명령 복사"; }, 1200);
    }).catch(() => {});
  };
  actions.append(openBtn, copyCmdBtn);
  header.append(info, actions);

  const quicks = h("div", "term-quicks");
  for (const cmd of QUICK_COMMANDS) {
    const chip = h("button", "term-quick", cmd);
    chip.type = "button";
    chip.onclick = () => void sendToPty(view, cmd + "\r");
    quicks.append(chip);
  }

  const attachBtn = h("button", "term-quick accent push-right", "입력칸에 붙이기");
  attachBtn.type = "button";
  attachBtn.title = "선택한 영역(없으면 최근 출력)을 대화 입력칸에 바로 붙입니다";
  attachBtn.onclick = () => {
    const text = capturedText(view.term);
    if (!text.trim()) return;
    onAttach("```\n" + text.trimEnd() + "\n```");
  };

  const copyOutBtn = h("button", "term-quick", "복사");
  copyOutBtn.type = "button";
  copyOutBtn.title = "선택한 영역 또는 최근 터미널 출력을 복사합니다";
  copyOutBtn.onclick = () => {
    const text = capturedText(view.term);
    if (!text.trim()) return;
    void navigator.clipboard?.writeText(text).then(() => {
      copyOutBtn.textContent = "복사됨";
      window.setTimeout(() => { copyOutBtn.textContent = "복사"; }, 1200);
    }).catch(() => {});
  };

  const clearBtn = h("button", "term-quick muted", "지우기");
  clearBtn.type = "button";
  clearBtn.onclick = () => {
    view.term.clear();
    view.term.focus();
  };

  const toggleBtn = h("button", "term-quick muted", "종료");
  toggleBtn.type = "button";
  view.toggleBtn = toggleBtn;
  toggleBtn.onclick = () => {
    if (view.alive && view.ptyId) {
      void post("/api/pty/close", { id: view.ptyId }).catch(() => {});
    } else {
      void ensureConnected(view, { reuse: false }).then(() => focusTerminal(session.id));
    }
  };

  quicks.append(attachBtn, copyOutBtn, clearBtn, toggleBtn);

  const stage = h("div", "term-stage");
  view.stageEl = stage;
  stage.append(view.hostEl);

  container.append(header, quicks, stage);

  if (!view.opened) {
    view.term.open(view.hostEl);
    view.opened = true;
  } else {
    view.term.refresh(0, Math.max(0, view.term.rows - 1));
  }

  view.observer?.disconnect();
  const observer = new ResizeObserver(() => scheduleFit(view));
  observer.observe(stage);
  view.observer = observer;

  updateViewChrome(view);

  requestAnimationFrame(() => {
    fitView(view);
    void ensureConnected(view, { reuse: true }).then(() => {
      fitView(view);
    });
  });
}
