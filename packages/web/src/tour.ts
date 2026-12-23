// The first-run tour, on the screen's side (the server's side is packages/core/src/tour.ts). Until it was walked
// through or skipped, the screen offers it first; the ? at the top left of the map offers it again at any time.
// Started, it walks through three screens in this window, on a made-up project (demo/tour-story.ts): one made to look
// like the Claude app (/tour/claude.html) and one like ChatGPT (/tour/chatgpt.html), where the project's work is
// split into sessions, and then this one. Each step says what to do and what it shows; what to use is ringed and the
// rest of the screen dimmed a little. Nothing is locked: the map can be moved and zoomed and other tiles opened, and
// the step looks at the screen as it is to say what to do next.
import { JUMP_KEYS } from "./jump.ts";
import { call, el, h, post } from "./state.ts";

type Name = "topic" | "data" | "design" | "draftA" | "draftB" | "draftC" | "draftD" | "chatgpt";
/** What the tour's server says of the made-up project. */
interface Story {
  project: string;
  ids: Record<Name, string>;
  titles: Record<Name, string>;
  texts: { topic: string; finding: string; update: string; fixed: string };
  prompts: { redraw: string; fork: string; build: string };
}
interface Told { offered: boolean; seen?: "done" | "skipped" | null; on?: boolean; progress?: { claude: number; chatgpt: number; map: number }; story?: Story }

// ---------- the person's own settings, set aside while the tour lasts ----------

const ASIDE = "cf-tour-set-aside";
/** The settings the tour's project would change: the projects on the map, tiles moved by hand, pieces this browser
 *  kept, the client a new session starts with. */
const touched = (key: string) => key === "cf-last" || key === "cf-new-client" || key.startsWith("cf-spots:") || key.startsWith("cf-basket:");
const touchedKeys = () => Object.keys(localStorage).filter(touched);

function setAside(): void {
  try {
    // set aside once: a tour started again keeps what was set aside before the first
    if (localStorage.getItem(ASIDE) === null) localStorage.setItem(ASIDE, JSON.stringify(Object.fromEntries(touchedKeys().map((key) => [key, localStorage.getItem(key)]))));
    for (const key of touchedKeys()) localStorage.removeItem(key);
    localStorage.setItem("cf-new-client", "claude"); // the tour's new session is begun from Claude Code's, and changed to Codex
  } catch { /* storage may be shut off: nothing was kept to be changed then */ }
}
function putBack(): void {
  try {
    const kept = localStorage.getItem(ASIDE);
    if (kept === null) return;
    for (const key of touchedKeys()) localStorage.removeItem(key);
    for (const [key, value] of Object.entries(JSON.parse(kept) as Record<string, string>)) localStorage.setItem(key, value);
    localStorage.removeItem(ASIDE);
  } catch { /* as above */ }
}
/** Whether this screen is on the tour: the server put a cookie for it, named after its port. */
export const touring = () => document.cookie.split(/;\s*/).some((part) => part.startsWith("cf-tour-" + (location.port || "80") + "="));
/** Before anything reads the screen's settings: the person's own are put back when the tour is over (ended, or left
 *  and ended by the server since). */
export function settleTour(): void {
  if (!touring()) putBack();
}

// ---------- offering it ----------

/** Offers the tour if this server has one: first of all until it was seen, and from the ? button at any time. On the
 *  tour, walks through this screen's steps. */
export async function offerTour(): Promise<void> {
  const told = await call<Told>("/api/tour").catch(() => null);
  if (!told?.offered) return;
  const button = el<HTMLButtonElement>("tour");
  button.hidden = false;
  button.onclick = () => welcome(told.on ? "on" : "again");
  if (told.on && told.story) walk(told.story, told.progress?.map ?? 0);
  else if (!told.seen) welcome("first");
}

async function begin(): Promise<void> {
  setAside();
  await post("/api/tour/start", {}).catch((error) => {
    putBack();
    throw error;
  });
  location.assign("/tour/claude.html");
}
/** Ends the tour (or says it is not wanted), and opens the person's own records again. */
async function finish(how: "done" | "skipped"): Promise<void> {
  await post("/api/tour/end", { how }).catch(() => {});
  putBack();
  location.assign("/");
}

