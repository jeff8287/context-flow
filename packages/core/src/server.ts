// The local API and the screen's files. Listens on 127.0.0.1 only. It reads the clients' records, and it can carry
// on a session's talk, or begin a session, through the session's own client (talk.ts). What it writes itself is the pieces: the ones it
// sent from one session to another, and the ones set to wait for a session's next prompt; and the summaries a session's
// agent wrote to be handed on as pieces (store.ts).
import { randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { userInfo } from "node:os";
import type { Duplex } from "node:stream";
import { basename, extname, isAbsolute, join, normalize, resolve, sep } from "node:path";
import { agyHome, antigravityHome } from "./antigravity.ts";
import { geminiHome } from "./gemini.ts";
import { HOME } from "./home.ts";
import { claudeHome, stoodAfter, stoodBefore } from "./claude.ts";
import { orcaChatDb, orcaHeld, readOrcaDoing } from "./orca-chat.ts";
import { claudeBlock, claudeStatus, installClaudePlugin } from "./claude-client.ts";
import { codexHome, forkAfter, forkPoint, ownRecords } from "./codex.ts";
import { askCodexOfHooks } from "./hooks.ts";
import { makeBundle, maskBundle, type Spot } from "./bundle.ts";
import { folderNamed, foldersIn, nearTrees } from "./folders.ts";
import { searchSessionFiles } from "./file-search.ts";
import { freshPlan } from "./fresh.ts";
import { filesIn, filesNote, pieceBlock, withBlocks } from "./links.ts";
import type { Client, Conclusion, FollowUp, Place, Project, Sent, Session, SessionHead, Transfer } from "./model.ts";
import { picturesOf, SHOWN } from "./pictures.ts";
import { countSteps, doingOf, readSteps, stepsIn } from "./steps.ts";
import { emptySession, mainSession } from "./session-colours.ts";
import { findIn, goneOf, talkOf } from "./read.ts";
import { addFolder, foldersNote, forgetKept, listed, lookAgain, projectActivity, projectFor, readProjects, shown } from "./projects.ts";
import { allowedCwd, createShellManager, openExternalTerminal, resumeCommandOf } from "./terminal.ts";
import { createPtyManager } from "./pty.ts";
import { acceptWebSocket, type WebSocketConn } from "./ws.ts";
import { buildSnapshot, findProjects, nearestProject, type Built } from "./snapshot.ts";
import { contextOf, findSession } from "./context.ts";
import { calledMap, calledSent, mark, marked, markedMap, namedSteps, pins, unread } from "./marks.ts";
import { standalonePage } from "./standalone.ts";
import { sentLog, type Hearer } from "./sent.ts";
import { apiToken, appendTransfers, dropFollowUp, dropPending, followUpElsewhere, hideProject, keepBroken, keepFolder, keepFollowUp, keepSummary, type KeptFolder, NOBODYS, queuePieces, readBasket, readConclusions, readHidden, readSummary, saveUploads, takeBroken, takeFollowUps, takePending, tidyStore, touchFollowUp, uploadedFile, writeBasket, writeConclusions, type Pending } from "./store.ts";
import { tracePiece } from "./trace.ts";
import { canStart, listModels, startFork, startNew, startTurn, summarize, type Along, type Turn } from "./talk.ts";
import { askOrca, whenOrcaChanges } from "./orca.ts";
import { makeTour, markTour } from "./tour.ts";
import { START_AGAIN } from "./service.ts";
import { update, updateState } from "./update.ts";
import { forks, goneOn, oneAtATime, oneLine, STARTING, starts, talks, within } from "./util.ts";
import { grown, Interest, watchRecords, type Changed } from "./watch.ts";

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json",
  ".png": "image/png", ".webmanifest": "application/manifest+json; charset=utf-8" }; // the last two: what makes the screen an app (its icons, and what it says of itself)
const LOCAL_PICTURE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

async function body(request: IncomingMessage): Promise<Record<string, unknown>> {
  let text = "";
  for await (const chunk of request) {
    text += String(chunk);
    if (text.length > 16_000_000) throw new Error("너무 깁니다"); // room for the files that may go with a message
  }
  const parsed = JSON.parse(text || "{}");
  return parsed && typeof parsed === "object" ? parsed : {};
}

type Cut = { transfer: Transfer; block: { id: string; from: string; kind: string; text: string } };

/** What a message from the screen brings besides its words and its pieces: the files (kept here, to be handed to the
 *  client or read by the agent), the model asked for and how hard it is to think. note: what the agent is told of the files that are not
 *  pictures, put after the words. all: the same of every file, for a client that is handed words alone (Orca). Throws with the reason when the files are more or larger than is taken. */
function alongOf(asked: Record<string, unknown>): { along: Along; note: string; all: string; count: number } {
  const { dir, saved } = saveUploads(asked.files);
  const model = typeof asked.model === "string" && /^[\w.:/@-]{1,100}$/.test(asked.model) ? asked.model : undefined;
  const effort = typeof asked.effort === "string" && /^[a-z]{1,16}$/.test(asked.effort) ? asked.effort : undefined;
  const others = saved.filter((one) => !one.image);
  return {
    along: { images: saved.filter((one) => one.image).map((one) => ({ path: one.path, type: one.type })), dirs: others.length && dir ? [dir] : [], ...(model ? { model } : {}), ...(effort ? { effort } : {}) },
    note: filesNote(others.map((one) => one.path)),
    all: filesNote(saved.map((one) => one.path)),
    count: saved.length,
  };
}
/** What each client is called on the screen. */
const CLIENT_NAME: Record<Client, string> = { codex: "Codex", claude: "Claude Code", gemini: "Gemini CLI", antigravity: "Gemini 앱", agy: "agy CLI", orca: "Orca 채팅" };
const brings = (asked: Record<string, unknown>) => Array.isArray(asked.files) && asked.files.length > 0;

/** The pieces asked for, cut from the records by where they are, so that what goes is what was said there. Null when
 *  one is not found. to: the receiving session (its id is "" when it is yet to be given one) and what it is.
 *  A piece may come from another project and says so: it is cut from that project's records, and both of its ends
 *  are written down in full with it, since neither project's records hold the other end.
 *  A summary its session's agent wrote (summary: its id) is the one kept here, of the talk up to the item it names. */
async function cut(read: (project: string) => Promise<Built | null>, home: Built, picked: Record<string, unknown>[], to: { sessionId: string; where: Place }, now: number): Promise<Cut[] | null> {
  const said = { prompt: "요청", answer: "답변", change: "변경", summary: "요약" } as const;
  const out: Cut[] = [];
  const others = new Map<string, Built | null>();
  for (const one of picked) {
    // on the map (which may hold several projects), or else in the project the piece says it is from
    let made: Built | null | undefined = home;
    // (an item of the talk, or of what the session said and then left behind: a piece is cut from either)
    const id = String(one?.itemId ?? "");
    let item = home.bodies.get(id) ?? home.left.get(id);
    const named = typeof one?.project === "string" ? one.project : "";
    if (!item && named) {
      if (!others.has(named)) others.set(named, await read(named));
      made = others.get(named);
      item = made?.bodies.get(id) ?? made?.left.get(id);
    }
    const start = Number(one?.start);
    const end = Number(one?.end);
    const summary = one?.summary === undefined ? null : readSummary(String(one.summary));
    if (one?.summary !== undefined && (!summary || summary.sessionId !== one?.sessionId || summary.itemId !== id)) return null;
    if (!made || !item || item.sessionId !== one?.sessionId) return null;
    if (!summary && (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > item.text.length || start >= end)) return null;
    const source = made.snapshot.sessions.find((other) => other.id === item.sessionId);
    const from = source ? placeOf(made, source) : null;
    const far = from && from.project !== to.where.project ? from : null; // the two ends are sessions of different projects
    const mark = "cf" + randomUUID().replace(/-/g, "").slice(0, 12);
    const text = summary ? summary.text : item.text.slice(start, end);
    const piece = summary ? { sessionId: item.sessionId, itemId: item.id, start: 0, end: 0, summary: summary.id } : { sessionId: item.sessionId, itemId: item.id, start, end };
    out.push({
      transfer: { id: mark, at: now, from: { ...piece, ...(far ? { where: far } : {}) }, to: { sessionId: to.sessionId, ...(far ? { where: to.where } : {}) }, text },
      block: { id: mark, from: "‘" + (source?.title ?? "") + "’ (" + (source ? CLIENT_NAME[source.client] : "") + (far ? ", 프로젝트 " + far.projectName : "") + ")", kind: said[summary ? "summary" : item.kind], text },
    });
  }
  return out;
}
/** What a session is, said in full: its own project (of the several that may be on the map), its name, its client. */
function placeOf(made: Built, session: Pick<Session, "projectId" | "title" | "client">, project?: Project): Place {
  const own = project ?? (made.snapshot.projects ?? []).find((one) => one.id === session.projectId) ?? made.snapshot.project;
  return { project: own.id, projectName: own.name, title: session.title, client: session.client };
}

/** A screen that asked to be told when what it shows has changed. key: the project it shows, or the several, as a
 *  snapshot of them is known by. */
interface Screen { key: string; interest: Interest; tell(event: unknown): void; timer: ReturnType<typeof setTimeout> | null; last: number }

/** The server that was started: which port it took (the one asked for, or any when 0 was asked for), and how to end it. */
export interface Served { ready: Promise<number>; close(): Promise<void> }

/** Whether a request shows the key of this computer's user (store.ts apiToken), as a plugin does. */
function keyed(request: IncomingMessage): boolean {
  const shown = request.headers["x-context-flow-token"];
  if (typeof shown !== "string") return false;
  const key = Buffer.from(apiToken());
  const given = Buffer.from(shown);
  return given.length === key.length && timingSafeEqual(given, key);
}

/** Pieces a plugin took to put in a prompt it is about to send (/api/take), held until it says whether that went. */
interface Taken { waited: ReturnType<typeof takePending>; transfers: Transfer[]; timer: ReturnType<typeof setTimeout> }

interface Outbound {
  text: string;
  pieces: Cut[];
  more: ReturnType<typeof alongOf>;
  /** Say it in a process of this tool's own, though Orca holds the session as a chat. */
  own?: boolean;
}

/** A message that waits for its session's turn to end. It is kept on the disk as well (store.ts), so that it outlives
 *  this server. */
interface Reserved {
  id: string;
  who: Hearer;
  message: Outbound;
  /** When the person said it. */
  said: number;
  /** It is being handed over. In what is kept: it was when the server that kept it went, so it may have gone in. */
  turn?: string;
  /** It could not be handed over: it is not tried again until the person says so. */
  error?: string;
  /** Though it failed, it may have gone in. */
  maybe?: true;
  /** It is on the disk: where it is not any more, another server took it. (Not of what is kept.) */
  written?: boolean;
}

/** How long a reserved message may be late for its server having been gone. After that the person is asked first: what
 *  it answers to may be long past. */
