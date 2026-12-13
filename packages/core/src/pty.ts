// Zero-native-addon POSIX PTY manager using Python 3's stdlib `pty` module with a plain pipe fallback.
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, constants } from "node:fs";
import { delimiter, dirname, join } from "node:path";

const MAX_LIVE_PTYS = 16;
const MAX_SCROLLBACK = 128 * 1024;
const KEEP_FINISHED_MS = 600_000;

const PTY_BRIDGE_PY = `
import base64, errno, fcntl, json, os, pty, select, signal, struct, sys, termios

cols = max(20, min(400, int(sys.argv[1])))
rows = max(5, min(160, int(sys.argv[2])))
cmd = sys.argv[3:]

master_fd, slave_fd = pty.openpty()
fcntl.ioctl(master_fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

pid = os.fork()
if pid == 0:
    os.close(master_fd)
    os.setsid()
    fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)
    os.dup2(slave_fd, 0)
    os.dup2(slave_fd, 1)
    os.dup2(slave_fd, 2)
    if slave_fd > 2:
        os.close(slave_fd)
    for sig in (signal.SIGPIPE, signal.SIGINT, signal.SIGTERM, signal.SIGHUP, signal.SIGTSTP, signal.SIGQUIT):
        try:
            signal.signal(sig, signal.SIG_DFL)
        except Exception:
            pass
    os.execvp(cmd[0], cmd)

os.close(slave_fd)
os.set_blocking(master_fd, False)
os.set_blocking(0, False)

def kill_child(sig):
    try:
        os.killpg(pid, sig)
    except OSError:
        try:
            os.kill(pid, sig)
        except OSError:
            pass

def on_term(_signum, _frame):
    kill_child(signal.SIGHUP)
    kill_child(signal.SIGTERM)

signal.signal(signal.SIGTERM, on_term)
signal.signal(signal.SIGHUP, on_term)

def write_stdout(data):
    mv = memoryview(data)
    written = 0
    while written < len(mv):
        try:
            n = os.write(1, mv[written:])
            if n <= 0:
                break
            written += n
        except BlockingIOError:
            select.select([], [1], [], 0.05)
        except OSError:
            return False
    return True

def drain_master():
    for _ in range(64):
        r, _, _ = select.select([master_fd], [], [], 0.02)
        if not r:
            break
        try:
            chunk = os.read(master_fd, 16384)
        except OSError as e:
            if e.errno in (errno.EAGAIN, errno.EWOULDBLOCK, errno.EIO):
                break
            break
        if not chunk:
            break
        write_stdout(chunk)

stdin_open = True
stdin_buf = bytearray()
write_buf = bytearray()
exit_status = None

while True:
    try:
        wpid, status = os.waitpid(pid, os.WNOHANG)
        if wpid == pid:
            exit_status = status
            break
    except ChildProcessError:
        exit_status = 0
        break

    rlist = [master_fd]
    if stdin_open:
        rlist.append(0)
    wlist = [master_fd] if write_buf else []
    try:
        readable, writable, _ = select.select(rlist, wlist, [], 0.2)
    except InterruptedError:
        continue

    if master_fd in readable:
        eof = False
        while True:
            try:
                chunk = os.read(master_fd, 16384)
                if not chunk:
                    eof = True
                    break
                if not write_stdout(chunk):
                    eof = True
                    break
            except BlockingIOError:
                break
            except OSError as e:
                if e.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                    break
                if e.errno == errno.EIO:
                    eof = True
                    break
                eof = True
                break
        if eof:
            break

    if 0 in readable:
        while True:
            try:
                chunk = os.read(0, 16384)
                if not chunk:
                    stdin_open = False
                    kill_child(signal.SIGHUP)
                    break
                stdin_buf.extend(chunk)
            except BlockingIOError:
                break
            except OSError:
                stdin_open = False
                kill_child(signal.SIGHUP)
                break
        while True:
            nl = stdin_buf.find(10)
            if nl < 0:
                break
            line = bytes(stdin_buf[:nl]).decode("utf8", "replace").strip()
            del stdin_buf[: nl + 1]
            if not line:
                continue
            try:
                msg = json.loads(line)
            except Exception:
                continue
            kind = msg.get("t")
            if kind == "i":
                try:
                    write_buf.extend(base64.b64decode(msg.get("d", "")))
                except Exception:
                    pass
            elif kind == "r":
                try:
                    c = max(20, min(400, int(msg.get("c", cols))))
                    r = max(5, min(160, int(msg.get("r", rows))))
                    cols, rows = c, r
                    fcntl.ioctl(master_fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
                    kill_child(signal.SIGWINCH)
                except Exception:
                    pass
            elif kind == "k":
                kill_child(signal.SIGHUP)
                kill_child(signal.SIGTERM)

    if master_fd in writable and write_buf:
        try:
            n = os.write(master_fd, write_buf[:8192])
            if n > 0:
                del write_buf[:n]
        except BlockingIOError:
            pass
        except OSError:
            write_buf.clear()

drain_master()
try:
    os.close(master_fd)
except OSError:
    pass

if exit_status is None:
    try:
        _, exit_status = os.waitpid(pid, 0)
    except ChildProcessError:
        sys.exit(0)

if os.WIFEXITED(exit_status):
    sys.exit(os.WEXITSTATUS(exit_status))
if os.WIFSIGNALED(exit_status):
    sys.exit(128 + os.WTERMSIG(exit_status))
sys.exit(1)
`.trim();

