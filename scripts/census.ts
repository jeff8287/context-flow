// The count of #122: how the sessions of this computer's clients were run side by side, read from their own records
// the way the screen reads them. What is written holds numbers and session ids only: no text of any session, and no
// project's name or folder unless --names is given.
//   node --disable-warning=ExperimentalWarning scripts/census.ts [--out FILE] [--names]
//
// What is counted, over every project the screen lists (a session that lies in two projects is counted once, as of
// the project whose folder is nearest to where it worked):
// - A session is one the map draws as a tile, with at least one request of its own. A subagent or a side talk belongs
//   to the session it was run from: what it changed is counted with that session. A fork's record, and a copy's, hold
//   the talk it was made from; requests also found (same time, same words) in a session it came from are left out.
// - A turn is a request and what came after it until the next (web/src/turns.ts). It is at work from the request to
//   the last thing it holds, less every rest of more than 30 minutes between two things it holds (the time drawer folds
//   such rests too): a turn Codex carries on by itself, without a request, can otherwise stand open for days.
// - Two sessions are at work together when a turn of each was at work at the same time, and near in time when a turn
//   of one ended at most 30 minutes before a turn of the other began (the window links.ts keeps touches of a file in).
// - Lines are the map's: a fork, a session another made, a copy (recorded); a piece sent or handed on (recorded); a
//   file one session changed that another read after (read, core/src/reads.ts: a file every session reads is no
//   line); a paste (found). A subagent is a mark on its tile, not a line. The first count (#122, 2026-12-09) was
//   made before the map had the lines of files read: what it called "no line" is noLine and onlyRead together here.
// - A file is the same in two sessions when its path within their git work trees is the same and the work trees are
//   of one repository, or when its whole path is the same (a session whose folder is gone has only that). The map
//   compares whole paths only, so a file in two worktrees is two files there.
// - A session is started by a person unless another session made it (origin spawned): a fork or a copy is a person's
//   doing. The sessions an agent spawns run side by side by design, so they are also counted apart.
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { noLive } from "../packages/core/src/live.ts";
import type { Client, LinkKind, Origin, Session } from "../packages/core/src/model.ts";
import { readProjects } from "../packages/core/src/projects.ts";
import { buildSnapshot } from "../packages/core/src/snapshot.ts";
import { readTransfers } from "../packages/core/src/store.ts";
import { scratch, under } from "../packages/core/src/util.ts";
import { turnsBySession } from "../packages/web/src/turns.ts";

process.removeAllListeners("warning"); // node:sqlite still announces itself as experimental

const MINUTE = 60_000;
const NEAR = 30 * MINUTE;
/** A rest this long inside a turn is not counted as work. */
const REST = 30 * MINUTE;
/** The shortest request counted as the same request when it was typed into two sessions. */
const SAME_REQUEST = 40;

const args = process.argv.slice(2);
const outFile = args.includes("--out") ? args[args.indexOf("--out") + 1] : null;
const withNames = args.includes("--names");

/** One turn of a session, as far as it is compared: when it was at work, its request, and the files it changed. */
interface TurnKept { key: string; request: string; at: number; end: number; busy: [number, number][]; files: { path: string; at: number }[] }
interface Kept { session: Session; project: string; depth: number; turns: TurnKept[] }

// ---------- reading every project ----------

const began = Date.now();
const now = began;
const { projects, assigned } = readProjects(now);
const transfers = readTransfers();
const kept = new Map<string, Kept>();
const lines: { kind: LinkKind; from: string; to: string }[] = [];
/** What the readers could not read, as they said it, with the numbers in it added up (a number stands as N). */
const unread = new Map<string, number>();
/** How many files every session reads, over the projects: reading one of them makes no line (reads.ts). Its name is
 *  in the note that says so, and is not kept. */
