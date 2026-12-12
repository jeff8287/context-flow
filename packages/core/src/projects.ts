// The projects there are to choose from.
// A project is first a project of the Codex desktop app's sidebar: that is what the word means there, and the person
// arranged them (codex.ts). The folders the sessions worked in stand for projects where the sidebar has none for them:
// all of them where it has no project at all (Codex is not used, or only from its CLI), and otherwise the ones that lie
// in no project of it, after its own (found). Each Git repository is one: a linked worktree of it (worktrees.ts) is of
// it wherever the worktree lies, also once it was deleted. A folder outside Git is also a project. A session is of one
// project: the one whose folder lies nearest above where it worked, or, in a linked worktree, above the same place in
// the repository's main work tree.
// Beside those, a folder put on the list from the screen, or that a session was begun in from it while it lay in no
// project, is a project of its own (store.ts keeps it): a repository just made, or one the sidebar does not have, is
// then on a map at once. A project the person took off the screen's list is still a project: only the list sets it apart.
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { claudeFolders, claudeHome } from "./claude.ts";
import { codexHome, readCodexProjects, threadFolders } from "./codex.ts";
import { agyHome, antigravityFolders, antigravityHome } from "./antigravity.ts";
import { geminiFolders, geminiHome } from "./gemini.ts";
import { orcaHome } from "./orca.ts";
import { orcaChatFolders } from "./orca-chat.ts";
import type { Project } from "./model.ts";
import { dropFolders, hideProject, keepFolder, readFolders, readHidden, type KeptFolder } from "./store.ts";
import { under } from "./util.ts";
import { forgetWorktrees, inRepository, ofProject, placeFor } from "./worktrees.ts";

export interface Projects {
  projects: Project[];
  /** Which thread the Codex app put in which project. */
  assigned: Map<string, string>;
  /** Where the projects were taken from: the Codex app's sidebar (and, after its own, the folders sessions worked in
   *  that lie in none of them), or the folders the sessions worked in alone. */
  from: "sidebar" | "folders";
}

/** What is said on a map whose project was found from the folders. */
const FROM_FOLDERS = "Codex 앱의 사이드바에 프로젝트가 없어서, 세션이 일한 폴더를 프로젝트로 삼았습니다. 저장소의 worktree에서 일한 세션은 본 저장소에 묶입니다.";

/** What a map says of where its projects were taken from, when any of them was found from the folders: all of them
 *  (the sidebar has none), or the ones named (the sidebar has projects, and these lie in none of them). */
export function foldersNote(from: Projects["from"], onMap: Project[]): string | undefined {
  if (from === "folders") return FROM_FOLDERS;
  const names = onMap.filter((project) => project.found).map((project) => "‘" + project.name + "’");
  return names.length ? "Codex 앱의 사이드바에 없는 폴더에서 찾은 프로젝트입니다(" + names.join(", ") + "). 세션이 일한 폴더를 프로젝트로 삼았고, 저장소의 worktree에서 일한 세션은 본 저장소에 묶입니다." : undefined;
}

/** The projects on offer. CONTEXT_FLOW_PROJECTS=folders has them found from the folders whatever the sidebar holds. */
export function readProjects(now = Date.now()): Projects {
  const kept = readFolders().filter((one) => existsSync(one.root)); // a folder deleted since is let go
  const sidebar = process.env.CONTEXT_FLOW_PROJECTS === "folders" ? null : readCodexProjects();
  if (sidebar?.projects.length) {
    const arranged = besideSidebar(sidebar.projects, kept);
    return { projects: [...arranged, ...foundBeside(arranged, sidebar.assigned, now)], assigned: sidebar.assigned, from: "sidebar" };
  }
  return { projects: folderProjects(now, claudeHome(), codexHome(), kept), assigned: new Map(), from: "folders" };
}

const dirProject = (root: string, not: string[] = [], kept = false): Project => ({ id: "dir-" + createHash("sha1").update(root).digest("hex").slice(0, 12), name: basename(root) || root, roots: [root], ...(not.length ? { not } : {}), ...(kept ? { kept } : {}) });

/** The sidebar's projects, and after them the folders kept from the screen, the one begun in last first. A kept folder
 *  that is in a sidebar project now (it was put in the sidebar since) is that project's; one that holds a project's
 *  folder says so (not), as a project found from the folders does. */
function besideSidebar(projects: Project[], kept: KeptFolder[]): Project[] {
  const roots = projects.flatMap((project) => project.roots);
  const own = kept.filter((one) => !roots.some((root) => under(one.root, root))).sort((one, other) => other.at - one.at);
  const all = [...roots, ...own.map((one) => one.root)];
  return [...projects, ...own.map((one) => dirProject(one.root, all.filter((other) => other !== one.root && under(other, one.root)), true))];
}

