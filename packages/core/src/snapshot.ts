// One project as the screen sees it: the sessions of the clients, what they said and changed, and what ties them.
// Several projects can be put on one map: they are then read one by one and seen as one.
import { basename } from "node:path";
import { readClaudeSessions } from "./claude.ts";
import { applyRollout, keptTurn, readCodexProjects, readCodexThreads, readRollout } from "./codex.ts";
import { agyHome, readAntigravitySessions } from "./antigravity.ts";
import { conclusionViews } from "./conclusions.ts";
import { readGeminiSessions } from "./gemini.ts";
import { hookStates } from "./hooks.ts";
import { farLinks, forkedBefore, handoffLinks, overlaps, recordedLinks, transferLinks, withoutPieces, type Kept } from "./links.ts";
import { readLive, settleActivity, type Live } from "./live.ts";
import { pasteLinks, sameRequests } from "./paste.ts";
import type { Conclusion, Item, ItemHead, OrcaWorktree, Project, Read, Session, Snapshot, Transfer, Waiting } from "./model.ts";
import { readLinks } from "./reads.ts";
import { readConclusions, readPending, readTransfers, type Pending } from "./store.ts";
import { oneLine, under } from "./util.ts";
import { inRepository, placeFor, worktreeOf } from "./worktrees.ts";
import { orcaHome, orcaOf, readOrca } from "./orca.ts";
import { orcaChatPlace, orcaHeld, readOrcaChatSessions } from "./orca-chat.ts";

export interface Built {
  snapshot: Snapshot;
  /** The text of every item, by id: handed out one at a time, never with the snapshot. */
  bodies: Map<string, Item>;
  /** For a session: what was said in it and then taken back, a stretch at a time. It is in no snapshot, is not
   *  counted and is not looked through for pasted text; a session's talk is given with it. */
  gone: Map<string, Item[][]>;
  /** Every item of those stretches, by id: a piece can be cut from one and sent on, as from any other item. */
  left: Map<string, Item>;
  /** For a fork: the request of its parent it was made before, where the records say (links.ts, forkedBefore). What
   *  pastes were looked for with; scripts/paste-eval.ts looks for them again, by other rules, with it. */
  before: Map<string, string>;
}

/** What a prompt asks, for its label: the desktop app puts the files and the selection it attaches before the request itself. */
function asking(text: string): string {
  const found = /\n## My request(?: for Codex)?:[ \t]*\n/.exec(text);
  return found ? text.slice(found.index + found[0].length) : text;
}

function head(item: Item): ItemHead {
  const { text, added, ...rest } = item;
  // a request is known by what was typed; one that was nothing but pieces, by saying so
  let label = oneLine(item.kind === "prompt" ? withoutPieces(asking(text)) || "(조각만 보냄)" : text, 90);
  if (item.kind === "change") {
    const lines = text.split("\n");
    const added = lines.filter((line) => line.startsWith("+") && !line.startsWith("+++")).length;
    const removed = lines.filter((line) => line.startsWith("-") && !line.startsWith("---")).length;
    label = basename(item.path ?? "") + (added || removed ? "  +" + added + " −" + removed : "");
  }
  return { ...rest, size: text.length, label };
}

export function findProject(wanted: string, projects: Project[]): Project | undefined {
  return projects.find((project) => project.id === wanted) ?? projects.find((project) => project.roots.includes(wanted)) ?? projects.find((project) => project.name === wanted);
}

/** The projects asked for: one (its id, a folder of it, or its name), or several to be put on one map, named the
 *  same ways with commas between. Each is given once, in the order asked for. */
export function findProjects(wanted: string, projects: Project[]): Project[] {
  const one = findProject(wanted, projects);
  if (one) return [one];
  const found = wanted.split(",").map((part) => findProject(part.trim(), projects)).filter((project): project is Project => Boolean(project));
  return [...new Set(found)];
}

/** The pieces set to wait for sessions of this project, or by them for a session of another project (those say where
 *  they go). missed: the session was spoken to since, and the piece is still here. */
