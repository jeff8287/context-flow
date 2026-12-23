// What can be done from a right press, by what it was made on: a session (its row in the list, its tile, its row in
// the time drawer, the head of its talk or of its window), several picked sessions at once, a project, a line of the
// map, and the map itself. The menu of something said in a talk is in chat.ts, beside that talk's own buttons. Here
// too: the bar that says how many sessions are picked, and what can be done with all of them.
//
// Nothing here changes a client's record. What takes something out of sight (off the map, off the list) says so in a
// card with ‘되돌리기’ on it; what is said to several sessions is shown, with who gets it, before it goes.
import { closeApart, canApart, apartCount, isApart, MOST_APART, openApart, spreadAparts } from "./apart.ts";
import { ask, asking } from "./ask.ts";
import { startBatch } from "./batch.ts";
import { clearFollowUp, forkEnd, giveTo, saidElsewhere, sayTo, summarize, toGive } from "./chat.ts";
import { endComparison, toggleComparison } from "./comparison.ts";
import { fitMap, hidePeek, tidyMap } from "./map.ts";
import { browsersOwn, copyText, openMenu, placeOfMenu, type Choice, type Group } from "./menu.ts";
import { addPicked, clearPicked, pickOnly } from "./picks.ts";
import { act, CLIENT, colorOf, el, h, ICON, MAC, net, owner, post, projectOf, projectsOn, projName, state, stateWord, waitingFor } from "./state.ts";
import type { One } from "./said.ts";
import { resumePreview } from "./terminal-pane.ts";
import { touring } from "./tour.ts";
import type { Listed } from "./tree.ts";
import type { Pin, Project, Sent, Session } from "../../core/src/model.ts";
import { forks, talks } from "../../core/src/util.ts";

/** A session as the list knows it. far: the project it is of, when that one is not on the map. */
interface Found { session: Listed; far: string | undefined }
/** What the server answers after sessions were marked: how each is called now and how it stands, and which are at the top. */
export interface Marked { at?: number; sessions: Pick<Listed, "id" | "title" | "given" | "pinned" | "hidden">[]; pins: Pin[] }
interface Change { name?: string; pin?: boolean; hide?: boolean }
/** What main.ts does for the menus. */
interface Around {
  /** The projects on the map. */
  chosen: () => string[];
  find: (id: string) => Found | undefined;
  /** Show these projects and nothing else; put one beside what is there or take it off; take one off the list. */
  show: (ids: string[]) => Promise<void>;
  withProject: (id: string, on: boolean) => Promise<boolean>;
  forget: (id: string) => Promise<void>;
  /** Put a project that was taken off the list back on it. */
  putBack: (id: string) => Promise<void>;
  /** Whether a project's sessions are listed under it, and folding or unfolding them. null: that is not the person's
   *  to choose now (the list is narrowed: every project is listed with what fits). */
  opened: (project: string) => boolean | null;
  fold: (project: string) => void;
  marked: (got: Marked) => void;
  exportThese: (ids: string[]) => void;
  /** Shut the menus of the list's head. */
  shut: () => void;
}
let around: Around;

/** An exported record is read, not worked with: nothing is sent, begun or marked from it. */
const reads = () => Boolean(state.bundle) || state.alone;
const short = (text: string, room = 26) => (text.length > room ? text.slice(0, room - 1) + "…" : text);
const quoted = (text: string) => "‘" + short(text) + "’";
const named = (id: string) => around.find(id)?.session.title ?? "";
/** What several sessions are called in a line: the one's name, or how many they are. (Each ends in a word the
 *  particles after it are written for, whatever the name.) */
const called = (ids: string[]) => (ids.length === 1 ? quoted(named(ids[0])) + " 세션" : "세션 " + ids.length + "개");
const WINDOW_KEY = MAC ? "⌥클릭" : "Alt+클릭";
const PICK_KEY = MAC ? "⌘클릭" : "Ctrl+클릭";

// ---------- on the map and off it ----------

/** Have the projects of these sessions on the map, so that the sessions can be opened and drawn. The ones that are there. */
async function bring(ids: string[]): Promise<string[]> {
  let failed = false;
  for (const far of new Set(ids.map((id) => around.find(id)?.far).filter((one): one is string => Boolean(one)))) {
    if (await around.withProject(far, true)) continue;
    failed = true;
    act.tell("프로젝트를 지도에 올리지 못했습니다", net.down ? "서버가 답하는지 봐 주세요." : "그사이 지도가 바뀌었을 수 있습니다. 다시 해 주세요.");
  }
  const there = ids.filter((id) => state.sessions.has(id));
  // (one kept at the top of the list is told of by its mark, also when its record is there no more)
  if (!failed && there.length < ids.length) act.tell("세션 " + (ids.length - there.length) + "개의 기록을 찾지 못했습니다", "기록이 지워졌을 수 있습니다.");
  return there;
}