/** The card that offers the tour. first: on the first opening; again: from the ? button; on: from it, on the tour. */
function welcome(why: "first" | "again" | "on"): void {
  document.getElementById("tour-welcome")?.remove();
  const shade = h("div", "");
  shade.id = "tour-welcome";
  const card = h("div", "tour-offer");
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-labelledby", "tour-offer-title");
  const title = h("b", "", why === "on" ? "둘러보는 중입니다" : "맥락 흐름 둘러보기");
  title.id = "tour-offer-title";
  card.append(title,
    h("p", "", "만들어 둔 예시 프로젝트를 직접 눌러 보며 화면을 익힙니다. Claude 앱과 ChatGPT를 흉내 낸 화면에서 일을 여러 세션으로 나눈 뒤, 그 세션들이 맥락 흐름 지도에 어떻게 그려지는지 봅니다."),
    h("p", "tour-offer-note", "5~8분 걸립니다. 내 Codex, Claude Code, Gemini 기록은 읽지도 고치지도 않습니다. 언제든 끝낼 수 있고, 지도 왼쪽 위의 ? 단추로 다시 볼 수 있습니다."));
  const status = h("p", "tour-offer-error");
  status.setAttribute("role", "status");
  const acts = h("div", "tour-acts");
  const close = h("button", "tour-quiet", why === "first" ? "건너뛰기" : "닫기");
  close.type = "button";
  close.onclick = () => {
    shade.remove();
    if (why === "first") void post("/api/tour/end", { how: "skipped" }).catch(() => {});
  };
  const go = h("button", "tour-go", why === "on" ? "처음부터 다시" : "둘러보기 시작");
  go.type = "button";
  go.onclick = () => {
    go.disabled = true;
    close.disabled = true;
    go.textContent = "예시 프로젝트를 만드는 중…";
    status.textContent = "";
    begin().catch((error) => {
      go.disabled = false;
      close.disabled = false;
      go.textContent = "다시 시도";
      status.textContent = "둘러보기를 시작하지 못했습니다: " + (error as Error).message;
    });
  };
  acts.append(close, go);
  card.append(status, acts);
  shade.append(card);
  document.body.append(shade);
  go.focus();
}

// ---------- the steps on this screen ----------

interface Box { x: number; y: number; w: number; h: number }
/** What to do now. click: press box. wheel: zoom in over box. drag: carry from box to to. move: drag box (the white
 *  line) or scroll to (the talk). say: what the card says instead of the step's own words (a step that must be got to
 *  first, a tile to open). */
interface Hint { kind: "click" | "wheel" | "drag" | "move" | "look"; box: Box | null; to?: Box | null; label: string; toLabel?: string; say?: string }
interface Step {
  say: string;
  why: string;
  done(step: Step): boolean;
  /** What to do now, as the screen stands; null when there is nothing to point at (an answer being waited for). */
  show(step: Step): Hint | null;
  /** A step that only shows something: it is over when its button is pressed (next: what the button says). */
  look?: boolean;
  next?: string;
  seen?: boolean;
  /** A step whose action is pressing send: once pressed, it waits for the screen to change and points at nothing. */
  sends?: boolean;
  sent?: boolean;
  since?: number;
  start?: number;
}