export function waitingOf(pending: Pending[], sessions: Session[], items: Item[]): Waiting[] {
  const here = new Set(sessions.map((session) => session.id));
  const spoken = new Map<string, number>();
  for (const item of items) if (item.kind === "prompt" && item.at > (spoken.get(item.sessionId) ?? 0)) spoken.set(item.sessionId, item.at);
  return pending.filter((row) => (here.has(row.to.sessionId) && (here.has(row.from.sessionId) || row.from.where)) || (here.has(row.from.sessionId) && row.to.where)).map((row) => ({
    id: row.id, at: row.at, from: row.from, to: row.to, chars: row.text.length, excerpt: row.text.slice(0, 600),
    missed: (spoken.get(row.to.sessionId) ?? 0) > row.at + 2000, // the hook runs a moment before the prompt is written down
  }));
}

/** The project, of several, that a folder is taken to be in: the one whose own folder lies nearest above it (a folder
 *  of a linked worktree taken where it lies for each, worktrees.ts placeFor). */
export function nearestProject(cwd: string, projects: Project[]): Project | undefined {
  const worktree = worktreeOf(cwd);
  let best: Project | undefined;
  let deep = -1;
  for (const project of projects) {
    for (const root of project.roots) {
      if (under(placeFor(cwd, root, worktree), root) && root.length > deep) { best = project; deep = root.length; }
    }
  }
  return best;
}

/** The file a session at work is changing: the last one changed since its last request. None while the turn has
 *  changed nothing yet, as when it waits to be allowed its first change: a file of an earlier turn is not this one's. */
export function fileBeingChanged(items: Item[]): string | null {
  const asked = items.findLastIndex((item) => item.kind === "prompt");
  return items.slice(asked + 1).findLast((item) => item.kind === "change")?.path ?? null;
}

/** One project's sessions with what they said and changed, as the records and the live processes have them. */
async function readProject(project: Project, assigned: Map<string, string>, now: number, live: Live): Promise<{ sessions: Session[]; items: Item[]; reads: Read[]; notes: string[]; forks: Map<string, Fork>; gone: Map<string, Item[][]> }> {
  const notes: string[] = [];
  const sessions: Session[] = [];
  const items: Item[] = [];
  const reads: Read[] = [];
  const forks = new Map<string, Fork>();
  const gone = new Map<string, Item[][]>();
  const codex = readCodexThreads(project, assigned);
  notes.push(...codex.notes);
  let unread = 0;
  for (const session of codex.sessions) {
    const rollout = session.recordPath ? await readRollout(session.id, session.recordPath) : null;
    if (!rollout) {
      unread += 1;
      continue;
    }
    applyRollout(session, rollout, now);
    settleActivity(session, { open: rollout.open, since: rollout.openAt }, live, now);
    session.nowFile = session.activity === "running" ? fileBeingChanged(rollout.items) : null;
    sessions.push(session);
    items.push(...rollout.items);
    reads.push(...rollout.reads);
    if (rollout.gone.length) gone.set(session.id, rollout.gone);
    if (rollout.base) forks.set(session.id, { base: rollout.base });
  }
  if (unread) notes.push("기록 파일을 읽지 못한 Codex 스레드 " + unread + "개는 뺐습니다.");
  const claude = await readClaudeSessions(project, undefined, now);
  notes.push(...claude.notes);
  for (const transcript of claude.transcripts) {
    settleActivity(transcript.session, { open: transcript.open, since: 0 }, live, now);
    transcript.session.nowFile = transcript.session.activity === "running" ? fileBeingChanged(transcript.items) : null;
    sessions.push({ ...transcript.session }); // its own copy: the reader keeps the one it made, and what is settled here is this snapshot's
    items.push(...transcript.items);
    reads.push(...(transcript.reads ?? []));
    if (transcript.gone) gone.set(transcript.session.id, transcript.gone);
    if (transcript.forkKept) forks.set(transcript.session.id, { request: transcript.forkKept });
  }
  const gemini = readGeminiSessions(project);
  const antigravity = readAntigravitySessions(project);
  const agy = readAntigravitySessions(project, agyHome(), "agy");
  notes.push(...gemini.notes, ...antigravity.notes, ...agy.notes);
  const settled = (transcript: { session: Session; items: Item[] }, turn: Parameters<typeof settleActivity>[1]) => {
    const session = { ...transcript.session, projectId: project.id };
    settleActivity(session, turn, live, now);
    session.nowFile = session.activity === "running" ? fileBeingChanged(transcript.items) : null;
    sessions.push(session);
    items.push(...transcript.items);
  };
  for (const transcript of gemini.transcripts) {
    settled(transcript, { open: transcript.open, since: 0 });
    reads.push(...transcript.reads);
  }
  for (const transcript of [...antigravity.transcripts, ...agy.transcripts]) settled(transcript, { open: transcript.open, since: 0, listed: transcript.listed, asks: transcript.asks });
  const existingIds = new Set(sessions.map((session) => session.id));
  const orcaChat = readOrcaChatSessions(project, orcaHome(), existingIds, now);
  notes.push(...orcaChat.notes);
  for (const transcript of orcaChat.transcripts) {
    settled(transcript, { open: transcript.open, since: 0, asks: transcript.asks, asksInput: transcript.asksInput });
    reads.push(...transcript.reads);
  }
  // A copy Codex made of a Claude Code session, never talked to since, is the same conversation twice: keep the original.
  const have = new Set(sessions.map((session) => session.id));
  const copies = new Set(sessions.filter((session) => session.origin === "imported" && session.parentId && have.has(session.parentId) && session.counts.prompts <= (sessions.find((other) => other.id === session.parentId)?.counts.prompts ?? 0)).map((session) => session.id));
  if (copies.size) {
    notes.push("Codex가 Claude Code에서 가져온 사본 " + copies.size + "개는 그 뒤 이어 쓴 것이 없어 원본 세션 하나로 그렸습니다.");
    for (let at = sessions.length - 1; at >= 0; at -= 1) if (copies.has(sessions[at].id)) sessions.splice(at, 1);
    for (let at = items.length - 1; at >= 0; at -= 1) if (copies.has(items[at].sessionId)) items.splice(at, 1);
    for (let at = reads.length - 1; at >= 0; at -= 1) if (copies.has(reads[at].sessionId)) reads.splice(at, 1);
    for (const id of copies) gone.delete(id);
  }
  return { sessions, items, reads, notes, forks, gone };
}