async function putOn(ids: string[]) {
  const there = await bring(ids);
  if (!there.length) return;
  for (const id of there) state.on.add(id);
  act.render();
  if (there.length === 1) requestAnimationFrame(() => act.panToSession(there[0]));
}

function takeOff(ids: string[]) {
  for (const id of ids) state.on.delete(id);
  act.render();
}

/** The way back from a change of what is on the map. before: what was on it until then. It undoes that change alone:
 *  what was done to the map since stays done. */
function wayBack(before: Set<string>): () => void {
  const off = [...before].filter((id) => !state.on.has(id));
  const on = [...state.on].filter((id) => !before.has(id));
  return () => {
    const there = off.filter((id) => state.sessions.has(id));
    if (off.length && !there.length) return act.tell("되돌리지 못했습니다", "그 세션들의 프로젝트가 지금 지도에 없습니다.");
    for (const id of on) state.on.delete(id);
    for (const id of there) state.on.add(id);
    act.render();
  };
}

async function onlyThese(ids: string[]) {
  const before = new Set(state.on);
  const there = await bring(ids);
  if (!there.length) return;
  const went = [...before].filter((id) => state.sessions.has(id) && !there.includes(id)).length;
  state.on = new Set(there);
  const back = wayBack(before);
  act.render();
  if (went) act.tell(called(there) + "만 지도에 남겼습니다", "다른 세션 " + went + "개를 지도에서 내렸습니다. 목록에는 그대로 있습니다.", { label: "되돌리기", run: back });
}

function allOff() {
  const before = new Set(state.on);
  const went = [...state.on].filter((id) => state.sessions.has(id)).length;
  state.on = new Set();
  const back = wayBack(before);
  act.render();
  if (went) act.tell("지도를 비웠습니다", "세션 " + went + "개를 내렸습니다. 목록에는 그대로 있습니다.", { label: "되돌리기", run: back });
}

// ---------- opened ----------

async function open(id: string) {
  const [there] = await bring([id]);
  if (there) act.openChat(there);
}

/** Open sessions in windows of their own, side by side when there are several: as many as there is room for. */
async function windows(ids: string[]) {
  const there = await bring(ids);
  const left: string[] = [];
  for (const id of there) if (!openApart(id)) left.push(id);
  if (there.length > 1) spreadAparts();
  clearPicked(); // (what was picked was picked for this: the windows are what is looked at now)
  act.render();
  if (!left.length) return;
  const full = apartCount() >= MOST_APART;
  act.tell(called(left) + (left.length > 1 ? "는" : "은") + " 창으로 띄우지 않았습니다", full ? "따로 뜨는 창은 한 번에 " + MOST_APART + "개까지입니다." : "나란히 보기에 이미 열려 있습니다.");
}

/** Two sessions side by side: a stays on the left, b opens on the right. */
async function compare(a: string, b: string) {
  const there = await bring([a, b]);
  if (there.length < 2 || a === b) return;
  clearPicked();
  closeApart(a, true);
  closeApart(b, true);
  if (state.comparison?.pinned !== a) {
    if (state.comparison) endComparison();
    act.openChat(a);
    toggleComparison();
  } else if (state.minimized) act.restoreChat(); // (the one on the left was folded away)
  act.openChat(b);
}
const pairs = (): string | undefined => (reads() || touring() ? "내보낸 기록에서는 쓸 수 없습니다" : undefined);

// ---------- context ----------

async function give(ids: string[]) {
  const pieces = toGive().length;
  const there = await bring(ids);
  if (!there.length || !pieces) return;
  const { given, trouble, undo } = await giveTo(there);
  if (!given.length) return act.tell("조각을 걸지 못했습니다", trouble[0] ?? "담아 둔 조각이 모두 이 세션의 말입니다.");
  act.tell(called(given) + "에 조각을 걸었습니다", trouble[0] ?? "다음에 그 세션에 하는 말과 함께 갑니다.", {
    label: "되돌리기",
    run: () => void undo().then((wrong) => { if (wrong) act.tell("되돌리지 못한 조각이 있습니다", wrong); }),
  });
}

async function sumUp(id: string) {
  const [there] = await bring([id]);
  const session = there && state.sessions.get(there);
  if (!session) return;
  act.tell(quoted(session.title) + " 세션을 요약합니다", "다 되면 바구니에 담깁니다. 1~2분 걸릴 수 있습니다.");
  const wrong = await summarize(session);
  if (wrong) act.tell("요약하지 못했습니다", wrong);
  else act.tell("요약을 바구니에 담았습니다", quoted(session.title) + "의 요약입니다. 다른 세션에 걸거나 붙일 수 있습니다.");
}

async function fork(id: string) {
  const [there] = await bring([id]);
  if (!there) return;
  closeApart(there, true); // (its composer is wanted in the pane)
  act.openChat(there);
  const wrong = await forkEnd(there);
  if (wrong) act.tell("포크할 수 없습니다", wrong);
}

