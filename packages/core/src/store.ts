// What this tool itself keeps. Everything else is read from the clients' own records.
//   transfers.jsonl                 the pieces that were sent from one session to another: one line a piece, only ever added to
//   pending/<session id>/<id>.json  the pieces set to go with the next thing said to that session; the hook of the
//                                   session's client (plugin/context-flow/hooks/along.mjs) takes them from here
//   follow-ups/<session id>.json    the message that waits for that session's turn to end, or that could not be sent when
//                                   it did: kept by the server that is to send it, and taken over by the next one when
//                                   that server is gone. Readable by this user only
//   node                            the node this tool runs on, for the hook to run on too
//   basket.json                     the pieces picked on the screen and kept: one basket, whatever project or
//                                   browser the screen is opened in
//   uploads/<when>-<id>/<name>      the pictures and other files sent along with a message from the screen: the
//                                   client is handed them from here, and the agent reads the others from here
//   folders.json                    the folders put on the list from the screen, or that sessions were begun in from it
//                                   while they lay in no project: each is a project beside the client's own (projects.ts),
//                                   the one put there last first
//   hidden.json                     the projects taken off the screen's list that are not this tool's to drop (the Codex
//                                   sidebar's, or ones found from the folders): their ids, to be shown apart and put back
//   marks.json                      what the person marked sessions with on the screen, by session id: a name of their
//                                   own, that it is kept at the top of the list, that it is left out of it (marks.ts)
//   worktrees.json                  the linked git worktrees sessions worked in, each with the repository it is of, as
//                                   first seen, and its branch as last seen: a session that worked in one is of the
//                                   repository's project also after the worktree was deleted (worktrees.ts)
//   summaries/<id>.json             the summaries a session's agent wrote of its talk when the screen asked for one, to be
//                                   handed on like a piece: the session, the item it was written after, and the text
//   api-token                       the key a program on this computer (the Orca and Herdr plugins) shows to write through
//                                   the API without being the screen: made the first time it is asked for, readable by
//                                   this user only
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { isAbsolute, join, sep } from "node:path";
import type { Client, Conclusion, Piece, Place, Sent, Transfer } from "./model.ts";
import { HOME } from "./home.ts";

const home = () => process.env.CONTEXT_FLOW_HOME ?? join(HOME, ".context-flow");
const file = () => join(home(), "transfers.jsonl");
const pending = () => join(home(), "pending");

/** The key a program on this computer shows (as X-Context-Flow-Token) to write through the API from outside the screen.
 *  It is read again each time, so that a key made by another server, or made anew by deleting the file, counts at once. */
export function apiToken(): string {
  const path = join(home(), "api-token");
  try {
    const kept = readFileSync(path, "utf8").trim();
    if (/^[0-9a-f]{64}$/.test(kept)) return kept;
  } catch { /* not made yet */ }
  mkdirSync(home(), { recursive: true });
  const made = randomBytes(32).toString("hex");
  const part = join(home(), ".api-token.part"); // written whole or not at all, and never readable by anyone else
  writeFileSync(part, made + "\n", { mode: 0o600 });
  renameSync(part, path);
  return made;
}

/** The pieces kept on the screen, as the screen gave them. */
export function readBasket(): unknown[] {
  try {
    const kept = JSON.parse(readFileSync(join(home(), "basket.json"), "utf8"));
    return Array.isArray(kept) ? kept : [];
  } catch {
    return []; // nothing was ever kept
  }
}

export function writeBasket(pieces: unknown[]): void {
  mkdirSync(home(), { recursive: true });
  const part = join(home(), ".basket.part"); // written whole or not at all
  writeFileSync(part, JSON.stringify(pieces));
  renameSync(part, join(home(), "basket.json"));
}

/** The conclusions the person marked, in the order they were marked. */
export function readConclusions(): Conclusion[] {
  try {
    const kept = JSON.parse(readFileSync(join(home(), "conclusions.json"), "utf8"));
    return (Array.isArray(kept) ? kept : []).filter((one): one is Conclusion => one && typeof one.id === "string" && typeof one.sessionId === "string" && typeof one.itemId === "string"
      && Number.isInteger(one.start) && Number.isInteger(one.end) && typeof one.text === "string" && Number.isFinite(one.at) && (one.replaces === null || typeof one.replaces === "string"));
  } catch {
    return []; // none was ever marked
  }
}