let commonFiles = 0;
for (const project of projects) {
  const { snapshot, bodies } = await buildSnapshot(project, assigned, now, transfers, [], noLive);
  for (const link of snapshot.links) lines.push({ kind: link.kind, from: link.from.sessionId, to: link.to.sessionId });
  for (const note of snapshot.notes.filter((one) => /읽지 못한|뺐습니다/.test(one))) {
    const pattern = note.replace(/\d+/g, "N");
    unread.set(pattern, (unread.get(pattern) ?? 0) + Number(/\d+/.exec(note)?.[0] ?? 0));
  }
  for (const note of snapshot.notes) commonFiles += Number(/^여러 세션이 늘 읽는 파일 (\d+)개/.exec(note)?.[1] ?? 0);
  const turns = turnsBySession(snapshot.items);
  const said = new Map(snapshot.items.map((item) => [item.id, item.at]));
  for (const session of snapshot.sessions) {
    const depth = Math.max(0, ...project.roots.filter((root) => under(session.cwd, root)).map((root) => root.length));
    const have = kept.get(session.id);
    if (have && have.depth >= depth) continue;
    const own = (turns.get(session.id) ?? []).filter((turn) => turn.n > 0).map((turn): TurnKept => {
      const request = bodies.get(turn.id)?.text ?? "";
      const files = turn.items.map((id) => bodies.get(id)).flatMap((item) => (item?.kind === "change" && item.path && !scratch(item.path) ? [{ path: item.path, at: item.at }] : []));
      const busy: [number, number][] = [];
      for (const at of turn.items.map((id) => said.get(id) ?? turn.at).sort((a, b) => a - b)) {
        const last = busy.at(-1);
        if (last && at - last[1] <= REST) last[1] = Math.max(last[1], at);
        else busy.push([at, at]);
      }
      return { key: turn.at + "|" + request.slice(0, 200), request: request.replace(/\s+/g, " ").trim(), at: turn.at, end: turn.end, busy, files };
    });
    kept.set(session.id, { session, project: project.id, depth, turns: own });
  }
}

// ---------- what each session is, on its own ----------

const parentOf = (id: string) => kept.get(id)?.session.parentId ?? null;
/** The sessions a session came from, nearest first, as far as the records read here hold them. */
function ancestors(id: string): string[] {
  const out: string[] = [];
  const seen = new Set([id]);
  for (let at = parentOf(id); at && kept.has(at) && !seen.has(at); at = parentOf(at)) {
    seen.add(at);
    out.push(at);
  }
  return out;
}
const belongs = (session: Session) => session.origin === "subagent" || session.origin === "side";
/** The tile a session is drawn as: its own, or that of the session a subagent or side talk belongs to. */
function tileOf(id: string): string {
  let at = id;
  for (const above of ancestors(id)) {
    if (!belongs(kept.get(at)!.session)) break;
    at = above;
  }
  return at;
}
/** The session a line of forks and copies began with. Two sessions with the same one are of one family. */
const familyOf = (id: string) => ancestors(id).at(-1) ?? id;

/** Where a folder lies in git: its work tree, the repository that tree is of (a linked worktree is of the repository
 *  it was made from), and whether the tree is a linked worktree. A folder in no repository is a tree and a repository
 *  of its own. A folder that is gone is its own tree in a repository that cannot be told (null); it is taken for a
 *  worktree when it lay where Codex and Claude Code make them. */
interface Place { tree: string; repo: string | null; worktree: boolean }
const WORKTREE_FOLDER = /\/\.codex\/worktrees\/|\/\.claude\/worktrees\//;
const places = new Map<string, Place>();
function placeOf(folder: string): Place {
  if (places.has(folder)) return places.get(folder)!;
  let found: Place = { tree: folder, repo: existsSync(folder) ? folder : null, worktree: WORKTREE_FOLDER.test(folder) };
  for (let dir = folder; existsSync(folder); dir = dirname(dir)) {
    const dotGit = join(dir, ".git");
    if (existsSync(dotGit)) {
      const link = statSync(dotGit).isDirectory() ? null : /^gitdir: (.+)$/m.exec(readFileSync(dotGit, "utf8"));
      const gitDir = link ? resolve(dir, link[1].trim()) : dotGit;
      found = { tree: dir, repo: basename(dirname(gitDir)) === "worktrees" ? dirname(dirname(gitDir)) : gitDir, worktree: Boolean(link) || WORKTREE_FOLDER.test(dir) };
      break;
    }
    if (dirname(dir) === dir) break;
  }
  places.set(folder, found);
  return found;
}

/** A session as it is counted: a tile with requests of its own. */
interface Tile {
  id: string;
  client: Client;
  origin: Origin;
  project: string;
  /** How long each of its own turns stood open, from its request to the last thing it holds (ms). */
  turnLengths: number[];
  /** When its turns were at work (rests taken out), joined where they touch. */
  busy: [number, number][];
  requests: Set<string>;
  /** Each file it (or a subagent of it) changed, with when: by its place in the repository and by its whole path
   *  (both keys in files), and by its whole path alone (paths, as the map compares them). */
  files: Map<string, number[]>;
  paths: Set<string>;
  place: Place;
}

