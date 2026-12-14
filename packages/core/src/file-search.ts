import { execFile } from "node:child_process";
import { lstat, opendir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { Project, Session } from "./model.ts";
import { under } from "./util.ts";

const RESULT_LIMIT = 15;
const WALK_LIMIT = 5_000;
const FILE_CHECK_LIMIT = 512;
const METADATA = new Set([".git", ".hg", ".svn", ".context-flow", ".ds_store"]);
const GENERATED = new Set(["node_modules", "dist", "build", "coverage", "__pycache__"]);
const UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f\\\ufffd]/;
const exec = promisify(execFile);

interface Workspace {
  tree: string;
  /** The main checkout of a registered linked worktree. */
  repo?: string;
}

function missing(error: NodeJS.ErrnoException): null {
  if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
  throw error;
}

async function git(cwd: string, args: string[]): Promise<string> {
  // Inherited Git variables can redirect discovery or the index to another checkout.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  env.GIT_OPTIONAL_LOCKS = "0";
  env.GIT_NO_LAZY_FETCH = "1";
  env.GIT_ALLOW_PROTOCOL = "";
  const { stdout } = await exec("git", ["--no-pager", "-c", "core.fsmonitor=false", ...args], {
    cwd, env, encoding: "utf8", timeout: 2_000, killSignal: "SIGKILL", maxBuffer: 8 * 1024 * 1024,
  });
  return stdout;
}

async function workspaceOf(cwd: string): Promise<Workspace | null> {
  for (let tree = cwd; ; tree = dirname(tree)) {
    const marker = await lstat(join(tree, ".git")).catch(missing);
    if (marker?.isDirectory()) return { tree };
    if (marker) {
      if (!marker.isFile()) throw new Error("Invalid .git entry");
      const records = (await git(tree, ["worktree", "list", "--porcelain", "-z"])).split("\0\0");
      // Require a registered path before mapping a linked checkout to its main worktree.
      const [main, ...linked] = records.filter((record) => record.startsWith("worktree "));
      if (!main) throw new Error("Missing main worktree");
      const pathOf = (record: string) => record.split("\0", 1)[0].slice("worktree ".length);
      const repo = await realpath(pathOf(main));
      if (repo === tree) return { tree };
      for (const record of linked) {
        if (await realpath(pathOf(record)).catch(missing) === tree) {
          return main.split("\0").includes("bare") ? { tree } : { tree, repo };
        }
      }
      // A standalone checkout can keep its Git directory elsewhere, as submodules do.
      const [gitDir, commonDir] = (await git(tree, ["rev-parse", "--path-format=absolute",
        "--absolute-git-dir", "--git-common-dir"])).split("\n");
      if (gitDir && gitDir === commonDir) return { tree };
      throw new Error("Unregistered worktree");
    }
    if (tree === dirname(tree)) return null;
  }
}

/** Keep logical paths as well as on-disk aliases. A configured subfolder may exist only in the linked checkout. */
async function boundaryPaths(paths: string[]): Promise<string[]> {
  const aliases = new Set<string>();
  for (const path of paths) {
    if (!isAbsolute(path)) continue;
    const absolute = resolve(path);
    aliases.add(absolute);
    for (let parent = absolute; ; parent = dirname(parent)) {
      const real = await realpath(parent).catch(missing);
      if (real) aliases.add(join(real, relative(parent, absolute)));
      if (real === parent || parent === dirname(parent)) break;
    }
  }
  return [...aliases];
}

/** Apply the same worktree-to-project mapping as placeFor, expressed in the checkout's coordinates. */
async function localBoundaries(paths: string[], workspace: Workspace | null): Promise<string[]> {
  const aliases = await boundaryPaths(paths);
  if (!workspace?.repo) return aliases;
  const { tree, repo } = workspace;
  const mapped = aliases.flatMap((path) => {
    if (under(path, tree)) return [path];
    if (under(repo, path)) return [tree];
    if (under(path, repo)) return [join(tree, relative(repo, path))];
    return [];
  });
  return boundaryPaths([...new Set(mapped)]);
}

const slashRelative = (from: string, to: string) => relative(from, to).split(sep).join("/");

function safePath(path: string): boolean {
  return path.length <= 4096 && !UNSAFE_TEXT.test(path) && path.split("/").every((part) =>
    part && part !== "." && part !== ".." && !METADATA.has(part.toLowerCase()));
}

async function hasRepository(path: string): Promise<boolean> {
  if (await lstat(join(path, ".git")).catch(missing)) return true;
  // A bare repository has no .git child.
  return Boolean((await lstat(join(path, "HEAD")).catch(missing))?.isFile() &&
    (await lstat(join(path, "objects")).catch(missing))?.isDirectory() &&
    (await lstat(join(path, "refs")).catch(missing))?.isDirectory());
}

async function plainFiles(root: string, excluded: (path: string) => boolean): Promise<string[]> {
  const dirs = [""];
  const files: string[] = [];
  let visited = 0;
  for (const dir of dirs) {
    if (visited >= WALK_LIMIT) break;
    const path = join(root, dir);
    try {
      if (await realpath(path) !== path || await hasRepository(path)) continue;
      for await (const entry of await opendir(path)) {
        visited += 1;
        const name = entry.name;
        const file = dir ? dir + "/" + name : name;
        if (!name.startsWith(".") && safePath(file) && !excluded(join(root, file))) {
          if (entry.isFile()) files.push(file);
          if (entry.isDirectory() && !GENERATED.has(name.toLowerCase())) dirs.push(file);
        }
        if (visited >= WALK_LIMIT) break;
      }
    } catch {
      // A folder can disappear or become unreadable during a walk.
    }
  }
  return files;
}

