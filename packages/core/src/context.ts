// One session's context, for another program: what came into it and what went out of it, the pieces set to wait for
// it or by it, and the sessions that changed the same files, each with how it is known. Asked through /api/context
// (server.ts) and `npm run context` (cli.ts). A session is asked for by its id, its record's path, or the folder it
// worked in.
import { existsSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { agyHome, antigravityHome, conversationFolders } from "./antigravity.ts";
import { transcriptFolder } from "./claude.ts";
import { threadFolder } from "./codex.ts";
import { geminiFolders } from "./gemini.ts";
import { orcaChatFoldersOf } from "./orca-chat.ts";
import type { ContextMove, ContextSession, Link, Project, Session, SessionContext } from "./model.ts";
import { readProjects } from "./projects.ts";
import { mainSession, sessionOwner } from "./session-colours.ts";
import { nearestProject, type Built } from "./snapshot.ts";
import { oneLine } from "./util.ts";

/** How much of what moved is told: the beginning of it. */
const EXCERPT = 300;

/** Whether what was asked for is a folder: a path that is no record (one that is gone is taken for a folder too). */
const folderAsked = (wanted: string) => isAbsolute(wanted) && !/\.jsonl?$/.test(wanted) && (!existsSync(wanted) || statSync(wanted).isDirectory());

/** The session asked for, of a project's sessions: by its id, by its record's path, or the one that was at work last
 *  of those that worked in the folder (subagents and side talks are their sessions'). */
export function pickSession(sessions: Session[], wanted: string): Session | undefined {
  const byId = sessions.find((session) => session.id === wanted) ?? sessions.find((session) => session.recordPath === wanted);
  if (byId || !folderAsked(wanted)) return byId;
  return sessions.filter((session) => mainSession(session) && session.cwd === wanted).sort((one, other) => other.updatedAt - one.updatedAt)[0];
}

/** The folders the session asked for may have worked in, the likeliest first, as the clients' own lists say: no map
 *  needs to be made to know them. A Gemini CLI session says nothing of itself without its project's being read, so
 *  every folder one worked in is a place to look. */
function foldersOf(wanted: string): string[] {
  if (folderAsked(wanted)) return [wanted];
  const id = isAbsolute(wanted) ? (/([0-9a-f]{8}-[0-9a-f-]{27,})\.jsonl$/.exec(wanted)?.[1] ?? "") : wanted;
  const found = [
    isAbsolute(wanted) ? transcriptFolder(wanted) : null,
    id ? transcriptFolder(id) : null,
    id ? threadFolder(id) : null,
    ...(id ? [...conversationFolders(id, antigravityHome()), ...conversationFolders(id, agyHome()), ...orcaChatFoldersOf(id)] : []),
    ...geminiFolders().keys(),
  ];
  return [...new Set(found.filter((folder): folder is string => Boolean(folder)))];
}

/** The session asked for, and the map of the project it is of. The maps read already are looked in first (known);
 *  then the projects of the folders it may have worked in (and the one the Codex app put a thread in), each read
 *  (read: the server's maps, kept and shared, or made anew). null: it is in none of them. */
export async function findSession(wanted: string, read: (project: string) => Promise<Built | null>, known: Built[] = []): Promise<{ made: Built; session: Session } | null> {
  if (!wanted) return null;
  for (const made of known) {
    const session = pickSession(made.snapshot.sessions, wanted);
    if (session) return { made, session };
  }
  const { projects, assigned } = readProjects();
  const put = projects.find((project) => project.id === assigned.get(wanted));
  const places = [put, ...foldersOf(wanted).map((folder) => nearestProject(folder, projects))].filter((project): project is Project => Boolean(project));
  for (const project of new Set(places)) {
    const made = await read(project.id);
    const session = made && pickSession(made.snapshot.sessions, wanted);
    if (made && session) return { made, session };
  }
  return null;
}

/** What a map says of one of its sessions, for another program. A subagent or a side talk is told of as its session,
 *  as the map draws it. open: the server's address the screen is opened from. */
export function contextOf(made: Built, asked: Session, open = ""): SessionContext {
  const snap = made.snapshot;
  const byId = new Map(snap.sessions.map((one) => [one.id, one]));
  const session = sessionOwner(byId, asked.id) ?? asked;
  const top = (id: string) => sessionOwner(byId, id)?.id ?? id;
  const mine = (id: string) => top(id) === session.id;
  const projectOf = (one: Session) => (snap.projects ?? [snap.project]).find((project) => project.id === one.projectId) ?? snap.project;
  const own = projectOf(session);
  const about = (id: string): ContextSession => {
    const one = byId.get(id);
    const project = one ? projectOf(one) : own;
    return { sessionId: id, title: one?.title ?? "", client: one?.client ?? null, ...(project.id !== own.id ? { project: { id: project.id, name: project.name } } : {}) };
  };
  /** The beginning of what an item says, from start to end. */
  const said = (itemId?: string, start?: number, end?: number) => {
    const item = itemId ? made.bodies.get(itemId) ?? made.left.get(itemId) : undefined;
    return item ? oneLine(item.text.slice(start ?? 0, end ?? item.text.length), EXCERPT) : undefined;
  };
  const move = (link: Link, here: Link["from"], there: Link["from"]): ContextMove => {
    const excerpt = link.excerpt !== undefined ? oneLine(link.excerpt, EXCERPT) : said(link.from.itemId, link.from.start, link.from.end);
    return {
      grade: link.grade, kind: link.kind, other: { ...about(top(there.sessionId)), ...(there.itemId ? { itemId: there.itemId } : {}) },
      ...(here.itemId ? { itemId: here.itemId } : {}), ...(here.sessionId !== session.id ? { via: here.sessionId } : {}),
      at: link.to.at, ...(link.chars !== undefined ? { chars: link.chars } : {}), ...(excerpt ? { excerpt } : {}), ...(link.path ? { path: link.path } : {}), ...(link.summary ? { summary: true } : {}),
    };
  };
  const received = snap.links.filter((link) => mine(link.to.sessionId) && !mine(link.from.sessionId)).map((link) => move(link, link.to, link.from));
  const sent = snap.links.filter((link) => mine(link.from.sessionId) && !mine(link.to.sessionId)).map((link) => move(link, link.from, link.to));
  // pieces that went between it and a session of another project: no line of the map, but as much a move
  for (const far of (snap.far ?? []).filter((one) => mine(one.sessionId))) {
    const told: ContextMove = {
      grade: "recorded", kind: "transfer", other: { sessionId: far.other.sessionId, title: far.other.title, client: far.other.client, project: { id: far.other.project, name: far.other.projectName }, ...(far.other.itemId ? { itemId: far.other.itemId } : {}) },
      ...(far.itemId ? { itemId: far.itemId } : {}), ...(far.sessionId !== session.id ? { via: far.sessionId } : {}), at: far.at, chars: far.chars, excerpt: oneLine(far.excerpt, EXCERPT), ...(far.summary ? { summary: true } : {}),
    };
    (far.dir === "in" ? received : sent).push(told);
  }
  const waiting = { in: [] as ContextMove[], out: [] as ContextMove[] };
  for (const piece of snap.waiting ?? []) {
    const into = mine(piece.to.sessionId);
    if (!into && !mine(piece.from.sessionId)) continue;
    const other = into ? piece.from.sessionId : piece.to.sessionId;
    const where = into ? piece.from.where : piece.to.where;
    const told: ContextMove = { grade: "waiting", kind: "transfer", other: where ? { sessionId: other, title: where.title, client: where.client, project: { id: where.project, name: where.projectName } } : about(top(other)), at: piece.at, chars: piece.chars, excerpt: oneLine(piece.excerpt, EXCERPT) };
    (into ? waiting.in : waiting.out).push(told);
  }
  // the sessions that changed a file it changed: by session, each with the files, and whether it was at once
  const shared = new Map<string, { files: string[]; atOnce: boolean }>();
  for (const overlap of snap.overlaps) {
    if (!overlap.touches.some((touch) => mine(touch.sessionId))) continue;
    for (const touch of overlap.touches) {
      const other = top(touch.sessionId);
      if (other === session.id) continue;
      const one = shared.get(other) ?? { files: [], atOnce: false };
      if (!one.files.includes(overlap.path)) one.files.push(overlap.path);
      one.atOnce ||= (overlap.close ?? []).some((stretch) => [stretch.a, stretch.b].some(mine) && [stretch.a, stretch.b].some((id) => top(id) === other));
      shared.set(other, one);
    }
  }
  const { id, title, client, cwd, recordPath, origin, parentId, activity, startedAt, updatedAt, worktree, orca } = session;
  const byTime = (one: ContextMove, other: ContextMove) => one.at - other.at;
  return {
    session: { id, title, client, cwd, recordPath, origin, parentId, activity, startedAt, updatedAt, ...(worktree ? { worktree } : {}), ...(orca ? { orca } : {}), project: { id: own.id, name: own.name } },
    open: open + "/?session=" + encodeURIComponent(id),
    received: received.sort(byTime),
    sent: sent.sort(byTime),
    waiting,
    sameFiles: [...shared].map(([other, one]) => ({ other: about(other), ...one })),
  };
}
