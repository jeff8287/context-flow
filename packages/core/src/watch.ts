// Being told when the records change, so that the screen need not ask again and again to find out.
// The folders the clients write their records to are watched, and this tool's own. Nothing is read here and no client
// is asked anything. Where a folder cannot be watched, the screen goes on asking at its own pace, as it did before.
//
// Watching a folder does not tell of everything. macOS says that a file was written to when the file is closed, and
// Codex keeps a thread's record open for as long as it has the thread loaded: nothing is heard of such a record
// while it grows. So the records a screen knows are also looked at, once a second, for whether they were written to
// (grown, below). The watch still finds what the look cannot: a record that has just been made, a piece set to wait.
import { existsSync, statSync, watch, type FSWatcher } from "node:fs";
import { join, sep } from "node:path";
import { claudeHome } from "./claude.ts";
import { codexHome } from "./codex.ts";
import { agyHome, antigravityHome } from "./antigravity.ts";
import { geminiHome, geminiRecordName } from "./gemini.ts";
import { HOME } from "./home.ts";
import { orcaHome } from "./orca.ts";

/** records: a session's record was written to. live: a client's process said what it is at. flow: a piece was set
 *  to wait, taken, or sent, or a conclusion was marked. */
export interface Changed { where: "records" | "live" | "flow"; path: string }

export interface Watch {
  /** How many of the folders are being watched: none means the screen is told nothing. */
  watching(): number;
  close(): void;
}

export function watchRecords(heard: (change: Changed) => void): Watch {
  const flow = process.env.CONTEXT_FLOW_HOME ?? join(HOME, ".context-flow");
  const places: { where: Changed["where"]; dir: string; recursive?: boolean; keep(name: string): boolean }[] = [
    { where: "records", dir: join(codexHome(), "sessions"), keep: (name) => name.endsWith(".jsonl") },
    { where: "records", dir: join(claudeHome(), "projects"), keep: (name) => name.endsWith(".jsonl") },
    { where: "records", dir: join(geminiHome(), "tmp"), keep: (name) => geminiRecordName(name.split(sep).at(-1) ?? "") && name.split(sep).at(-2) === "chats" },
    { where: "records", dir: join(antigravityHome(), "conversations"), keep: (name) => name.endsWith(".db") || name.endsWith(".db-wal") },
    { where: "records", dir: join(agyHome(), "conversations"), keep: (name) => name.endsWith(".db") || name.endsWith(".db-wal") },
    { where: "records", dir: orcaHome(), recursive: false, keep: (name) => name === "agent-session-domain.db" || name === "agent-session-domain.db-wal" },
    { where: "live", dir: join(claudeHome(), "sessions"), keep: (name) => name.endsWith(".json") },
    // the Gemini app and the agy CLI say there which conversation is at work, and which one was just begun
    { where: "live", dir: antigravityHome(), keep: (name) => name === "conversation_summaries.db" || name === "conversation_summaries.db-wal" },
    { where: "live", dir: agyHome(), keep: (name) => name === "conversation_summaries.db" || name === "conversation_summaries.db-wal" },
    // of this tool's own folder only what says a piece moved: its log is written by the server itself
    { where: "flow", dir: flow, keep: (name) => name === "transfers.jsonl" || name === "conclusions.json" || name === "marks.json" || name === "pending" || name.startsWith("pending" + sep) },
  ];
  const open = new Map<string, FSWatcher>();
  const attach = () => {
    for (const place of places) {
      if (open.has(place.dir) || !existsSync(place.dir)) continue;
      try {
        const watcher = watch(place.dir, { recursive: place.recursive !== false }, (_event, name) => {
          if (typeof name === "string" && place.keep(name)) heard({ where: place.where, path: join(place.dir, name) });
        });
        // the folder went away: it is looked for again below
        watcher.on("error", () => { watcher.close(); open.delete(place.dir); });
        watcher.unref();
        open.set(place.dir, watcher);
      } catch { /* cannot be watched here */ }
    }
  };
  attach();
  // a folder that is not there yet (a client never run, no piece ever set to wait) is watched once it is
  const again = setInterval(attach, 30_000);
  again.unref();
  return {
    watching: () => open.size,
    close() {
      clearInterval(again);
      for (const watcher of open.values()) watcher.close();
      open.clear();
    },
  };
}

/** Of these records, the ones written to since the last look: not the size they were, or not written when they
 *  were. (A size alone does not tell: SQLite writes its write-ahead log over from the start once the log has been put
 *  back into the database, and the log stays as long as it was.) seen keeps what was found between looks; a record
 *  looked at for the first time is only taken note of. A record that is gone is not said to have changed. */
export function grown(paths: Iterable<string>, seen: Map<string, number | string>): string[] {
  const out: string[] = [];
  for (const path of paths) {
    let now: string;
    try {
      const found = statSync(path);
      now = found.size + ":" + found.mtimeMs;
    } catch {
      continue;
    }
    const before = seen.get(path);
    seen.set(path, now);
    if (before !== undefined && before !== now) out.push(path);
  }
  return out;
}

/** Which changes matter to one screen. A screen shows some projects; the clients write the records of every project
 *  into the same folders. A record the screen's sessions are known by matters. One that is not known may be a
 *  session that has just begun: it matters once, and if the next reading of the records does not hold it either, it
 *  is somebody else's and is passed over from then on. */
export class Interest {
  /** The records that are somebody else's, and until when that is taken as known. */
  #foreign = new Map<string, number>();
  #unsure = new Set<string>();

  /** known: the records of the sessions the screen has; null when nothing was read for it yet. */
  matters(change: Changed, known: Set<string> | null, now = Date.now()): boolean {
    if (change.where !== "records" || !known || known.has(change.path)) return true;
    if ((this.#foreign.get(change.path) ?? 0) > now) return false;
    this.#unsure.add(change.path);
    return true;
  }

  /** The records were read again for this screen. A record of one session that is not the screen's stays somebody
   *  else's. A database that holds the sessions of every project (Orca's, of every chat it runs) is another matter:
   *  a write to it that was not the screen's says nothing of the next one, which may be a chat just begun in the
   *  screen's project. So it is passed over for a short while only, and then looked at again. */
  settle(known: Set<string>, now = Date.now()): void {
    for (const path of this.#unsure) if (!known.has(path)) this.#foreign.set(path, SHARED.test(path) ? now + 10_000 : Infinity);
    this.#unsure.clear();
    if (this.#foreign.size > 5000) this.#foreign.clear(); // they are learnt again, one reading each
  }
}

/** Orca's database of every chat it runs, with its write-ahead log. (A conversation of the Gemini app or the agy CLI
 *  has a database to itself: that is one session's record like any other.) */
const SHARED = /agent-session-domain\.db(-wal)?$/;