function fuzzyGaps(text: string, query: string): number {
  let start = -1;
  let end = 0;
  for (const char of query) {
    const at = text.indexOf(char, end);
    if (at < 0) return -1;
    if (start < 0) start = at;
    end = at + char.length;
  }
  return end - start - query.length;
}

function rank(path: string, query: string): [tier: number, gaps: number] | undefined {
  if (!query) return [0, 0];
  const full = path.normalize("NFC").toLowerCase();
  const name = basename(full);
  if (name === query || full === query) return [0, 0];
  if (name.startsWith(query)) return [1, 0];
  if (name.includes(query)) return [2, name.indexOf(query)];
  if (full.includes(query)) return [3, full.indexOf(query)];
  const nameGaps = fuzzyGaps(name, query);
  if (nameGaps >= 0) return [4, nameGaps];
  const pathGaps = fuzzyGaps(full, query);
  if (pathGaps >= 0) return [5, pathGaps];
}

/** Check directories in order from the search root, stopping at symlinks or nested repositories. */
async function searchableDirectory(path: string, checked: Map<string, boolean>): Promise<boolean> {
  const known = checked.get(path);
  if (known !== undefined) return known;
  const isSearchable = await searchableDirectory(dirname(path), checked) &&
    Boolean((await lstat(path).catch(missing))?.isDirectory()) && !await hasRepository(path);
  checked.set(path, isSearchable);
  return isSearchable;
}

/** Look up project files for a session and express their paths relative to its cwd. */
export async function searchSessionFiles(
  session: Pick<Session, "cwd" | "worktree">,
  project: Pick<Project, "roots" | "not">,
  query: string,
): Promise<string[]> {
  if (query.length > 256 || UNSAFE_TEXT.test(query)) return [];
  const wanted = query.trim().normalize("NFC").toLowerCase();
  if (/^(\/|~\/|[a-z]:)/.test(wanted)) return [];
  const parentPrefix = wanted.match(/^(?:\.\.\/)+/)?.[0];
  if (!isAbsolute(session.cwd) || !project.roots.length) return [];

  try {
    const cwd = await realpath(session.cwd);
    if (cwd.split(sep).some((part) => METADATA.has(part.toLowerCase())) || !(await lstat(cwd)).isDirectory()) return [];
    const workspace = await workspaceOf(cwd);
    if (session.worktree && !workspace?.repo) return [];
    const roots = await localBoundaries(project.roots, workspace);
    const closest = roots.filter((root) => under(cwd, root)).sort((a, b) => b.length - a.length)[0];
    if (!closest) return [];
    const root = workspace && under(workspace.tree, closest) ? workspace.tree : closest;
    const excludedRoots = await localBoundaries(project.not ?? [], workspace);
    const excluded = (path: string) => excludedRoots.some((boundary) => under(path, boundary));
    if (excluded(cwd)) return [];

    let candidates: string[];
    if (workspace) {
      const excludeSpecs = excludedRoots.filter((boundary) => under(boundary, root))
        .map((boundary) => ":(top,exclude,literal)" + slashRelative(workspace.tree, boundary));
      const files = await git(root, ["--work-tree=" + workspace.tree, "ls-files", "-z", "--cached", "--others",
        "--exclude-standard", "--deduplicate", "--", ".", ...excludeSpecs]);
      candidates = files.split("\0");
    } else {
      candidates = await plainFiles(root, excluded);
    }

    const matches: { full: string; path: string; tier: number; gaps: number; parents: number }[] = [];
    for (const path of candidates) {
      if (!safePath(path)) continue;
      const full = join(root, path);
      if (excluded(full)) continue;
      const shown = slashRelative(cwd, full);
      if (parentPrefix && !shown.startsWith(parentPrefix)) continue;
      const score = rank(shown, wanted);
      if (score) {
        const parents = (shown.match(/^(?:\.\.\/)+/)?.[0].length ?? 0) / 3;
        matches.push({ full, path: shown, tier: score[0], gaps: score[1], parents });
      }
    }
    matches.sort((a, b) => a.tier - b.tier || a.gaps - b.gaps || a.parents - b.parents ||
      a.path.length - b.path.length || a.path.localeCompare(b.path));

    const results: string[] = [];
    const checkedDirs = new Map([[root, true]]);
    const seen = new Set<string>();
    for (const { full } of matches.slice(0, FILE_CHECK_LIMIT)) {
      try {
        if (!await searchableDirectory(dirname(full), checkedDirs) || !(await lstat(full)).isFile()) continue;
        const real = await realpath(full);
        if (!under(real, root) || excluded(real) || seen.has(real)) continue;
        // Git may report a different Unicode spelling from the filesystem, including in a cwd ancestor.
        const path = slashRelative(cwd, real);
        if (parentPrefix && !path.startsWith(parentPrefix)) continue;
        seen.add(real);
        results.push(path);
      } catch {
        // Deleted entries, directory substitutions, and inaccessible paths are left out.
      }
      if (results.length === RESULT_LIMIT) break;
    }
    return results;
  } catch {
    // A missing cwd, Git failure, or exhausted Git budget leaves no suggestions.
    return [];
  }
}