const tiles = new Map<string, Tile>();
for (const [id, one] of kept) {
  if (belongs(one.session)) continue;
  const inherited = new Set(ancestors(id).flatMap((above) => kept.get(above)!.turns.map((turn) => turn.key)));
  const own = one.turns.filter((turn) => !inherited.has(turn.key));
  if (!own.length) continue;
  const busy: [number, number][] = [];
  for (const [at, end] of own.flatMap((turn) => turn.busy).sort((a, b) => a[0] - b[0])) {
    const last = busy.at(-1);
    if (last && at <= last[1]) last[1] = Math.max(last[1], end);
    else busy.push([at, end]);
  }
  tiles.set(id, {
    id, client: one.session.client, origin: one.session.origin, project: one.project, busy, turnLengths: own.map((turn) => turn.end - turn.at),
    requests: new Set(own.map((turn) => turn.request).filter((request) => request.length >= SAME_REQUEST)),
    files: new Map(), paths: new Set(), place: placeOf(one.session.cwd),
  });
}
// The files changed, by every session, with the tile it is drawn as (a subagent's are its session's).
for (const [id, one] of kept) {
  const tile = tiles.get(tileOf(id));
  if (!tile) continue;
  const inherited = new Set(ancestors(id).flatMap((above) => kept.get(above)!.turns.map((turn) => turn.key)));
  for (const turn of one.turns) {
    if (inherited.has(turn.key)) continue;
    for (const change of turn.files) {
      const inRepository = tile.place.repo && under(change.path, tile.place.tree) ? tile.place.repo + "|" + relative(tile.place.tree, change.path) : change.path;
      for (const key of new Set([inRepository, change.path])) tile.files.set(key, [...(tile.files.get(key) ?? []), change.at]);
      tile.paths.add(change.path);
    }
  }
}

// ---------- lines, and sessions at work together ----------

const pairKey = (a: string, b: string) => (a < b ? a + " " + b : b + " " + a);
const LINE_GROUP: Partial<Record<LinkKind, string>> = { fork: "made", spawn: "made", import: "made", handoff: "sent", transfer: "sent", read: "read", paste: "pasted" };
/** The lines each tile has to another, by kind of line; the pairs of tiles a piece or a paste went between; and the
 *  pairs of which one read a file after the other changed it, each way it went (the one that changed it first). */
const lineKinds = new Map<string, Set<string>>();
const carried = new Set<string>();
const readWays = new Map<string, number>();
for (const line of lines) {
  const group = LINE_GROUP[line.kind];
  const from = tileOf(line.from);
  const to = tileOf(line.to);
  if (!group || from === to || !tiles.has(from) || !tiles.has(to)) continue;
  for (const id of [from, to]) lineKinds.set(id, new Set([...(lineKinds.get(id) ?? []), group]));
  if (group === "read") readWays.set(from + " " + to, (readWays.get(from + " " + to) ?? 0) + 1);
  else if (group !== "made") carried.add(pairKey(from, to));
}
const readPairs = new Set([...readWays.keys()].map((way) => pairKey(...(way.split(" ") as [string, string]))));
const readBothWays = (a: string, b: string) => readWays.has(a + " " + b) && readWays.has(b + " " + a);

/** The pairs of tiles busy at once, each busy stretch widened by pad on both sides: pad 0 gives the sessions at work
 *  together, NEAR / 2 those near in time. */
function busyTogether(list: Tile[], pad: number): Set<string> {
  const stretches = list.flatMap((tile) => tile.busy.filter(([at, end]) => pad > 0 || end > at).map(([at, end]) => ({ id: tile.id, at: at - pad, end: end + pad })));
  stretches.sort((a, b) => a.at - b.at);
  const pairs = new Set<string>();
  let open: typeof stretches = [];
  for (const stretch of stretches) {
    open = open.filter((other) => other.end > stretch.at);
    for (const other of open) if (other.id !== stretch.id) pairs.add(pairKey(stretch.id, other.id));
    open.push(stretch);
  }
  return pairs;
}

