// What Orca knows of the worktrees it made. Orca (a desktop app that runs agents side by side) gives each task a git
// worktree, and keeps for it the name the person gave it, a comment, its branch, and the issues and pull requests
// linked to it. A session that worked in one is told of it (snapshot.ts), and the map names the sessions of one
// worktree after it (map.ts). Orca is only read: from `orca worktree list --json`, and for a worktree removed since,
// from Orca's own list of the worktrees it had (orca-usage-worktree-history.json). Read as Orca 1.4.301 answers.
import { execFile } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import { basename, delimiter, join } from "node:path";
import { HOME } from "./home.ts";
import type { OrcaWorktree } from "./model.ts";
import { under } from "./util.ts";

/** How often Orca is asked again. Its CLI takes a second or two to answer, so no map waits for it: a map is drawn with
 *  what Orca said last, and Orca is asked again behind it. */
const AGAIN = 2 * 60 * 1000;
/** How long Orca is given to answer. */
const WAIT = 10_000;

/** The links Orca keeps for a worktree (orca worktree set --issue, --pr, --linear-issue, --gitlab-issue, --gitlab-mr),
 *  each with what it is called on the screen. */
const LINKS: [string, string][] = [["linkedIssue", "이슈"], ["linkedPR", "PR"], ["linkedLinearIssue", "Linear"], ["linkedGitLabIssue", "GitLab 이슈"], ["linkedGitLabMR", "GitLab MR"]];

/** A link as the screen says it: a number is #n, anything else (an identifier, an address) as it is. */
function linkWords(value: unknown, kind: string): string | null {
  const one = value && typeof value === "object" ? (value as Record<string, unknown>).number ?? (value as Record<string, unknown>).url : value;
  if (typeof one === "number" || (typeof one === "string" && /^\d+$/.test(one))) return kind + " #" + one;
  return typeof one === "string" && one ? kind + " " + one : null;
}

const words = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** The worktrees in an answer of `orca worktree list --json` that Orca made for a task. A repository's own folder (its
 *  main worktree) is the repository, and no task of it. */
export function orcaWorktrees(answer: unknown): OrcaWorktree[] {
  const list = (answer as { result?: { worktrees?: unknown } } | null)?.result?.worktrees;
  if (!Array.isArray(list)) return [];
  return list.filter((one) => one && typeof one.path === "string" && one.path.startsWith("/") && !one.isMainWorktree && !one.isBare).map((one) => ({
    path: one.path,
    name: words(one.displayName) || basename(one.path),
    comment: words(one.comment),
    branch: words(one.branch).replace(/^refs\/heads\//, ""),
    links: LINKS.map(([key, kind]) => linkWords(one[key], kind)).filter((link): link is string => link !== null),
  }));
}

/** The worktrees in Orca's list of the ones it had: pairs of an id ("<repository id>::<path>") and a name. Only the path
 *  and the name are kept there. */
export function orcaHistory(text: string): OrcaWorktree[] {
  try {
    const kept = JSON.parse(text)?.worktrees;
    if (!Array.isArray(kept)) return [];
    return kept.filter((one) => Array.isArray(one) && typeof one[0] === "string" && one[0].includes("::/")).map(([id, name]): OrcaWorktree => {
      const path = id.slice(id.indexOf("::/") + 2);
      return { path, name: words(name) || basename(path), comment: "", branch: "", links: [] };
    });
  } catch {
    return [];
  }
}

/** The worktree a folder lies in, of the ones Orca knows: the deepest that holds it. */
export function orcaOf(folder: string, known: OrcaWorktree[]): OrcaWorktree | undefined {
  return known.filter((one) => under(folder, one.path)).sort((one, other) => other.path.length - one.path.length)[0];
}

/** Where Orca keeps its local runtime data (agent-session-domain.db, worktree history, etc.). */
export function orcaHome(): string {
  return process.env.CONTEXT_FLOW_ORCA_HOME ?? join(HOME, "Library", "Application Support", "orca");
}

/** Orca's CLI: CONTEXT_FLOW_ORCA names it (or is "off"); else the one on the PATH, or where Homebrew puts it (a server
 *  run as a service may have a short PATH). */
export function orcaProgram(): string | null {
  const named = process.env.CONTEXT_FLOW_ORCA;
  if (named) return named === "off" ? null : named;
  const places = [...(process.env.PATH ?? "").split(delimiter).filter(Boolean).map((dir) => join(dir, "orca")), "/opt/homebrew/bin/orca", "/usr/local/bin/orca"];
  return places.find((path) => {
    try {
      accessSync(path, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }) ?? null;
}

const historyFile = () => process.env.CONTEXT_FLOW_ORCA_HISTORY ?? join(orcaHome(), "orca-usage-worktree-history.json");

/** When Orca's list of its worktrees was last written (0: there is none): when it changes, Orca is asked again. */
function historyMark(): number {
  try {
    return statSync(historyFile()).mtimeMs;
  } catch {
    return 0;
  }
}

/** What Orca said last: its worktrees now, and the ones of its list that are gone from the disk. answered: Orca has
 *  answered at least once (until it has, nothing is known of it, its list included). */
let said: { at: number; mark: number; live: OrcaWorktree[]; gone: OrcaWorktree[]; answered: boolean } | null = null;
let asking: Promise<void> | null = null;
/** Who is told when what Orca knows has changed (the server, which has the screens read their maps again). */
let changed: () => void = () => {};

export function whenOrcaChanges(listener: () => void): void {
  changed = listener;
}

/** Ask Orca now. What it answers is kept; when it does not answer (not installed, not running, too slow), what it said
 *  before is kept. */
export function askOrca(now = Date.now()): Promise<void> {
  if (asking) return asking;
  const mark = historyMark();
  const program = orcaProgram();
  const answer = new Promise<OrcaWorktree[] | null>((done) => {
    if (!program) return done(null);
    execFile(program, ["worktree", "list", "--json"], { timeout: WAIT, maxBuffer: 16 * 1024 * 1024 }, (failed, out) => {
      if (failed) return done(null);
      try {
        done(orcaWorktrees(JSON.parse(out)));
      } catch {
        done(null);
      }
    });
  });
  asking = answer.then((live) => {
    const answered = live !== null || Boolean(said?.answered);
    const current = live ?? said?.live ?? [];
    const paths = new Set(current.map((one) => one.path));
    let gone: OrcaWorktree[] = [];
    try {
      if (answered) gone = orcaHistory(readFileSync(historyFile(), "utf8")).filter((one) => !paths.has(one.path) && !existsSync(one.path));
    } catch { /* Orca keeps no list of its worktrees here */ }
    const before = said?.answered ? JSON.stringify([said.live, said.gone]) : "";
    said = { at: now, mark, live: current, gone, answered };
    asking = null;
    if (answered && JSON.stringify([current, gone]) !== before) changed();
  });
  return asking;
}

/** The worktrees Orca knows, as it said last; Orca is asked again behind this when that was a while ago or its list of
 *  worktrees has changed since. None where Orca has not answered. */
export function readOrca(now = Date.now()): OrcaWorktree[] {
  if (!said || now - said.at >= AGAIN || historyMark() !== said.mark) void askOrca(now);
  return said?.answered ? [...said.live, ...said.gone] : [];
}

/** Forget what Orca said (for the tests). */
export function forgetOrca(): void {
  said = null;
  asking = null;
}