/** The project a session begun in a folder will be of. Of the projects there are, the one the folder lies in (the
 *  nearest above it); of the ones found from the folders, the one that is its work tree. When there is none, its work
 *  tree (or the folder itself) as a project of its own, not kept yet (known: false): the server keeps it once a session
 *  has begun. A folder of a linked worktree is taken where it lies for each project (worktrees.ts placeFor). */
export function projectFor(folder: string): { project: Project; known: boolean } {
  const { projects, from } = readProjects();
  const root = projectRoot(folder);
  // a project found from the folders is a work tree: a repository made under its folder since is not of it
  const tree = (project: Project) => from === "folders" || Boolean(project.found);
  let best: Project | undefined;
  let deep = -1;
  for (const project of projects) {
    if (tree(project) || !ofProject(folder, project)) continue;
    for (const one of project.roots) if (under(placeFor(folder, one), one) && one.length > deep) { best = project; deep = one.length; }
  }
  best ??= projects.find((project) => tree(project) && project.roots[0] === root);
  return best ? { project: best, known: true } : { project: dirProject(root), known: false };
}

/** A folder -> the work tree it lies in. Kept once found: a folder does not leave its work tree. */
const trees = new Map<string, string>();

/** The git work tree a folder lies in (the nearest folder above it, or itself, that holds a .git), or the folder
 *  itself when it lies in none. A linked work tree is one of its own: it holds a .git file. */
export function workTree(folder: string): string {
  const known = trees.get(folder);
  if (known) return known;
  for (let dir = folder; ;) {
    if (existsSync(join(dir, ".git"))) {
      trees.set(folder, dir);
      return dir;
    }
    const above = dirname(dir);
    if (above === dir) return folder;
    dir = above;
  }
}

/** The project found from the folders that a folder is of: the work tree it lies in, or for a folder of a linked
 *  worktree, its repository's main work tree. (A worktree deleted without having been seen, under the repository's
 *  folder as Claude's Code tab makes them, is of the repository still: the nearest .git above it is the repository's.) */
function projectRoot(folder: string): string {
  return workTree(inRepository(folder));
}

let found: { at: number; of: string; list: Project[] } | null = null;

/** Where the clients keep their records: what was found is found anew when one of them is another place. */
const homes = (claude: string, codex: string) => [claude, codex, geminiHome(), antigravityHome(), agyHome(), orcaHome()].join("\n");

/** The folders sessions of the clients worked in, each with when a session there was last added to (a folder more
 *  than one client worked in is said once for each). apart: the Codex threads left out, being of the project the app
 *  put them in wherever they worked. */
function workedFolders(claude: string, codex: string, apart?: ReadonlyMap<string, string>): [string, number][] {
  const each = [claudeFolders(claude), threadFolders(codex, apart), geminiFolders(geminiHome()), antigravityFolders(antigravityHome()), antigravityFolders(agyHome()), orcaChatFolders(orcaHome())];
  return each.flatMap((folders) => [...folders]).filter(([folder]) => isAbsolute(folder));
}

/** Folders, each with when it was last worked in: the one worked in last first. */
const latestFirst = (worked: Map<string, number>) => [...worked].sort((one, other) => other[1] - one[1] || (one[0] < other[0] ? -1 : 1)).map(([root]) => root);

/** The folders sessions of the clients worked in, as projects: the one worked in last comes first. A project whose
 *  folder holds another's says so (not), so that a session in the inner one is not taken for the outer one's too:
 *  a session begun in the home folder would otherwise make a project of everything under it. kept: the folders kept
 *  from the screen, each as if a session had worked there when it was kept.
 *  Looked for again every few seconds at most: it is asked for with every reading of the records. */
export function folderProjects(now = Date.now(), claude = claudeHome(), codex = codexHome(), kept: KeptFolder[] = []): Project[] {
  const of = homes(claude, codex) + "\n" + kept.map((one) => one.root + " " + one.at).join("\n");
  // (where nothing was found it is looked for again at once: the first session begun is seen as soon as it is there)
  if (found && found.of === of && found.list.length && now >= found.at && now - found.at < 5000) return found.list;
  const worked = new Map<string, number>();
  for (const [folder, at] of workedFolders(claude, codex)) {
    const root = projectRoot(folder);
    worked.set(root, Math.max(worked.get(root) ?? 0, at));
  }
  const recorded = new Set(worked.keys()); // (a folder kept that a session worked in is on the list for that alone)
  for (const one of kept) {
    const root = projectRoot(one.root);
    worked.set(root, Math.max(worked.get(root) ?? 0, one.at));
  }
  const roots = [...worked.keys()];
  const list = latestFirst(worked).map((root): Project => {
    return dirProject(root, roots.filter((other) => other !== root && under(other, root)), !recorded.has(root));
  });
  found = { at: now, of, list };
  return list;
}