/** How long (ms) exactly k tiles were busy at once, for each k. */
function timeAtOnce(list: Tile[]): Map<number, number> {
  const marks = list.flatMap((tile) => tile.busy.filter(([at, end]) => end > at).flatMap(([at, end]) => [[at, 1], [end, -1]] as [number, number][]));
  marks.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const spent = new Map<number, number>();
  let busy = 0;
  let since = 0;
  for (const [at, step] of marks) {
    if (busy > 0) spent.set(busy, (spent.get(busy) ?? 0) + at - since);
    busy += step;
    since = at;
  }
  return spent;
}

const all = [...tiles.values()];
const byPerson = all.filter((tile) => tile.origin !== "spawned");
const byProject = Map.groupBy(all, (tile) => tile.project);
const sameProject = (key: string) => {
  const [a, b] = key.split(" ");
  return tiles.get(a)!.project === tiles.get(b)!.project;
};
const together = busyTogether(all, 0);
const near = busyTogether(all, NEAR / 2);
const togetherHere = [...together].filter(sameProject);
const nearHere = [...near].filter(sameProject);
const personTogetherHere = [...busyTogether(byPerson, 0)].filter(sameProject);
const personNearHere = [...busyTogether(byPerson, NEAR / 2)].filter(sameProject);

const shares = <T>(a: Set<T> | Map<T, unknown>, b: Set<T> | Map<T, unknown>) => [...a.keys()].some((key) => b.has(key));
function fileNear(a: Tile, b: Tile): boolean {
  return [...a.files].some(([key, times]) => (b.files.get(key) ?? []).some((other) => times.some((at) => Math.abs(at - other) <= NEAR)));
}
/** Where two sessions of one project worked: in one work tree, in two worktrees of a repository (or one of them in a
 *  worktree, which the project holds), in two other folders, or it cannot be told (a folder is gone). */
function where(a: Tile, b: Tile): "same tree" | "other worktree" | "other folder" | "folder gone" {
  if (a.place.tree === b.place.tree) return "same tree";
  if ((a.place.repo && a.place.repo === b.place.repo) || a.place.worktree || b.place.worktree) return "other worktree";
  return a.place.repo && b.place.repo ? "other folder" : "folder gone";
}
/** What two sessions near in time had between them. */
function between(key: string) {
  const [a, b] = key.split(" ").map((id) => tiles.get(id)!);
  const family = familyOf(a.id) === familyOf(b.id);
  const carriedBetween = carried.has(key);
  const read = readPairs.has(key);
  return {
    family,
    carried: carriedBetween,
    read,
    readBothWays: readBothWays(a.id, b.id),
    /** A file read is the only line between them. */
    onlyRead: read && !family && !carriedBetween,
    noLine: !family && !carriedBetween && !read,
    sameFile: shares(a.files, b.files),
    sameFileNear: fileNear(a, b),
    sameFileWholePath: shares(a.paths, b.paths),
    sameRequest: shares(a.requests, b.requests),
    where: where(a, b),
  };
}
function describePairs(keys: string[]) {
  const each = keys.map(between);
  const count = (test: (one: ReturnType<typeof between>) => boolean) => each.filter(test).length;
  const lineless = each.filter((one) => one.noLine);
  return {
    pairs: keys.length,
    family: count((one) => one.family),
    carried: count((one) => one.carried),
    read: count((one) => one.read),
    readBothWays: count((one) => one.readBothWays),
    onlyRead: count((one) => one.onlyRead),
    noLine: lineless.length,
    sameFile: count((one) => one.sameFile),
    sameFileNear: count((one) => one.sameFileNear),
    sameFileWholePath: count((one) => one.sameFileWholePath),
    sameRequest: count((one) => one.sameRequest),
    where: Object.fromEntries([...Map.groupBy(each, (one) => one.where)].map(([name, group]) => [name, group.length])),
    noLineSameFile: lineless.filter((one) => one.sameFile).length,
    noLineSameRequest: lineless.filter((one) => one.sameRequest).length,
    noLineOtherWorktree: lineless.filter((one) => one.where === "other worktree").length,
    /** Nothing the map could show of the two together: no line, no file both changed, no request both were given. */
    nothing: lineless.filter((one) => !one.sameFile && !one.sameRequest).length,
  };
}

// ---------- the count ----------