export function writeConclusions(list: Conclusion[]): void {
  mkdirSync(home(), { recursive: true });
  const part = join(home(), ".conclusions.part"); // written whole or not at all
  writeFileSync(part, JSON.stringify(list, null, 1) + "\n");
  renameSync(part, join(home(), "conclusions.json"));
}

/** A folder a session was begun in from the screen while it lay in no project, and when. */
export interface KeptFolder { root: string; at: number }

/** The folders kept as projects of their own. */
export function readFolders(): KeptFolder[] {
  try {
    const kept = JSON.parse(readFileSync(join(home(), "folders.json"), "utf8"));
    if (!Array.isArray(kept)) return [];
    return kept.filter((one) => typeof one?.root === "string" && isAbsolute(one.root)).map((one) => ({ root: one.root as string, at: Number(one.at) || 0 }));
  } catch {
    return []; // none was ever kept
  }
}

/** Keep a folder as a project of its own: kept again, it is the one begun in last. */
export function keepFolder(root: string, at = Date.now()): void {
  writeFolders([{ root, at }, ...readFolders().filter((one) => one.root !== root)]);
}

/** Let go of the folders kept that match (their projects go off the list), and say which they were. */
export function dropFolders(match: (root: string) => boolean): KeptFolder[] {
  const before = readFolders();
  const gone = before.filter((one) => match(one.root));
  if (gone.length) writeFolders(before.filter((one) => !match(one.root)));
  return gone;
}

function writeFolders(kept: KeptFolder[]): void {
  mkdirSync(home(), { recursive: true });
  const part = join(home(), ".folders.part"); // written whole or not at all
  writeFileSync(part, JSON.stringify(kept, null, 1) + "\n");
  renameSync(part, join(home(), "folders.json"));
}

/** The projects taken off the screen's list that this tool did not put there: their ids. */
export function readHidden(): string[] {
  try {
    const kept = JSON.parse(readFileSync(join(home(), "hidden.json"), "utf8"));
    return Array.isArray(kept) ? kept.filter((one): one is string => typeof one === "string") : [];
  } catch {
    return []; // none was ever taken off
  }
}

/** Take a project off the screen's list (hidden), or put it back. Nothing else of it changes. */
export function hideProject(id: string, hidden: boolean): void {
  const rest = readHidden().filter((one) => one !== id);
  mkdirSync(home(), { recursive: true });
  const part = join(home(), ".hidden.part"); // written whole or not at all
  writeFileSync(part, JSON.stringify(hidden ? [...rest, id] : rest) + "\n");
  renameSync(part, join(home(), "hidden.json"));
}

/** What a session is marked with. name: what the person calls it. pinned, hidden: since when it is kept at the top of
 *  the list, or left out of it. was: of a hidden one, since when it was pinned before it was hidden. last: of a pinned one, what it was when it was pinned, to be told of before its
 *  project is read. */
export interface Mark { name?: string; pinned?: number; hidden?: number; was?: number; last?: { project: string; client: Client; title: string; at: number } }

/** The marks, by session id. */
export function readMarks(): Record<string, Mark> {
  try {
    const kept = JSON.parse(readFileSync(join(home(), "marks.json"), "utf8"));
    if (!kept || typeof kept !== "object" || Array.isArray(kept)) return {};
    return Object.fromEntries(Object.entries(kept as Record<string, Mark>).filter(([, one]) => one && typeof one === "object"));
  } catch {
    return {}; // nothing was ever marked
  }
}

/** The marks as they are about to be changed and written whole again. A file that is there and holds no marks that can
 *  be read is put aside first (marks.json.bad-<time>), so that what is written does not take its place for good: a
 *  name the person gave stands nowhere else. One that cannot be opened at all is not written over. */
