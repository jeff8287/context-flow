// The box that goes anywhere (⌘K): one place to type the name of a project or a session and be taken there, whether
// or not it is on the map. With nothing typed it offers what the person is most likely after: the sessions that wait
// on them, the projects, the sessions that moved last. A path (~/… or /…) finds a folder to put on the list.
import type { Bundle } from "../../core/src/bundle.ts";
import type { Folder, Folders } from "../../core/src/folders.ts";
import type { Project } from "../../core/src/model.ts";
import { act, ago, call, el, everyTop, h, ICON, MAC, projectOf, projName, state, stateWord, tops } from "./state.ts";
import { closeMenu } from "./menu.ts";
import { findable, hasAll, mine, ordered, plain, wordsOf, type Listed } from "./tree.ts";

/** What the box asks of the screen around it (main.ts). */
export interface Jump {
  /** The projects on the map. */
  chosen(): string[];
  /** The sessions read of the projects that are not on the map, by project. */
  others(): ReadonlyMap<string, { sessions: Listed[] }>;
  /** Read ahead the sessions of the projects worked in lately, so that they can be found here. */
  warm(): void;
  show(ids: string[]): Promise<void>;
  withProject(id: string, on: boolean): Promise<boolean>;
  addFolder(path: string): Promise<void>;
  /** Put a project taken off the list back on it. */
  putBack(id: string): Promise<void>;
  /** The projects worked in lately, to be seen on one map. */
  active(): Project[];
  bundles(): ReadonlyMap<string, Bundle>;
  showBundle(id: string): Promise<void>;
  /** A short way of saying a folder, and when a record was exported. */
  shortPath(path: string): string;
  stamp(at: number): string;
}

/** One thing the box offers. run: what choosing it does; beside: chosen with ⌘ (a project is then put on the map
 *  beside what is there). stay: the box stays open after it (it only changed what is typed). */
interface Entry { node: HTMLElement; run(beside: boolean): void; stay?: boolean }

/** The keys that open the box, as they are said on a button. */
export const JUMP_KEYS = MAC ? "⌘K" : "Ctrl K";

let deps: Jump;
let entries: Entry[] = [];
let picked = 0;
let before: HTMLElement | null = null; // what had the keys before the box opened: it has them again after
let nearRepos: Folder[] | null = null; // the git work trees near the home folder, asked for when the box is first opened
let asking = 0; // counts the folders asked for: the answer to an earlier asking may come later, and is then dropped

const veil = () => el<HTMLElement>("jump-veil");
const box = () => el<HTMLInputElement>("jump-find");
const list = () => el<HTMLElement>("jump-list");
export const jumping = () => !veil().hidden;

/** Put the arrow keys' mark on one of the things offered (counted round), and bring it into view. */
function pick(index: number) {
  picked = entries.length ? (index + entries.length) % entries.length : -1;
  entries.forEach((one, at) => {
    one.node.classList.toggle("picked", at === picked);
    one.node.setAttribute("aria-selected", String(at === picked));
  });
  const now = entries[picked]?.node;
  now?.scrollIntoView({ block: "nearest" });
  if (now) box().setAttribute("aria-activedescendant", now.id);
  else box().removeAttribute("aria-activedescendant");
}

function choose(entry: Entry | undefined, beside: boolean) {
  if (!entry) return;
  if (!entry.stay) closeJump(false);
  entry.run(beside);
}

/** A row of the box. lead: what stands before its words (a mark of what it is). */
function add(kind: string, lead: HTMLElement, title: string, under: string, tail: (HTMLElement | string)[], run: Entry["run"], stay = false): Entry {
  const node = h("div", "jump-row " + kind);
  node.id = "jump-opt-" + entries.length;
  node.setAttribute("role", "option");
  const words = h("span", "jump-words");
  words.append(h("span", "jump-title", title));
  if (under) words.append(h("span", "jump-under", under));
  node.append(lead, words, ...tail.map((one) => (typeof one === "string" ? h("span", "jump-meta", one) : one)));
  const entry: Entry = { node, run, stay };
  const at = entries.length;
  node.onpointermove = () => { if (picked !== at) pick(at); };
  node.onclick = (event) => choose(entry, event.metaKey || event.ctrlKey);
  entries.push(entry);
  list().append(node);
  return entry;
}
const mark = (svg: string) => { const made = h("span", "jump-lead"); made.innerHTML = svg; return made; };
const head = (label: string) => list().append(h("div", "jump-sec", label));