const count = <T>(list: T[], key: (item: T) => string) => Object.fromEntries([...Map.groupBy(list, key)].sort((a, b) => b[1].length - a[1].length).map(([name, group]) => [name, group.length]));
const minutes = (spent: Map<number, number>) => Object.fromEntries([...spent].sort((a, b) => a[0] - b[0]).map(([k, ms]) => [k, Math.round(ms / MINUTE)]));
const partnered = (pairs: Iterable<string>) => new Set([...pairs].flatMap((key) => key.split(" ")));
const withSameFileWholePath = partnered([...byProject.values()].flatMap((list) => list.flatMap((a, at) => list.slice(at + 1).filter((b) => shares(a.paths, b.paths)).map((b) => pairKey(a.id, b.id)))));
const perProject = new Map<string, Map<number, number>>();
for (const [id, list] of byProject) perProject.set(id, timeAtOnce(list));
const summed = new Map<number, number>();
for (const spent of perProject.values()) for (const [k, ms] of spent) summed.set(k, (summed.get(k) ?? 0) + ms);
const personSummed = new Map<number, number>();
for (const list of Map.groupBy(byPerson, (tile) => tile.project).values()) for (const [k, ms] of timeAtOnce(list)) personSummed.set(k, (personSummed.get(k) ?? 0) + ms);
const lengths = all.flatMap((tile) => tile.turnLengths).sort((a, b) => a - b);
const nth = (share: number) => Math.round((lengths[Math.min(lengths.length - 1, Math.floor(share * lengths.length))] ?? 0) / MINUTE);
const requestGroups = Map.groupBy(all.flatMap((tile) => [...tile.requests].map((request) => ({ request, tile: tile.id }))), (one) => one.request);
const togetherHereSet = partnered(togetherHere);
const nearHereSet = partnered(nearHere);
const startedAt = Math.min(...all.flatMap((tile) => tile.busy.map(([at]) => at)));
const endedAt = Math.max(...all.flatMap((tile) => tile.busy.map(([, end]) => end)));
const label = (id: string, at: number) => (withNames ? projects.find((one) => one.id === id)?.name ?? id : "p" + String(at + 1).padStart(2, "0"));

const result = {
  madeAt: new Date(now).toISOString(),
  readMs: Date.now() - began,
  from: new Date(startedAt).toISOString(),
  to: new Date(endedAt).toISOString(),
  projects: projects.length,
  projectsWithSessions: byProject.size,
  unread: Object.fromEntries(unread),
  sessions: {
    counted: all.length,
    byClient: count(all, (tile) => tile.client),
    byOrigin: count(all, (tile) => tile.origin),
    byMonth: Object.fromEntries([...Map.groupBy(all, (tile) => new Date(tile.busy[0][0]).toISOString().slice(0, 7))].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([month, group]) => [month, group.length])),
    subagentsAndSideTalks: [...kept.values()].filter((one) => belongs(one.session)).length,
    withoutOwnRequest: [...kept.values()].filter((one) => !belongs(one.session) && !tiles.has(one.session.id)).length,
    folderGone: all.filter((tile) => !tile.place.repo).length,
    folderGoneWorktree: all.filter((tile) => !tile.place.repo && tile.place.worktree).length,
    inWorktree: all.filter((tile) => tile.place.worktree).length,
  },
  turns: { count: lengths.length, medianMinutes: nth(0.5), p90Minutes: nth(0.9), maxMinutes: nth(1), overThreeHours: lengths.filter((length) => length > 180 * MINUTE).length },
  lines: {
    withAnyLine: all.filter((tile) => lineKinds.has(tile.id)).length,
    made: all.filter((tile) => lineKinds.get(tile.id)?.has("made")).length,
    sent: all.filter((tile) => lineKinds.get(tile.id)?.has("sent")).length,
    pasted: all.filter((tile) => lineKinds.get(tile.id)?.has("pasted")).length,
    read: all.filter((tile) => lineKinds.get(tile.id)?.has("read")).length,
    onlyRead: all.filter((tile) => lineKinds.get(tile.id)?.size === 1 && lineKinds.get(tile.id)!.has("read")).length,
    withNoLine: all.filter((tile) => !lineKinds.has(tile.id)).length,
    withNoLineNorSameFile: all.filter((tile) => !lineKinds.has(tile.id) && !withSameFileWholePath.has(tile.id)).length,
    withNoLineByClient: count(all.filter((tile) => !lineKinds.has(tile.id)), (tile) => tile.client),
  },
  atOnce: {
    minutesByCountInProject: minutes(summed),
    minutesByCountAnywhere: minutes(timeAtOnce(all)),
    sessionsWithPartnerInProject: togetherHereSet.size,
    sessionsWithPartnerAnywhere: partnered(together).size,
    sessionsNearAnotherInProject: nearHereSet.size,
    byClientWithPartnerInProject: count(all.filter((tile) => togetherHereSet.has(tile.id)), (tile) => tile.client),
    personStarted: byPerson.length,
    personMinutesByCountInProject: minutes(personSummed),
    personSessionsWithPartnerInProject: partnered(personTogetherHere).size,
    personSessionsNearAnotherInProject: partnered(personNearHere).size,
  },
  reads: {
    lines: [...readWays.values()].reduce((sum, n) => sum + n, 0),
    pairs: readPairs.size,
    pairsBothWays: [...readPairs].filter((key) => readBothWays(...(key.split(" ") as [string, string]))).length,
    pairsTogether: [...readPairs].filter((key) => together.has(key)).length,
    pairsNear: [...readPairs].filter((key) => near.has(key)).length,
    commonFiles,
  },
  pairsTogether: describePairs(togetherHere),
  pairsNear: describePairs(nearHere),
  personPairsTogether: describePairs(personTogetherHere),
  personPairsNear: describePairs(personNearHere),
  sameRequest: {
    groups: [...requestGroups.values()].filter((group) => new Set(group.map((one) => one.tile)).size > 1).length,
    largestGroup: Math.max(0, ...[...requestGroups.values()].map((group) => new Set(group.map((one) => one.tile)).size)),
  },
  perProject: [...byProject].sort((a, b) => b[1].length - a[1].length).map(([id, list], at) => ({
    project: label(id, at),
    sessions: list.length,
    noLine: list.filter((tile) => !lineKinds.has(tile.id)).length,
    pairsTogether: togetherHere.filter((key) => tiles.get(key.split(" ")[0])!.project === id).length,
    pairsNear: nearHere.filter((key) => tiles.get(key.split(" ")[0])!.project === id).length,
    minutesByCount: minutes(perProject.get(id)!),
  })),
  pairIds: { together: togetherHere, near: nearHere, read: [...readPairs] },
};

