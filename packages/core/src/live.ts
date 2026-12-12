// What the clients' own live processes say about their sessions, beyond what the records say. A record alone cannot
// tell a turn that is quiet because a command takes long, or because it waits to be allowed something, from a turn
// whose client died: all three are a turn that was begun and not ended, with nothing written since.
//   Claude Code keeps a small file for each live process (~/.claude/sessions/<pid>.json) that names its session and
//   says whether it is idle, busy, or waiting for the person (and for what).
//   Codex keeps a thread's record open for as long as a process has the thread loaded. A turn that is open in the
//   record is still under way if such a process was already there when the turn began.
//   The Gemini app and the agy CLI say in their own lists that a conversation is at work, and a client that dies leaves
//   that standing. A process of theirs that has a conversation loaded keeps that conversation's own folder open
//   (brain/<id>, beside conversations/<id>.db) for as long as it lives; the record itself it lets go of after half a
//   minute with nothing to write, a turn under way or not.
// Nothing is written and no client is asked anything: files are read and the process table is looked at.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { claudeHome } from "./claude.ts";
import type { Session } from "./model.ts";

export interface ClaudeLive { status: "idle" | "busy" | "waiting"; waitingFor: string | null; at: number }
export interface Live {
  /** The Claude Code sessions that have a live process, by session id. */
  claude: Map<string, ClaudeLive>;
  /** When each live Codex process that holds this record open was started. Asked for only when it is needed. */
  codexHolders(recordPath: string | null): number[];
  /** Whether a live process of the conversation's own client (the Gemini app, or the agy CLI) has the conversation of
   *  this record loaded. Asked for only when it is needed. */
  agyHolds(recordPath: string | null, client: "antigravity" | "agy"): boolean;
}

const QUIET = 2 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"; // there, but another user's
  }
}

export function readClaudeLive(home = claudeHome(), now = Date.now()): Map<string, ClaudeLive> {
  const out = new Map<string, ClaudeLive>();
  const dir = join(home, "sessions");
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    if (!/^\d+\.json$/.test(name)) continue;
    try {
      const row = JSON.parse(readFileSync(join(dir, name), "utf8"));
      if (typeof row?.sessionId !== "string" || !Number.isInteger(row.pid) || !alive(row.pid)) continue;
      const at = Number(row.statusUpdatedAt ?? row.updatedAt) || 0;
      if (now - at > 7 * DAY) continue; // a file left behind by a crash, its number since given to some other process
      const before = out.get(row.sessionId);
      if (before && before.at > at) continue;
      out.set(row.sessionId, { status: row.status === "busy" || row.status === "waiting" ? row.status : "idle", waitingFor: typeof row.waitingFor === "string" ? row.waitingFor : null, at });
    } catch { /* being written, or not a session file */ }
  }
  return out;
}

/** The files, of those wanted, that each live process of a command has open. */
function openFiles(command: string, wanted: (path: string) => boolean): Map<number, Set<string>> {
  const lsof = existsSync("/usr/sbin/lsof") ? "/usr/sbin/lsof" : "lsof";
  const listed = spawnSync(lsof, ["-c", command, "-Fpn"], { encoding: "utf8", timeout: 4000 });
  const files = new Map<number, Set<string>>();
  let pid = 0;
  for (const line of String(listed.stdout ?? "").split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && wanted(line.slice(1))) files.set(pid, (files.get(pid) ?? new Set()).add(line.slice(1)));
  }
  return files;
}

/** A column of the process table for each of some processes, as ps says it. */
function processColumn(pids: Iterable<number>, column: string): Map<number, string> {
  const said = spawnSync(existsSync("/bin/ps") ? "/bin/ps" : "ps", ["-o", "pid=," + column + "=", "-p", [...pids].join(",")], { encoding: "utf8", timeout: 4000 });
  const out = new Map<number, string>();
  for (const line of String(said.stdout ?? "").split("\n")) {
    const found = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
    if (found) out.set(Number(found[1]), found[2]);
  }
  return out;
}

let held: { at: number; byPath: Map<string, number[]> } | null = null;
/** The thread records that live Codex processes hold open, each with when its processes were started. */
export function readCodexHolders(now = Date.now()): Map<string, number[]> {
  if (held && now - held.at < 4000) return held.byPath;
  const byPath = new Map<string, number[]>();
  const files = openFiles("codex", (path) => path.endsWith(".jsonl") && path.includes("/rollout-"));
  if (files.size) {
    const started = processColumn(files.keys(), "lstart");
    for (const [id, paths] of files) for (const path of paths) byPath.set(path, [...(byPath.get(path) ?? []), Date.parse(started.get(id) ?? "") || 0]);
  }
  held = { at: now, byPath };
  return byPath;
}