export function marksToChange(): Record<string, Mark> {
  const at = join(home(), "marks.json");
  let words: string;
  try {
    words = readFileSync(at, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error("표시를 적어 둔 파일을 읽지 못해 바꾸지 않았습니다: " + (error as Error).message);
  }
  let whole = false;
  try {
    const kept = JSON.parse(words);
    whole = Boolean(kept) && typeof kept === "object" && !Array.isArray(kept);
  } catch { /* cut short, or changed by hand */ }
  if (whole) return readMarks();
  renameSync(at, at + ".bad-" + Date.now());
  return {};
}

export function writeMarks(marks: Record<string, Mark>): void {
  mkdirSync(home(), { recursive: true });
  const part = join(home(), ".marks.part"); // written whole or not at all
  writeFileSync(part, JSON.stringify(marks) + "\n");
  renameSync(part, join(home(), "marks.json"));
}

/** A linked worktree a session worked in: its folder, the main work tree of the repository it is of, its name in that
 *  repository (the folder under .git/worktrees), and the branch checked out in it (null when none is). */
export interface KeptWorktree { tree: string; repo: string; name: string; branch: string | null }

/** The linked worktrees sessions worked in, as they were last seen. */
export function readWorktrees(): KeptWorktree[] {
  try {
    const kept = JSON.parse(readFileSync(join(home(), "worktrees.json"), "utf8"));
    if (!Array.isArray(kept)) return [];
    return kept.filter((one) => typeof one?.tree === "string" && isAbsolute(one.tree) && typeof one.repo === "string" && isAbsolute(one.repo))
      .map((one) => ({ tree: one.tree as string, repo: one.repo as string, name: typeof one.name === "string" ? one.name : "", branch: typeof one.branch === "string" ? one.branch : null }));
  } catch {
    return []; // none was ever seen
  }
}

/** Keep a linked worktree as it is seen now, in the place of what was kept of the same folder. Says what is kept now. */
export function keepWorktree(seen: KeptWorktree): KeptWorktree[] {
  const kept = [...readWorktrees().filter((one) => one.tree !== seen.tree), seen];
  mkdirSync(home(), { recursive: true });
  const part = join(home(), ".worktrees.part"); // written whole or not at all
  writeFileSync(part, JSON.stringify(kept, null, 1) + "\n");
  renameSync(part, join(home(), "worktrees.json"));
  return kept;
}

export function readTransfers(): Transfer[] {
  if (!existsSync(file())) return [];
  const out: Transfer[] = [];
  for (const line of readFileSync(file(), "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row?.id && row.from?.itemId && row.to?.sessionId) out.push(row);
    } catch { /* a line cut short by a crash: the rest still counts */ }
  }
  return out;
}

export function appendTransfers(rows: Transfer[]): void {
  if (!rows.length) return;
  mkdirSync(home(), { recursive: true });
  appendFileSync(file(), rows.map((row) => JSON.stringify(row) + "\n").join(""));
}

/** A summary a session's agent wrote of its talk up to and with an item, kept to be handed on as a piece. */
export interface Summary { id: string; sessionId: string; itemId: string; at: number; model: string | null; text: string }

export function keepSummary(summary: Summary): void {
  const dir = join(home(), "summaries");
  mkdirSync(dir, { recursive: true });
  const part = join(dir, "." + summary.id + ".part"); // written whole or not at all
  writeFileSync(part, JSON.stringify(summary));
  renameSync(part, join(dir, summary.id + ".json"));
}

/** A summary kept here; null when there is none by that id. */
export function readSummary(id: string): Summary | null {
  if (!plain(id)) return null;
  try {
    const kept = JSON.parse(readFileSync(join(home(), "summaries", id + ".json"), "utf8"));
    return kept?.id === id && typeof kept.sessionId === "string" && typeof kept.itemId === "string" && typeof kept.text === "string" ? kept : null;
  } catch {
    return null;
  }
}

/** A piece waiting for its session to be spoken to. block: the piece between its marks, as the session will be given it. */
export interface Pending {
  id: string;
  at: number;
  from: Piece;
  to: { sessionId: string; where?: Place };
  text: string;
  block: string;
}

/** A session id is used as a folder name: only the letters the clients make ids of. */
const plain = (id: string) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id);

/** Set pieces to wait. Each is a file of its own, so that the hook taking some and this adding others never meet. */
export function queuePieces(rows: Pending[]): void {
  for (const row of rows) {
    if (!plain(row.to.sessionId) || !plain(row.id)) throw new Error("이 세션에는 걸어 둘 수 없습니다");
    const dir = join(pending(), row.to.sessionId);
    mkdirSync(dir, { recursive: true });
    const part = join(dir, "." + row.id + ".part"); // the hook reads only names ending in .json: it never sees a file half written
    writeFileSync(part, JSON.stringify(row));
    renameSync(part, join(dir, row.id + ".json"));
  }
  if (rows.length) writeFileSync(join(home(), "node"), process.execPath);
}

