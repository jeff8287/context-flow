// Built-in workspace shell & native CLI terminal bridge inside the floating session window.
// Lets users run commands directly in the active session's folder, stream output over SSE,
// paste outputs into the chat composer, or launch the session in macOS Terminal / iTerm.
import type { Session } from "../../core/src/model.ts";
import { h, ICON, post, projectOf, state } from "./state.ts";

interface ShellRun {
  key: string;
  id: string | null;
  command: string;
  output: string;
  done: boolean;
  code: number | null;
  ms: number | null;
  source?: EventSource;
}

const runsBySession = new Map<string, ShellRun[]>();
const historyBySession = new Map<string, string[]>();
const QUICK_COMMANDS = ["git status -sb", "git diff --stat", "git log -n 5 --oneline"];

const shellQuote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
const shortCwd = (cwd: string) => cwd.replace(/^\/(?:Users|home)\/[^/]+/, "~");

function resumePreview(session: Session): { cli: string | null; full: string } {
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

function activePaneIfVisible(sessionId: string): HTMLElement | null {
  if (state.open !== sessionId || state.tab !== "terminal") return null;
  const chat = document.getElementById("chat");
  if (!chat || chat.hidden) return null;
  return chat.querySelector<HTMLElement>(":scope > .term-pane");
}

function renderRuns(logBox: HTMLElement, session: Session, onAttach: (snippet: string) => void) {
  const runs = runsBySession.get(session.id) ?? [];
  logBox.textContent = "";
  if (!runs.length) {
    const tip = h("div", "term-empty", "이 세션의 작업 폴더에서 셸 명령을 바로 실행하거나 위 버튼으로 터미널 앱에서 이어 씁니다.");
    logBox.append(tip);
    return;
  }
  for (const run of runs) {
    const block = h("div", "term-run " + (run.done ? (run.code === 0 ? "ok" : "fail") : "running"));
    const top = h("div", "term-run-head");
    top.append(h("code", "term-cmd", "$ " + run.command));
    const right = h("div", "term-run-acts");
    const metaText = run.done
      ? (run.code === 0 ? "완료" : "종료 " + String(run.code ?? "")) + (run.ms !== null ? " · " + run.ms + "ms" : "")
      : "실행 중…";
    right.append(h("span", "term-stat", metaText));
    if (!run.done && run.id) {
      const stopBtn = h("button", "term-mini stop", "중지");
      stopBtn.type = "button";
      stopBtn.onclick = () => void post("/api/shell/stop", { id: run.id }).catch(() => {});
      right.append(stopBtn);
    } else if (run.output.trim()) {
      const attachBtn = h("button", "term-mini", "입력칸에 붙이기");
      attachBtn.type = "button";
      attachBtn.title = "이 명령과 출력을 대화 입력칸에 바로 붙입니다";
      attachBtn.onclick = () => {
        const clipped = run.output.length > 6000 ? run.output.slice(0, 6000) + "\n… (줄임)" : run.output;
        onAttach("```\n$ " + run.command + "\n" + clipped.trimEnd() + "\n```");
      };
      const copyBtn = h("button", "term-mini", "복사");
      copyBtn.type = "button";
      copyBtn.onclick = () => {
        void navigator.clipboard?.writeText(run.output).then(() => {
          copyBtn.textContent = "복사됨";
          window.setTimeout(() => { copyBtn.textContent = "복사"; }, 1200);
        }).catch(() => {});
      };
      right.append(attachBtn, copyBtn);
    }
    top.append(right);
    const out = h("pre", "term-out", run.output || (run.done ? "(출력 없음)" : ""));
    block.append(top, out);
    logBox.append(block);
  }
  logBox.scrollTop = logBox.scrollHeight;
}

async function runCommand(session: Session, command: string, onAttach: (snippet: string) => void) {
  const clean = command.trim();
  if (!clean) return;
  const hist = historyBySession.get(session.id) ?? [];
  if (hist.at(-1) !== clean) hist.push(clean);
  if (hist.length > 30) hist.shift();
  historyBySession.set(session.id, hist);

  const runs = runsBySession.get(session.id) ?? [];
  const run: ShellRun = {
    key: Math.random().toString(36).slice(2, 10),
    id: null,
    command: clean,
    output: "",
    done: false,
    code: null,
    ms: null,
  };
  runs.push(run);
  if (runs.length > 15) {
    const dropped = runs.shift();
    dropped?.source?.close();
  }
  runsBySession.set(session.id, runs);

  const refresh = () => {
    const pane = activePaneIfVisible(session.id);
    const log = pane?.querySelector<HTMLElement>(".term-log");
    if (log) renderRuns(log, session, onAttach);
  };
  refresh();

  try {
    const started = await post<{ id: string; cwd: string; command: string }>("/api/shell", {
      cwd: session.cwd,
      command: clean,
    });
    run.id = started.id;
    refresh();
    const source = new EventSource("/api/shell/stream?id=" + encodeURIComponent(started.id));
    run.source = source;
    source.onmessage = (message) => {
      let ev: { t?: string; text?: string; code?: number | null; ms?: number };
      try {
        ev = JSON.parse(message.data);
      } catch {
        return;
      }
      if (ev.t === "out" && typeof ev.text === "string") {
        run.output += ev.text;
        refresh();
      } else if (ev.t === "done") {
        run.done = true;
        run.code = ev.code ?? null;
        run.ms = ev.ms ?? null;
        source.close();
        run.source = undefined;
        refresh();
      }
    };
    source.onerror = () => {
      if (!run.done) {
        run.done = true;
        if (!run.output) run.output = "실행 스트림 연결이 끊겼습니다.";
        run.code = run.code ?? 1;
      }
      source.close();
      run.source = undefined;
      refresh();
    };
  } catch (error) {
    run.done = true;
    run.code = 1;
    run.output = "실행하지 못했습니다: " + (error instanceof Error ? error.message : String(error));
    refresh();
  }
}

/** Render the workspace shell & CLI launcher inside #chat > .term-pane. */
export function drawTerminalPane(container: HTMLElement, session: Session, onAttach: (snippet: string) => void) {
  container.textContent = "";

  const header = h("div", "term-native");
  const info = h("div", "term-info");
  const cwdRow = h("div", "term-cwd");
  cwdRow.innerHTML = ICON.branch;
  cwdRow.append(h("code", "", shortCwd(session.cwd)));
  cwdRow.title = session.cwd;
  const resume = resumePreview(session);
  const cliLine = h("div", "term-cli", resume.cli ? resume.cli : "Gemini 앱 세션 (터미널은 폴더로 엽니다)");
  info.append(cwdRow, cliLine);

  const actions = h("div", "term-native-acts");
  const openBtn = h("button", "term-btn primary", "터미널 앱으로 열기");
  openBtn.type = "button";
  openBtn.title = "macOS Terminal.app에서 이 세션 폴더를 열고 CLI를 재개합니다";
  openBtn.onclick = async () => {
    openBtn.disabled = true;
    try {
      const res = await post<{ opened: boolean; app: string; command: string }>("/api/terminal/open", {
        session: session.id,
        project: projectOf(session.id)?.id ?? state.snap?.project.id,
        cwd: session.cwd,
        resume: true,
      });
      if (res.opened) {
        openBtn.textContent = res.app + "에서 열었습니다";
      } else {
        await navigator.clipboard?.writeText(res.command).catch(() => {});
        openBtn.textContent = "명령을 복사했습니다";
      }
    } catch {
      await navigator.clipboard?.writeText(resume.full).catch(() => {});
      openBtn.textContent = "명령을 복사했습니다";
    }
    window.setTimeout(() => {
      openBtn.disabled = false;
      openBtn.textContent = "터미널 앱으로 열기";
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
    chip.onclick = () => void runCommand(session, cmd, onAttach);
    quicks.append(chip);
  }
  const clearBtn = h("button", "term-quick muted", "지우기");
  clearBtn.type = "button";
  clearBtn.onclick = () => {
    const runs = runsBySession.get(session.id) ?? [];
    for (const run of runs) run.source?.close();
    runsBySession.set(session.id, []);
    renderRuns(logBox, session, onAttach);
  };
  quicks.append(clearBtn);

  const logBox = h("div", "term-log");
  renderRuns(logBox, session, onAttach);

  const form = h("form", "term-form");
  const promptMark = h("span", "term-dollar", "$");
  const input = h("input", "");
  input.type = "text";
  input.placeholder = "이 폴더에서 실행할 셸 명령 (예: npm test, git status)";
  input.setAttribute("aria-label", "셸 명령");
  input.autocomplete = "off";
  input.spellcheck = false;
  let histPos = -1;
  input.onkeydown = (event) => {
    const hist = historyBySession.get(session.id) ?? [];
    if (!hist.length) return;
    if (event.key === "ArrowUp") {
      event.preventDefault();
      histPos = histPos < 0 ? hist.length - 1 : Math.max(0, histPos - 1);
      input.value = hist[histPos] ?? "";
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      if (histPos < 0) return;
      histPos += 1;
      input.value = histPos >= hist.length ? (histPos = -1, "") : hist[histPos] ?? "";
    }
  };
  const submitBtn = h("button", "term-send", "실행");
  submitBtn.type = "submit";
  form.append(promptMark, input, submitBtn);
  form.onsubmit = (event) => {
    event.preventDefault();
    const cmd = input.value;
    if (!cmd.trim()) return;
    input.value = "";
    histPos = -1;
    void runCommand(session, cmd, onAttach);
  };

  container.append(header, quicks, logBox, form);
}