const LATE = 10 * 60_000;
/** A reserved message as it was kept, if it is one. */
const reservedOf = (kept: Record<string, unknown>): Reserved | null => {
  const { id, who, said, message, turn, error, maybe } = kept as Partial<Record<keyof Reserved, any>>;
  if (typeof id !== "string" || typeof who?.session !== "string" || typeof who.project !== "string" || typeof message?.text !== "string" || !Array.isArray(message.pieces) || !message.more?.along) return null;
  return { id, who, message, said: typeof said === "number" ? said : Date.now(), ...(turn ? { turn: String(turn) } : {}), ...(error ? { error: String(error) } : {}), ...(maybe ? { maybe: true } : {}) };
};

const reservation = ({ id, message, turn, error }: Reserved): FollowUp => ({
  id, text: message.text, pieces: message.pieces.length, files: message.more.count,
  status: error ? "failed" : turn ? "sending" : "waiting",
  ...(error ? { error } : {}),
});

/** checkout: the folder of the code this server runs, when the screen may bring the server and itself up to that code
 *  (update.ts). The server `cli.ts serve` starts is given it; the demo's and the tests' are not. */
export function serve(port: number, webDir: string, checkout?: string): Served {
  const built = new Map<string, Built>();
  const turns = new Map<string, Turn>();
  const followUps = new Map<string, Reserved>(); // by session
  const keeper = randomUUID(); // what this server keeps on the disk is kept under this name
  const sending = new Set<string>();
  const takes = new Map<string, Taken>();
  const shells = createShellManager();
  const ptys = createPtyManager();
  const sockets = new Set<WebSocketConn>();
  const upgradedSockets = new Set<Duplex>();
  const summarizing = new Set<string>(); // the sessions whose agent is writing a summary now
  let updating = false;
  let closing = false;
  let bound = port;
  apiToken(); // made now, so that a plugin finds it as soon as the server is up
  // the first-run tour is offered by the server that knows the code it runs: its own process is started from there
  const tourScript = checkout ? join(checkout, "demo", "tour.ts") : "";
  const tour = tourScript && existsSync(tourScript) ? makeTour(tourScript, webDir, () => bound) : null;
  // The screens are told when the records change, so that they need not ask to find out. A burst of writing is told
  // of once it has had a moment to end, and a screen is told at most once a second.
  const screens = new Set<Screen>();
  const paths = new WeakMap<Built, Set<string>>();
  const knownOf = (made: Built): Set<string> => {
    let known = paths.get(made);
    if (!known) {
      // (a record kept in SQLite grows in its write-ahead log, until the log is put back into it)
      known = new Set(made.snapshot.sessions.flatMap((session) => (session.recordPath ? [session.recordPath, session.recordPath + "-wal"] : [])));
      paths.set(made, known);
    }
    return known;
  };
  const nudge = (screen: Screen) => {
    if (screen.timer) return;
    screen.timer = setTimeout(() => {
      screen.timer = null;
      screen.last = Date.now();
      screen.tell({ t: "changed" });
    }, Math.max(150, screen.last + 1000 - Date.now()));
  };
  const heard = (change: Changed) => {
    for (const screen of screens) {
      const made = built.get(screen.key);
      if (screen.interest.matters(change, made ? knownOf(made) : null)) nudge(screen);
    }
  };
  // what Codex says of this tool's hook comes a moment after a map is read: the screens read it again when it differs
  askCodexOfHooks(() => { for (const screen of screens) nudge(screen); });
  // what Orca knows of its worktrees is asked for now, behind the first maps, and the screens read theirs again when it
  // comes or changes
  whenOrcaChanges(() => { for (const screen of screens) nudge(screen); });
  void askOrca();
  const watcher = watchRecords(heard);
  // A record that its client keeps open and adds to is not told of by the watch (watch.ts says why): the records the
  // screens know are looked at once a second for whether they have grown. Nobody listening, nothing is looked at.
  const sizes = new Map<string, number | string>();
  const looking = setInterval(() => {
    if (!screens.size) return sizes.clear();
    const known = new Set<string>();
    for (const screen of screens) {
      const made = built.get(screen.key);
      if (made) for (const path of knownOf(made)) known.add(path);
    }
    for (const path of grown(known, sizes)) heard({ where: "records", path });
  }, 1000);
  looking.unref();
  const changed = () => { for (const screen of screens) nudge(screen); };
  /** When sessions were last marked, rising with each time: a screen that hears of two in the wrong order can tell. */
  let marksAt = 0;
  // what became of what is said from here is told to every screen at once: it may be of a session no screen has open
  const sent = sentLog((now) => { for (const screen of screens) screen.tell({ t: "sent", ...calledSent(now) }); });
  const activeTurn = (session: string) => [...turns.values()].find((turn) => turn.sessionId === session && !turn.done);
  /** A turn this server runs changes what its session is doing, and the server knows it before any record says so. */
  const follow = (turn: Turn) => {
    changed();
    turn.listen((event) => {
      if (event.t === "ask" || event.t === "answered" || event.t === "done") changed();
      if (event.t === "done" && followUps.has(turn.sessionId)) queueMicrotask(() => void checkFollowUps());
    });
  };
  // wanted: a project (its id, a folder of it, or its name), or several put on one map (their ids, joined by commas)
  const build = async (wanted: string): Promise<Built | null> => {
    const { projects, assigned, from } = readProjects();
    const chosen = findProjects(wanted, projects);
    if (!chosen.length) return null;
    const made = await buildSnapshot(chosen.length === 1 ? chosen[0] : chosen, assigned);
    const note = foldersNote(from, chosen);
    if (note) made.snapshot.notes.push(note);
    // A turn this tool is running is known here at first hand: the session is at work, and waits to be allowed something
    // for as long as a request of its turn is unanswered.
    for (const turn of turns.values()) {
      const session = turn.done ? undefined : made.snapshot.sessions.find((one) => one.id === turn.sessionId);
      if (!session || session.activity === "archived") continue;
      session.activity = "running";
      const asked = new Set<string>();
      for (const event of turn.events) {
        if (event.t === "ask") asked.add(event.id);
        else if (event.t === "answered") asked.delete(event.id);
      }
      if (asked.size) session.needs = "approval";
    }
    // A turn that failed is told of until the person has seen it, or has gone on with the session somewhere else. (One
    // that waits to be sent again stays: its words are nowhere else.)
    // Nor does what was reserved before it failed, and went by itself after it, say that the person knows.
    const { sent: said } = sent.now();
    const byItself = (one: Sent) => said.some((other) => other.session === one.session && other.id !== one.id && other.said < one.at && (other.from ?? 0) >= one.at);
    const failed = said.filter((one) => one.state === "failed" && !one.reserved && !one.seen && !byItself(one));
    for (const one of goneOn(failed, made.snapshot.items)) sent.seen(one.session, one.id);
    built.set(made.snapshot.project.id, made);
    for (const screen of screens) if (screen.key === made.snapshot.project.id) screen.interest.settle(knownOf(made));
    return made;
  };
  // A map is made from every record of its projects. A record read before is kept while its file stays the same, but
  // the first map after the server starts takes a few seconds in a big project, and the screens of a project ask for it
  // together (after the server starts, when its records change). One is made at a time, and those who ask while it is
  // made share the next, so that they do not each read every record at once and hold each other up.
  const read = oneAtATime(build);
  // A session can be on several maps that were read (its project alone, and beside another). The one read last knows
  // the most, so that is the one asked about a session or an item.
  const newestFirst = () => [...built.values()].sort((one, other) => other.snapshot.madeAt - one.snapshot.madeAt);
  /** A session as it was read last, of whichever project. */
  const lastRead = (id: string): Session | undefined => {
    for (const made of newestFirst()) {
      const found = made.snapshot.sessions.find((one) => one.id === id);
      if (found) return found;
    }
  };

  /** Both immediate and reserved messages take the same path to the client, including pieces waiting for its hook.
   *  id: the reservation's, when it is one. */
  const deliver = (session: Session, who: Hearer, message: Outbound, id?: string) => {
    const now = Date.now();
    for (const [id, turn] of turns) if (turn.done && now - turn.endedAt > 600_000) turns.delete(id);
    const { more } = message;
    const through = session.inOrca && !message.own ? orcaHeld().get(session.id) : undefined;
    const waited = takePending(session.id);
    const transfers = [
      ...waited.rows.map(({ block: _, ...row }) => row as Transfer),
      ...message.pieces.map(({ transfer }) => ({ ...transfer, at: now })),
    ];
    let turn: Turn;
    try {
      turn = startTurn(session, withBlocks(message.text + (through ? more.all : more.note), [
        ...waited.rows.map((row) => row.block),
        ...message.pieces.map((piece) => pieceBlock(piece.block)),
      ]), through ? { ...more.along, through } : more.along);
    } catch (error) {
      waited.back();
      throw error;
    }
    turns.set(turn.id, turn);
    follow(turn);
    sent.goes(who, turn, id);
    const stop = turn.listen((event) => {
      if (event.t === "prompt") return;
      stop();
      if (event.t === "done" && !event.ok) return waited.back();
      waited.done();
      appendTransfers(transfers);
    });
    return { turn, waited: waited.rows.length };
  };

  // The server also checks sessions that are busy outside this page. Run while a message is reserved even when
  // no screen is open. An unsuccessful start stays visible so the person can recover the message before trying again.
  const keep = (entry: Reserved) => {
    try {
      const { written: _, ...kept } = entry;
      keepFollowUp({ session: entry.who.session, keeper, ...kept });
      entry.written = true;
    } catch (error) {
      // What could not be written waits in this server alone, as it always did. That it waits is not left standing when
      // it goes: the next server would send it a second time.
      console.error("context-flow: 예약을 디스크에 남기지 못했습니다: " + String(error));
      if (!entry.turn) return;
      dropFollowUp(entry.who.session, keeper);
      entry.written = false;
    }
  };
  /** Whether it is still this server's to send. (One that was never written is nobody else's.) */
  const holds = (entry: Reserved) => !entry.written || touchFollowUp(entry.who.session, keeper);
  const letGoOf = (entry: Reserved) => {
    followUps.delete(entry.who.session);
    dropFollowUp(entry.who.session, keeper);
  };
  /** It could not be handed over: its words are kept for the person to send again or to take back. */
  const refused = (entry: Reserved, error: string, maybe = false) => {
    if (closing || followUps.get(entry.who.session) !== entry) return; // (taken back meanwhile; or the next server is to see to it)
    entry.turn = undefined;
    entry.error = error;
    entry.maybe = maybe || undefined;
    keep(entry);
    sent.kept(entry.who, entry.id, error, maybe, entry.said);
    changed();
  };
  /** Messages kept by a server that is gone are this one's from now on. */
  const takeOver = () => {
    for (const { kept, since } of takeFollowUps(keeper)) {
      const entry = reservedOf(kept);
      if (!entry) { dropFollowUp(kept.session, keeper); continue; }
      entry.written = true;
      followUps.set(kept.session, entry);
      const away = Date.now() - since;
      if (entry.error) sent.kept(entry.who, entry.id, entry.error, entry.maybe, entry.said);
      else if (entry.turn) refused(entry, "보내는 중에 서버가 꺼졌습니다. 이미 들어갔을 수도 있으니 다시 보내기 전에 대화를 확인해 주세요", true);
      else if (away > LATE) refused(entry, "서버가 " + Math.round(away / 60_000) + "분 동안 꺼져 있어서 보내지 않았습니다. 지금도 보낼 말이면 다시 보내 주세요");
      else sent.waits(entry.who, entry.id, entry.said);
      changed();
    }
  };
  let checkingFollowUps = false;
  const checkFollowUps = async () => {
    if (checkingFollowUps || updating || closing || !followUps.size) return;
    checkingFollowUps = true;
    const maps = new Map<string, Built | null>();
    try {
      for (const [id, entry] of [...followUps]) {
        if (entry.turn || entry.error || sending.has(id) || activeTurn(id)) continue;
        const { project } = entry.who;
        try {
          if (!maps.has(project)) maps.set(project, await read(project));
          const session = maps.get(project)?.snapshot.sessions.find((one) => one.id === id);
          if (followUps.get(id) !== entry || closing || updating) continue;
          if (!session || session.activity === "archived") throw new Error("이어 쓸 세션을 찾지 못했습니다");
          if (session.activity === "running") continue;
          if (session.client === "claude") {
            const blocked = await claudeBlock();
            if (blocked) throw new Error(blocked.error);
          }
          if (followUps.get(id) !== entry || closing || updating || activeTurn(id)) continue;
          if (!holds(entry)) continue; // another server's by now
          entry.turn = "going";
          keep(entry); // before it goes: should this server end now, it is not said a second time
          const { turn } = deliver(session, entry.who, entry.message, entry.id);
          entry.turn = turn.id;
          const stop = turn.listen((event) => {
            if (event.t === "prompt") return;
            stop();
            if (closing) return; // (what is kept says that it was going: the next server tells of it)
            // (it has gone in; or the person stopped it, who knows of it)
            if (event.t !== "done" || event.ok || sent.one(entry.id)?.state === "stopped") {
              letGoOf(entry);
              return changed();
            }
            refused(entry, event.error || "세션이 예약 메시지를 받지 못했습니다", event.maybe);
          });
        } catch (error) {
          refused(entry, error instanceof Error ? error.message : String(error));
        }
      }
    } finally {
      checkingFollowUps = false;
    }
  };
  for (const one of takeBroken()) sent.broke(one);
  takeOver();
  let looked = Date.now();
  let since = 0;
  const checking = setInterval(() => {
    const now = Date.now();
    // It was held up itself (the computer slept): what another server keeps looks left alone only because that one
    // slept as well. It is given its time to say that it is there.
    if (now - looked > 10_000) since = now;
    looked = now;
    for (const [id, entry] of [...followUps]) {
      if (holds(entry) || entry.turn) continue;
      followUps.delete(id);
      sent.ends(entry.id, "다른 Context Flow 서버가 이어받았습니다");
      changed();
    }
    if (now - since > NOBODYS) takeOver();
    void checkFollowUps();
  }, 1500);
  checking.unref();

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const send = (code: number, payload: unknown) => {
      response.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      response.end(JSON.stringify(payload));
    };
    try {
      // Only this machine's own page may talk to the API: a page from elsewhere could otherwise start a turn in a session.
      // A program on this computer (the Orca and Herdr plugins) shows instead the key only this user can read. A page
      // from elsewhere can neither read the key nor send that header: the browser first asks the server, which says no.
      const host = request.headers.host ?? "";
      const mine = host === "127.0.0.1:" + bound || host === "localhost:" + bound;
      if (url.pathname.startsWith("/api/") && !mine) return send(403, { error: "이 컴퓨터의 화면에서만 씁니다" });
      // A screen on the first-run tour is answered by the tour's own server, but for what is asked of the tour itself
      // (tour.ts). The cookie of a tour that is over is taken off, and the screen is answered from the person's records.
      if (tour && !url.pathname.startsWith("/api/tour")) {
        const on = tour.carries(request);
        if (on === "stale") response.setHeader("set-cookie", tour.end(request));
        else if (on) {
          if (request.method === "POST" && request.headers.origin !== "http://" + host) return send(403, { error: "이 화면에서 보낸 요청만 받습니다" });
          return tour.forward(request, response);
        }
      }
      if (request.method === "POST") {
        if ((request.headers.origin !== "http://" + host && !keyed(request)) || !String(request.headers["content-type"] ?? "").startsWith("application/json")) return send(403, { error: "이 화면에서 보낸 요청만 받습니다" });
        const asked = await body(request);
        if (url.pathname.startsWith("/api/tour/")) {
          if (!tour) return send(404, { error: "이 서버에는 둘러보기가 없습니다" });
          if (url.pathname === "/api/tour/progress") {
            const progress = tour.reach(request, asked.app, asked.value);
            return progress ? send(200, { progress }) : send(400, { error: "둘러보는 중인 화면이 아닙니다" });
          }
          if (url.pathname === "/api/tour/end") {
            // walked through to its end, or left before it: either way it is not offered first again
            markTour(asked.how === "done" ? "done" : "skipped");
            response.setHeader("set-cookie", tour.end(request));
            return send(200, { ok: true });
          }
          if (url.pathname === "/api/tour/start") {
            try {
              response.setHeader("set-cookie", await tour.start());
              return send(200, { ok: true });
            } catch (error) {
              return send(500, { error: error instanceof Error ? error.message : String(error) });
            }
          }
          return send(404, { error: "없습니다" });
        }
        if (url.pathname === "/api/claude/plugin") {
          try {
            await installClaudePlugin();
            return send(200, { installed: true });
          } catch (error) {
            return send(409, { error: error instanceof Error ? error.message : "Context Flow 플러그인을 설치하지 못했습니다." });
          }
        }
        if (url.pathname === "/api/send" || url.pathname === "/api/follow-up") {
          const reserve = url.pathname === "/api/follow-up";
          const text = typeof asked.text === "string" ? asked.text.trim() : "";
          const picked = Array.isArray(asked.pieces) ? (asked.pieces as Record<string, unknown>[]) : [];
          if (!text && brings(asked)) return send(400, { error: "붙인 것과 함께 보낼 말을 적어 주세요" });
          if (!text && !picked.length) return send(400, { error: "보낼 말이 없습니다" });
          // Read the records again first: whether the session is at work somewhere else is only known from them.
          const made = await read(String(asked.project ?? ""));
          const session = made?.snapshot.sessions.find((one) => one.id === asked.session);
          if (!made || !session) return send(404, { error: "그런 세션이 없습니다" });
          if (!talks(session.client)) return send(400, { error: CLIENT_NAME[session.client] + " 세션은 아직 이 화면에서 이어 쓸 수 없습니다. " + CLIENT_NAME[session.client] + "에서 이어 써 주세요" });
          if (updating || closing) return send(409, { error: "서버를 다시 여는 중입니다. 잠시 뒤 다시 보내 주세요" });
          const before = followUps.get(session.id);
          if (before?.error) return send(409, { error: "예약했다가 보내지 못한 메시지가 이 세션에 남아 있습니다. 대화를 열어 다시 보내거나 취소한 뒤에 보내 주세요" });
          if (before) return send(409, { error: "이 세션에 이미 예약한 메시지가 있습니다" });
          const other = followUpElsewhere(session.id, keeper);
          if (other) return send(409, { error: "함께 떠 있는 다른 Context Flow 서버에 이 세션의 예약이 남아 있습니다(‘" + oneLine(reservedOf(other)?.message.text ?? "", 40) + "’). 그 서버의 화면에서 보내거나 취소한 뒤에 보내 주세요" });
          if (sending.has(session.id)) return send(409, { error: "앞서 보낸 말을 준비하는 중입니다" });
          if (reserve && (session.activity === "archived" || session.origin === "subagent" || session.origin === "side")) {
            return send(400, { error: "이 세션에는 메시지를 예약할 수 없습니다" });
          }
          sending.add(session.id);
          try {
            if (!reserve) {
              if (activeTurn(session.id)) return send(409, { error: "이 세션은 앞서 보낸 말에 답하는 중입니다" });
              if (session.activity === "running") return send(409, { error: "이 세션은 지금 다른 곳에서 작업 중입니다. 메시지를 예약해 주세요" });
              const blocked = session.client === "claude" ? await claudeBlock() : undefined;
              if (blocked) return send(blocked.status, { error: blocked.error });
            }
            const place = placeOf(made, session);
            const who: Hearer = { ...place, session: session.id };
            const pieces = await cut(read, made, picked, { sessionId: session.id, where: place }, Date.now());
            if (!pieces) return send(400, { error: "붙인 조각을 기록에서 찾지 못했습니다. 기록을 다시 읽은 뒤 담아 주세요" });
            const more = alongOf(asked);
            const message: Outbound = { text, pieces, more, ...(asked.via === "own" ? { own: true } : {}) };
            if (reserve) {
              const entry: Reserved = { id: randomUUID(), who, message, said: Date.now() };
              keep(entry);
              followUps.set(session.id, entry);
              sent.waits(who, entry.id, entry.said);
              changed();
              return send(200, { followUp: reservation(entry) });
            }
            const { turn, waited } = deliver(session, who, message);
            return send(200, { turn: turn.id, waited });
          } catch (error) {
            return send(400, { error: error instanceof Error ? error.message : String(error) });
          } finally {
            sending.delete(session.id);
          }
        }
        if (url.pathname === "/api/follow-up/cancel" || url.pathname === "/api/follow-up/again") {
          const id = String(asked.session ?? "");
          const entry = followUps.get(id);
          if (!entry || entry.id !== asked.id || entry.turn) return send(200, { ok: false });
          if (url.pathname === "/api/follow-up/cancel") {
            letGoOf(entry);
            sent.ends(entry.id, "예약을 취소했습니다");
          } else {
            // One that failed waits again, as it was or in other words: it goes at once when the session is at rest. It
            // is kept all the while: should it fail again, its words are still there.
            if (!entry.error) return send(200, { ok: false });
            const text = typeof asked.text === "string" ? asked.text.trim() : "";
            if (text) entry.message = { ...entry.message, text };
            entry.error = entry.maybe = undefined;
            entry.said = Date.now();
            keep(entry);
            sent.waits(entry.who, entry.id, entry.said);
            void checkFollowUps();
          }
          changed();
          return send(200, { ok: true });
        }
        if (url.pathname === "/api/sent/seen") {
          // The person has seen how what they said ended. (Words kept to be sent again are told of until they are.)
          return send(200, { ok: sent.seen(String(asked.session ?? ""), String(asked.id ?? "")) });
        }
        if (url.pathname === "/api/new") {
          // Begin a session with a first request, and the pieces picked for it. It is begun by its own client. Unless
          // the person chose otherwise it works in the folder the first piece came from (the project's first folder
          // when there is none) and runs like the nearest session of that client: its model and what it may do
          // without asking (fresh.ts). It may be begun in a folder outside the projects on the map, chosen from the
          // disk: it is then of the project that folder is in, or of a project of its own.
          // project: the project it is of, for the screen to put on the map when it is not there.
          const text = typeof asked.text === "string" ? asked.text.trim() : "";
          const picked = Array.isArray(asked.pieces) ? (asked.pieces as Record<string, unknown>[]) : [];
          const wanted = asked.client as Client;
          const client = starts(wanted) ? wanted : null;
          if (!client) return send(400, { error: "어느 클라이언트로 시작할지 정해 주세요" });
          if (!text) return send(400, { error: "새 세션에 처음 할 말을 적어 주세요" });
          const blocked = client === "claude" ? await claudeBlock() : undefined;
          if (blocked) return send(blocked.status, { error: blocked.error });
          const now = Date.now();
          let begun: { cwd: string; like: Session | null; pieces: Cut[]; into?: Project; keep?: string };
          if (!asked.project) {
            // The first session of all, begun in a folder the person chose before there is a project to begin it in:
            // with no pieces (there is no session yet to cut them from) and its client's own defaults. Its folder is a
            // project once the session has written its record (projects.ts).
            const cwd = folderNamed(asked.cwd);
            if (!cwd) return send(400, { error: "그런 폴더가 없습니다: " + String(asked.cwd ?? "") });
            if (cwd === "/") return send(400, { error: "맨 위 폴더에서는 시작하지 않습니다. 일할 폴더를 골라 주세요" });
            if (picked.length) return send(400, { error: "첫 세션에는 조각을 붙일 수 없습니다" });
            begun = { cwd, like: null, pieces: [] };
          } else {
            const made = await read(String(asked.project));
            if (!made) return send(404, { error: "그런 프로젝트가 없습니다" });
            const on = made.snapshot.projects ?? [made.snapshot.project];
            let named = typeof asked.cwd === "string" && asked.cwd ? asked.cwd : undefined;
            // A folder outside the projects on the map, chosen from the disk: the session is of the project it lies
            // in, or of a project of its own (the work tree it lies in, or itself), kept once the session has begun.
            let away: ReturnType<typeof projectFor> | null = null;
            if (named && !on.some((one) => within(named!, one))) {
              const folder = folderNamed(named);
              if (!folder) return send(400, { error: "그런 폴더가 없습니다: " + named });
              if (folder === "/") return send(400, { error: "맨 위 폴더에서는 시작하지 않습니다. 일할 폴더를 골라 주세요" });
              away = projectFor(folder);
              named = folder;
            }
            const plan = freshPlan(made.snapshot.project, made.snapshot.sessions, {
              client, from: String(picked[0]?.sessionId ?? ""), cwd: named, anywhere: Boolean(away),
              like: typeof asked.like === "string" && asked.like ? asked.like : undefined,
            });
            if ("error" in plan) return send(400, { error: plan.error });
            if (!existsSync(plan.cwd)) return send(400, { error: "새 세션이 일할 폴더가 없습니다: " + plan.cwd });
            // with several projects on the map, the new session is of the one whose folder it is begun in
            const into = away?.project ?? nearestProject(plan.cwd, on);
            const pieces = await cut(read, made, picked, { sessionId: "", where: placeOf(made, { projectId: null, title: oneLine(text, 80), client }, into) }, now);
            if (!pieces) return send(400, { error: "붙인 조각을 기록에서 찾지 못했습니다. 기록을 다시 읽은 뒤 담아 주세요" });
            begun = { cwd: plan.cwd, like: plan.like, pieces, into, keep: away && !away.known ? away.project.roots[0] : undefined };
          }
          const { cwd, like, pieces, into, keep } = begun;
          let more: ReturnType<typeof alongOf>;
          try {
            more = alongOf(asked);
          } catch (error) {
            return send(400, { error: String(error instanceof Error ? error.message : error) });
          }
          const { turn, ready } = startNew({ client, cwd, like }, withBlocks(text + more.note, pieces.map((piece) => pieceBlock(piece.block))), more.along);
          turns.set(turn.id, turn);
          follow(turn);
          // its folder may be one no session worked in before: the folders are looked for again once it has written
          // its record (it answers), and when it is done
          let told = false;
          turn.listen((event) => {
            if (event.t === "prompt" || (told && event.t !== "done")) return;
            told = true;
            lookAgain();
          });
          let kept = false;
          turn.listen((event) => {
            if (kept || event.t === "prompt" || !turn.sessionId) return;
            kept = true;
            if (event.t === "done" && !event.ok) return;
            appendTransfers(pieces.map((piece) => ({ ...piece.transfer, to: { ...piece.transfer.to, sessionId: turn.sessionId } })));
          });
          try {
            const session = await Promise.race([ready, new Promise<string>((_, reject) => setTimeout(() => reject(new Error("새 세션이 시작되지 않았습니다")), 20_000))]);
            const home = into ?? projectFor(cwd).project;
            sent.goes({ session, project: home.id, projectName: home.name, title: oneLine(text, 80), client }, turn);
            if (keep) keepFolder(keep); // a project of its own from now on, beside the others
            return send(200, { turn: turn.id, session, client, cwd, model: more.along.model ?? like?.model ?? null, ...(into ? { project: shown(into) } : {}) });
          } catch (error) {
            if (!turn.done) turn.stop();
            return send(502, { error: String(error instanceof Error ? error.message : error) });
          }
        }
        if (url.pathname === "/api/projects/forget") {
          // Take a project off the screen's list. One this screen put there (a folder put on the list, or a session was
          // begun in from here while it lay in no project) goes: only the note of it, no record is touched, and the
          // sessions there are on no map until it is put there again. Any other (the Codex sidebar's, or one found
          // from the folders) is not this tool's to drop: it is set apart, and the screen shows it apart to be put back.
          const project = readProjects().projects.find((one) => one.id === asked.project);
          if (!project) return send(404, { error: "그런 프로젝트가 없습니다" });
          if (!project.kept) {
            hideProject(project.id, true);
            const { projects, from } = readProjects();
            return send(200, { projects: listed(projects), from });
          }
          // gone: the folders let go, each with when it was kept, for the screen to put back as they were
          const gone = forgetKept(project);
          const { projects, from } = readProjects();
          // (where a session worked in its folder it is on the list for that still, found from the folders: taken off
          // the list, it is set apart like any other the screen did not put there)
          if (projects.some((one) => one.id === project.id)) hideProject(project.id, true);
          return send(200, { projects: listed(projects), from, gone });
        }
        if (url.pathname === "/api/projects/unhide") {
          // Put a project that was set apart back on the screen's list.
          const project = readProjects().projects.find((one) => one.id === asked.project);
          if (!project) return send(404, { error: "그런 프로젝트가 없습니다" });
          hideProject(project.id, false);
          const { projects, from } = readProjects();
          return send(200, { projects: listed(projects), from });
        }
        if (url.pathname === "/api/projects/add") {
          // A folder put on the list from the screen: the project it is of already (known), or a project of its own.
          const folder = folderNamed(asked.folder);
          if (!folder) return send(400, { error: "그런 폴더가 없습니다: " + String(asked.folder ?? "") });
          if (folder === "/") return send(400, { error: "맨 위 폴더는 프로젝트로 더하지 않습니다. 일할 폴더를 골라 주세요" });
          const added = addFolder(folder);
          const { projects, from } = readProjects();
          return send(200, { project: shown(added.project), known: added.known, projects: listed(projects), from });
        }
        if (url.pathname === "/api/projects/keep") {
          // Put folders back on the list as they were kept (what /api/projects/forget said it let go): where a project
          // stands on the list goes by when its folder was kept. A folder in a project already is that project's.
          const named = Array.isArray(asked.folders) ? (asked.folders as Record<string, unknown>[]) : [];
          if (!named.length) return send(400, { error: "다시 적을 폴더가 없습니다" });
          const folders: KeptFolder[] = [];
          for (const one of named) {
            const root = folderNamed(one?.root);
            if (!root || root === "/") return send(400, { error: "그런 폴더가 없습니다: " + String(one?.root ?? "") });
            folders.push({ root, at: Number(one?.at) > 0 ? Number(one.at) : Date.now() });
          }
          for (const one of folders) keepFolder(one.root, one.at);
          lookAgain();
          const { projects, from } = readProjects();
          // (a project put back on the list is on it: one that was set apart when it was taken off is so no more)
          const apart = new Set(readHidden());
          for (const project of projects) if (project.kept && apart.has(project.id)) hideProject(project.id, false);
          return send(200, { projects: listed(projects), from });
        }
        if (url.pathname === "/api/sessions/mark") {
          // What the person marks sessions with: a name of their own, kept at the top of the list, left out of it. Only
          // this tool's own note of it: no record is touched.
          const ids = Array.isArray(asked.sessions) ? [...new Set(asked.sessions.filter((one): one is string => typeof one === "string"))] : [];
          if (!ids.length || ids.length > 500) return send(400, { error: "표시할 세션을 골라 주세요" });
          const change = {
            ...(typeof asked.name === "string" ? { name: asked.name } : {}),
            ...(typeof asked.pin === "boolean" ? { pin: asked.pin } : {}),
            ...(typeof asked.hide === "boolean" ? { hide: asked.hide } : {}),
          };
          if (!Object.keys(change).length) return send(400, { error: "무엇을 바꿀지 없습니다" });
          const found: SessionHead[] = [];
          for (const id of ids) {
            const known = lastRead(id) ?? (await findSession(id, read, newestFirst()))?.session;
            // (one whose record is gone is still told of by its mark: that can be changed and taken away, and it does not
            // stand in the way of the others)
            const gone = known?.id === id ? undefined : unread(id);
            const session = gone ? (gone.projectId || !(change.pin || change.hide) ? gone : undefined) : known?.id === id ? known : undefined;
            if (!session) return send(404, { error: "그런 세션을 찾지 못했습니다" });
            found.push(session);
          }
          mark(found, change, Date.now());
          marksAt = Math.max(marksAt + 1, Date.now());
          const now = { at: marksAt, sessions: marked(found).map(({ id, title, given, pinned, hidden }) => ({ id, title, given, pinned, hidden })), pins: pins(lastRead) };
          // every screen that is open says it, not only the one it was done in: of the sessions of its map, which it reads
          // again (what else on it says their names comes with that), and at once of those that only its list has
          for (const screen of screens) screen.tell({ t: "marked", ...now });
          changed();
          return send(200, now);
        }
        if (url.pathname === "/api/fork") {
          // A new request goes to a fork made before a request being edited, or after a selected answer.
          const after = typeof asked.after === "string";
          const text = typeof asked.text === "string" ? asked.text.trim() : "";
          const title = after && typeof asked.title === "string" ? asked.title.trim().replace(/\s+/g, " ").slice(0, 80) : "";
          const picked = Array.isArray(asked.pieces) ? (asked.pieces as Record<string, unknown>[]) : [];
          if (!text) return send(400, { error: after ? "새 세션의 첫 말을 적어 주세요" : "고쳐 보낼 말을 적어 주세요" });
          const made = await read(String(asked.project ?? ""));
          const session = made?.snapshot.sessions.find((one) => one.id === asked.session);
          if (!made || !session) return send(404, { error: "그런 세션이 없습니다" });
          if (!forks(session.client)) return send(400, { error: CLIENT_NAME[session.client] + (after ? " 세션은 아직 이 화면에서 포크할 수 없습니다" : " 세션은 아직 이 화면에서 갈라 낼 수 없습니다") });
          if (session.origin === "subagent" || session.origin === "side") return send(400, { error: after ? "다른 세션에 딸린 대화는 포크할 수 없습니다" : "다른 세션에 딸린 대화는 갈라 낼 수 없습니다" });
          if (after && (session.activity === "running" || [...turns.values()].some((turn) => turn.sessionId === session.id && !turn.done))) {
            return send(409, { error: "작업 중인 세션입니다. 끝난 뒤에 포크하세요" });
          }
          const item = made.bodies.get(String(after ? asked.after : asked.item ?? ""));
          if (!item || item.sessionId !== session.id || (after ? item.kind !== "answer" || !item.final : item.kind !== "prompt")) {
            return send(404, { error: after ? "현재 대화에서 턴을 끝낸 답을 찾지 못했습니다. 기록을 다시 읽은 뒤 해 주세요" : "고칠 요청을 기록에서 찾지 못했습니다. 기록을 다시 읽은 뒤 해 주세요" });
          }
          if (!existsSync(session.cwd)) return send(400, { error: "세션이 일하던 폴더가 없습니다: " + session.cwd });
          const blocked = session.client === "claude" ? await claudeBlock() : undefined;
          if (blocked) return send(blocked.status, { error: blocked.error });
          const nth = (one: { id: string }) => Number(one.id.slice(one.id.lastIndexOf(":") + 1));
          const own = after || session.client === "codex"
            ? [...made.bodies.values()].filter((one) => one.sessionId === session.id).sort((one, other) => nth(one) - nth(other))
            : [];
          const next = after ? own.slice(own.indexOf(item) + 1).find((one) => one.kind === "prompt" && one.turnId !== item.turnId) : undefined;
          // Where the session is to be forked: each client names the place in its own way.
          let point: { from: string; at: string } | null | undefined;
          if (session.client === "claude") {
            const stood = session.recordPath && item.turnId
              ? after ? await stoodAfter(session.recordPath, item.turnId, next?.turnId ?? undefined) : await stoodBefore(session.recordPath, item.turnId)
              : { not: "found" as const };
            if ("not" in stood && stood.not === "summed") return send(400, { error: after ? "Claude Code가 이 답 뒤에 대화를 요약했습니다. 요약한 자리보다 앞에서는 포크할 수 없습니다" : "Claude Code가 이 요청 뒤에 대화를 요약했습니다. 요약한 자리보다 앞에서는 대화를 갈라 낼 수 없습니다" });
            if ("not" in stood && stood.not === "back") return send(400, { error: after ? "되감아서 지금 대화에 없는 답입니다. 여기서는 포크할 수 없습니다" : "되감아서 지금 대화에 없는 요청입니다. 여기서는 대화를 갈라 낼 수 없습니다" });
            point = "not" in stood ? undefined : stood.at === null ? null : { from: session.id, at: stood.at };
          } else {
            point = after ? forkAfter(session, own, item, next) : forkPoint(session, own, item);
          }
          if (point === undefined) return send(400, { error: after ? "이 답 뒤에서 포크할 자리를 기록에서 찾지 못했습니다" : "이 요청 앞에서 대화를 갈라 낼 곳을 기록에서 찾지 못했습니다" });
          const now = Date.now();
          const pieces = await cut(read, made, picked, { sessionId: "", where: placeOf(made, { projectId: session.projectId, title: title || oneLine(text, 80), client: session.client }) }, now);
          if (!pieces) return send(400, { error: "붙인 조각을 기록에서 찾지 못했습니다. 기록을 다시 읽은 뒤 담아 주세요" });
          let more: ReturnType<typeof alongOf>;
          try {
            more = alongOf(asked);
          } catch (error) {
            return send(400, { error: String(error instanceof Error ? error.message : error) });
          }
          const { turn, ready } = startFork(session, point, withBlocks(text + more.note, pieces.map((piece) => pieceBlock(piece.block))), { ...more.along, ...(title ? { title } : {}) });
          turns.set(turn.id, turn);
          follow(turn);
          let kept = false;
          turn.listen((event) => {
            if (kept || event.t === "prompt" || !turn.sessionId) return;
            kept = true;
            if (event.t === "done" && !event.ok) return;
            appendTransfers(pieces.map((piece) => ({ ...piece.transfer, to: { ...piece.transfer.to, sessionId: turn.sessionId } })));
          });
          try {
            const fork = await Promise.race([ready, new Promise<string>((_, reject) => setTimeout(() => reject(new Error(after ? "포크한 세션이 시작되지 않았습니다" : "갈라 낸 세션이 시작되지 않았습니다")), 20_000))]);
            sent.goes({ ...placeOf(made, { projectId: session.projectId, title: title || oneLine(text, 80), client: session.client }), session: fork }, turn);
            // from: the session the fork's record will name as the one it came out of; null when nothing was kept
            return send(200, { turn: turn.id, session: fork, from: point?.from ?? null });
          } catch (error) {
            if (!turn.done) turn.stop();
            return send(502, { error: String(error instanceof Error ? error.message : error) });
          }
        }
        if (url.pathname === "/api/queue") {
          // Set pieces to go with the next thing said to a session, wherever that is typed. No turn is started here, so
          // it does not matter who holds the session or whether it is at work: the hook of its client takes them.
          const picked = Array.isArray(asked.pieces) ? (asked.pieces as Record<string, unknown>[]) : [];
          if (!picked.length) return send(400, { error: "걸어 둘 조각이 없습니다" });
          const made = await read(String(asked.project ?? ""));
          const session = made?.snapshot.sessions.find((one) => one.id === asked.session);
          if (!session) return send(404, { error: "그런 세션이 없습니다" });
          const pieces = await cut(read, made!, picked, { sessionId: session.id, where: placeOf(made!, session) }, Date.now());
          if (!pieces) return send(400, { error: "붙인 조각을 기록에서 찾지 못했습니다. 기록을 다시 읽은 뒤 담아 주세요" });
          const rows: Pending[] = pieces.map((piece) => ({ ...piece.transfer, block: pieceBlock(piece.block) }));
          queuePieces(rows);
          return send(200, { queued: rows.map((row) => row.id), hook: made!.snapshot.hooks[session.client] });
        }
        if (url.pathname === "/api/queue/cancel") return send(200, { ok: dropPending(String(asked.session ?? ""), String(asked.id ?? "")) });
        if (url.pathname === "/api/take") {
          // The plugin of the app a session runs in (Orca, Herdr) is about to send the session a prompt itself: the
          // pieces set to wait for the session, and those picked with it, go in the prompt's own text. They are taken
          // here as /api/send takes them, so that the client's hook, called for the same prompt, finds nothing to add
          // a second time. They are held until the plugin says whether the prompt went (/api/take/end), and wait
          // again after a minute without a word.
          const via = asked.via === "orca" || asked.via === "herdr" ? (asked.via as "orca" | "herdr") : null;
          if (!via) return send(400, { error: "어느 플러그인이 보내는지(via) 적어 주세요" });
          const picked = Array.isArray(asked.pieces) ? (asked.pieces as Record<string, unknown>[]) : [];
          const made = await read(String(asked.project ?? ""));
          const session = made?.snapshot.sessions.find((one) => one.id === asked.session);
          if (!made || !session) return send(404, { error: "그런 세션이 없습니다" });
          const now = Date.now();
          const waited = takePending(session.id);
          // A piece picked again while it waits for this session goes once, as the one that waits.
          const fresh = picked.filter((one) => !waited.rows.some((row) => row.from.itemId === one.itemId && row.from.start === one.start && row.from.end === one.end));
          const pieces = await cut(read, made, fresh, { sessionId: session.id, where: placeOf(made, session) }, now);
          if (!pieces) {
            waited.back();
            return send(400, { error: "붙인 조각을 기록에서 찾지 못했습니다. 기록을 다시 읽은 뒤 담아 주세요" });
          }
          const blocks = [...waited.rows.map((row) => row.block), ...pieces.map((piece) => pieceBlock(piece.block))];
          if (!blocks.length) {
            waited.done();
            return send(200, { take: null, context: "", pieces: [] });
          }
          const transfers: Transfer[] = [...waited.rows.map(({ block: _, ...row }) => ({ ...row, via })), ...pieces.map((piece) => ({ ...piece.transfer, via }))];
          const id = "tk" + randomUUID().replace(/-/g, "").slice(0, 12);
          const timer = setTimeout(() => {
            takes.delete(id);
            waited.back();
          }, 60_000);
          timer.unref();
          takes.set(id, { waited, transfers, timer });
          // context: what goes after the words of the prompt, marks and all (links.ts withBlocks)
          return send(200, { take: id, context: withBlocks("", blocks), pieces: transfers.map((one) => one.id) });
        }
        if (url.pathname === "/api/take/end") {
          // sent: the prompt went, with the pieces in it. Otherwise they wait for the session's next prompt again.
          const held = takes.get(String(asked.take ?? ""));
          if (!held) return send(404, { error: "그런 조각 묶음이 없습니다. 1분이 지나 다시 기다리게 됐을 수 있습니다" });
          takes.delete(String(asked.take));
          clearTimeout(held.timer);
          if (asked.sent === true) {
            held.waited.done();
            appendTransfers(held.transfers);
          } else held.waited.back();
          return send(200, { ok: true });
        }
        if (url.pathname === "/api/summary") {
          // Have a session's agent write a summary of its talk so far, to be kept in the basket and handed on like a
          // piece. Only a Codex or Claude Code session is asked, apart from itself (talk.ts summarize). The summary is
          // of the talk up to its last item as the records are read now.
          const made = await read(String(asked.project ?? ""));
          const session = made?.snapshot.sessions.find((one) => one.id === asked.session);
          if (!made || !session) return send(404, { error: "그런 세션이 없습니다" });
          if (!forks(session.client)) return send(400, { error: CLIENT_NAME[session.client] + " 세션은 이 화면에서 요약하지 않습니다. 넘길 글은 대화에서 골라 담아 주세요" });
          const blocked = session.client === "claude" ? await claudeBlock() : undefined;
          if (blocked) return send(blocked.status, { error: blocked.error });
          const last = [...made.bodies.values()].filter((item) => item.sessionId === session.id).sort((one, other) => one.at - other.at).at(-1);
          if (!last) return send(400, { error: "요약할 대화가 없습니다" });
          if (summarizing.has(session.id)) return send(409, { error: "이 세션은 요약하는 중입니다" });
          summarizing.add(session.id);
          try {
            const text = await summarize(session);
            const summary = { id: "sm" + randomUUID().replace(/-/g, "").slice(0, 12), sessionId: session.id, itemId: last.id, at: Date.now(), model: session.model, text };
            keepSummary(summary);
            return send(200, { summary: { ...summary, kind: last.kind } });
          } catch (error) {
            return send(502, { error: String(error instanceof Error ? error.message : error) });
          } finally {
            summarizing.delete(session.id);
          }
        }
        if (url.pathname === "/api/basket") {
          // The pieces kept on the screen, kept here: one basket whatever project or browser the screen is opened in.
          const pieces = (Array.isArray(asked.pieces) ? (asked.pieces as Record<string, unknown>[]) : []).filter((one) => one && typeof one.id === "string" && typeof one.sessionId === "string" && typeof one.itemId === "string"
            && typeof one.text === "string" && Number.isInteger(one.start) && Number.isInteger(one.end) && ["prompt", "answer", "change"].includes(String(one.kind)));
          writeBasket(pieces.slice(-500));
          return send(200, { kept: Math.min(pieces.length, 500) });
        }
        if (url.pathname === "/api/conclusions") {
          // A stretch of what a session said, marked by the person as a conclusion. replaces: a conclusion of the same
          // session that this one takes the place of.
          const made = await read(String(asked.project ?? ""));
          const item = made?.bodies.get(String(asked.item ?? "")) ?? made?.left.get(String(asked.item ?? ""));
          const start = Number(asked.start);
          const end = Number(asked.end);
          if (!item || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > item.text.length || start >= end || !item.text.slice(start, end).trim()) return send(400, { error: "결론으로 표시할 글을 기록에서 찾지 못했습니다" });
          const list = readConclusions();
          const replaces = list.find((one) => one.id === asked.replaces && one.sessionId === item.sessionId)?.id ?? null;
          const marked: Conclusion = { id: "cc" + randomUUID().slice(0, 8), at: Date.now(), sessionId: item.sessionId, itemId: item.id, start, end, text: item.text.slice(start, end).slice(0, 600), replaces };
          writeConclusions([...list, marked]);
          return send(200, { id: marked.id });
        }
        if (url.pathname === "/api/conclusions/replace") {
          // What a conclusion takes the place of: another of the same session, or (null) none
          const list = readConclusions();
          const one = list.find((other) => other.id === asked.id);
          if (!one) return send(404, { error: "그런 결론이 없습니다" });
          const wanted = asked.replaces === null ? null : list.find((other) => other.id === asked.replaces && other.sessionId === one.sessionId && other.id !== one.id);
          if (wanted === undefined) return send(400, { error: "같은 세션의 다른 결론만 대신할 수 있습니다" });
          // no ring: what it takes the place of may not, however far back, take the place of it
          for (let at = wanted, guard = 0; at && guard <= list.length; at = list.find((other) => other.id === at!.replaces) ?? null, guard += 1) {
            if (at.id === one.id) return send(400, { error: "두 결론이 서로를 대신할 수는 없습니다" });
          }
          writeConclusions(list.map((other) => (other.id === one.id ? { ...other, replaces: wanted?.id ?? null } : other)));
          return send(200, { ok: true });
        }
        if (url.pathname === "/api/conclusions/drop") {
          // The mark taken off. What took the place of it takes the place of what it did.
          const list = readConclusions();
          const gone = list.find((other) => other.id === asked.id);
          if (!gone) return send(404, { error: "그런 결론이 없습니다" });
          writeConclusions(list.filter((other) => other.id !== gone.id).map((other) => (other.replaces === gone.id ? { ...other, replaces: gone.replaces } : other)));
          return send(200, { ok: true });
        }
        if (url.pathname === "/api/update") {
          if (!checkout) return send(404, { error: "없습니다" });
          if (updating) return send(409, { error: "이미 업데이트하는 중입니다" });
          // starting the server again would stop the turns it runs: they are let finish first
          if ([...turns.values()].some((turn) => !turn.done) || summarizing.size || sending.size) return send(409, { error: "이 화면에서 돌리는 턴이 있습니다. 서버를 다시 띄우면 멈추므로, 끝난 뒤에 업데이트해 주세요" });
          updating = true;
          try {
            const done = await update(checkout);
            if (done.restart === "now") response.once("finish", () => end(START_AGAIN));
            return send(200, done);
          } catch (error) {
            return send(500, { error: error instanceof Error ? error.message : String(error) });
          } finally {
            updating = false;
          }
        }
        if (url.pathname === "/api/shell") {
          const command = typeof asked.command === "string" ? asked.command.trim() : "";
          if (!command) return send(400, { error: "실행할 명령을 적어 주세요" });
          const cwd = allowedCwd(String(asked.cwd ?? ""), readProjects().projects);
          if (!cwd) return send(400, { error: "등록된 프로젝트 폴더 안에서만 실행할 수 있습니다" });
          const job = shells.start(cwd, command);
          return send(200, { id: job.id, cwd: job.cwd, command: job.command });
        }
        if (url.pathname === "/api/shell/stop") {
          return send(200, { ok: shells.stop(String(asked.id ?? "")) });
        }
        if (url.pathname === "/api/terminal/open") {
          const { projects } = readProjects();
          let session: Session | undefined;
          if (typeof asked.session === "string" && asked.session) {
            const projId = typeof asked.project === "string" ? asked.project : "";
            const made = projId ? await read(projId) : null;
            session = made?.snapshot.sessions.find((one) => one.id === asked.session)
              ?? newestFirst().flatMap((m) => m.snapshot.sessions).find((one) => one.id === asked.session)
              ?? (await findSession(asked.session, read, newestFirst()))?.session;
          }
          const cwd = allowedCwd(String(asked.cwd ?? session?.cwd ?? ""), projects);
          if (!cwd) return send(400, { error: "등록된 프로젝트 폴더 안에서만 열 수 있습니다" });
          const command = session && asked.resume !== false
            ? resumeCommandOf({ id: session.id, client: session.client, cwd }).command
            : null;
          const app = asked.app === "iterm" ? "iterm" : "terminal";
          return send(200, await openExternalTerminal({ cwd, command, app }));
        }
        if (url.pathname === "/api/pty") {
          const { projects } = readProjects();
          let session: Session | undefined;
          const wantedSession = typeof asked.session === "string" ? asked.session : "";
          if (wantedSession) {
            const projId = typeof asked.project === "string" ? asked.project : "";
            const made = projId ? await read(projId) : null;
            session = made?.snapshot.sessions.find((one) => one.id === wantedSession)
              ?? newestFirst().flatMap((m) => m.snapshot.sessions).find((one) => one.id === wantedSession)
              ?? (await findSession(wantedSession, read, newestFirst()))?.session;
          }
          const cwd = allowedCwd(String(asked.cwd ?? session?.cwd ?? ""), projects);
          if (!cwd) return send(400, { error: "등록된 프로젝트 폴더 안에서만 열 수 있습니다" });
          const initialCommand = session && asked.resume === true
            ? resumeCommandOf({ id: session.id, client: session.client, cwd }).command
            : typeof asked.command === "string" && asked.command.trim()
              ? asked.command.trim()
              : null;
          try {
            const started = ptys.start({
              cwd,
              sessionId: wantedSession || session?.id || null,
              cols: Number(asked.cols),
              rows: Number(asked.rows),
              initialCommand,
              reuse: asked.reuse !== false,
            });
            return send(200, { ...started.pty.summary(), reused: started.reused });
          } catch (error) {
            return send(429, { error: error instanceof Error ? error.message : String(error) });
          }
        }
        if (url.pathname === "/api/pty/resize") {
          return send(200, { ok: ptys.resize(String(asked.id ?? ""), Number(asked.cols), Number(asked.rows)) });
        }
        if (url.pathname === "/api/pty/close") {
          return send(200, { ok: ptys.close(String(asked.id ?? "")) });
        }
        const turn = turns.get(String(asked.turn ?? ""));
        if (!turn) return send(404, { error: "그런 턴이 없습니다" });
        if (url.pathname === "/api/turn/answer") return send(200, { ok: turn.answer(String(asked.id ?? ""), asked.allow === true) });
        if (url.pathname === "/api/turn/stop") {
          sent.stops(turn);
          turn.stop();
          return send(200, { ok: true });
        }
        return send(404, { error: "없습니다" });
      }
      if (request.method !== "GET") return send(405, { error: "받지 않는 요청입니다" });
      if (url.pathname === "/api/basket") return send(200, { pieces: readBasket() });
      if (url.pathname === "/api/tour") return send(200, tour ? tour.state(request) : { offered: false });
      if (url.pathname === "/api/update") return checkout ? send(200, await updateState(checkout)) : send(404, { error: "없습니다" });
      if (url.pathname === "/api/folders") {
        // The folders in one, for choosing where a session is begun from the disk (the first one, or one outside the
        // projects on the map): from the home folder unless another is asked for. Asked for the home folder, or with
        // near, the git work trees near the home folder are named too. of: the project there is already that a
        // session begun there would be of.
        const asked = url.searchParams.get("path");
        const path = folderNamed(asked || "~");
        if (!path) return send(400, { error: "그런 폴더가 없습니다: " + asked });
        const found = projectFor(path);
        return send(200, { ...foldersIn(path), ...(found.known ? { of: { id: found.project.id, name: found.project.name } } : {}), ...(asked && !url.searchParams.has("near") ? {} : { near: nearTrees() }) });
      }
      if (url.pathname === "/api/models") {
        // What a client offers to answer with, for the box in which the model of a session's next message is chosen.
        const client = url.searchParams.get("client") ?? "";
        return send(200, { models: Object.hasOwn(CLIENT_NAME, client) ? await listModels(client as Client) : [] });
      }
      if (url.pathname === "/api/session/files") {
        if (request.headers["sec-fetch-site"] !== "same-origin" && !keyed(request)) return send(403, { error: "이 화면이나 키를 보인 프로그램만 묻습니다" });
        const project = url.searchParams.get("project") ?? "";
        const id = url.searchParams.get("session") ?? "";
        const query = url.searchParams.get("q") ?? "";
        const made = built.get(project) ?? await read(project);
        const session = made?.snapshot.sessions.find((one) => one.id === id);
        if (!made || !session) return send(404, { error: "그런 세션이 없습니다" });
        const own = made.snapshot.projects?.find((one) => one.id === session.projectId) ?? made.snapshot.project;
        const full = readProjects().projects.find((one) => one.id === own.id) ?? own;
        return send(200, { paths: await searchSessionFiles(session, full, query) });
      }
      if (url.pathname === "/api/projects") {
        // from: whether they are the Codex app's sidebar projects, or were found from the folders the sessions worked in.
        // clients: which of the clients a session can be begun with can be started here. looked: where the records were looked for, said only when
        // nothing was found there (a person who has not run a session yet, or whose records are kept elsewhere).
        const { projects, from } = readProjects();
        const place = (client: Client, path: string) => ({ client, path: path.startsWith(HOME + "/") ? "~" + path.slice(HOME.length) : path, there: existsSync(path) });
        const looked = projects.length ? undefined : [place("codex", codexHome()), place("claude", claudeHome()), place("gemini", geminiHome()), place("antigravity", antigravityHome()), place("agy", agyHome()), place("orca", orcaChatDb())];
        return send(200, { projects: listed(projects), pins: pins(lastRead), activity: projectActivity(projects), from, clients: Object.fromEntries(STARTING.map((client) => [client, canStart(client)])), looked });
      }
      if (url.pathname === "/api/claude/status") return send(200, await claudeStatus(url.searchParams.get("fresh") === "1"));
      if (url.pathname === "/api/snapshot") {
        const made = await read(url.searchParams.get("project") ?? "");
        if (!made) return send(404, { error: "그런 프로젝트가 없습니다" });
        return send(200, { ...markedMap(made.snapshot), sent: calledSent(sent.now()) });
      }
      if (url.pathname === "/api/sessions") {
        // The sessions of a project by name and state alone, without what they said or what ties them: for the screen's
        // list, where a project that is not on the map is looked into without its whole map being sent.
        const made = await read(url.searchParams.get("project") ?? "");
        if (!made) return send(404, { error: "그런 프로젝트가 없습니다" });
        const head = ({ id, client, projectId, title, activity, needs, updatedAt, orca, cwd }: Session): SessionHead => ({ id, client, projectId, title, activity, updatedAt, cwd, ...(needs ? { needs } : {}), ...(orca ? { orca } : {}) });
        return send(200, { madeAt: made.snapshot.madeAt, sessions: marked(made.snapshot.sessions.filter((one) => mainSession(one) && !emptySession(one)).map(head)) });
      }
      if (url.pathname === "/api/context") {
        // One session's context, for another program. The screen asks it (the browser says the request is its own
        // page's: no other page can say that); a program on this computer shows the key only this user can read.
        if (request.headers["sec-fetch-site"] !== "same-origin" && !keyed(request)) return send(403, { error: "이 화면이나, 키(~/.context-flow/api-token)를 X-Context-Flow-Token으로 보인 프로그램만 묻습니다" });
        const wanted = url.searchParams.get("session") ?? "";
        const found = await findSession(wanted, read, newestFirst());
        if (!found) return send(404, { error: "그런 세션을 찾지 못했습니다: " + wanted });
        return send(200, contextOf(found.made, found.session, "http://" + host));
      }
      if (url.pathname === "/api/item") {
        const id = url.searchParams.get("id") ?? "";
        for (const made of newestFirst()) {
          const item = made.bodies.get(id);
          if (item) return send(200, item);
        }
        // something that was said and then taken back: it is in no snapshot, and is read as a whole all the same
        for (const made of newestFirst()) {
          const item = made.left.get(id);
          if (item) return send(200, item);
        }
        return send(404, { error: "그런 조각이 없습니다" });
      }
      if (url.pathname === "/api/local-picture") {
        // Markdown images in a chat may point to a local project file. Only image files inside the project's real
        // roots are served: a transcript cannot use this route to read arbitrary files from the machine. What is a
        // picture is told by the file itself once its links are followed, so a link named like a picture serves nothing else.
        const projectId = url.searchParams.get("project") ?? "";
        const target = url.searchParams.get("path") ?? "";
        const type = LOCAL_PICTURE_TYPES[extname(target).toLowerCase()];
        const made = built.get(projectId) ?? (await read(projectId));
        if (!made || !target || !type) return send(404, { error: "그림을 찾을 수 없습니다" });
        const projects = made.snapshot.projects ?? [made.snapshot.project];
        const roots = projects.flatMap((project) => project.roots).flatMap((root) => {
          try { return [realpathSync(root)]; } catch { return []; }
        });
        const candidates = isAbsolute(target) ? [target] : roots.map((root) => resolve(root, target));
        let image: { path: string; type: string } | null = null;
        for (const candidate of candidates) {
          try {
            const real = realpathSync(candidate);
            const realType = LOCAL_PICTURE_TYPES[extname(real).toLowerCase()];
            const inside = roots.some((root) => real.startsWith(root + sep));
            const stat = statSync(real);
            if (inside && realType && stat.isFile() && stat.size <= 20 * 1024 * 1024) { image = { path: real, type: realType }; break; }
          } catch { /* missing, unreadable, or outside the project's folders */ }
        }
        if (!image) return send(404, { error: "그림을 프로젝트 폴더에서 찾을 수 없습니다" });
        const bytes = readFileSync(image.path);
        response.writeHead(200, { "content-type": image.type, "content-length": bytes.length, "cache-control": "private, no-store", "x-content-type-options": "nosniff" });
        return response.end(bytes);
      }
      if (url.pathname === "/api/picture" || url.pathname === "/api/attached") {
        // What went with a request besides its words: a picture (read from the client's record, where it is kept),
        // or another file (one this tool kept when the request was sent from here). The n-th of that request.
        const id = url.searchParams.get("item") ?? "";
        const n = Number(url.searchParams.get("n") ?? 0);
        const made = newestFirst().find((one) => one.bodies.has(id));
        const item = made?.bodies.get(id);
        const session = item ? made!.snapshot.sessions.find((one) => one.id === item.sessionId) : undefined;
        if (item?.kind === "prompt" && session && Number.isInteger(n) && n >= 0) {
          if (url.pathname === "/api/attached") {
            const kept = uploadedFile(filesIn(item.text)[n] ?? "");
            if (kept) {
              response.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(basename(kept)), "cache-control": "no-store", "x-content-type-options": "nosniff" });
              return response.end(readFileSync(kept));
            }
          } else if (talks(session.client) && session.recordPath && item.turnId) {
            // several requests can be of one Codex turn: the turn's pictures are theirs in the order they were said
            const nth = (one: { id: string }) => Number(one.id.slice(one.id.lastIndexOf(":") + 1));
            let before = 0;
            if (session.client === "codex") for (const other of made!.bodies.values()) if (other.sessionId === item.sessionId && other.kind === "prompt" && other.turnId === item.turnId && nth(other) < nth(item)) before += other.images ?? 0;
            // a Codex thread's record may lie in several files: the turn is in one of them
            let picture: Awaited<ReturnType<typeof picturesOf>>[number] | undefined;
            if (n < (item.images ?? 0)) {
              for (const path of session.client === "codex" ? await ownRecords(session.id, session.recordPath) : [session.recordPath]) {
                picture = (await picturesOf(session.client, path, item.turnId))[before + n];
                if (picture) break;
              }
            }
            if (picture && SHOWN.has(picture.type)) {
              // what a request was sent with does not change: the page need not ask for it again
              response.writeHead(200, { "content-type": picture.type, "content-length": picture.bytes.length, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" });
              return response.end(picture.bytes);
            }
          }
        }
        return send(404, { error: url.pathname === "/api/picture" ? "그 그림을 기록에서 꺼내지 못했습니다" : "그 파일은 이제 없습니다" });
      }
      if (url.pathname === "/api/talk") {
        // One session's items in the order they were said, for the talk pane. A very long text is cut; /api/item has the whole.
        const id = url.searchParams.get("session") ?? "";
        for (const made of newestFirst()) {
          if (!made.snapshot.sessions.some((session) => session.id === id)) continue;
          // steps: how many steps each turn took; what they were is asked for when a turn is unfolded (/api/steps)
          const session = made.snapshot.sessions.find((one) => one.id === id)!;
          const steps = countSteps(await readSteps(session), session.activity === "running");
          return send(200, { items: talkOf(made.bodies.values(), id), gone: goneOf(made.bodies.values(), id, made.gone.get(id)), steps });
        }
        return send(404, { error: "그런 세션이 없습니다" });
      }
      if (url.pathname === "/api/find") {
        // Where a word was said, in any session of the project: a few places a session, the newest first.
        const made = built.get(url.searchParams.get("project") ?? "") ?? (await read(url.searchParams.get("project") ?? ""));
        if (!made) return send(404, { error: "그런 프로젝트가 없습니다" });
        return send(200, { hits: findIn(made.bodies.values(), url.searchParams.get("q") ?? "") });
      }
      if (url.pathname === "/api/export") {
        // Some sessions of a project, as the records have them now, in one file: a bundle (as=json), or the screen
        // with the bundle in it (as=html), which opens by itself anywhere. Sent as a file to be kept; with view=1 the
        // page is shown instead, to be looked over before it is handed out.
        const made = await read(url.searchParams.get("project") ?? "");
        if (!made) return send(404, { error: "그런 프로젝트가 없습니다" });
        const ids = (url.searchParams.get("sessions") ?? "").split(",").filter(Boolean);
        // spots: where tiles were put by hand, as the screen has them: id:x:y, with commas between
        const spots = (url.searchParams.get("spots") ?? "").split(",").map((one) => one.split(":")).filter((one) => one.length === 3 && one[0] && Number.isFinite(Number(one[1])) && Number.isFinite(Number(one[2]))).map((one): Spot => [one[0], Number(one[1]), Number(one[2])]);
        // (a session goes out by the name the person calls it, as the map they export has it; how their list is kept does not)
        let bundle = makeBundle(calledMap(made.snapshot), made.bodies, { sessions: ids.length ? ids : undefined, theme: url.searchParams.get("theme") === "dark" ? "dark" : "light", spots });
        // mask=1: the name of the person whose machine this is (as the home folder and the login have it) is covered
        // wherever it stands, and so are the words asked for besides
        if (url.searchParams.get("mask") === "1") bundle = maskBundle(bundle, [basename(HOME), userInfo().username, ...(url.searchParams.get("words") ?? "").split(",")]).bundle;
        const html = url.searchParams.get("as") === "html";
        const two = (value: number) => String(value).padStart(2, "0");
        const when = new Date(bundle.madeAt);
        const name = "맥락흐름-" + bundle.snapshot.project.name.replace(/[^\p{L}\p{N}_-]+/gu, "_") + "-" + two(when.getMonth() + 1) + two(when.getDate()) + "-" + two(when.getHours()) + two(when.getMinutes()) + (html ? ".html" : ".json");
        const shown = html && url.searchParams.get("view") === "1";
        response.writeHead(200, {
          "content-type": html ? "text/html; charset=utf-8" : "application/json; charset=utf-8",
          "content-disposition": (shown ? "inline" : "attachment") + "; filename=\"context-flow" + (html ? ".html" : ".json") + "\"; filename*=UTF-8''" + encodeURIComponent(name),
          "cache-control": "no-store",
        });
        return response.end(html ? standalonePage(webDir, bundle) : JSON.stringify(bundle));
      }
      if (url.pathname === "/api/trace") {
        // Where a piece came from and where it went: the stretch of an item from start to end, followed both ways.
        const made = built.get(url.searchParams.get("project") ?? "") ?? (await read(url.searchParams.get("project") ?? ""));
        if (!made) return send(404, { error: "그런 프로젝트가 없습니다" });
        const wanted = url.searchParams.get("item") ?? "";
        const item = made.bodies.get(wanted) ?? made.left.get(wanted);
        if (!item) return send(404, { error: "그런 조각이 없습니다" });
        const start = Math.max(0, Number(url.searchParams.get("start") ?? 0) || 0);
        const end = Math.min(item.text.length, Number(url.searchParams.get("end") ?? item.text.length) || item.text.length);
        const steps = tracePiece({ sessionId: item.sessionId, itemId: item.id, start, end }, made.snapshot.links, made.bodies, made.snapshot.sessions, made.snapshot.far ?? [], made.left);
        // left: the stops of the way that lie in what a session left behind (they are in no snapshot): what each is, and when it was said
        const left: Record<string, { kind: string; at: number }> = {};
        for (const id of [item.id, ...steps.flatMap((step) => [step.link.from.itemId, step.link.to.itemId])]) {
          const one = id ? made.left.get(id) : undefined;
          if (one) left[one.id] = { kind: one.kind, at: one.at };
        }
        return send(200, { steps: namedSteps(steps), left });
      }
      if (url.pathname === "/api/doing") {
        // What a session at work somewhere else is doing now, for the talk that has it open: the steps of its turn, as
        // Orca notes them when it runs the turn, else as the client's own record tells them (steps.ts). Nothing of the
        // map is read again for it. doing: null when it is not at work, or has taken no step yet.
        if (request.headers["sec-fetch-site"] !== "same-origin" && !keyed(request)) return send(403, { error: "이 화면이나 키를 보인 프로그램만 묻습니다" });
        const id = url.searchParams.get("session") ?? "";
        if (!/^[\w.:-]{1,200}$/.test(id) || !newestFirst().some((made) => made.snapshot.sessions.some((session) => session.id === id))) return send(404, { error: "그런 세션이 없습니다" });
        const most = url.searchParams.has("more") ? 60 : 5;
        // (Orca knows more of a turn it runs: what the agent said between the steps, and what it waits to be allowed)
        const doing = readOrcaDoing(id, most);
        if (doing) return send(200, { doing });
        const session = newestFirst().flatMap((made) => made.snapshot.sessions).find((one) => one.id === id)!;
        return send(200, { doing: session.activity === "running" ? doingOf(await readSteps(session), most) : null });
      }
      if (url.pathname === "/api/steps") {
        // The steps of one turn of a session: the tools it ran, from the client's own record (steps.ts).
        if (request.headers["sec-fetch-site"] !== "same-origin" && !keyed(request)) return send(403, { error: "이 화면이나 키를 보인 프로그램만 묻습니다" });
        const id = url.searchParams.get("session") ?? "";
        const session = newestFirst().flatMap((made) => made.snapshot.sessions).find((one) => one.id === id);
        if (!session) return send(404, { error: "그런 세션이 없습니다" });
        const steps = await readSteps(session);
        const turn = url.searchParams.get("turn") ?? "";
        return send(200, { steps: stepsIn(steps, turn, session.activity === "running" && steps.current === turn) });
      }
      if (url.pathname === "/api/turn/active") {
        // The turn this tool is running in a session, if any: a screen opened in the middle of one joins it.
        const id = url.searchParams.get("session") ?? "";
        const turn = activeTurn(id)?.id ?? null;
        if (request.headers["sec-fetch-site"] !== "same-origin" && !keyed(request)) return send(200, { turn });
        const entry = followUps.get(id);
        return send(200, { turn, followUp: entry ? reservation(entry) : null });
      }
      if (url.pathname === "/api/events") {
        // Told when what a screen shows has changed: the records of its projects, what a client's process says it is
        // at, a piece set to wait or taken. Only that something changed is said; the screen then reads again.
        const chosen = findProjects(url.searchParams.get("project") ?? "", readProjects().projects);
        response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
        const tell = (event: unknown) => { response.write("data: " + JSON.stringify(event) + "\n\n"); };
        const screen: Screen = { key: chosen.map((one) => one.id).join(","), interest: new Interest(), tell, timer: null, last: 0 };
        screens.add(screen);
        tell({ t: "hello", watching: watcher.watching() > 0, sent: calledSent(sent.now()) });
        const beat = setInterval(() => response.write(": beat\n\n"), 25_000);
        request.on("close", () => {
          clearInterval(beat);
          if (screen.timer) clearTimeout(screen.timer);
          screens.delete(screen);
        });
        return;
      }
      if (url.pathname === "/api/turn/stream") {
        const turn = turns.get(url.searchParams.get("turn") ?? "");
        if (!turn) return send(404, { error: "그런 턴이 없습니다" });
        response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
        const write = (event: unknown) => response.write("data: " + JSON.stringify(event) + "\n\n");
        for (const event of turn.events) write(event);
        if (turn.done) return response.end();
        const quit = turn.listen((event) => {
          write(event);
          if (event.t === "done") response.end();
        });
        request.on("close", quit);
        return;
      }
      if (url.pathname === "/api/shell/stream") {
        if (request.headers["sec-fetch-site"] !== "same-origin" && !keyed(request)) return send(403, { error: "이 화면에서만 씁니다" });
        const job = shells.get(url.searchParams.get("id") ?? "");
        if (!job) return send(404, { error: "실행 기록을 찾지 못했습니다" });
        response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
        const write = (event: unknown) => response.write("data: " + JSON.stringify(event) + "\n\n");
        for (const event of job.events) write(event);
        if (job.done) return response.end();
        const quit = job.listen((event) => {
          write(event);
          if (event.t === "done") response.end();
        });
        request.on("close", quit);
        return;
      }
      if (url.pathname === "/api/pty") {
        if (request.headers["sec-fetch-site"] !== "same-origin" && !keyed(request)) return send(403, { error: "이 화면에서만 씁니다" });
        return send(200, { ptys: ptys.list() });
      }
      const wanted = normalize(url.pathname === "/" ? "/index.html" : url.pathname);
      const file = join(webDir, wanted);
      if (!file.startsWith(webDir) || !existsSync(file)) return send(404, { error: "없습니다" });
      response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
      response.end(readFileSync(file));
    } catch (error) {
      send(500, { error: String(error instanceof Error ? error.message : error) });
    }
  });
  server.on("upgrade", (request, socket, head) => {
    const host = request.headers.host ?? "";
    const mine = host === "127.0.0.1:" + bound || host === "localhost:" + bound;
    const sameOrigin = request.headers.origin === "http://" + host;
    if (!mine || (!sameOrigin && !keyed(request))) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const pty = url.pathname === "/api/pty/ws" ? ptys.get(url.searchParams.get("id") ?? "") : undefined;
    if (!pty) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const ws = acceptWebSocket(request, socket, head);
    if (!ws) {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    sockets.add(ws);
    upgradedSockets.add(socket);
    socket.once("close", () => upgradedSockets.delete(socket));
    ws.sendText(JSON.stringify({ t: "ready", pty: pty.summary() }));
    const snap = pty.snapshot();
    if (snap.length) ws.sendBinary(snap);
    let unsubscribe = () => {};
    if (!pty.alive) {
      ws.sendText(JSON.stringify({ t: "exit", code: pty.exitCode, signal: pty.exitSignal }));
    } else {
      unsubscribe = pty.subscribe({
        onData(chunk) { if (!ws.closed) ws.sendBinary(chunk); },
        onExit(code, signal) { if (!ws.closed) ws.sendText(JSON.stringify({ t: "exit", code, signal })); },
      });
    }
    ws.onMessage((data, isBinary) => {
      if (isBinary) {
        if (Buffer.isBuffer(data)) pty.write(data);
        return;
      }
      try {
        const msg = JSON.parse(String(data));
        if (!msg || typeof msg !== "object") return;
        if (msg.t === "in" && typeof msg.d === "string") pty.write(msg.d);
        else if (msg.t === "resize") pty.resize(Number(msg.c), Number(msg.r));
        else if (msg.t === "ping") ws.sendText(JSON.stringify({ t: "pong" }));
      } catch { /* ignore malformed control json */ }
    });
    ws.onClose(() => {
      unsubscribe();
      sockets.delete(ws);
    });
  });
  const ready = new Promise<number>((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      bound = (server.address() as AddressInfo).port;
      console.log("context-flow: http://127.0.0.1:" + bound);
      resolve(bound);
    });
  });
  // what a hook or an earlier server left half done is cleared away: now, and every ten minutes
  const tidy = () => {
    try {
      const done = tidyStore();
      if (done.back || done.gone) console.log("context-flow: 남은 것을 치웠습니다 (다시 기다리게 한 조각 " + done.back + ", 지운 파일 " + done.gone + ")");
    } catch { /* nothing to clear, or not ours to clear */ }
  };
  tidy();
  const tidying = setInterval(tidy, 600_000);
  tidying.unref();
  // a turn's client must not outlive this server, and pieces a plugin took and never said went wait again
  const letGo = () => {
    for (const held of takes.values()) {
      clearTimeout(held.timer);
      held.waited.back();
    }
    takes.clear();
  };
  const closeSockets = () => {
    for (const ws of [...sockets]) ws.close(1001, "server closing");
    sockets.clear();
    for (const s of [...upgradedSockets]) {
      try { if (!s.destroyed) s.destroy(); } catch { /* ignore */ }
    }
    upgradedSockets.clear();
  };
  // (the messages that wait are let go first: the next server need not wait to be sure that this one is gone)
  const stopTurns = () => {
    for (const entry of followUps.values()) {
      const { written: _, ...kept } = entry;
      if (holds(entry)) try { keepFollowUp({ session: entry.who.session, ...kept, keeper: "" }); } catch { /* it was not kept before either */ }
    }
    const broken = sent.under().filter((one) => followUps.get(one.session)?.id !== one.id).map((one) => ({ ...one, at: Date.now() }));
    if (broken.length) try { keepBroken(broken); } catch { /* the next server says nothing of them */ }
    for (const turn of turns.values()) {
      sent.stops(turn);
      if (!turn.done) turn.stop();
    }
  };
  const end = (code: number) => {
    closing = true;
    clearInterval(checking);
    stopTurns();
    shells.closeAll();
    closeSockets();
    ptys.closeAll();
    letGo();
    setTimeout(() => process.exit(code), 300);
  };
  const quit = () => end(0);
  process.on("SIGINT", quit);
  process.on("SIGTERM", quit);
  return {
    ready,
    close: () => new Promise<void>((resolve) => {
      closing = true;
      clearInterval(checking);
      process.off("SIGINT", quit);
      process.off("SIGTERM", quit);
      clearInterval(tidying);
      clearInterval(looking);
      watcher.close();
      tour?.stop();
      stopTurns();
      shells.closeAll();
      closeSockets();
      ptys.closeAll();
      letGo();
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}