function executable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Locate a Python 3 binary for the PTY bridge, preferring non-`/usr/bin/python3` first to avoid macOS xcrun shims. */
export function findPython3(env: NodeJS.ProcessEnv = process.env): string | null {
  const named = env.CONTEXT_FLOW_PYTHON;
  if (named === "off") return null;
  if (named) return executable(named) ? named : null;

  const pathDirs = (env.PATH ?? "").split(delimiter).filter(Boolean);
  const dirs = [...new Set([...pathDirs, "/opt/homebrew/bin", "/usr/local/bin"])];
  for (const dir of dirs) {
    if (dirname(join(dir, "python3")) === "/usr/bin") continue;
    const candidate = join(dir, "python3");
    if (executable(candidate)) return candidate;
  }
  return executable("/usr/bin/python3") ? "/usr/bin/python3" : null;
}

export interface PtySummary {
  id: string;
  sessionId: string | null;
  cwd: string;
  cols: number;
  rows: number;
  mode: "pty" | "pipe";
  alive: boolean;
  exitCode: number | null;
  exitSignal: string | null;
  startedAt: number;
  lastActivityAt: number;
}

export interface PtySubscriber {
  onData: (chunk: Buffer) => void;
  onExit: (code: number | null, signal: string | null) => void;
}

export interface PtySession {
  readonly id: string;
  readonly sessionId: string | null;
  readonly cwd: string;
  readonly cols: number;
  readonly rows: number;
  readonly mode: "pty" | "pipe";
  readonly alive: boolean;
  readonly exitCode: number | null;
  readonly exitSignal: string | null;
  readonly startedAt: number;
  readonly lastActivityAt: number;
  snapshot(): Buffer;
  write(data: string | Buffer): boolean;
  resize(cols: number, rows: number): boolean;
  subscribe(handlers: PtySubscriber): () => void;
  close(): boolean;
  summary(): PtySummary;
}

export interface StartPtyOptions {
  cwd: string;
  sessionId?: string | null;
  cols?: number;
  rows?: number;
  initialCommand?: string | null;
  reuse?: boolean;
}

const clamp = (value: unknown, fallback: number, min: number, max: number): number => {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
};