export function readPending(): Pending[] {
  const out: Pending[] = [];
  let sessions: string[] = [];
  try {
    sessions = readdirSync(pending());
  } catch {
    return out;
  }
  for (const session of sessions) {
    let names: string[] = [];
    try {
      names = readdirSync(join(pending(), session));
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      try {
        const row = JSON.parse(readFileSync(join(pending(), session, name), "utf8"));
        if (row?.id && row.from?.itemId && row.to?.sessionId === session && typeof row.text === "string") out.push(row);
      } catch { /* taken by the hook between the listing and the reading */ }
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/** Take a waiting piece back. False when it is no longer there: the hook was quicker. */
export function dropPending(sessionId: string, id: string): boolean {
  if (!plain(sessionId) || !plain(id)) return false;
  const dir = join(pending(), sessionId);
  try {
    unlinkSync(join(dir, id + ".json"));
  } catch {
    return false;
  }
  try {
    rmdirSync(dir); // only when nothing else waits for the session
  } catch { /* still in use */ }
  return true;
}

/** A file sent along with a message, as the screen hands it over: its name, its kind, and its bytes in base64. */
export interface Upload { name: string; type: string; data: string }
/** Where such a file was put. image: a picture the clients take as one; any other file the agent is told the path of. */
export interface Saved { path: string; name: string; type: string; image: boolean }

/** The kinds of picture both clients take as a picture. */
const PICTURES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
export const UPLOAD_ROOM = 10 * 1024 * 1024;
export const UPLOAD_MOST = 8;

/** A path as that of a file this tool kept to go with a message (uploads/), if it is one and the file is there;
 *  null otherwise. A path is taken from a record, which anything may have written: only what lies in the tool's own
 *  folder of such files is ever read by it and handed on, wherever a link in that folder may lead. */
export function uploadedFile(path: string): string | null {
  try {
    const root = realpathSync(join(home(), "uploads"));
    const real = realpathSync(path);
    return real.startsWith(root + sep) && statSync(real).isFile() ? real : null;
  } catch {
    return null; // no such folder, or no such file
  }
}

/** Keep the files that go with a message. dir: the folder they were put in, one for each message, or null when
 *  there were none. Throws with the reason when they are more or larger than is taken. */
export function saveUploads(files: unknown, now = Date.now()): { dir: string | null; saved: Saved[] } {
  const list = (Array.isArray(files) ? files : []).filter((one): one is Upload => Boolean(one) && typeof one.name === "string" && typeof one.type === "string" && typeof one.data === "string");
  if (!list.length) return { dir: null, saved: [] };
  if (list.length > UPLOAD_MOST) throw new Error("한 번에 " + UPLOAD_MOST + "개까지 붙일 수 있습니다");
  const bodies = list.map((one) => Buffer.from(one.data, "base64"));
  if (bodies.reduce((sum, body) => sum + body.length, 0) > UPLOAD_ROOM) throw new Error("붙인 것이 모두 합쳐 10MB를 넘습니다");
  const dir = join(home(), "uploads", new Date(now).toISOString().replace(/[-:]/g, "").slice(0, 15) + "-" + randomBytes(3).toString("hex"));
  mkdirSync(dir, { recursive: true });
  const taken = new Set<string>();
  const saved = list.map((one, at): Saved => {
    // a name is kept as it was but for what could lead out of the folder or trip a shell
    let name = (one.name.split(/[\\/]/).pop() ?? "").replace(/[\u0000-\u001f"'\x60$;&|<>*?]/g, "_").replace(/^\.+/, "").slice(-120) || "file";
    for (let n = 2; taken.has(name); n += 1) name = name.replace(/(\.[^.]*)?$/, (ext) => "-" + n + ext);
    taken.add(name);
    const path = join(dir, name);
    writeFileSync(path, bodies[at]);
    return { path, name, type: one.type, image: PICTURES.has(one.type) };
  });
  return { dir, saved };
}

/** A message that waits for its session, as it is kept. keeper: the server that is to send it, "" when that one let it
 *  go. at, of: the process that server is, and the computer it is on. What else it holds is the server's own (server.ts). */
export interface KeptFollowUp { session: string; keeper: string; at?: number; of?: string }
const followUp = (session: string) => join(home(), "follow-ups", session + ".json");
/** A server that is there touches what it keeps every second or two: what lay longer than this is nobody's. */
export const NOBODYS = 20_000;
/** Whether the server that keeps it is gone, or has let it go. */
function nobodys(kept: KeptFollowUp, now: number): boolean {
  if (kept.keeper === "" || now - statSync(followUp(kept.session)).mtimeMs >= NOBODYS) return true;
  if (typeof kept.at !== "number" || kept.of !== hostname()) return false;
  try { process.kill(kept.at, 0); return false; } catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; } // (asks whether there is such a process, and sends it nothing)
}

function followUpOf(session: string): (KeptFollowUp & Record<string, unknown>) | null {
  try {
    const kept = JSON.parse(readFileSync(followUp(session), "utf8"));
    return kept?.session === session && typeof kept.keeper === "string" ? kept : null;
  } catch {
    return null; // nothing waits for it
  }
}

export function keepFollowUp(kept: KeptFollowUp): void {
  if (!plain(kept.session)) throw new Error("이 세션에는 메시지를 예약할 수 없습니다");
  const dir = join(home(), "follow-ups");
  mkdirSync(dir, { recursive: true });
  const part = join(dir, "." + kept.session + ".part"); // written whole or not at all: the only copy of what was said
  writeFileSync(part, JSON.stringify({ ...kept, ...(kept.keeper ? { at: process.pid, of: hostname() } : {}) }), { mode: 0o600 });
  renameSync(part, followUp(kept.session));
}

export function dropFollowUp(session: string, keeper: string): void {
  if (!plain(session) || followUpOf(session)?.keeper !== keeper) return;
  try { unlinkSync(followUp(session)); } catch { /* gone already */ }
}

/** Say that its keeper is still there. False when it is this one's no longer: held up too long, it lost it to another
 *  server, which may have sent it and cleared it away since. */
export function touchFollowUp(session: string, keeper: string, now = Date.now()): boolean {
  if (followUpOf(session)?.keeper !== keeper) return false;
  try { utimesSync(followUp(session), now / 1000, now / 1000); } catch { /* it is only not said */ }
  return true;
}

/** The message that another server, which is there, keeps for this session. */
export function followUpElsewhere(session: string, keeper: string, now = Date.now()): (KeptFollowUp & Record<string, unknown>) | null {
  const kept = plain(session) ? followUpOf(session) : null;
  try { return kept && kept.keeper !== keeper && !nobodys(kept, now) ? kept : null; } catch { return null; }
}

/** Take over the messages whose server is gone. since: when that server was last there. */
export function takeFollowUps(keeper: string, now = Date.now()): { kept: KeptFollowUp & Record<string, unknown>; since: number }[] {
  let names: string[] = [];
  try {
    names = readdirSync(join(home(), "follow-ups")).filter((name) => name.endsWith(".json"));
  } catch { /* nothing was ever kept */ }
  const taken: { kept: KeptFollowUp & Record<string, unknown>; since: number }[] = [];
  for (const name of names) {
    const session = name.slice(0, -5);
    const kept = plain(session) ? followUpOf(session) : null;
    if (!kept || kept.keeper === keeper) continue;
    try {
      const since = statSync(followUp(session)).mtimeMs;
      if (!nobodys(kept, now)) continue;
      keepFollowUp({ ...kept, keeper });
      taken.push({ kept: { ...kept, keeper }, since });
    } catch { /* gone meanwhile, or not to be written: it is looked at again */ }
  }
  return taken;
}

/** The turns that were under way when a server ended, and ended with it: the next one that starts tells of them. */
const brokenOff = () => join(home(), "broken-off.json");
export function keepBroken(turns: Sent[]): void {
  mkdirSync(home(), { recursive: true });
  writeFileSync(brokenOff(), JSON.stringify([...takeBroken(), ...turns]), { mode: 0o600 });
}
export function takeBroken(): Sent[] {
  try {
    const kept = JSON.parse(readFileSync(brokenOff(), "utf8"));
    unlinkSync(brokenOff());
    return (Array.isArray(kept) ? kept : []).filter((one) => typeof one?.id === "string" && typeof one.session === "string" && typeof one.project === "string" && typeof one.title === "string" && typeof one.at === "number");
  } catch {
    return []; // there were none
  }
}

/** Clear away what was left behind by something that stopped half way. The server does this when it starts, and
 *  now and then after.
 *  A piece that was taken and never let go (by a hook that died, or by a server that did, in the middle of handing
 *  it over) waits again; unless it was written down as gone, and then the session's record says whether it arrived.
 *  Only what has lain for ten minutes is touched: a piece being handed over right now is left alone.
 *  Files half written, the whole texts kept for long pieces (pieces/<id>.txt) once they are two weeks old, and
 *  the files sent along with messages (uploads/) once they are thirty days old, go. */
export function tidyStore(now = Date.now()): { back: number; gone: number } {
  const done = { back: 0, gone: 0 };
  const stale = 10 * 60_000;
  const age = (path: string) => { try { return now - statSync(path).mtimeMs; } catch { return 0; } };
  const drop = (path: string) => { try { unlinkSync(path); done.gone += 1; } catch { /* gone already */ } };
  const list = (dir: string) => { try { return readdirSync(dir); } catch { return [] as string[]; } };
  const sent = new Set(readTransfers().map((row) => row.id));
  for (const session of list(pending())) {
    const dir = join(pending(), session);
    for (const name of list(dir)) {
      const path = join(dir, name);
      if (age(path) < stale) continue;
      const taken = /^(.+\.json)\.(?:sending|\d+\.taken)$/.exec(name);
      if (taken) {
        let id = "";
        try { id = String(JSON.parse(readFileSync(path, "utf8"))?.id ?? ""); } catch { /* not a piece */ }
        const wait = join(dir, taken[1]);
        if (id && !sent.has(id) && !existsSync(wait)) {
          try { renameSync(path, wait); done.back += 1; } catch { /* taken by something else meanwhile */ }
        } else drop(path);
      } else if (name.startsWith(".") && name.endsWith(".part")) drop(path);
    }
    try { rmdirSync(dir); } catch { /* something waits there */ }
  }
  for (const name of list(join(home(), "pieces"))) if (name.endsWith(".txt") && age(join(home(), "pieces", name)) > 14 * 24 * 3600_000) drop(join(home(), "pieces", name));
  if (age(join(home(), ".basket.part")) > stale) drop(join(home(), ".basket.part"));
  for (const name of list(join(home(), "follow-ups"))) if (name.startsWith(".") && name.endsWith(".part") && age(join(home(), "follow-ups", name)) > stale) drop(join(home(), "follow-ups", name));
  for (const name of list(join(home(), "summaries"))) if (name.startsWith(".") && name.endsWith(".part") && age(join(home(), "summaries", name)) > stale) drop(join(home(), "summaries", name));
  for (const name of list(join(home(), "uploads"))) {
    const dir = join(home(), "uploads", name);
    if (age(dir) < 30 * 24 * 3600_000) continue;
    try { rmSync(dir, { recursive: true, force: true }); done.gone += 1; } catch { /* not ours to clear */ }
  }
  return done;
}

/** Take the pieces that wait for a session, to send them along with a message from this tool. Taken the way the hook
 *  takes them (by renaming), so that the client's hook, called for the same message, finds nothing to add a second
 *  time. done: they went. back: the session did not take the message; they wait again. */
export function takePending(sessionId: string): { rows: Pending[]; done(): void; back(): void } {
  const held: { row: Pending; taken: string; name: string }[] = [];
  const dir = join(pending(), sessionId);
  let names: string[] = [];
  if (plain(sessionId)) {
    try {
      names = readdirSync(dir).filter((name) => name.endsWith(".json"));
    } catch { /* nothing waits for it */ }
  }
  for (const name of names) {
    const taken = join(dir, name + ".sending");
    try {
      renameSync(join(dir, name), taken);
    } catch {
      continue; // the hook, or a cancel, was quicker
    }
    try {
      const row = JSON.parse(readFileSync(taken, "utf8"));
      if (row?.id && row.from?.itemId && row.to?.sessionId === sessionId && typeof row.text === "string" && typeof row.block === "string") {
        held.push({ row, taken, name: join(dir, name) });
        continue;
      }
    } catch { /* not a piece */ }
    try { unlinkSync(taken); } catch { /* gone already */ }
  }
  held.sort((a, b) => a.row.at - b.row.at);
  return {
    rows: held.map((one) => one.row),
    done() {
      for (const one of held) try { unlinkSync(one.taken); } catch { /* gone already */ }
      try { rmdirSync(dir); } catch { /* more were set meanwhile, or there was nothing */ }
    },
    back() {
      for (const one of held) try { renameSync(one.taken, one.name); } catch { /* leave it */ }
    },
  };
}