/** What a fork's own record says of where it was made. base (Codex): the thread its history lies in and how far
 *  into that thread's record it goes. request (Claude Code): the last request it was given. */
interface Fork { base?: { thread: string; file: string; end: number }; request?: string }

/** One project as the screen sees it; or several put on one map, as one: every session of any of them, and what
 *  ties them, across the projects as within them. A session that lies in more than one of them (a project's folder
 *  may lie inside another's) is drawn once, as of the project whose folder is nearest to where it works. */
export async function buildSnapshot(project: Project | Project[], assigned: Map<string, string>, now = Date.now(), transfers: Transfer[] = readTransfers(), pending: Pending[] = readPending(), live: Live = readLive(now), conclusions: Conclusion[] = readConclusions(), orca: OrcaWorktree[] = readOrca(now)): Promise<Built> {
  const projects = Array.isArray(project) ? project : [project];
  const many = projects.length > 1;
  const notes: string[] = [];
  const sessions: Session[] = [];
  const items: Item[] = [];
  const reads: Read[] = [];
  const holders = new Map<string, Project[]>();
  const forks = new Map<string, Fork>();
  const gone = new Map<string, Item[][]>();
  for (const one of projects) {
    const part = await readProject(one, assigned, now, live);
    for (const [id, fork] of part.forks) forks.set(id, fork);
    for (const [id, stretches] of part.gone) gone.set(id, stretches);
    notes.push(...part.notes.map((note) => (many ? one.name + ": " + note : note)));
    const fresh = new Set<string>();
    for (const session of part.sessions) {
      const held = holders.get(session.id);
      if (held) {
        held.push(one);
        continue;
      }
      holders.set(session.id, [one]);
      fresh.add(session.id);
      sessions.push(session);
    }
    for (const item of part.items) if (fresh.has(item.sessionId)) items.push(item);
    for (const read of part.reads) if (fresh.has(read.sessionId)) reads.push(read);
  }
  if (many) for (const session of sessions) session.projectId = (nearestProject(session.cwd, holders.get(session.id)!) ?? holders.get(session.id)![0]).id;
  const whole: Project = many ? { id: projects.map((one) => one.id).join(","), name: projects.map((one) => one.name).join(" + "), roots: [...new Set(projects.flatMap((one) => one.roots))] } : { id: projects[0].id, name: projects[0].name, roots: projects[0].roots };
  // The linked worktree each session worked in, unless the map is of that worktree itself (a project whose folder lies
  // in it): its branch is shown, and what it changed is compared with the other worktrees' by its place in the repository.
  const worktrees = new Map(sessions.map((session) => {
    const tree = worktreeOf(session.cwd);
    return [session.id, tree && !whole.roots.some((root) => under(root, tree.tree)) ? tree : null];
  }));
  const held = orcaHeld();
  for (const session of sessions) {
    if (held.has(session.id)) session.inOrca = true;
    const tree = worktrees.get(session.id);
    if (tree) session.worktree = { name: tree.name, branch: tree.branch };
    // the worktree Orca made for a task, when it worked in one: its name, its comment, its links
    const task = orcaOf(orcaChatPlace(session.id) ?? session.cwd, orca);
    if (task) session.orca = task;
  }
  sessions.sort((a, b) => a.startedAt - b.startedAt);
  // Where each fork was made, in its parent's talk. A Codex fork says how far into a file of a thread its history
  // goes: when that thread is its parent, the last turn before that place is the last it keeps.
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const kept = new Map<string, Kept>();
  for (const [id, fork] of forks) {
    const parent = byId.get(byId.get(id)?.parentId ?? "");
    if (fork.request) kept.set(id, { request: fork.request });
    else if (fork.base && parent && fork.base.thread === parent.id) {
      // (the file the fork names: the parent's record may have been begun anew since, when a request of it was said again)
      const turn = keptTurn(fork.base.file, fork.base.end);
      if (turn) kept.set(id, { turn });
    }
  }
  const before = forkedBefore(sessions, items, kept);
  const recorded = recordedLinks(sessions, before);
  if (recorded.outside) notes.push("부모가 " + (many ? "이 프로젝트들" : "이 프로젝트") + " 밖에 있는 세션 " + recorded.outside + "개는 연결 없이 그렸습니다.");
  const here = new Set(sessions.map((session) => session.id));
  const left = new Map<string, Item>();
  for (const stretches of gone.values()) for (const stretch of stretches) for (const item of stretch) left.set(item.id, item);
  const sent = transferLinks(transfers.filter((transfer) => here.has(transfer.from.sessionId) && here.has(transfer.to.sessionId)), items, left);
  const handed = handoffLinks(sessions, items);
  // Orca's request quotes what the session handed on last asked and said: that is the hand-off itself, and no paste.
  const pasted = pasteLinks(items, sessions, whole.id, before).filter((paste) => !handed.some((link) => link.to.itemId === paste.to.itemId && link.from.sessionId === paste.from.sessionId));
  notes.push("점선 화살표(붙여넣기)는 기록에 남은 것이 아니라 글자를 견줘 찾은 것입니다: 요청에 친 글 가운데 80자 이상이, 다른 세션이 그보다 먼저 한 답변이나 변경과 같을 때. 파일에서 직접 복사한 글도 잡힐 수 있습니다.");
  const read = readLinks(items, reads, sessions);
  if (read.common.length) {
    const named = read.common.slice(0, 3).map((one) => basename(one.path) + " (세션 " + one.sessions + "개)").join(", ");
    notes.push("여러 세션이 늘 읽는 파일 " + read.common.length + "개는 읽은 선을 긋지 않고 읽은 세션의 수로만 셉니다: " + named + (read.common.length > 3 ? " 외 " + (read.common.length - 3) + "개" : "") + ".");
  }
  const bodies = new Map(items.map((item) => [item.id, item]));
  const links = [...recorded.links, ...handed, ...sent, ...read.links, ...pasted];
  const far = farLinks(transfers, sessions, items);
  return {
    snapshot: { version: 1, madeAt: now, project: whole, ...(many ? { projects: projects.map((one) => ({ id: one.id, name: one.name, roots: one.roots })) } : {}), sessions, items: items.map(head), links, waiting: waitingOf(pending, sessions, items), far, hooks: hookStates(), overlaps: overlaps(items, whole, (path, item) => inRepository(path, worktrees.get(item.sessionId) ?? null)), sameRequests: sameRequests(items, sessions), conclusions: conclusionViews(conclusions, links, bodies, sessions, far, left), notes },
    bodies,
    gone,
    left,
    before,
  };
}

export { readCodexProjects };