// ---------- outside ----------

const copied = (what: string, text: string) => void copyText(text).then(() => act.tell(what + " 복사했습니다", short(text, 90))).catch((error: Error) => act.tell("복사하지 못했습니다", error.message));

const goTo = (folder: string) => "cd '" + folder.replace(/'/g, "'\\''") + "'";
/** Open the computer's own terminal in a folder, going on with a session there when that is wanted (resume). When it
 *  cannot be opened, the command is copied, to be pasted into one. */
async function outside(where: { session?: string; project?: string; cwd?: string }, command: string, resume = false) {
  let wrong = "";
  try {
    const got = await post<{ opened: boolean; app: string; command: string }>("/api/terminal/open", { ...where, resume });
    if (got.opened) return act.tell(got.app + "에서 열었습니다", short(got.command || command, 90));
    command = got.command || command;
  } catch (error) {
    wrong = (error as Error).message + ". ";
  }
  await copyText(command).then(() => act.tell("터미널을 열지 못해 명령을 복사했습니다", wrong + "터미널에 붙여 넣어 주세요."), () => act.tell("터미널을 열지 못했습니다", wrong + short(command, 90)));
}

// ---------- marked: a name of the person's own, at the top of the list, left out of it ----------

const OLD = "서버를 새 판으로 다시 켜야 쓸 수 있습니다";
const cannotMark = () => (state.pins === null ? OLD : undefined);

async function mark(ids: string[], change: Change): Promise<string | void> {
  try {
    around.marked(await post<Marked>("/api/sessions/mark", { sessions: ids, ...change }));
  } catch (error) {
    return (error as Error).message;
  }
}

async function pin(ids: string[], on: boolean) {
  const wrong = await mark(ids, { pin: on });
  if (wrong) act.tell(on ? "고정하지 못했습니다" : "고정을 풀지 못했습니다", wrong);
}

/** Leave sessions out of the list, and off the map. */
async function hide(all: string[]) {
  const ids = all.filter((id) => !around.find(id)?.session.hidden); // (the ones hidden before are none of what is undone)
  if (!ids.length) return;
  const pinned = ids.filter((id) => around.find(id)?.session.pinned);
  const who = called(ids);
  const wrong = await mark(ids, { hide: true });
  if (wrong) return act.tell("숨기지 못했습니다", wrong);
  const off = all.filter((id) => state.on.has(id));
  takeOff(all);
  clearPicked();
  act.tell(who + (ids.length > 1 ? "를" : "을") + " 목록에서 숨겼습니다", "기록은 그대로입니다. 프로젝트 맨 아래 ‘숨긴 세션’에서 다시 볼 수 있습니다.", {
    label: "되돌리기",
    run: () => void (async () => {
      // (the pinned ones first: pinned again while it is hidden, one goes back to where it stood among them)
      const rest = ids.filter((id) => !pinned.includes(id));
      const trouble = (pinned.length ? await mark(pinned, { pin: true }) : undefined) ?? (rest.length ? await mark(rest, { hide: false }) : undefined);
      if (trouble) return act.tell("되돌리지 못했습니다", trouble);
      for (const id of off) if (state.sessions.has(id)) state.on.add(id);
      act.render();
    })(),
  });
}

async function unhide(ids: string[]) {
  const wrong = await mark(ids, { hide: false });
  if (wrong) act.tell("다시 보이게 하지 못했습니다", wrong);
}

function rename(id: string) {
  const session = around.find(id)?.session;
  if (!session) return;
  const first = session.given ?? session.title;
  const box = h("input");
  box.type = "text";
  box.maxLength = 80;
  box.value = session.title;
  box.setAttribute("aria-label", "별명");
  box.placeholder = first;
  const says = h("p", "ask-says", "이 화면에서만 쓰는 이름입니다. 세션의 기록은 바뀌지 않습니다. 비워 두면 원래 이름으로 돌아갑니다" + (session.given ? ": " + quoted(first) : "."));
  ask("별명 붙이기", [box, says], "저장", () => {
    const name = box.value.trim();
    return mark([id], { name: name === first ? "" : name });
  });
  box.select();
}

// ---------- the same thing said to several ----------

/** Why nothing can be said to a session from here. */
function deaf(session: Listed): string {
  if (!talks(session.client)) return CLIENT[session.client] + "에서 이어 써야 합니다";
  if (session.activity === "archived") return "보관한 세션입니다";
  return "";
}

/** One that something is said to: the session, and the project it is of. Kept as it was when it was chosen: while it
 *  is being said to one after another, another project may be put on the map. reserved: its reservation that could
 *  not be sent, which is sent again. */
interface To { session: Listed; project: string; reserved?: Sent }
const toOf = (id: string): To | undefined => {
  const found = around.find(id);
  return found && { session: found.session, project: found.far ?? state.snap!.project.id };
};
const toAll = (ids: string[]) => ids.map(toOf).filter((one): one is To => Boolean(one));
/** What was written for several sessions and has not gone to them: it is in the box again the next time. */
let unsaid = "";

/** Write one thing and say it to all of these. Who gets it, and when, stands over the box; the button says to how
 *  many it goes. text: what is in the box to begin with (what did not get to some of them, to be said again).
 *  gone: called when it is sent. */
function sayToAll(all: To[], text = unsaid, gone?: () => void) {
  const kept = text === unsaid; // (said again after it failed, it may stand beside something newer that was begun: that is left alone)
  const going = all.filter((one) => !deaf(one.session));
  const list = h("ul", "ask-list");
  for (const { session } of all) {
    const line = h("li", deaf(session) ? "off" : "");
    if (state.on.has(session.id)) line.style.setProperty("--c", colorOf(session.id));
    line.append(h("i", "client-mark " + session.client), h("b", "", session.title), h("span", "", deaf(session) ? "보내지 않음 · " + deaf(session) : session.activity === "running" ? "하던 일이 끝나면" : "바로"));
    list.append(line);
  }
  const box = h("textarea");
  box.rows = 5;
  box.value = text;
  box.setAttribute("aria-label", "보낼 말");
  box.placeholder = "보낼 말을 적어 주세요";
  const go = ask("같은 말 보내기", [list, box, h("p", "ask-says", "세션마다 따로 일하고 따로 답합니다. 담아 둔 조각은 함께 가지 않습니다. " + (MAC ? "⌘" : "Ctrl+") + "Enter로도 보냅니다.")], going.length ? "세션 " + going.length + "개에 보내기" : "보낼 세션이 없습니다", () => {
    const words = box.value.trim();
    if (!words) return "보낼 말을 적어 주세요";
    if (kept) unsaid = "";
    gone?.();
    void sendAll(going, words);
  });
  const able = () => { go.disabled = !going.length || !box.value.trim(); };
  box.oninput = () => { if (kept) unsaid = box.value; able(); };
  box.setSelectionRange(text.length, text.length);
  able();
}

async function sendAll(all: To[], text: string) {
  const rows: One[] = all.map(({ session, project, reserved }) => ({ session, project, ...(reserved ? { reserved, at: reserved.at + 1 } : {}) }));
  const batch = startBatch(text, rows, {
    again: (to, gone) => sayToAll(to.map((one) => ({ ...(toOf(one.session.id) ?? one), ...(one.last?.reserved ? { reserved: one.last } : one.reserved ? { reserved: one.reserved } : {}) })), text, gone),
    left: () => { if (!unsaid.includes(text)) unsaid = [unsaid.trimEnd(), text].filter(Boolean).join("\n\n"); }, // (the words are not to go with the card)
  });
  for (const [at, to] of all.entries()) {
    try {
      if (to.reserved) {
        // it waits again in its place, in the words it has now: they are kept all the while, should it fail again
        const { ok } = await post<{ ok: boolean }>("/api/follow-up/again", { session: to.session.id, id: to.reserved.id, text });
        if (!ok) {
          rows[at].none = true;
          throw new Error("이 예약은 그 사이에 보냈거나 취소했습니다. 대화를 확인해 주세요");
        }
        rows[at].id = to.reserved.id;
      } else rows[at].id = (await sayTo(to.session, to.project, text)).id;
      saidElsewhere(to.session.id);
    } catch (error) {
      Object.assign(rows[at], { refused: (error as Error).message, at: Date.now() });
    }
    batch.drawn();
  }
  window.setTimeout(() => void act.refresh(), 2500);
}

async function cancelReserved(id: string, reserved: Sent) {
  try {
    const { ok } = await post<{ ok: boolean }>("/api/follow-up/cancel", { session: id, id: reserved.id });
    if (ok) {
      clearFollowUp(id, reserved.id);
      act.tell("예약을 취소했습니다", quoted(named(id)) + "에 예약해 둔 말을 거두었습니다.");
    } else act.tell("이미 보내는 중이거나 취소된 예약입니다", "대화를 열어 확인해 주세요.");
  } catch (error) {
    act.tell("예약을 취소하지 못했습니다", (error as Error).message);
  }
}

// ---------- the menus ----------

function sessionMenu(id: string): { title: string; groups: Group[] } | null {
  const found = around.find(id);
  if (!found) return null;
  const { session, far } = found;
  const on = !far && state.on.has(id);
  const pieces = reads() ? 0 : toGive().length;
  const narrow = canApart() ? undefined : "화면이 좁아 띄울 수 없습니다";
  const full = !isApart(id) && apartCount() >= MOST_APART ? "창은 한 번에 " + MOST_APART + "개까지입니다" : undefined;
  const cwd = session.cwd || null;
  // (not every client can be told on the command line which session to go on with: there only the folder is opened)
  const resumes = session.client !== "agy" && resumePreview({ ...session, cwd: cwd ?? "" }).cli !== null;
  const place = { session: id, project: far ?? projectOf(id)?.id, ...(cwd ? { cwd } : {}) };
  const beside = state.open && !far && !reads() && (owner(state.open)?.id ?? state.open) !== id && state.comparison?.beside !== id ? state.open : null;
  const reserved = reads() ? undefined : waitingFor(id);
  return {
    title: session.title,
    groups: [
      [
        { label: "대화 열기", run: () => void open(id) },
        !reads() && { label: isApart(id) ? "따로 뜬 창으로 가기" : "따로 뜨는 창으로 열기", key: WINDOW_KEY, why: narrow ?? full, run: () => void windows([id]) },
        beside !== null && { label: "지금 대화와 나란히 보기", why: pairs(), run: () => void compare(state.comparison?.pinned ?? beside, id) },
      ],
      reserved ? [
        { label: "예약한 말 보기", run: () => void open(id) },
        { label: "예약 취소", run: () => void cancelReserved(id, reserved) },
      ] : [],
      [
        on ? { label: "지도에서 내리기", run: () => takeOff([id]) } : { label: "지도에 올리기", run: () => void putOn([id]) },
        on && { label: "지도에서 찾기", run: () => act.panToSession(id) },
        { label: "이 세션만 지도에 남기기", run: () => void onlyThese([id]) },
        { label: "여러 개 고르기 시작", key: PICK_KEY, run: () => addPicked([id]) },
      ],
      !reads() ? [
        { label: pieces ? "바구니 조각 " + pieces + "개 걸기" : "바구니 조각 걸기", why: !pieces ? "담아 둔 조각이 없습니다" : session.activity === "archived" ? "보관한 세션입니다" : undefined, run: () => void give([id]) },
        forks(session.client) && { label: "요약해서 바구니에 담기", run: () => void sumUp(id) },
        forks(session.client) && { label: "이어서 포크하기…", why: session.activity === "running" ? "작업이 끝난 뒤에 할 수 있습니다" : state.comparison && state.comparison.pinned !== id ? "나란히 보기를 닫은 뒤에 할 수 있습니다" : undefined, run: () => void fork(id) },
      ] : [],
      !reads() ? [
        session.pinned ? { label: "고정 풀기", why: cannotMark(), run: () => void pin([id], false) } : { label: "목록 맨 위에 고정", why: cannotMark(), run: () => void pin([id], true) },
        { label: session.given ? "별명 바꾸기…" : "별명 붙이기…", why: cannotMark(), run: () => rename(id) },
        session.hidden ? { label: "숨긴 것 다시 보이기", why: cannotMark(), run: () => void unhide([id]) } : { label: "목록에서 숨기기", why: cannotMark(), run: () => void hide([id]) },
      ] : [],
      !reads() ? [
        resumes
          ? { label: "터미널에서 이어 쓰기", run: () => void outside(place, cwd ? resumePreview({ ...session, cwd }).full : "", true) }
          : { label: "터미널에서 폴더 열기", run: () => void outside(place, cwd ? goTo(cwd) : "") },
        resumes && cwd !== null && { label: "이어 쓰기 명령 복사", run: () => copied("명령을", resumePreview({ ...session, cwd }).full) },
        cwd !== null && { label: "폴더 경로 복사", run: () => copied("폴더 경로를", cwd) },
      ] : [],
    ],
  };
}

/** The menu of several picked sessions. */
function manyMenu(ids: string[]): { title: string; groups: Group[] } {
  const all = ids.map((id) => around.find(id)).filter((one): one is Found => Boolean(one));
  const on = all.filter((one) => !one.far && state.on.has(one.session.id));
  const pieces = reads() ? 0 : toGive().length;
  const free = MOST_APART - apartCount() + ids.filter(isApart).length;
  const unpinned = all.some((one) => !one.session.pinned);
  const shown = all.some((one) => !one.session.hidden);
  return {
    title: "세션 " + ids.length + "개",
    groups: [
      !reads() ? [
        { label: ids.length > MOST_APART ? "앞의 " + MOST_APART + "개를 창으로 열기" : "창으로 함께 열기", why: !canApart() ? "화면이 좁아 띄울 수 없습니다" : free < 1 ? "창은 한 번에 " + MOST_APART + "개까지입니다" : undefined, run: () => void windows(ids.slice(0, MOST_APART)) },
        ids.length === 2 && { label: "둘을 나란히 보기", why: pairs(), run: () => void compare(ids[0], ids[1]) },
      ] : [],
      [
        on.length < all.length && { label: "모두 지도에 올리기", run: () => void putOn(ids) },
        on.length > 0 && { label: "모두 지도에서 내리기", run: () => takeOff(ids) },
        { label: "이것들만 지도에 남기기", run: () => void onlyThese(ids) },
      ],
      !reads() ? [
        { label: "같은 말 보내기…", why: all.every((one) => deaf(one.session)) ? "말을 걸 수 있는 세션이 없습니다" : undefined, run: () => sayToAll(toAll(ids)) },
        { label: pieces ? "바구니 조각 " + pieces + "개를 모두에 걸기" : "바구니 조각을 모두에 걸기", why: pieces ? undefined : "담아 둔 조각이 없습니다", run: () => void give(ids.filter((id) => around.find(id)?.session.activity !== "archived")) },
      ] : [],
      !reads() ? [
        unpinned ? { label: "모두 맨 위에 고정", why: cannotMark(), run: () => void pin(ids, true) } : { label: "모두 고정 풀기", why: cannotMark(), run: () => void pin(ids, false) },
        shown ? { label: "모두 목록에서 숨기기", why: cannotMark(), run: () => void hide(ids) } : { label: "모두 다시 보이기", why: cannotMark(), run: () => void unhide(ids) },
      ] : [],
      [
        !state.bundle && !state.alone && { label: "고른 것만 내보내기…", run: () => void bring(ids).then((there) => { if (there.length) around.exportThese(there); }) },
        { label: "고르기 끝내기", key: "Esc", run: () => { clearPicked(); } },
      ],
    ],
  };
}

/** The sessions listed under a project now, as the list shows them. */
function listedUnder(project: string): string[] {
  const ids: string[] = [];
  for (let node = el<HTMLElement>("list").querySelector('.ph[data-project="' + CSS.escape(project) + '"]')?.nextElementSibling; node && !node.matches(".ph, .group"); node = node.nextElementSibling) {
    if (node instanceof HTMLElement && node.matches(".row[data-id]")) ids.push(node.dataset.id!);
  }
  return ids;
}

function projectMenu(id: string, onMap: boolean): { title: string; groups: Group[] } | null {
  const project: Project | undefined = state.projects.find((one) => one.id === id) ?? projectsOn().find((one) => one.id === id);
  if (!project || (state.bundle && !around.chosen().includes(id))) return null;
  const here = projectsOn().some((one) => one.id === id);
  const alone = here && around.chosen().length < 2;
  const root = project.roots[0] || null;
  const opened = around.opened(id);
  const folder: Group = !reads() ? [
    root !== null && { label: "터미널에서 폴더 열기", run: () => void outside({ project: id, cwd: root }, goTo(root)) },
    root !== null && { label: "폴더 경로 복사", run: () => copied("폴더 경로를", root) },
  ] : [];
  // one taken off the list stands there to be put back, and for nothing else
  const back = !reads() && project.hidden && { label: "목록에 다시 넣기", run: () => void around.putBack(id) };
  if (back && !here) return { title: projName(project), groups: [[back], folder] };
  const listed = listedUnder(id);
  const mine = [...state.on].filter((one) => state.sessions.has(one) && projectOf(one)?.id === id);
  return {
    title: projName(project),
    groups: [
      [
        onMap && { label: "이 영역을 화면에 맞추기", run: () => act.focusZone(id) },
        !onMap && opened !== null && { label: opened ? "접기" : "펴기", run: () => around.fold(id) },
        !reads() && !alone && { label: "이 프로젝트만 보기", run: () => void around.show([id]) },
        !reads() && !alone && { label: here ? "지도에서 내리기" : "지도에 함께 올리기", run: () => void around.withProject(id, !here) },
      ],
      [
        !onMap && listed.length > 0 && { label: "펴진 세션 " + listed.length + "개 모두 고르기", run: () => pickOnly(listed) },
        onMap && mine.length > 0 && { label: "이 영역의 세션 " + mine.length + "개 고르기", run: () => pickOnly(mine) },
      ],
      !reads() ? [
        { label: "여기서 새 세션…", run: () => void (async () => { if (here || (await around.withProject(id, true))) act.openNew(root ?? undefined); })() },
        ...folder,
      ] : [],
      !reads() ? [back || { label: "목록에서 빼기", tone: "drop", run: () => void around.forget(id) }] : [],
    ],
  };
}

/** The menu of a line of the map, or of the label on it. A label can stand for the lines to several sessions. */
function lineMenu(from: string, to: string[]): { title: string; groups: Group[] } | null {
  const ends = [from, ...to].filter((id) => state.sessions.has(id));
  if (ends.length < 2) return null;
  const flow = state.graph.flows.some((one) => (one.from === from && to.includes(one.to)) || (one.to === from && to.includes(one.from)));
  return {
    title: quoted(named(from)) + " → " + (to.length > 1 ? "세션 " + to.length + "개" : quoted(named(to[0]))),
    groups: [
      [
        flow && { label: "오간 맥락 보기", run: () => act.openEdge(from, to.length > 1 ? null : to[0]) },
        !reads() && to.length === 1 && { label: "두 세션 나란히 보기", why: pairs(), run: () => void compare(from, to[0]) },
      ],
      [
        { label: to.length > 1 ? "이 세션들만 지도에 남기기" : "두 세션만 지도에 남기기", run: () => void onlyThese(ends) },
        { label: to.length > 1 ? "이 세션들 고르기" : "두 세션 고르기", run: () => pickOnly(ends) },
      ],
    ],
  };
}

/** The menu of a same-request frame's label on the map. */
function sameMenu(idx: number): { title: string; groups: Group[] } | null {
  const one = state.graph.same[idx];
  if (!one) return null;
  const all = one.members.map((member) => member.sessionId).filter((id) => state.on.has(id) || !state.sessions.get(id)?.hidden);
  const on = all.filter((id) => state.on.has(id));
  const off = all.filter((id) => !state.on.has(id));
  const first = one.members.find((member) => state.on.has(member.sessionId)) ?? one.members[0];
  if (!first) return null;
  return {
    title: "같은 요청 · " + short(one.excerpt, 24),
    groups: [
      [
        { label: "첫 요청 열기", run: () => act.openChat(first.sessionId, first.itemId) },
        off.length > 0 && { label: "지도 밖 세션 " + off.length + "개 올리기", run: () => void putOn(off) },
      ],
      [
        on.length > 0 && { label: "받은 세션 " + on.length + "개 고르기", run: () => pickOnly(on) },
        { label: "이 세션들만 지도에 남기기", run: () => void onlyThese(all) },
      ],
      !reads() && on.length >= 2 ? [
        { label: on.length > MOST_APART ? "앞의 " + MOST_APART + "개를 창으로 열기" : "창으로 함께 열기", why: !canApart() ? "화면이 좁아 띄울 수 없습니다" : undefined, run: () => void windows(on.slice(0, MOST_APART)) },
        on.length === 2 && { label: "둘을 나란히 보기", why: pairs(), run: () => void compare(on[0], on[1]) },
      ] : [],
    ],
  };
}

function mapMenu(): { title: string; groups: Group[] } {
  const on = [...state.on].filter((id) => state.sessions.has(id));
  return {
    title: "",
    groups: [
      [!reads() && { label: "새 세션…", run: () => act.openNew() }],
      [
        { label: "한눈에 들어오게 맞추기", why: on.length ? undefined : "지도가 비어 있습니다", run: fitMap },
        !el<HTMLElement>("tidy").hidden && { label: "끌어 옮긴 세션 자동 배치", run: tidyMap },
        { label: state.lanes ? "시간 흐름 접기" : "시간 흐름 펴기", run: () => el<HTMLElement>("lanes-toggle").click() },
      ],
      on.length ? [
        { label: "지도의 세션 " + on.length + "개 모두 고르기", run: () => pickOnly(on) },
        { label: "모두 지도에서 내리기", run: allOff },
      ] : [],
    ],
  };
}

/** What a right press was made on, and its menu. mark: what is shown to be the one asked about while the menu is open. */
function menuOf(target: Element): { made: { title: string; groups: Group[] } | null; mark?: Element } | null {
  const node = <T extends Element>(what: string) => target.closest<T>(what);
  const session = node<HTMLElement>("#world .tile[data-id], #list .row[data-id], #list .hit[data-id], .lane[data-id]");
  const window = node<HTMLElement>(".dock-item[data-session], .win-apart-head[data-session]");
  const head = node<HTMLElement>("#chat > .chat-head");
  if (session || window || (head && state.open)) {
    const said = session?.dataset.id ?? window?.dataset.session ?? state.open!;
    const id = owner(said)?.id ?? said;
    const picked = [...state.picked.ids];
    if (picked.length > 1 && state.picked.ids.has(id) && session) return { made: manyMenu(picked) };
    if (!state.picked.ids.has(id)) clearPicked(); // (as in a file manager: the one pressed is what is meant now)
    return { made: sessionMenu(id), mark: session && !session.matches(".lane") ? session : undefined };
  }
  const project = node<HTMLElement>("#list .ph[data-project]");
  if (project) return { made: projectMenu(project.dataset.project!, false), mark: project };
  const zone = node<HTMLElement>(".zone-name[data-project]");
  if (zone) return { made: projectMenu(zone.dataset.project!, true) };
  const line = node<SVGElement>("path.press")?.closest<SVGElement>("[data-a]") ?? node<HTMLElement>(".pill[data-a]");
  if (line) return { made: lineMenu(line.dataset.a!, (line.dataset.b ?? "").split(" ").filter(Boolean)) };
  const same = node<HTMLElement>(".same-name[data-same-idx]");
  if (same) return { made: sameMenu(Number(same.dataset.sameIdx)), mark: same };
  if (node("#map")) return { made: mapMenu() };
  return null;
}

// ---------- the bar of what is picked ----------

/** How much of the right of the map lies under the talk that floats over it: what stands on the map for a while (the
 *  bar below, the cards) keeps to what is left of it. Nothing is kept free when too little would be left. */
function keepClear() {
  const stage = el<HTMLElement>("stage");
  const talk = el<HTMLElement>("chat");
  const map = stage.getBoundingClientRect();
  const over = talk.getBoundingClientRect();
  const floats = !talk.hidden && !talk.classList.contains("minimized") && el<HTMLElement>("app").classList.contains("chat-float");
  const covered = floats && over.right > map.right - 200 ? Math.max(0, map.right - over.left) : 0;
  stage.style.setProperty("--covered", (map.width - covered < 360 ? 0 : Math.round(covered)) + "px");
}

let drawnFor = "";
/** How many are picked, and what is most often done with them; the rest is behind ‘더 보기’, as in their menu. */
export function drawPickBar() {
  const bar = document.getElementById("pick-bar");
  if (!bar || !around) return;
  keepClear();
  const ids = [...state.picked.ids];
  const all = ids.map((id) => around.find(id)).filter((one): one is Found => Boolean(one));
  const off = all.filter((one) => one.far || !state.on.has(one.session.id)).length;
  bar.hidden = !ids.length || !state.snap;
  const said = bar.hidden ? "" : "세션 " + ids.length + "개 고름";
  const aloud = el<HTMLElement>("pick-said");
  if (aloud.textContent !== said) aloud.textContent = said;
  // (beside two talks the map is narrow: the bar then says how many, and the rest is behind ‘더 보기’)
  const tight = el<HTMLElement>("stage").clientWidth < 520;
  const now = [ids.join(","), off, tight, all.map((one) => one.session.activity + one.session.title).join(), reads(), canApart()].join("|");
  if (bar.hidden || now === drawnFor) { if (bar.hidden) drawnFor = ""; return; }
  drawnFor = now;
  const button = (label: string, title: string, run: () => void, cls = "") => {
    const made = h("button", cls, label);
    made.type = "button";
    made.title = title;
    made.onclick = (event) => { event.stopPropagation(); run(); };
    return made;
  };
  const count = h("b", "", "세션 " + ids.length + "개 고름");
  count.title = all.map((one) => one.session.title).join("\n");
  const more = button("", "더 보기: 고른 세션에 할 수 있는 다른 일", () => {
    const box = more.getBoundingClientRect();
    const { title, groups } = ids.length > 1 ? manyMenu(ids) : sessionMenu(ids[0]) ?? { title: "", groups: [] };
    openMenu({ x: box.left, y: box.top - 6 }, title, groups);
  }, "icon");
  more.innerHTML = ICON.more;
  more.setAttribute("aria-label", "고른 세션에 할 수 있는 다른 일");
  more.setAttribute("aria-haspopup", "menu");
  const close = button("", "고르기 끝내기 (Esc)", () => { clearPicked(); }, "icon");
  close.innerHTML = ICON.close;
  close.setAttribute("aria-label", "고르기 끝내기");
  bar.replaceChildren(
    count,
    ...(tight ? [] : [
      off ? button("지도에 올리기", "고른 세션을 지도에 올립니다", () => void putOn(ids)) : button("지도에서 내리기", "고른 세션을 지도에서 내립니다", () => takeOff(ids)),
      button("이것만", "고른 세션만 지도에 남깁니다", () => void onlyThese(ids)),
    ]),
    ...(tight || reads() ? [] : [
      ...(canApart() ? [button("창으로", ids.length > 1 ? "고른 세션을 따로 뜨는 창으로 나란히 엽니다 (" + MOST_APART + "개까지)" : "따로 뜨는 창으로 엽니다", () => void windows(ids.slice(0, MOST_APART)))] : []),
      button("같은 말 보내기", "고른 세션 모두에 같은 말을 보냅니다. 보내기 전에 받는 세션을 보여 줍니다", () => sayToAll(toAll(ids))),
    ]),
    more,
    close,
  );
}

// ---------- wired ----------

export function wireMenus(given: Around) {
  around = given;
  window.addEventListener("pointerup", () => { if (state.snap && state.open) requestAnimationFrame(keepClear); }); // (the talk may have been moved, or made another size)
  document.addEventListener("contextmenu", (event) => {
    const target = event.target as Element | null;
    if (event.defaultPrevented || !target?.closest || touring() || asking() || !state.snap) return;
    if (target.closest("#menu, #menu-veil, #chat > :not(.chat-head)")) return;
    if (target.closest("input, textarea, select, a[href]")) return; // the browser's own
    const found = menuOf(target);
    if (!found?.made || browsersOwn(event)) return;
    event.preventDefault();
    around.shut();
    hidePeek();
    act.hover(null);
    found.mark?.classList.add("asked");
    openMenu(placeOfMenu(event), found.made.title, found.made.groups, () => {
      found.mark?.classList.remove("asked");
      state.calm = Date.now() + 900; // the pointer lies on a tile again as the menu goes: no card pops up for that
    });
  });
}