/** Manage persistent interactive PTY shells inside registered project folders. */
export function createPtyManager() {
  interface InternalPty {
    id: string;
    sessionId: string | null;
    cwd: string;
    cols: number;
    rows: number;
    mode: "pty" | "pipe";
    alive: boolean;
    stopping: boolean;
    exitCode: number | null;
    exitSignal: string | null;
    startedAt: number;
    lastActivityAt: number;
    child: ChildProcess;
    chunks: Buffer[];
    scrollBytes: number;
    subscribers: Set<PtySubscriber>;
    forceTimer: ReturnType<typeof setTimeout> | null;
    write(data: string | Buffer): boolean;
    resize(cols: number, rows: number): boolean;
    close(): boolean;
    summary(): PtySummary;
    snapshot(): Buffer;
  }

  const ptys = new Map<string, InternalPty>();

  const toPublic = (entry: InternalPty): PtySession => ({
    get id() { return entry.id; },
    get sessionId() { return entry.sessionId; },
    get cwd() { return entry.cwd; },
    get cols() { return entry.cols; },
    get rows() { return entry.rows; },
    get mode() { return entry.mode; },
    get alive() { return entry.alive; },
    get exitCode() { return entry.exitCode; },
    get exitSignal() { return entry.exitSignal; },
    get startedAt() { return entry.startedAt; },
    get lastActivityAt() { return entry.lastActivityAt; },
    snapshot: () => entry.snapshot(),
    write: (data) => entry.write(data),
    resize: (cols, rows) => entry.resize(cols, rows),
    subscribe: (handlers) => {
      entry.subscribers.add(handlers);
      return () => entry.subscribers.delete(handlers);
    },
    close: () => entry.close(),
    summary: () => entry.summary(),
  });

  const prune = (now: number) => {
    for (const [id, entry] of ptys) {
      if (!entry.alive && entry.subscribers.size === 0 && now - entry.lastActivityAt > KEEP_FINISHED_MS) {
        ptys.delete(id);
      }
    }
  };

  const makeRoom = (now: number) => {
    prune(now);
    const liveCount = () => [...ptys.values()].filter((one) => one.alive).length;
    if (liveCount() < MAX_LIVE_PTYS) return;
    for (const [id, entry] of ptys) {
      if (!entry.alive && entry.subscribers.size === 0) ptys.delete(id);
    }
    if (liveCount() < MAX_LIVE_PTYS) return;
    const idleDetached = [...ptys.values()]
      .filter((one) => one.alive && one.subscribers.size === 0)
      .sort((a, b) => a.lastActivityAt - b.lastActivityAt)[0];
    if (idleDetached) {
      idleDetached.close();
      ptys.delete(idleDetached.id);
      return;
    }
    if (liveCount() >= MAX_LIVE_PTYS) {
      throw new Error("열려 있는 터미널이 너무 많습니다 (최대 " + MAX_LIVE_PTYS + "개)");
    }
  };

  const start = (opts: StartPtyOptions): { pty: PtySession; reused: boolean } => {
    const now = Date.now();
    const cols = clamp(opts.cols, 90, 20, 400);
    const rows = clamp(opts.rows, 26, 5, 160);
    const sessionId = typeof opts.sessionId === "string" && opts.sessionId ? opts.sessionId : null;

    if (opts.reuse !== false && sessionId) {
      const existing = [...ptys.values()].find((one) => one.alive && !one.stopping && one.sessionId === sessionId && one.cwd === opts.cwd);
      if (existing) {
        existing.resize(cols, rows);
        return { pty: toPublic(existing), reused: true };
      }
    }

    makeRoom(now);

    const id = randomUUID().replace(/-/g, "").slice(0, 12);
    const shellBin = process.env.SHELL || "/bin/zsh";
    const python = findPython3();
    const mode: "pty" | "pipe" = python ? "pty" : "pipe";
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      LANG: process.env.LANG || "en_US.UTF-8",
      DISABLE_AUTO_UPDATE: process.env.DISABLE_AUTO_UPDATE ?? "true",
      ...(sessionId ? { CONTEXT_FLOW_SESSION: sessionId } : {}),
    };

    const child = mode === "pty"
      ? spawn(python!, ["-u", "-c", PTY_BRIDGE_PY, String(cols), String(rows), shellBin, "-l"], {
          cwd: opts.cwd,
          env,
          stdio: ["pipe", "pipe", "pipe"],
        })
      : spawn(shellBin, ["-l"], {
          cwd: opts.cwd,
          env,
          stdio: ["pipe", "pipe", "pipe"],
        });

    const entry: InternalPty = {
      id,
      sessionId,
      cwd: opts.cwd,
      cols,
      rows,
      mode,
      alive: true,
      stopping: false,
      exitCode: null,
      exitSignal: null,
      startedAt: now,
      lastActivityAt: now,
      child,
      chunks: [],
      scrollBytes: 0,
      subscribers: new Set(),
      forceTimer: null,
      snapshot: () => Buffer.concat(entry.chunks),
      summary: () => ({
        id: entry.id,
        sessionId: entry.sessionId,
        cwd: entry.cwd,
        cols: entry.cols,
        rows: entry.rows,
        mode: entry.mode,
        alive: entry.alive,
        exitCode: entry.exitCode,
        exitSignal: entry.exitSignal,
        startedAt: entry.startedAt,
        lastActivityAt: entry.lastActivityAt,
      }),
      write: (data: string | Buffer) => {
        if (!entry.alive || entry.stopping || !entry.child.stdin || entry.child.stdin.destroyed) return false;
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
        if (!buf.length) return true;
        entry.lastActivityAt = Date.now();
        try {
          if (entry.mode === "pty") {
            entry.child.stdin.write(JSON.stringify({ t: "i", d: buf.toString("base64") }) + "\n");
          } else {
            entry.child.stdin.write(buf);
          }
          return true;
        } catch {
          return false;
        }
      },
      resize: (nextCols: number, nextRows: number) => {
        const c = clamp(nextCols, entry.cols, 20, 400);
        const r = clamp(nextRows, entry.rows, 5, 160);
        entry.cols = c;
        entry.rows = r;
        if (entry.mode !== "pty" || !entry.alive || entry.stopping || !entry.child.stdin || entry.child.stdin.destroyed) {
          return entry.alive && entry.mode === "pty";
        }
        try {
          entry.child.stdin.write(JSON.stringify({ t: "r", c, r }) + "\n");
          return true;
        } catch {
          return false;
        }
      },
      close: () => {
        if (!entry.alive) return false;
        entry.stopping = true;
        try {
          if (entry.mode === "pty" && entry.child.stdin && !entry.child.stdin.destroyed && entry.child.stdin.writable) {
            entry.child.stdin.write('{"t":"k"}\n');
          }
          entry.child.kill("SIGTERM");
        } catch {
          /* ignore */
        }
        if (!entry.forceTimer) {
          entry.forceTimer = setTimeout(() => {
            if (entry.alive) {
              try { entry.child.kill("SIGKILL"); } catch { /* ignore */ }
            }
          }, 1500);
          entry.forceTimer.unref();
        }
        return true;
      },
    };

    ptys.set(id, entry);

    const pushChunk = (chunk: Buffer) => {
      if (!chunk.length) return;
      const copy = Buffer.from(chunk);
      entry.lastActivityAt = Date.now();
      entry.chunks.push(copy);
      entry.scrollBytes += copy.length;
      while (entry.scrollBytes > MAX_SCROLLBACK && entry.chunks.length > 1) {
        const dropped = entry.chunks.shift()!;
        entry.scrollBytes -= dropped.length;
      }
      if (entry.scrollBytes > MAX_SCROLLBACK && entry.chunks.length === 1) {
        entry.chunks[0] = entry.chunks[0].subarray(entry.chunks[0].length - MAX_SCROLLBACK);
        entry.scrollBytes = entry.chunks[0].length;
      }
      for (const sub of [...entry.subscribers]) sub.onData(copy);
    };

    const finish = (code: number | null, signal: string | null) => {
      if (!entry.alive) return;
      entry.alive = false;
      entry.exitCode = code;
      entry.exitSignal = signal;
      entry.lastActivityAt = Date.now();
      if (entry.forceTimer) {
        clearTimeout(entry.forceTimer);
        entry.forceTimer = null;
      }
      for (const sub of [...entry.subscribers]) sub.onExit(code, signal);
    };

    child.stdout?.on("data", (chunk: Buffer) => pushChunk(chunk));
    child.stderr?.on("data", (chunk: Buffer) => pushChunk(chunk));
    child.on("error", (error) => {
      pushChunk(Buffer.from("\r\n[터미널 실행 오류: " + error.message + "]\r\n", "utf8"));
      finish(1, null);
    });
    child.on("close", (code, signal) => finish(code, signal));

    const initial = typeof opts.initialCommand === "string" ? opts.initialCommand.trim() : "";
    if (initial) {
      const cmdTimer = setTimeout(() => {
        if (entry.alive && !entry.stopping) {
          entry.write(initial + (entry.mode === "pty" ? "\r" : "\n"));
        }
      }, 120);
      cmdTimer.unref();
    }

    return { pty: toPublic(entry), reused: false };
  };

  const get = (id: string): PtySession | undefined => {
    const entry = ptys.get(id);
    return entry ? toPublic(entry) : undefined;
  };

  const list = (): PtySummary[] => [...ptys.values()].map((entry) => entry.summary());

  const resize = (id: string, cols: number, rows: number): boolean => ptys.get(id)?.resize(cols, rows) ?? false;

  const close = (id: string): boolean => ptys.get(id)?.close() ?? false;

  const closeAll = () => {
    for (const entry of ptys.values()) {
      if (entry.alive) entry.close();
    }
  };

  return { start, get, list, resize, close, closeAll };
}