const one = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
function boxOf(element: Element | null | undefined): Box | null {
  if (!element) return null;
  const box = element.getBoundingClientRect();
  return box.width || box.height ? { x: box.x, y: box.y, w: box.width, h: box.height } : null;
}
const overlap = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function walk(story: Story, from: number): void {
  const ids = story.ids;
  const known = new Set(Object.values(ids));
  /** A session as the steps call it: its name on the map up to its first stop or comma. */
  const called = (name: Name) => "‘" + (story.titles[name].split(/[.,]/)[0] || story.titles[name]) + "’";
  const tile = (name: Name) => one('#world .tile[data-id="' + ids[name] + '"]');
  const pill = (a: Name, b: Name) => one('#world .pill[data-a="' + ids[a] + '"][data-b="' + ids[b] + '"]');
  /** Whether that session's talk is open in the pane (its talk, not the way of a piece being followed). */
  const talkOpen = (name: Name) => !el<HTMLElement>("chat").hidden && Boolean(tile(name)?.classList.contains("open")) && !one("#chat .ctx.trace") && Boolean(one("#chat .talk"));
  const freshOpen = () => !el<HTMLElement>("chat").hidden && Boolean(one("#chat .talk.fresh"));
  const attached = () => Boolean(one("#chat .basket .piece"));
  const carrying = () => document.body.classList.contains("carrying");
  /** The lines from draft A to the sessions the tour begins from it (a fork, and a new Codex session). */
  const madeFromA = () => [...document.querySelectorAll<HTMLElement>('#world .pill[data-a="' + ids.draftA + '"]')].filter((line) => !known.has(line.dataset.b ?? "")).length;
  /** Whether the story's project is the one on the map, by itself, with its sessions on. */
  const onProject = () => {
    const on = [...document.querySelectorAll("#list .ph.on .ph-name")];
    return on.length === 1 && (on[0].textContent ?? "").includes(story.project) && document.querySelectorAll("#world .tile").length >= known.size;
  };
  const jumpOpen = () => !el<HTMLElement>("jump-veil").hidden;

  /** Whether all of a place is in sight on the map. */
  function seen(box: Box | null): boolean {
    const stage = boxOf(el("stage"));
    return Boolean(box && stage) && box!.x >= stage!.x && box!.y >= stage!.y && box!.x + box!.w <= stage!.x + stage!.w && box!.y + box!.h <= stage!.y + stage!.h;
  }
  /** Where the selected words are; null when nothing is selected. */
  function selectionBox(): Box | null {
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
    const lines = [...selection.getRangeAt(0).getClientRects()].filter((line) => line.width > 2);
    if (!lines.length) return null;
    const left = Math.min(...lines.map((line) => line.left));
    const top = Math.min(...lines.map((line) => line.top));
    return { x: left, y: top, w: Math.max(...lines.map((line) => line.right)) - left, h: Math.max(...lines.map((line) => line.bottom)) - top };
  }
  /** Selects the paragraph that begins with words in the open talk (where: among the answers or the requests). True
   *  when it is selected, or being carried already. */
  function selectParagraph(words: string, where = ".msg.agent"): boolean {
    const start = words.slice(0, 20);
    const selection = document.getSelection();
    if (!selection) return false;
    if (carrying() || (!selection.isCollapsed && selection.toString().includes(start))) return true;
    const runs = [...document.querySelectorAll<HTMLElement>("#chat .talk " + where + " [data-o]")];
    const first = runs.findIndex((run) => (run.textContent ?? "").includes(start));
    if (first === -1 || !runs[first].firstChild) return false;
    let last = first;
    while (runs[last + 1] && runs[last + 1].textContent !== "\n" && runs[last + 1].closest(".msg") === runs[first].closest(".msg")) last += 1;
    const shown = runs[first].getBoundingClientRect();
    const talk = one("#chat .talk")!.getBoundingClientRect();
    if (shown.top < talk.top + 8 || shown.bottom > talk.bottom - 8) runs[first].scrollIntoView({ block: "center" });
    const range = document.createRange();
    range.setStart(runs[first].firstChild!, (runs[first].textContent ?? "").indexOf(start));
    range.setEnd(runs[last].firstChild!, (runs[last].textContent ?? "").length);
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
  }
  /** Whether dropping there is dropping on the bare map (which begins a new session). */
  function onBareMap(x: number, y: number): boolean {
    const top = document.elementsFromPoint(x, y).find((node) => node.id !== "carry-veil" && !node.closest("#carry, #carry-hint, #tour-layer, #tour-card"));
    return Boolean(top?.closest("#stage") && !top.closest(".tile, .pill, .float, #peek, #pick-bar, #toasts"));
  }
  function bareSpot(): Box | null {
    const stage = el<HTMLElement>("stage").getBoundingClientRect();
    for (const [across, down] of [[0.5, 0.82], [0.3, 0.82], [0.7, 0.82], [0.5, 0.16], [0.2, 0.5], [0.8, 0.5]]) {
      const x = stage.x + stage.width * across;
      const y = stage.y + stage.height * down;
      if (onBareMap(x, y)) return { x: x - 70, y: y - 36, w: 140, h: 72 };
    }
    return null;
  }
  /** Puts the request into the empty box: the person only presses send. */
  function fill(text: string): void {
    const box = one<HTMLTextAreaElement>("#chat .composer textarea");
    if (!box || box.disabled || box.value !== "") return;
    box.value = text;
    box.dispatchEvent(new Event("input", { bubbles: true }));
  }

  const press = (box: Box | null, label: string, say?: string): Hint | null => (box ? { kind: "click", box, label, say } : null);
  const fitFirst = () => press(boxOf(one("#fit")), "한눈에 맞추기", "먼저 지도 오른쪽 위의 ‘한눈에 맞추기’를 누르세요");
  /** Open a session's talk from its tile; the whole map first, when the tile is out of sight. */
  const pressTile = (name: Name, first = false) => (seen(boxOf(tile(name))) ? press(boxOf(tile(name)), "누르기", (first ? "먼저 " : "") + called(name) + " 타일을 누르세요") : fitFirst());
  /** Carry the paragraph that begins with words to a place (the whole map first, when it is out of sight). */
  function carry(words: string, to: Box | null): Hint | null {
    if (!selectParagraph(words)) return null;
    if (!to || !seen(to)) return fitFirst();
    return { kind: "drag", box: selectionBox(), to, label: "끌어서", toLabel: "여기에 놓기" };
  }
  /** Fill in the request and press send; once pressed, wait for the screen to change. */
  function send(step: Step, text: string): Hint | null {
    if (step.sent) return null;
    fill(text);
    return press(boxOf(one("#chat .composer .go")), "보내기");
  }
  const toNewSession = () => (talkOpen("draftA") ? carry(story.texts.fixed, bareSpot()) : pressTile("draftA", true));
  /** The white line of the time drawer, widened a little to be easy to take hold of. */
  function playhead(): Box | null {
    const box = boxOf(one(".lane-playhead"));
    return box ? { x: box.x - 9, y: box.y, w: box.w + 18, h: box.h } : null;
  }
  const projectRow = () => [...document.querySelectorAll("#jump-list .jump-row.project")].find((row) => (row.textContent ?? "").includes(story.project));
  const look = (box: Box | null, label: string): Hint => ({ kind: "look", box, label });

  const steps: Step[] = [
    {
      say: "맥락 흐름 화면입니다",
      why: "왼쪽은 프로젝트와 그 세션의 목록, 가운데는 세션 사이로 맥락이 움직인 길을 그린 지도입니다. 지도의 타일을 누르면 오른쪽에 그 세션의 대화창이 열리고, 지도 오른쪽 위 ‘시간 흐름’을 누르면 아래에 세션들이 언제 무엇을 했는지 펼쳐집니다. 지금은 둘러보기가 만든 예시 기록을 보고 있습니다.",
      look: true, done: (step) => Boolean(step.seen), show: () => look(null, ""),
    },
    {
      say: "왼쪽 위의 ‘" + JUMP_KEYS + "’ 단추를 누르세요",
      why: "맥락 흐름은 Codex, Claude Code, Gemini CLI가 남긴 기록을 작업 폴더(프로젝트)별로 모아 그립니다. 지금은 다른 프로젝트가 지도에 있습니다. 이 단추(자판으로는 " + JUMP_KEYS + ")는 이름을 쳐서 어느 프로젝트나 세션으로든 바로 가는 칸을 엽니다. 왼쪽 목록에서 프로젝트 줄을 눌러 펴 보거나 ‘지도’ 단추로 함께 올릴 수도 있습니다.",
      done: () => jumpOpen() || onProject(), show: () => press(boxOf(el("jump")), "바로 가기"),
    },
    {
      say: "‘" + story.project + "’ 프로젝트를 누르세요",
      why: "방금 Claude와 ChatGPT에서 일을 나눠 맡긴 프로젝트입니다. 세 앱에 흩어진 세션 여덟 개가 한 지도에 올라옵니다.",
      done: onProject, show: () => (jumpOpen() ? press(boxOf(projectRow()), "누르기") : press(boxOf(el("jump")), "바로 가기", "먼저 왼쪽 위의 ‘" + JUMP_KEYS + "’ 단추를 누르세요")),
    },
    {
      say: "타일 하나가 세션 하나입니다",
      why: "타일의 이름은 그 세션이 처음 받은 요청이라서, Claude 목록에서 모두 같은 이름이던 fork들이 여기서는 구별됩니다. 아래 줄은 지금 상태(작업 중, 답 기다림)이고 오른쪽 끝의 작은 모양은 client입니다. 작업 중인 시안 D는 색이 채워집니다. 왼쪽 위의 작은 띠는 다른 세션에서 받은 맥락입니다.",
      look: true, done: (step) => Boolean(step.seen), show: () => look(boxOf(tile("draftC")) ?? boxOf(tile("data")), "타일"),
    },
    {
      say: "선은 맥락이 넘어간 길입니다",
      why: "fork(갈라짐)와 조각 전달은 실선, 복사해 붙여 넣은 흔적은 점선입니다. 아래 범례의 모양은 client를 뜻합니다. fork한 세션은 원래 세션과 비슷한 색을 받고, 따로 시작한 ChatGPT 일(둘러보기에서는 Codex 세션)은 다른 색입니다.",
      look: true, done: (step) => Boolean(step.seen), show: () => look(boxOf(el("legend")), "범례"),
    },
    {
      say: called("topic") + " 타일을 누르세요",
      why: "타일을 누르면 그 세션의 대화가 오른쪽에 열립니다.",
      done: () => talkOpen("topic"), show: () => pressTile("topic"),
    },
    {
      say: "대화창 위의 ×를 눌러 닫으세요",
      why: "대화창에는 그 세션의 대화가 기록 그대로 보입니다. 닫으면 지도가 넓어집니다.",
      done: () => el<HTMLElement>("chat").hidden, show: () => press(boxOf(one('#chat .chat-head [title="닫기"]')), "닫기"),
    },
    {
      say: called("draftC") + " 타일을 누르세요",
      why: "시안 C는 데이터 준비 세션의 결론을 복사해 붙여 넣어 받았습니다. 그 결론이 어디서 왔는지 따라가 보겠습니다.",
      done: () => talkOpen("draftC") || Boolean(one("#chat .ctx.trace")), show: () => pressTile("draftC"),
    },
    {
      say: "‘역추적’을 누르세요",
      why: "붙여 넣은 문단을 골라 두었습니다. 대화의 글을 고르면 ‘담기’와 ‘역추적’이 나옵니다. 역추적은 그 글이 처음 나온 곳과 거쳐 간 곳을 찾아 줍니다.",
      done: () => document.querySelectorAll("#chat .trace-stop").length >= 2,
      show: () => (talkOpen("draftC") && selectParagraph(story.texts.finding, ".msg.user") ? press(boxOf(one("#pick-trace")), "역추적") : pressTile("draftC", true)),
    },
    {
      say: "목록의 첫 줄, 처음 나온 곳을 누르세요",
      why: "이 문단은 데이터 준비 세션의 turn 3 답에서 처음 나왔습니다. 누르면 그 세션의 대화가 그 자리에서 열립니다.",
      done: () => talkOpen("data"),
      show: () => (one("#chat .ctx.trace") ? press(boxOf(one("#chat .trace-stop:not(.self)")), "처음 나온 곳") : pressTile("data")),
    },
    {
      say: "골라 둔 문단을 " + called("draftA") + " 타일로 끌어다 놓으세요",
      why: "데이터 준비는 turn 4에서 결론을 고쳤습니다. 시안 C는 고치기 전 결론을 가지고 있고, 시안 A는 아무것도 받지 못했습니다. 고친 결론을 골라 두었으니 시안 A에 넘기겠습니다.",
      done: () => (talkOpen("draftA") && attached()) || Boolean(pill("data", "draftA")),
      show: () => (talkOpen("data") ? carry(story.texts.update, boxOf(tile("draftA"))) : pressTile("data", true)),
    },
    {
      say: "보내기를 누르세요",
      why: "놓은 문단은 조각이 되어 시안 A의 입력창 위에 붙었습니다. 요청 글은 적어 두었습니다. 보내면 조각과 함께 시안 A의 client(Claude Code)로 갑니다.",
      sends: true, done: () => Boolean(pill("data", "draftA")),
      show: (step) => (talkOpen("draftA") ? send(step, story.prompts.redraw) : step.sent ? null : pressTile("draftA", true)),
    },
    {
      say: called("data") + " 타일 위에서 확대하세요",
      why: "답이 오면서 데이터 준비에서 시안 A로 선이 생겼습니다. 이 선과 시안 C로 간 점선이 각각 어느 turn에서 나갔는지 보려면, 타일 위에서 휠이나 트랙패드로 확대합니다.",
      done: () => (tile("data")?.querySelectorAll(".turn-dot").length ?? 0) >= 2,
      show: () => (seen(boxOf(tile("data"))) ? { kind: "wheel", box: boxOf(tile("data")), label: "여기서 확대" } : fitFirst()),
    },
    {
      say: "타일 안의 점 하나가 turn 하나입니다",
      why: "시안 C로 간 점선은 turn 3에서, 방금 시안 A로 보낸 선은 turn 4에서 나갑니다. 시안 C는 고치기 전 결론을, 시안 A는 고친 결론을 받았다는 것이 지도에서 보입니다.",
      look: true, done: (step) => Boolean(step.seen), show: () => look(boxOf(tile("data")), "turn"),
    },
    {
      say: called("draftA") + " 대화창 위의 ‘세션 포크’를 누르세요",
      why: "시안 A에서 변형을 하나 더 갈라 내겠습니다. fork한 세션은 원래 세션의 대화를 물려받고 이어서 일합니다.",
      done: () => Boolean(one("#chat .composer .redo-bar:not([hidden])")) || madeFromA() >= 1,
      show: () => (talkOpen("draftA") ? press(boxOf(one("#chat .fork-end")), "세션 포크") : pressTile("draftA", true)),
    },
    {
      say: "보내기를 누르세요",
      why: "fork한 세션의 첫 요청을 적어 두었습니다. 보내면 새 타일이 시안 A와 비슷한 색으로 생깁니다.",
      sends: true, done: () => madeFromA() >= 1,
      show: (step) => (talkOpen("draftA") ? send(step, story.prompts.fork) : step.sent ? null : pressTile("draftA", true)),
    },
    {
      say: "시안 A의 답 문단을 지도의 빈 곳에 끌어다 놓으세요",
      why: "새 타일은 시안 A에서 갈라져 나와 비슷한 색을 받았습니다. 이번에는 시안 A의 결론을 들고 새 세션을 시작하겠습니다. 빈 곳에 놓으면 새 세션 창이 열립니다.",
      done: () => (freshOpen() && attached()) || madeFromA() >= 2, show: toNewSession,
    },
    {
      say: "client에서 ‘Codex’를 고르세요",
      why: "새 세션은 Codex, Claude Code, Gemini CLI 가운데 골라 시작합니다. 화면 구현은 Codex에게 맡기겠습니다.",
      done: () => Boolean(one('#chat .client-pick .client[data-client="codex"].on')) || madeFromA() >= 2,
      show: () => (freshOpen() ? press(boxOf(one('#chat .client-pick .client[data-client="codex"]')), "Codex") : toNewSession()),
    },
    {
      say: "보내기를 누르세요",
      why: "보내면 Codex 세션이 시작되고 시안 A에서 선이 이어집니다. 갈라져 나온 것이 아니라 새로 시작한 세션이라 다른 색을 받습니다.",
      sends: true, done: () => madeFromA() >= 2,
      show: (step) => (freshOpen() ? send(step, story.prompts.build) : step.sent ? null : toNewSession()),
    },
    {
      say: called("topic") + " 타일을 누르세요",
      why: "새 Codex 세션은 시안 A와 선으로 이어졌지만 색은 다릅니다. 이제 시간 흐름을 보겠습니다. 먼저 주제 세션의 대화를 엽니다.",
      done: () => talkOpen("topic"), show: () => pressTile("topic"),
    },
    {
      say: "지도 오른쪽 위의 ‘시간 흐름’을 누르세요",
      why: "아래에 켜 둔 세션마다 한 줄씩, 언제 무엇을 했는지 펼쳐집니다.",
      done: () => !el<HTMLElement>("drawer").hidden, show: () => press(boxOf(el("lanes-toggle")), "시간 흐름"),
    },
    {
      // the white line is let settle for a second, and the step is over once it moved more than 25px from there
      say: "흰 선을 좌우로 끌거나, 오른쪽 대화를 스크롤하세요",
      why: "데이터 준비와 화면 설계가 같은 때 진행됐고, 시안 넷이 한꺼번에 시작된 것이 보입니다. 흰 선은 오른쪽 대화가 보여 주는 시점입니다. 선을 끌면 대화가 그 시점으로 가고, 대화를 스크롤하면 선이 따라옵니다.",
      done: (step) => {
        const head = boxOf(one(".lane-playhead"));
        if (!head) return false;
        step.since ??= performance.now();
        if (performance.now() - step.since < 1000) {
          step.start = head.x;
          return false;
        }
        return Math.abs(head.x - (step.start ?? head.x)) > 25;
      },
      show: () => (playhead() ? { kind: "move", box: playhead(), label: "흰 선 끌기", to: boxOf(one("#chat .talk")), toLabel: "또는 대화 스크롤" } : null),
    },
    {
      say: "대화창 위에 접힌 " + called("data") + " 줄을 누르세요",
      why: "시간 흐름이 열려 있으면, 대화창 위에 흰 선의 시점에 다른 세션들이 하던 일이 한 줄씩 접혀 나옵니다. 줄을 누르면 그 세션이 그 시점에서 열립니다.",
      done: () => talkOpen("data"),
      show: () => press(boxOf(one('#chat .others-list .other[data-id="' + ids.data + '"]')), "누르기"),
    },
    {
      say: "둘러보기를 마쳤습니다",
      why: "세션을 나눠 일하면 결론이 흩어지고 누가 무엇을 받았는지 보이지 않습니다. 맥락 흐름은 기록에 남은 fork, 전달, 붙여넣기를 지도로 그려, 어느 세션이 어느 시점의 맥락을 받았는지 보여 줍니다. 이제 내 기록으로 돌아갑니다. 예시 기록은 지워지지 않고 다음 둘러보기 때 새로 만들어집니다.",
      look: true, next: "내 기록으로 돌아가기", done: (step) => Boolean(step.seen), show: () => look(null, ""),
    },
  ];

  // ---------- what is drawn over the screen ----------

  const layer = h("div", "");
  layer.id = "tour-layer";
  layer.innerHTML = '<svg class="tour-dim"><path></path><line></line></svg><div class="tour-ring from"></div><div class="tour-ring to"></div><div class="tour-hand"></div><div class="tour-tag from"></div><div class="tour-tag to"></div>';
  const card = h("div", "");
  card.id = "tour-card";
  card.setAttribute("role", "region");
  card.setAttribute("aria-label", "둘러보기 안내");
  card.innerHTML = '<div class="tour-top"><span class="tour-scene">둘러보기 · 맥락 흐름</span><span class="tour-count"></span><button type="button" class="tour-quit">끝내기</button></div>'
    + '<b class="tour-say" aria-live="polite"></b><p class="tour-why"></p><div class="tour-acts"><button type="button" class="tour-skip">이 단계 건너뛰기</button><button type="button" class="tour-go tour-next">다음</button></div>';
  document.body.append(layer, card);
  const part = <T extends Element = HTMLElement>(selector: string) => (layer.querySelector<T>(selector) ?? card.querySelector<T>(selector))!;
  const shown = (node: Element, on: boolean) => { (node as HTMLElement).style.display = on ? "" : "none"; };
  const put = (node: HTMLElement, x: number, y: number) => { node.style.transform = "translate(" + Math.round(x) + "px, " + Math.round(y) + "px)"; };

  let at = Math.min(from, steps.length - 1);
  let told = -1; // the step whose words the card shows
  let said = ""; // what the card says to do now
  let ended = false;
  let fitted = false; // whether the map was fitted to the project when it was first opened
  const keep = () => void post("/api/tour/progress", { app: "map", value: at }).catch(() => {});

  part(".tour-quit").onclick = () => void finish("skipped");
  part(".tour-skip").onclick = () => { at += 1; keep(); };
  part(".tour-next").onclick = () => {
    const step = steps[at];
    if (!step) return;
    if (step === steps.at(-1)) return void finish("done");
    step.seen = true;
  };

  /** Rings a place and puts its tag above it (below, when there is no room above), inside the window. */
  function mark(ring: HTMLElement, tag: HTMLElement, box: Box | null, label: string) {
    shown(ring, Boolean(box));
    shown(tag, Boolean(box && label));
    if (!box) return;
    put(ring, box.x - 7, box.y - 7);
    ring.style.width = box.w + 8 + "px";
    ring.style.height = box.h + 8 + "px";
    tag.textContent = label;
    const x = Math.max(8, Math.min(window.innerWidth - tag.offsetWidth - 8, box.x - 7));
    put(tag, x, box.y > 48 ? box.y - 42 : box.y + box.h + 14);
  }
  /** The whole window but the places to use: the part that is dimmed. */
  function around(boxes: Box[]): string {
    const hole = (box: Box) => "M" + (box.x - 7) + " " + (box.y - 7) + " h" + (box.w + 14) + " v" + (box.h + 14) + " h" + -(box.w + 14) + " Z";
    return "M0 0 H" + window.innerWidth + " V" + window.innerHeight + " H0 Z " + boxes.map(hole).join(" ");
  }
  /** The card goes where it covers none of the places to use: the foot of the sidebar first, then corners of the map. */
  function placeCard(lit: Box[]) {
    const width = card.offsetWidth;
    const height = card.offsetHeight;
    const side = boxOf(el("side"));
    const stage = boxOf(el("stage"));
    const spots: [number, number][] = [];
    if (side && side.w >= width + 20) spots.push([side.x + (side.w - width) / 2, side.y + side.h - height - 10]);
    if (stage) spots.push([stage.x + 14, stage.y + stage.h - height - 14], [stage.x + stage.w - width - 14, stage.y + stage.h - height - 14], [stage.x + (stage.w - width) / 2, stage.y + 54]);
    const clear = spots.find(([x, y]) => !lit.some((box) => overlap({ x: x - 8, y: y - 8, w: width + 16, h: height + 16 }, box)));
    const [x, y] = clear ?? spots[0] ?? [14, window.innerHeight - height - 14];
    put(card, Math.max(8, x), Math.max(8, y));
  }

  function draw() {
    requestAnimationFrame(draw);
    if (!fitted && onProject()) {
      fitted = true;
      el<HTMLElement>("fit").click();
    }
    const before = at;
    while (steps[at] && steps[at].done(steps[at])) at += 1;
    if (at !== before) keep();
    // with the way of a piece open, the words picked are gone: the buttons left over the map for them go too
    if (one("#chat .ctx.trace")) {
      if (!document.getSelection()?.isCollapsed) document.getSelection()?.removeAllRanges();
      el<HTMLElement>("pick").hidden = true;
    }
    const step = steps[at];
    if (!step) {
      if (!ended) void finish("done");
      ended = true;
      return;
    }
    const hint = step.show(step);
    if (told !== at) {
      told = at;
      part(".tour-count").textContent = at + 1 + " / " + steps.length;
      part(".tour-why").textContent = step.why;
      part(".tour-next").textContent = step.next ?? "다음";
      shown(part(".tour-next"), Boolean(step.look));
      shown(part(".tour-skip"), !step.look);
    }
    if (said !== (hint?.say ?? step.say)) {
      said = hint?.say ?? step.say;
      part(".tour-say").textContent = said;
    }
    const from = hint && !carrying() ? hint.box : null;
    const to = hint?.to ?? null;
    mark(part(".tour-ring.from"), part(".tour-tag.from"), from, hint?.label ?? "");
    mark(part(".tour-ring.to"), part(".tour-tag.to"), to, hint?.toLabel ?? "");
    // the rest of the screen is dimmed only while there is somewhere to point at
    const lit = [from, to].filter((box): box is Box => Boolean(box));
    shown(part(".tour-dim"), lit.length > 0);
    if (lit.length) part(".tour-dim path").setAttribute("d", around(lit));
    // the card shown for a tile the pointer rests on is not let cover the place to use
    const peeking = boxOf(el("peek"));
    if (peeking && lit.some((box) => overlap(peeking, box))) el<HTMLElement>("peek").hidden = true;
    // to carry: a dot goes again and again from where to take it to where to put it
    const path = hint?.kind === "drag" && from && to;
    shown(part(".tour-dim line"), Boolean(path));
    shown(part(".tour-hand"), Boolean(path));
    if (path) {
      const a = [from.x + from.w / 2, from.y + from.h / 2];
      const b = [to.x + to.w / 2, to.y + to.h / 2];
      const line = part(".tour-dim line");
      line.setAttribute("x1", String(a[0]));
      line.setAttribute("y1", String(a[1]));
      line.setAttribute("x2", String(b[0]));
      line.setAttribute("y2", String(b[1]));
      const t = Math.min(1, (performance.now() % 2200) / 2200 / 0.72);
      const eased = t * t * (3 - 2 * t);
      put(part(".tour-hand"), a[0] + (b[0] - a[0]) * eased, a[1] + (b[1] - a[1]) * eased);
    }
    placeCard(lit);
  }

  /** A step whose action is pressing send waits for the screen to change once it was pressed (the request is not filled in again). */
  const sent = () => { if (steps[at]?.sends) steps[at].sent = true; };
  window.addEventListener("click", (event) => { if ((event.target as Element).closest?.("#chat .composer .go")) sent(); }, true);
  window.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing && (event.target as Element).closest?.("#chat .composer")) sent();
  }, true);
  requestAnimationFrame(draw);
}
