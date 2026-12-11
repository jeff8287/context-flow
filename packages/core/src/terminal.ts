// Interactive workspace shell jobs and native external terminal launcher for Context Flow's web command hub.
// All shell commands are restricted to directories inside registered Context Flow projects (allowedCwd).
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import type { Project, Session } from "./model.ts";
import { under } from "./util.ts";
import { ofProject } from "./worktrees.ts";

export type ShellEvent =
  | { t: "out"; stream: "stdout" | "stderr"; text: string }
  | { t: "done"; code: number | null; signal: string | null; ms: number };

export interface ShellJob {
  readonly id: string;
  readonly cwd: string;
  readonly command: string;
  readonly startedAt: number;
  readonly events: ShellEvent[];
  readonly done: boolean;
  readonly code: number | null;
  listen(hear: (event: ShellEvent) => void): () => void;
  stop(): boolean;
}

const MAX_BYTES = 256 * 1024;
const SHELL_TIMEOUT_MS = 120_000;
const KEEP_FINISHED_MS = 600_000;

/** Quote a path or session id safely for POSIX single-quoted shell arguments. */
export function shellQuote(arg: string): string {
  return "'" + String(arg).replace(/'/g, "'\\''") + "'";
}

/** Resolve and verify that askedCwd is an existing directory belonging to one of the known Context Flow projects. */
export function allowedCwd(askedCwd: string, projects: Project[]): string | null {
  if (!askedCwd || !projects.length) return null;
  let real: string;
  try {
    real = realpathSync.native(askedCwd);
    if (!statSync(real).isDirectory()) return null;
  } catch {
    return null;
  }
  const ok = projects.some((project) => {
    if (ofProject(real, project)) return true;
    return project.roots.some((root) => {
      try {
        return under(real, realpathSync.native(root));
      } catch {
        return under(real, root);
      }
    });
  });
  return ok ? real : null;
}

/** Compute the safe CLI command to resume (or open in) a session inside its workspace folder. */
export function resumeCommandOf(session: Pick<Session, "id" | "client" | "cwd">): { command: string | null; full: string; resumable: boolean } {
  const cwdPrefix = "cd " + shellQuote(session.cwd);
  let command: string | null = null;
  if (session.client === "claude") command = "claude --resume " + shellQuote(session.id);
  else if (session.client === "codex") command = "codex resume " + shellQuote(session.id);
  else if (session.client === "gemini") command = "gemini --resume " + shellQuote(session.id);
  else if (session.client === "agy") command = "agy";
  return {
    command,
    full: command ? cwdPrefix + " && " + command : cwdPrefix,
    resumable: Boolean(command),
  };
}

/** Manage bounded interactive shell executions inside registered project folders. */
export function createShellManager() {
  const jobs = new Map<string, {
    id: string;
    cwd: string;
    command: string;
    startedAt: number;
    events: ShellEvent[];
    done: boolean;
    code: number | null;
    listeners: Set<(event: ShellEvent) => void>;
    stop: () => boolean;
  }>();

  const prune = (now: number) => {
    for (const [id, job] of jobs) {
      if (job.done && now - job.startedAt > KEEP_FINISHED_MS) jobs.delete(id);
    }
  };

  const start = (cwd: string, command: string): ShellJob => {
    const now = Date.now();
    prune(now);
    const id = randomUUID().replace(/-/g, "").slice(0, 12);
    const listeners = new Set<(event: ShellEvent) => void>();
    const events: ShellEvent[] = [];
    let totalBytes = 0;
    let truncated = false;
    let forceTimer: ReturnType<typeof setTimeout> | null = null;

    const job = {
      id,
      cwd,
      command,
      startedAt: now,
      events,
      done: false,
      code: null as number | null,
      listeners,
      stop: () => {
        if (job.done) return false;
        try {
          child.kill("SIGTERM");
        } catch {
          return false;
        }
        if (!forceTimer) {
          forceTimer = setTimeout(() => {
            if (!job.done) {
              try { child.kill("SIGKILL"); } catch { /* already exited */ }
            }
          }, 1500);
          forceTimer.unref();
        }
        return true;
      },
    };
    jobs.set(id, job);

    const emit = (event: ShellEvent) => {
      events.push(event);
      for (const listener of [...listeners]) listener(event);
    };

    const shellBin = process.env.SHELL || "/bin/zsh";
    const child = spawn(shellBin, ["-lc", command], {
      cwd,
      env: { ...process.env, TERM: "dumb", NO_COLOR: "1", FORCE_COLOR: "0", PAGER: "cat", GIT_PAGER: "cat" },
      stdio: ["ignore", "pipe", "pipe"],
    });

    const timeout = setTimeout(() => {
      if (!job.done) {
        if (!truncated) {
          emit({ t: "out", stream: "stderr", text: "\n[시간 초과(120초)로 실행을 중지합니다]\n" });
          truncated = true;
        }
        job.stop();
      }
    }, SHELL_TIMEOUT_MS);
    timeout.unref();

    const pushChunk = (stream: "stdout" | "stderr", chunk: Buffer | string) => {
      if (truncated || job.done) return;
      const text = String(chunk);
      const bytes = Buffer.byteLength(text);
      if (totalBytes + bytes > MAX_BYTES) {
        const room = Math.max(0, MAX_BYTES - totalBytes);
        const kept = room > 0 ? Buffer.from(text).subarray(0, room).toString("utf8") : "";
        emit({ t: "out", stream, text: kept + "\n… (출력이 길어 뒤를 줄였습니다)\n" });
        totalBytes = MAX_BYTES;
        truncated = true;
        return;
      }
      totalBytes += bytes;
      emit({ t: "out", stream, text });
    };

    child.stdout?.on("data", (chunk: Buffer) => pushChunk("stdout", chunk));
    child.stderr?.on("data", (chunk: Buffer) => pushChunk("stderr", chunk));

    const finish = (code: number | null, signal: string | null) => {
      if (job.done) return;
      clearTimeout(timeout);
      if (forceTimer) clearTimeout(forceTimer);
      job.done = true;
      job.code = code;
      emit({ t: "done", code, signal, ms: Date.now() - job.startedAt });
    };

    child.on("error", (error) => {
      pushChunk("stderr", error.message + "\n");
      finish(1, null);
    });
    child.on("close", (code, signal) => finish(code, signal));

    return {
      get id() { return job.id; },
      get cwd() { return job.cwd; },
      get command() { return job.command; },
      get startedAt() { return job.startedAt; },
      get events() { return job.events; },
      get done() { return job.done; },
      get code() { return job.code; },
      listen(hear) {
        listeners.add(hear);
        return () => listeners.delete(hear);
      },
      stop: job.stop,
    };
  };

  const get = (id: string): ShellJob | undefined => {
    const job = jobs.get(id);
    if (!job) return undefined;
    return {
      get id() { return job.id; },
      get cwd() { return job.cwd; },
      get command() { return job.command; },
      get startedAt() { return job.startedAt; },
      get events() { return job.events; },
      get done() { return job.done; },
      get code() { return job.code; },
      listen(hear) {
        job.listeners.add(hear);
        return () => job.listeners.delete(hear);
      },
      stop: job.stop,
    };
  };

  const stop = (id: string) => jobs.get(id)?.stop() ?? false;
  const closeAll = () => {
    for (const job of jobs.values()) if (!job.done) job.stop();
  };

  return { start, get, stop, closeAll };
}

/** Open macOS Terminal.app or iTerm.app in the given workspace directory, optionally running a resume command. */
export async function openExternalTerminal(opts: { cwd: string; command?: string | null; app?: "terminal" | "iterm" }): Promise<{ opened: boolean; app: string; command: string; note?: string }> {
  const fullCmd = "cd " + shellQuote(opts.cwd) + (opts.command ? " && " + opts.command : "");
  if (process.platform !== "darwin" || process.env.CONTEXT_FLOW_NO_OSASCRIPT === "1") {
    return { opened: false, app: "clipboard", command: fullCmd, note: "명령을 복사해 터미널에서 실행해 주세요" };
  }
  const useIterm = opts.app === "iterm" && existsSync("/Applications/iTerm.app");
  const script = useIterm
    ? 'on run argv\ntell application "iTerm"\nactivate\nif (count of windows) = 0 then\ncreate window with default profile\nelse\ntell current window to create tab with default profile\nend if\ntell current session of current window to write text (item 1 of argv)\nend tell\nend run'
    : 'on run argv\ntell application "Terminal"\nactivate\ndo script (item 1 of argv)\nend tell\nend run';
  return new Promise((resolve) => {
    execFile("osascript", ["-e", script, fullCmd], { timeout: 5000 }, (error) => {
      if (error) {
        resolve({ opened: false, app: "clipboard", command: fullCmd, note: "명령을 복사해 터미널에서 실행해 주세요" });
        return;
      }
      resolve({ opened: true, app: useIterm ? "iTerm" : "Terminal", command: fullCmd });
    });
  });
}
