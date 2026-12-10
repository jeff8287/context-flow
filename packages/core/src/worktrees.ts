// Which linked git worktree a folder lies in, and which repository it is of. The tools that run sessions side by side
// (the Codex app, Claude Code's Code tab, Orca) give a session a worktree of its own, often outside the
// repository's folder. A session that worked in one is of the repository's project (projects.ts), and what it changed
// is compared with what was changed in the repository's other worktrees by its place in the repository (links.ts,
// overlaps). What is found is kept (store.ts, worktrees.json): it still holds once the worktree was deleted.
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { keepWorktree, readWorktrees, type KeptWorktree } from "./store.ts";
import { under, within } from "./util.ts";

export type Worktree = KeptWorktree;

/** A linked worktree as it is on the disk, with where its git records are (its HEAD among them). */
interface Linked { tree: string; repo: string; name: string; gitDir: string }

/** A folder -> the linked worktree it lies in, or null. Kept once found: a folder does not leave its worktree. */
const found = new Map<string, Linked | null>();
/** What worktrees.json holds, read once and kept up to date. */
let kept: KeptWorktree[] | null = null;

/** The linked worktree a folder on the disk lies in: the nearest folder above it (or itself) that holds a .git, when
 *  that is a file saying "gitdir: <repo>/.git/worktrees/<name>". A folder of a repository's main work tree, of a
 *  submodule, of a bare repository's worktree, or of no repository lies in none. */
function linkedAt(folder: string): Linked | null {
  const known = found.get(folder);
  if (known !== undefined) return known;
  let linked: Linked | null = null;
  for (let dir = folder; ; dir = dirname(dir)) {
    const dotGit = join(dir, ".git");
    if (existsSync(dotGit)) {
      linked = linkOf(dir, dotGit);
      break;
    }
    if (dirname(dir) === dir) break;
  }
  found.set(folder, linked);
  return linked;
}

function linkOf(tree: string, dotGit: string): Linked | null {
  try {
    if (!statSync(dotGit).isFile()) return null; // a main work tree: its .git is the repository itself
    const link = /^gitdir: (.+)$/m.exec(readFileSync(dotGit, "utf8"));
    if (!link) return null;
    const gitDir = resolve(tree, link[1].trim());
    const common = dirname(dirname(gitDir));
    if (basename(dirname(gitDir)) !== "worktrees" || basename(common) !== ".git") return null;
    return { tree, repo: dirname(common), name: basename(gitDir), gitDir };
  } catch {
    return null;
  }
}

/** The branch checked out in a worktree, from <gitdir>/HEAD: null when its HEAD is a commit alone. */
function branchAt(gitDir: string): string | null {
  try {
    return /^ref: refs\/heads\/(.+)$/m.exec(readFileSync(join(gitDir, "HEAD"), "utf8"))?.[1].trim() ?? null;
  } catch {
    return null;
  }
}

/** The linked worktree a folder lies in, with the repository it is of and the branch checked out in it now. Of a folder
 *  that is gone, the worktree it lay in as last seen. null: it lies in none, or, gone, in none seen. */
export function worktreeOf(folder: string): Worktree | null {
  if (!folder) return null;
  kept ??= readWorktrees();
  if (!existsSync(folder)) return kept.filter((one) => under(folder, one.tree)).sort((one, other) => other.tree.length - one.tree.length)[0] ?? null;
  const linked = linkedAt(folder);
  if (!linked) return null;
  const now: Worktree = { tree: linked.tree, repo: linked.repo, name: linked.name, branch: branchAt(linked.gitDir) };
  const before = kept.find((one) => one.tree === now.tree);
  if (!before || before.repo !== now.repo || before.name !== now.name || before.branch !== now.branch) {
    try {
      kept = keepWorktree(now);
    } catch {
      // not written down (the folder of this tool's own files cannot be written to): it holds while the worktree is there
      kept = [...kept.filter((one) => one.tree !== now.tree), now];
    }
  }
  return now;
}

/** Where a path lies in its repository's main work tree, when it lies in a linked worktree of it: so the same file in
 *  two worktrees of a repository is one path. Any other path is itself. */
export function inRepository(path: string, worktree: Worktree | null = worktreeOf(path)): string {
  return worktree && under(path, worktree.tree) ? join(worktree.repo, relative(worktree.tree, path)) : path;
}

/** Where a folder is taken to lie when it is held up to a project's folder (root). A folder of a linked worktree is
 *  taken at the same place in the repository's main work tree, unless the root lies in that worktree: a project of
 *  the worktree itself, or of a folder in it, has what was done there. */
export function placeFor(folder: string, root: string, worktree: Worktree | null = worktreeOf(folder)): string {
  return worktree && !under(root, worktree.tree) ? inRepository(folder, worktree) : folder;
}

/** Whether a folder a session worked in is of a project (util.ts, within), each of the project's folders held up to
 *  where the folder is taken to lie for it. */
export function ofProject(folder: string, project: { roots: string[]; not?: string[] }): boolean {
  const worktree = worktreeOf(folder);
  const inside = (root: string) => under(placeFor(folder, root, worktree), root);
  return project.roots.some(inside) && !(project.not ?? []).some(inside);
}

/** The folders a project's sessions may have worked in: its own, and the linked worktrees seen of the repositories in
 *  it that lie outside them. (A client that files its records by folder is looked for in these.) */
export function reachOf(project: { roots: string[]; not?: string[] }): string[] {
  kept ??= readWorktrees();
  const outside = kept.filter((one) => within(one.repo, project) && !project.roots.some((root) => under(one.tree, root)));
  return [...project.roots, ...outside.map((one) => one.tree)];
}

/** Forget what was found (for the tests, which make one set of records after another). */
export function forgetWorktrees(): void {
  found.clear();
  kept = null;
}