function addProject(one: Project) {
  const on = !state.bundle && deps.chosen().includes(one.id);
  const read = on ? tops().filter((session) => (projectOf(session.id)?.id ?? one.id) === one.id) : deps.others().get(one.id)?.sessions;
  const need = read?.filter((session) => !session.hidden && mine(session)).length ?? 0; // (as the list counts them)
  const tail: (HTMLElement | string)[] = [];
  if (need) tail.push(h("span", "row-bang", String(need)));
  const worked = state.projectActivity[one.id];
  tail.push(one.hidden ? "목록에서 뺌" : on ? "지도에 있음" : worked ? ago(worked, Date.now()) : "");
  add("project", mark(ICON.folder), projName(one), deps.shortPath(one.roots[0] ?? ""), tail, (beside) => {
    if (one.hidden) void deps.putBack(one.id).then(() => deps.show([one.id]));
    else if (beside && !state.bundle) void deps.withProject(one.id, true);
    else void deps.show([one.id]);
  });
}

interface Known { session: Listed; project: Project | undefined; here: boolean }
/** Every session the box knows of: the ones of the map, the ones read of the projects that are not on it, and the ones
 *  kept at the top of the list. The ones left out of the list are among them: they are found by what is typed. */
function known(): Known[] {
  const here: Known[] = state.snap ? everyTop().map((session) => ({ session, project: projectOf(session.id), here: true })) : [];
  if (state.bundle) return here; // an exported record is all there is while it is read
  const on = deps.chosen();
  const there: Known[] = [];
  for (const [id, got] of deps.others()) {
    const project = on.includes(id) ? undefined : state.projects.find((one) => one.id === id && !one.hidden);
    if (project) for (const session of got.sessions) there.push({ session, project, here: false });
  }
  const read = new Set([...here, ...there].map((one) => one.session.id));
  for (const pin of state.pins ?? []) {
    const project = read.has(pin.id) || on.includes(pin.projectId) ? undefined : state.projects.find((one) => one.id === pin.projectId);
    if (project) there.push({ session: pin, project, here: false });
  }
  return [...here, ...there];
}
function addSession({ session, project, here }: Known, now: number) {
  const tail: (HTMLElement | string)[] = [];
  if (session.hidden) tail.push("숨긴 세션");
  if (project) tail.push(h("span", "jump-of", projName(project)));
  if (mine(session)) tail.push(h("span", "row-bang" + (session.failed && !(session.activity === "running" && session.needs) ? " bad" : ""), "!"));
  else if (session.activity === "running") tail.push(h("span", "row-live"));
  tail.push(mine(session) ? stateWord(session) : ago(session.updatedAt, now));
  add("session", h("span", "sw " + session.client), session.title, session.given ?? "", tail, () => (here || !project ? act.openChat(session.id) : act.openElsewhere(project.id, session.id)));
}

/** The folders that may be put on the list, for a path typed: the folders in the folder it names that begin with
 *  what follows its last /, and that folder itself. */
async function fillFolders(typed: string) {
  const asked = ++asking;
  const cut = typed.lastIndexOf("/");
  const start = plain(typed.slice(cut + 1));
  let got: Folders;
  try {
    got = await call<Folders>("/api/folders?path=" + encodeURIComponent(cut < 0 ? typed : typed.slice(0, cut + 1)));
  } catch (error) {
    if (asked === asking && jumping()) list().replaceChildren(h("p", "jump-note", (error as Error).message));
    return;
  }
  if (asked !== asking || !jumping()) return;
  list().textContent = "";
  entries = [];
  head("폴더");
  const name = (one: Folder) => one.path.split("/").pop() || one.shown;
  if (!start) add("folder", mark(ICON.plus), "이 폴더를 프로젝트로 더하기", got.shown, [], () => void deps.addFolder(got.path));
  for (const one of got.folders.filter((folder) => plain(name(folder)).startsWith(start)).slice(0, 50)) {
    // choosing a folder goes into it (it is typed in the box); its own button puts it on the list
    const put = h("button", "jump-add", "더하기");
    put.type = "button";
    put.title = one.shown + " 폴더를 프로젝트로 더합니다";
    put.onclick = (event) => { event.stopPropagation(); closeJump(false); void deps.addFolder(one.path); };
    add("folder", mark(ICON.folder), name(one), "", [...(one.git ? [h("span", "proj-git", "git")] : []), put], (beside) => {
      if (beside) { closeJump(false); void deps.addFolder(one.path); return; }
      box().value = one.shown + "/";
      fill();
      box().focus();
    }, true);
  }
  if (got.shut) list().append(h("p", "jump-note", "이 폴더를 읽지 못했습니다. macOS에서는 서버를 띄운 앱(터미널이나 node)에 이 폴더를 볼 권한이 있어야 합니다."));
  else if (entries.length <= (start ? 0 : 1)) list().append(h("p", "jump-note", start ? "‘" + start + "’(으)로 시작하는 폴더가 없습니다." : "안에 폴더가 없습니다."));
  pick(0);
}