export interface AgyHolders { app: Set<string>; cli: Set<string> }
/** The record of the conversation that a file a process has open is of: the record itself, or the conversation's own
 *  folder or something in it. */
export function agyRecordOf(path: string): string | null {
  if (/\/conversations\/[^/]+\.db$/.test(path)) return path;
  const own = /^(.*)\/brain\/([^/]+)(\/.*)?$/.exec(path);
  return own ? own[1] + "/conversations/" + own[2] + ".db" : null;
}
let agyHeld: { at: number; holders: AgyHolders } | null = null;
/** The records of the conversations that live agy processes have loaded: those of the Gemini app's hub (it is started
 *  with --hub), and those of a process of the agy CLI. The hub keeps the CLI's records open as well, whether they are
 *  at work or not, so which process it is matters: a conversation is at work when its own client's has it. */
export function readAgyHolders(now = Date.now()): AgyHolders {
  if (agyHeld && now - agyHeld.at < 4000) return agyHeld.holders;
  const holders: AgyHolders = { app: new Set(), cli: new Set() };
  const files = openFiles("agy", (path) => agyRecordOf(path) !== null);
  if (files.size) {
    const commands = processColumn(files.keys(), "command");
    for (const [id, paths] of files) {
      const into = /\s--hub(\s|$)/.test(commands.get(id) ?? "") ? holders.app : holders.cli;
      for (const path of paths) into.add(agyRecordOf(path)!);
    }
  }
  agyHeld = { at: now, holders };
  return holders;
}

export function readLive(now = Date.now()): Live {
  return {
    claude: readClaudeLive(undefined, now),
    codexHolders: (recordPath) => (recordPath ? readCodexHolders(now).get(recordPath) ?? [] : []),
    agyHolds: (recordPath, client) => Boolean(recordPath) && readAgyHolders(now)[client === "agy" ? "cli" : "app"].has(recordPath!),
  };
}
/** Nothing known of any live process: what the records say stands. */
export const noLive: Live = { claude: new Map(), codexHolders: () => [], agyHolds: () => false };

/** What a session is doing, settled from its record and from its client's live processes.
 *  turn.open: the record has a turn that was begun and not ended. turn.since: when that turn began. turn.listed (the
 *  Gemini app and the agy CLI): the client's own list says the conversation is at work. turn.asks: the record has a
 *  call of a tool that waits to be allowed. */
export function settleActivity(session: Session, turn: { open: boolean; since: number; listed?: boolean; asks?: boolean; asksInput?: boolean }, live: Live, now = Date.now()): void {
  if (session.activity === "archived") return;
  const recent = now - session.updatedAt < QUIET;
  let running = turn.open && recent;
  let needs: Session["needs"];
  const mine = session.client === "claude" ? live.claude.get(session.id) : undefined;
  if (mine) {
    // its own process says what it is at: busy however long nothing has been written, idle even with a turn cut short in the record
    running = mine.status !== "idle";
    if (mine.status === "waiting") needs = /permission/i.test(mine.waitingFor ?? "") ? "approval" : "input";
  } else if (session.client === "codex" && turn.open && !recent && now - session.updatedAt < 3 * DAY) {
    // quiet with its turn open: at work still if a process that was there when the turn began has its record open
    running = live.codexHolders(session.recordPath).some((started) => started <= turn.since + 5000);
  } else if ((session.client === "antigravity" || session.client === "agy") && turn.open && !recent && now - session.updatedAt < 3 * DAY) {
    // quiet with its turn open: at work still if its client's list says so and a process of that client has it loaded.
    // A client that died at work left its list saying so, and holds nothing.
    running = Boolean(turn.listed) && live.agyHolds(session.recordPath, session.client);
  } else if (session.client === "orca" && turn.open) {
    running = recent || Boolean(turn.asks || turn.asksInput) || now - session.updatedAt < 10 * 60_000;
  }
  if (running && turn.asks) needs = "approval"; // quiet because it waits to be allowed what its record says it asked for
  else if (running && turn.asksInput) needs = "input";
  session.activity = running ? "running" : now - session.updatedAt < DAY ? "waiting" : "idle";
  if (needs) session.needs = needs;
  else delete session.needs;
}