/** The folders sessions worked in that lie in none of the projects the person arranged (the sidebar's, and the ones
 *  kept from the screen), as projects after those: the one worked in last comes first. A session that worked in a
 *  folder of an arranged project is that project's, and so is a Codex thread the app put in one, wherever it worked:
 *  neither makes a project here. One whose folder holds another project's says so (not), as in folderProjects.
 *  Looked for again every few seconds at most. */
function foundBeside(arranged: Project[], assigned: Map<string, string>, now: number): Project[] {
  const claude = claudeHome();
  const codex = codexHome();
  const theirs = arranged.flatMap((project) => project.roots);
  const of = "beside\n" + homes(claude, codex) + "\n" + theirs.join("\n") + "\n" + assigned.size;
  if (found && found.of === of && now >= found.at && now - found.at < 5000) return found.list;
  const worked = new Map<string, number>();
  for (const [folder, at] of workedFolders(claude, codex, assigned)) {
    if (theirs.some((root) => under(placeFor(folder, root), root))) continue;
    const root = projectRoot(folder);
    worked.set(root, Math.max(worked.get(root) ?? 0, at));
  }
  const roots = [...theirs, ...worked.keys()];
  const list = latestFirst(worked).map((root): Project => ({ ...dirProject(root, roots.filter((other) => other !== root && under(other, root))), found: true }));
  found = { at: now, of, list };
  return list;
}

/** The latest recorded activity time (ms) per project across all client folders. Fast: reads only folder/table timestamps. */
export function projectActivity(projects: Project[], claude = claudeHome(), codex = codexHome()): Record<string, number> {
  const times = new Map<string, number>();
  for (const [folder, at] of workedFolders(claude, codex)) {
    let matched: Project | undefined;
    let deep = -1;
    for (const project of projects) {
      if (!ofProject(folder, project)) continue;
      for (const root of project.roots) {
        const placed = placeFor(folder, root);
        if (under(placed, root) && root.length > deep) {
          matched = project;
          deep = root.length;
        }
      }
    }
    if (!matched) {
      const root = projectRoot(folder);
      matched = projects.find((project) => project.roots[0] === root);
    }
    if (matched) times.set(matched.id, Math.max(times.get(matched.id) ?? 0, at));
  }
  return Object.fromEntries(times);
}

/** Look for the folders again at the next asking: a session was just begun here, maybe in a folder no session
 *  worked in before, and is to be seen at once. */
export function lookAgain(): void {
  found = null;
}

/** Forget what was found (for the tests, which make one set of records after another). */
export function forgetProjects(): void {
  found = null;
  trees.clear();
  forgetWorktrees();
}

/** A project as the screen is told of it: its name and its folders, and whether the screen put it on the list. */
export function shown(project: Project): Project {
  return { id: project.id, name: project.name, roots: project.roots, ...(project.kept ? { kept: true } : {}), ...(project.found ? { found: true } : {}) };
}

/** The projects as the screen's list is told of them: the ones taken off it say so. */
export function listed(projects: Project[]): Project[] {
  const hidden = new Set(readHidden());
  return projects.map((project) => ({ ...shown(project), ...(hidden.has(project.id) ? { hidden: true } : {}) }));
}

/** A folder put on the list from the screen. Of a project there is already, that project is the one (put back on the
 *  list if it was taken off); otherwise its work tree (or the folder itself) is kept as a project of its own. */
export function addFolder(folder: string): { project: Project; known: boolean } {
  // named as the disk has it: on macOS a Korean name may be kept with its letters taken apart (NFD) and be typed whole
  // (NFC), and the project whose folder it is is found only by the same letters
  const found = projectFor(realpathSync.native(folder));
  if (found.known) {
    hideProject(found.project.id, false);
    return found;
  }
  const root = found.project.roots[0];
  keepFolder(root);
  lookAgain();
  return { project: readProjects().projects.find((one) => one.roots[0] === root) ?? found.project, known: false };
}

/** Take a project the screen put on the list off it again: the folders kept that are it are let go, and are said
 *  (each with when it was kept), so that they can be kept again as they were. No record is touched, and a session
 *  begun there from the screen again keeps it again. */
export function forgetKept(project: Project): KeptFolder[] {
  const root = project.roots[0];
  const gone = dropFolders((one) => one === root || projectRoot(one) === root);
  lookAgain();
  return gone;
}