/** What the box offers for what is typed in it. */
function fill() {
  const typed = box().value.trim();
  list().textContent = "";
  entries = [];
  asking += 1; // whatever folders were asked for are asked for no more
  if (/^[~/]/.test(typed) && !state.bundle) return void fillFolders(typed);
  const now = state.snap?.madeAt ?? Date.now();
  const words = wordsOf(typed);
  const every = known();
  const sessions = every.filter((one) => !one.session.hidden);
  const on = state.bundle ? [] : deps.chosen();
  const worked = (one: Project) => state.projectActivity[one.id] ?? 0;
  // the projects: the ones on the map first, as they were put there; then the one worked in last first
  const byUse = (list: Project[]) => [...list.filter((one) => on.includes(one.id)).sort((a, b) => on.indexOf(a.id) - on.indexOf(b.id)), ...list.filter((one) => !on.includes(one.id)).sort((a, b) => worked(b) - worked(a))];
  const projects = state.alone ? [] : state.projects;
  if (!words.length) {
    const waits = ordered(sessions.filter((one) => mine(one.session)).map((one) => one.session)).slice(0, 6);
    if (waits.length) head("내 차례 · 허용이나 답을 기다립니다");
    for (const session of waits) addSession(sessions.find((one) => one.session === session)!, now);
    const top = sessions.filter((one) => one.session.pinned && !mine(one.session)).sort((a, b) => a.session.pinned! - b.session.pinned!).slice(0, 6);
    if (top.length) head("고정한 세션");
    for (const one of top) addSession(one, now);
    const first = byUse(projects.filter((one) => !one.hidden)).slice(0, 8);
    if (first.length) head("프로젝트");
    for (const one of first) addProject(one);
    const last = sessions.filter((one) => !mine(one.session) && !one.session.pinned && one.session.activity !== "archived").sort((a, b) => b.session.updatedAt - a.session.updatedAt).slice(0, 6);
    if (last.length) head("최근 세션");
    for (const one of last) addSession(one, now);
    if (!state.bundle && !state.alone) {
      head("더");
      const active = deps.active();
      if (active.length >= 2) add("act", mark(ICON.fit), "활성 프로젝트 " + active.length + "개 한눈에 보기", active.map((one) => one.name).join(", "), [], () => void deps.show(active.map((one) => one.id)));
      add("act", mark(ICON.plus), "폴더를 프로젝트로 더하기…", "경로를 적어 고릅니다. ~는 홈 폴더입니다", [], () => { box().value = "~/"; fill(); box().focus(); }, true);
    }
    addBundles();
  } else {
    const found = byUse(projects.filter((one) => hasAll(findable(one), words))).slice(0, 8);
    if (found.length) head("프로젝트");
    for (const one of found) addProject(one);
    const said = every.filter((one) => hasAll(plain(one.session.title + "\n" + (one.session.given ?? "") + "\n" + (one.project?.name ?? "")), words));
    const order = new Map(ordered(said.map((one) => one.session)).map((session, at) => [session, at]));
    const shown = said.sort((a, b) => order.get(a.session)! - order.get(b.session)!).slice(0, 12);
    if (shown.length) head("세션" + (said.length > shown.length ? " · " + said.length + "개 중 " + shown.length + "개" : ""));
    for (const one of shown) addSession(one, now);
    if (!state.bundle && !state.alone) {
      // (the folders of projects on the list are not offered again)
      const roots = new Set(state.projects.flatMap((one) => one.roots));
      const near = (nearRepos ?? []).filter((one) => !roots.has(one.path) && hasAll(plain((one.path.split("/").pop() ?? "") + "\n" + one.shown), words)).slice(0, 6);
      if (near.length) head("더할 수 있는 git 저장소");
      for (const one of near) add("folder", mark(ICON.plus), one.path.split("/").pop() || one.shown, one.shown, [], () => void deps.addFolder(one.path));
    }
    if (!entries.length) list().append(h("p", "jump-note", "‘" + typed + "’(으)로 찾은 프로젝트나 세션이 없습니다. 지도에 없는 프로젝트의 세션은 최근에 일한 프로젝트와 목록에서 편 프로젝트의 것만 찾습니다."));
  }
  pick(0);
}