if (outFile) writeFileSync(outFile, JSON.stringify(result, null, 1) + "\n");
const share = (part: number, whole: number) => part + "/" + whole + " (" + (whole ? Math.round((part / whole) * 100) : 0) + "%)";
const together2 = Object.entries(result.atOnce.minutesByCountInProject).filter(([k]) => Number(k) >= 2).reduce((sum, [, m]) => sum + m, 0);
const busyAll = Object.values(result.atOnce.minutesByCountInProject).reduce((sum, m) => sum + m, 0);
console.log([
  "기록 " + result.from.slice(0, 10) + " ~ " + result.to.slice(0, 10) + ", 프로젝트 " + result.projectsWithSessions + "개, 세션 " + all.length + "개 (" + Object.entries(result.sessions.byClient).map(([name, n]) => name + " " + n).join(", ") + ")",
  "시작한 방법: " + Object.entries(result.sessions.byOrigin).map(([name, n]) => name + " " + share(n, all.length)).join(", "),
  "지도에서 어떤 선에도 닿지 않는 세션: " + share(result.lines.withNoLine, all.length) + ", 같은 파일 점선까지 없는 세션: " + share(result.lines.withNoLineNorSameFile, all.length),
  "같은 프로젝트에서 다른 세션과 같은 때 작업한 세션: " + share(togetherHereSet.size, all.length) + ", 30분 안에 번갈아 작업한 세션: " + share(nearHereSet.size, all.length),
  "턴이 돈 시간 가운데 둘 이상이 함께 돈 시간(프로젝트 안): " + share(together2, busyAll) + " 분",
  "같은 때 작업한 쌍 " + result.pairsTogether.pairs + "개 가운데 선이 없는 쌍 " + share(result.pairsTogether.noLine, result.pairsTogether.pairs) + ", 한쪽이 고친 파일을 다른 쪽이 읽은 쌍 " + share(result.pairsTogether.read, result.pairsTogether.pairs),
  "30분 안 쌍 " + result.pairsNear.pairs + "개 가운데 선이 없는 쌍 " + share(result.pairsNear.noLine, result.pairsNear.pairs) + ", 한쪽이 고친 파일을 다른 쪽이 읽은 쌍 " + share(result.pairsNear.read, result.pairsNear.pairs),
  "읽는 데 " + Math.round(result.readMs / 1000) + "초" + (outFile ? ", 결과: " + outFile : ""),
].join("\n"));
process.exit(0);