/** The exported records opened here, offered under the rest while nothing is typed. */
function addBundles() {
  if (state.alone || !deps.bundles().size) return;
  head("내보낸 기록");
  for (const [id, bundle] of deps.bundles()) add("bundle", mark(ICON.io), bundle.snapshot.project.name, deps.stamp(bundle.madeAt) + "에 내보냄 · 읽기 전용", state.bundle === bundle ? ["보는 중"] : [], () => void deps.showBundle(id));
}

/** Open the box; typed: what it has in it to begin with. */
export function openJump(typed = "") {
  closeMenu(false);
  if (!jumping()) before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  veil().hidden = false;
  box().value = typed;
  fill();
  box().focus();
  deps.warm();
  if (!nearRepos && !state.bundle && !state.alone) {
    void call<{ near?: Folder[] }>("/api/folders").then((got) => {
      nearRepos = got.near ?? [];
      if (jumping() && box().value.trim() && !/^[~/]/.test(box().value.trim())) fill();
    }).catch(() => {});
  }
}

/** Shut the box. back: the keys go back to what had them. Says whether it was open. */
export function closeJump(back = true): boolean {
  if (!jumping()) return false;
  veil().hidden = true;
  asking += 1;
  if (back) before?.focus();
  before = null;
  return true;
}

/** What the box knows of has changed (more sessions were read): what it offers is worked out again, the mark kept. */
export function jumpChanged() {
  if (!jumping() || /^[~/]/.test(box().value.trim())) return;
  const at = picked;
  fill();
  pick(Math.min(Math.max(at, 0), Math.max(entries.length - 1, 0)));
}

export function wireJump(given: Jump) {
  deps = given;
  el<HTMLElement>("jump-lead").innerHTML = ICON.search;
  el<HTMLElement>("jump-hint").replaceChildren(
    ...[["↑↓", "고르기"], ["↵", "열기"], [MAC ? "⌘↵" : "Ctrl ↵", "프로젝트를 지도에 함께"], ["esc", "닫기"]].map(([key, does]) => { const made = h("span"); made.append(h("kbd", "", key), does); return made; }),
  );
  const button = el<HTMLButtonElement>("jump");
  button.textContent = JUMP_KEYS;
  button.title = "프로젝트나 세션으로 바로 가기 (" + JUMP_KEYS + ")";
  button.onclick = (event) => { event.stopPropagation(); if (jumping()) closeJump(); else openJump(); };
  veil().onpointerdown = (event) => { if (event.target === veil()) closeJump(); };
  box().oninput = fill;
  box().onkeydown = (event) => {
    if (event.isComposing) return; // a Korean word still being put together
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      pick(picked + (event.key === "ArrowDown" ? 1 : -1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(entries[picked], event.metaKey || event.ctrlKey);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation(); // the talk behind the box stays as it is
      closeJump();
    }
  };
  // ⌘K anywhere (Ctrl+K off a Mac; in a terminal Ctrl+K is the shell's own, and is left to it)
  window.addEventListener("keydown", (event) => {
    if (event.key.toLowerCase() !== "k" || event.altKey || event.shiftKey || !(MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return;
    if (!MAC && (event.target as Element | null)?.closest?.(".xterm")) return;
    if (button.disabled) return;
    event.preventDefault();
    if (jumping()) closeJump(); else openJump();
  });
}
