// Sessions kept open in windows of their own over the map, beside the one talk the page itself shows. Each window
// holds a copy of the chat in a same-origin frame, as the right pane of two sessions side by side does
// (comparison.ts): it shares the map's snapshot and basket with the page, and keeps its own composer and stream. A
// window opens beside its session's tile, takes the session's colour, and is tied to the tile by a line, so that
// which window is which session stays in sight while the map is moved under them.
import type { Session, Snapshot } from "../../core/src/model.ts";
import { COMPARISON_QUERY, type ComparisonLink, type ComparisonPane, type ComparisonTarget } from "./comparison-bridge.ts";
import { startCarry } from "./drag.ts";
import { onScreen, type Place, type Standing, type Talks } from "./shown.ts";
import { act, branchWords, CLIENT, colorOf, el, h, ICON, keepBasket, many, owner, projectOf, projName, state, stateWord } from "./state.ts";
import { mine } from "./tree.ts";
import { touring } from "./tour.ts";

/** At most how many windows stand at once: each is a whole chat, with its own stream. */
export const MOST_APART = 4;
const SIZE = { minW: 340, minH: 260 };
/** The address says so to the chat inside: its session is named by the window, and it keeps to the talk. */
export const APART_QUERY = "apart";

/** How large a window opens: as large as the last one was made by hand, or a size a talk reads well at. */
function sizeNow(): { w: number; h: number } {
  const most = { w: window.innerWidth - 24, h: window.innerHeight - 68 };
  let kept: { w?: unknown; h?: unknown } = {};
  try {
    kept = JSON.parse(localStorage.getItem("cf-apart-size") ?? "{}") ?? {};
  } catch { /* storage may be shut off, or hold something else */ }
  const w = typeof kept.w === "number" ? kept.w : 480;
  const h = typeof kept.h === "number" ? kept.h : Math.max(520, Math.min(720, Math.round(window.innerHeight * 0.74)));
  return { w: Math.max(SIZE.minW, Math.min(most.w, w)), h: Math.max(SIZE.minH, Math.min(most.h, h)) };
}
function keepSize(box: HTMLElement) {
  try {
    localStorage.setItem("cf-apart-size", JSON.stringify({ w: box.offsetWidth, h: box.offsetHeight }));
  } catch { /* the size then lasts for this window only */ }
}

/** A place as a window's style says it, and read back from there. */
const styled = (at: Place) => ({ left: at.x + "px", top: at.y + "px", width: at.w + "px", height: at.h + "px" });
const placeOf = (style: { left: string; top: string; width: string; height: string }): Place => ({ x: parseFloat(style.left), y: parseFloat(style.top), w: parseFloat(style.width), h: parseFloat(style.height) });

/** What a session is at, in a word, for the head of its window. Nothing to say of one that rests. */
const wordOf = (session: Session) => (session.activity === "running" || session.failed ? stateWord(session) : "");

interface Apart {
  id: string;
  box: HTMLElement;
  name: HTMLElement;
  mark: HTMLElement;
  word: HTMLElement;
  /** Where it stood and how large it was before the windows were stood side by side (spread), to go back to. */
  before?: ReturnType<typeof styled>;
  /** The button of its head that stands the windows side by side. */
  side: HTMLButtonElement;
  /** Put or sized by hand: it stays where the hand left it, whatever is done with the others. */
  byHand?: boolean;
  frame: HTMLIFrameElement;
  line: SVGLineElement;
  pane?: ComparisonPane;
  /** What to show once its chat is there to show it. */
  pending?: ComparisonTarget;
  sent?: Snapshot | null;
  theme?: string;
}

const aparts: Apart[] = [];
let lines: SVGSVGElement | undefined;
let ticking = 0;
/** The windows are stood side by side over the map (spread): one opened now joins them, one shut leaves the rest its room. */
let spreadOn = false;
// The windows and the page's own talk (when it floats over the map) lie over each other in the order they were last
// touched, between the map's own layers and the box that jumps to a session (style.css #jump-veil, 25).
const LOWEST = 13;
const HIGHEST = 24;
let front = LOWEST;

const ICONS = {
  find: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="10" cy="10" r="5.5"/><path d="M10 2.5v3M10 14.5v3M2.5 10h3M14.5 10h3"/></svg>',
  side: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><rect x="2.5" y="3.5" width="15" height="13" rx="2.5"/><path d="M7.5 3.5v13M12.5 3.5v13"/></svg>',
  main: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><rect x="2.5" y="3.5" width="15" height="13" rx="2.5"/><path d="M12.5 3.5v13"/></svg>',
};

/** Whether a session is open in a window of its own. */
export const isApart = (id: string) => aparts.some((one) => one.id === id);
export const apartCount = () => aparts.length;
/** Whether windows of their own can be opened now. (The tour, a record looked at alone and a narrow screen keep to one talk.) */
export const canApart = () => !touring() && !state.alone && !state.bundle && !state.embedded && window.innerWidth > 900;

/** Bring a window, or the page's own talk, over the others. */
function lift(box: HTMLElement) {
  if (front >= HIGHEST) {
    // (out of room above: the order they lie in is kept, from the bottom up again)
    const chat = el<HTMLElement>("chat");
    const all = [...aparts.map((one) => one.box), ...(chat.style.zIndex ? [chat] : [])].sort((one, other) => Number(one.style.zIndex) - Number(other.style.zIndex));
    front = LOWEST;
    for (const each of all) each.style.zIndex = String((front += 1));
  }
  front += 1;
  box.style.zIndex = String(front);
}
/** The windows that stand side by side, from the left. */
const rowOf = () => (spreadOn ? aparts.filter((each) => each.before && !each.byHand).sort((a, b) => a.box.offsetLeft - b.box.offsetLeft) : []);
/** Stood side by side on a map too narrow for them all, the windows lie partly over each other: the nearer one is to
 *  the window `one`, the higher it lies, so that each of them still shows a strip of itself to be pressed by. They
 *  change places among themselves only: what lies over the row, a window put there by hand or the page's own talk,
 *  stays where it lies. false: `one` is not of the row. */
function reorder(one: Apart): boolean {
  const row = rowOf();
  const at = row.indexOf(one);
  if (at < 0) return false;
  const places = row.map((each) => Number(each.box.style.zIndex)).sort((a, b) => a - b);
  [...row].sort((a, b) => Math.abs(row.indexOf(b) - at) - Math.abs(row.indexOf(a) - at)).forEach((each, place) => { each.box.style.zIndex = String(places[place]); });
  return true;
}
function raise(one: Apart) {
  reorder(one);
  lift(one.box);
}
/** The page's own talk comes over the windows when it is opened on another session, or pressed. With no window
 *  standing it lies where the page puts it. */
let chatShown = "";
/** What the talk showed when the first window came is known: it is lifted for what it shows after that. */
let chatKnown = false;
function chatOrder() {
  const chat = el<HTMLElement>("chat");
  if (!aparts.length) {
    chat.style.zIndex = "";
    chatShown = "";
    chatKnown = false;
    return;
  }
  const shown = chat.hidden || chat.classList.contains("minimized") ? "" : state.open ?? (state.fresh ? "new" : state.trace ? "trace" : state.edge ? "edge" : "");
  if (!chatKnown) {
    // (the first window is opened over the talk that was there, not under it)
    chatKnown = true;
    chatShown = shown;
  }
  if (shown && shown !== chatShown) lift(chat);
  // (windows stood side by side make room for the talk when it comes, and take the room back when it goes)
  if (spreadOn && Boolean(shown) !== Boolean(chatShown)) {
    requestAnimationFrame(() => {
      if (!spreadOn) return;
      layout();
      restack();
    });
  }
  chatShown = shown;
  if (!chat.dataset.lifts) {
    chat.dataset.lifts = "1";
    chat.addEventListener("pointerdown", () => { if (aparts.length) lift(chat); }, true);
  }
}

/** Where a new window goes: where it covers least of the windows that are already there and of the page's own talk,
 *  and of those places the one nearest its session's tile. The places tried are the sides of the tile and a row of
 *  places across the map, a window apart. With no place that is half free, a step down and across from the last. */
function placeFor(id: string, size: { w: number; h: number }): { x: number; y: number; over: number } {
  const tile = document.querySelector<HTMLElement>('#world .tile[data-id="' + CSS.escape(owner(id)?.id ?? id) + '"]')?.getBoundingClientRect();
  const stage = el<HTMLElement>("main").getBoundingClientRect();
  const fit = (x: number, y: number) => ({ x: Math.max(stage.left + 8, Math.min(window.innerWidth - size.w - 12, x)), y: Math.max(56, Math.min(window.innerHeight - size.h - 12, y)) });
  const chat = el<HTMLElement>("chat");
  const taken = [...aparts.map((one) => one.box.getBoundingClientRect()), ...(chat.hidden || chat.classList.contains("minimized") ? [] : [chat.getBoundingClientRect()])].filter((box) => box.width > 0);
  /** How much of a window put there would lie over what stands, as a share of it. */
  const covered = (at: { x: number; y: number }) => Math.max(0, ...taken.map((box) => {
    const wide = Math.min(at.x + size.w, box.right) - Math.max(at.x, box.left);
    const tall = Math.min(at.y + size.h, box.bottom) - Math.max(at.y, box.top);
    return wide > 0 && tall > 0 ? (wide * tall) / (size.w * size.h) : 0;
  }));
  const step = fit(stage.left + 24 + aparts.length * 40, stage.top + 64 + aparts.length * 40);
  const seen = tile && tile.width > 0 ? tile : undefined;
  const places: { x: number; y: number }[] = [];
  if (seen) {
    const y = seen.top + seen.height / 2 - 120;
    // (a side with no room for the window across is none: kept on the screen there, the window would lie on the tile)
    for (const [x, top] of [[seen.right + 28, y], [seen.left - 28 - size.w, y]]) {
      const at = fit(x, top);
      if (Math.abs(at.x - x) < 40) places.push(at);
    }
  }
  for (let x = stage.left + 8; x + size.w <= window.innerWidth - 8; x += size.w + 12) places.push(fit(x, 56));
  places.push(fit(window.innerWidth - size.w - 12, 56));
  const far = (at: { x: number; y: number }) => (seen ? Math.hypot(at.x + size.w / 2 - (seen.left + seen.width / 2), at.y + size.h / 2 - (seen.top + seen.height / 2)) : at.x);
  const onTile = (at: { x: number; y: number }) => Boolean(seen && at.x < seen.right && at.x + size.w > seen.left && at.y < seen.bottom && at.y + size.h > seen.top);
  const best = places.map((at) => ({ at, over: covered(at), cost: Math.round(covered(at) * 20) + (onTile(at) ? 2 : 0) + far(at) / 4000 })).sort((one, other) => one.cost - other.cost)[0];
  const at = best && best.over < 0.5 ? best.at : covered(step) < 0.9 ? step : fit(step.x + 60, step.y + 20);
  return { ...at, over: covered(at) };
}

/** Move or resize a window with the pointer. The frames let the pointer through meanwhile, or the one under it
 *  would take the pointer's moves for itself. */
function drag(one: Apart, event: PointerEvent, size: boolean) {
  if (event.button !== 0 || (!size && (event.target as Element).closest("button"))) return;
  event.preventDefault();
  raise(one);
  const from = { x: event.clientX, y: event.clientY, left: one.box.offsetLeft, top: one.box.offsetTop, w: one.box.offsetWidth, h: one.box.offsetHeight };
  document.body.classList.add("win-moving");
  let moved = false;
  const move = (at: PointerEvent) => {
    const dx = at.clientX - from.x;
    const dy = at.clientY - from.y;
    if (!moved && Math.hypot(dx, dy) < 4) return; // (a press, not a drag)
    moved = true;
    if (size) {
      one.box.style.width = Math.max(SIZE.minW, Math.min(window.innerWidth - from.left - 8, from.w + dx)) + "px";
      one.box.style.height = Math.max(SIZE.minH, Math.min(window.innerHeight - from.top - 8, from.h + dy)) + "px";
    } else {
      one.box.style.left = Math.max(8 - from.w + 80, Math.min(window.innerWidth - 80, from.left + dx)) + "px";
      one.box.style.top = Math.max(8, Math.min(window.innerHeight - 40, from.top + dy)) + "px";
    }
  };
  const end = () => {
    // (put or sized by hand, it stays as it is: it is no longer one of those stood side by side, and only a size
    // given by hand is the size the next window opens with)
    if (moved) {
      if (size && !one.before) keepSize(one.box);
      one.before = undefined;
      one.byHand = true;
      one.box.classList.remove("tall");
    }
    document.body.classList.remove("win-moving");
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);
}

function button(icon: string, title: string, press: () => void): HTMLButtonElement {
  const made = h("button", "icon win-apart-btn");
  made.type = "button";
  made.innerHTML = icon;
  made.title = title;
  made.setAttribute("aria-label", title);
  made.onclick = press;
  return made;
}

/** Stand the windows side by side over the map, each as tall as the map, to read them like the columns of a chat
 *  app: one window alone gets a width a long answer reads well at, several share the width of the map (and lie
 *  partly over each other when the map is too narrow for them all). A window put somewhere by hand stays there.
 *  The page's own talk, when it stands at the right, keeps its place. */
function layout() {
  const stage = el<HTMLElement>("main").getBoundingClientRect();
  const chat = el<HTMLElement>("chat");
  const beside = chat.hidden || chat.classList.contains("minimized") ? undefined : chat.getBoundingClientRect();
  const right = beside && beside.width > 0 && beside.left > stage.left + 360 ? beside.left : Math.min(stage.right, window.innerWidth);
  const room = right - stage.left - 16;
  const order = aparts.filter((one) => !one.byHand).sort((one, other) => one.box.offsetLeft - other.box.offsetLeft);
  if (!order.length) return;
  const gap = 10;
  const width = Math.max(SIZE.minW, Math.min(680, Math.floor((room - gap * (order.length - 1)) / order.length)));
  // (too narrow for them all: each a step to the right of the one before, the last at the right edge)
  const step = order.length > 1 ? Math.min(width + gap, (room - width) / (order.length - 1)) : 0;
  const left = order.length === 1 ? Math.max(stage.left + 8, Math.min(right - 8 - width, order[0].box.offsetLeft)) : stage.left + 8;
  order.forEach((one, at) => {
    const box = one.box;
    box.classList.remove("rolled");
    one.before ??= { left: box.style.left, top: box.style.top, width: box.style.width, height: box.style.height };
    box.style.left = Math.round(left + at * step) + "px";
    box.style.top = "56px";
    box.style.width = width + "px";
    box.style.height = window.innerHeight - 56 - 12 + "px";
    box.classList.add("tall");
  });
}

/** Lay the windows that stand side by side over each other again after they were laid out, the one that lay highest
 *  staying highest: among themselves only, nothing is lifted over what is not of the row. */
function restack() {
  const top = rowOf().sort((a, b) => Number(b.box.style.zIndex) - Number(a.box.style.zIndex))[0];
  if (top) reorder(top);
}

/** Say on every window's button whether the windows are stood side by side. */
function markSpread() {
  for (const one of aparts) {
    one.side.classList.toggle("on", spreadOn);
    one.side.setAttribute("aria-pressed", String(spreadOn));
    one.side.title = spreadOn ? "나란히 편 창을 제자리로 (머리를 두 번 눌러도 됩니다)" : "창을 지도 높이로 나란히 펴기 (머리를 두 번 눌러도 됩니다)";
  }
}

/** Stand the windows side by side, or put each back where and how large it was. */
function spread() {
  spreadOn = !spreadOn;
  if (spreadOn) {
    for (const one of aparts) one.byHand = false; // (asked for by hand: all of them)
    layout();
    restack();
  } else {
    for (const one of aparts) {
      if (one.before) Object.assign(one.box.style, one.before);
      one.before = undefined;
      one.box.classList.remove("tall");
    }
  }
  markSpread();
}

/** Stand the windows side by side, if they do not yet. */
export function spreadAparts() { if (!spreadOn && aparts.length > 1) spread(); }

/** What a window's session is of, for the tip of its name: the head has room for the name alone. */
function about(session: Session): string {
  const of = many() ? projectOf(session.id) : undefined;
  return [session.title, [of ? projName(of) : "", session.orca ? "Orca 작업 ‘" + session.orca.name + "’" : "", session.worktree ? branchWords(session.worktree) : "", CLIENT[session.client], session.model ?? ""].filter(Boolean).join(" · ")].join("\n");
}

/** Put a window up for a session, over the others. */
function stand(id: string, pending: ComparisonTarget, at: Place): Apart {
  const box = h("section", "win-apart");
  box.dataset.apart = id;
  box.setAttribute("aria-label", "따로 뜨는 세션 창");
  const head = h("header", "win-apart-head");
  const name = h("b", "win-apart-name");
  const mark = h("i", "client-mark");
  const word = h("span", "win-apart-word");
  const frame = h("iframe", "win-apart-frame");
  frame.allow = "microphone"; // (words can be spoken into its box: dictate.ts)
  const url = new URL(location.pathname, location.origin);
  url.searchParams.set(COMPARISON_QUERY, "1");
  url.searchParams.set(APART_QUERY, "1");
  url.searchParams.set("theme", document.documentElement.dataset.theme === "dark" ? "dark" : "light");
  frame.src = url.href;
  const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
  const side = button(ICONS.side, "창을 지도 높이로 나란히 펴기 (머리를 두 번 눌러도 됩니다)", spread);
  const one: Apart = { id, box, name, mark, word, frame, line, side, pending };
  head.append(
    mark,
    name,
    word,
    side,
    button(ICONS.find, "지도에서 이 세션 찾기", () => act.panToSession(owner(id)?.id ?? id)),
    button(ICONS.main, "큰 창으로 옮기기", () => { closeApart(id); act.openChat(id); }),
    button(ICON.close, "창 닫기", () => closeApart(id)),
  );
  head.dataset.session = id;
  head.onpointerdown = (event) => drag(one, event, false);
  head.ondblclick = (event) => { if (!(event.target as Element).closest("button")) spread(); };
  head.onclick = (event) => { if (!(event.target as Element).closest("button")) box.classList.remove("rolled"); }; // (rolled up from inside with Esc)
  head.onpointerenter = () => act.hover(owner(id)?.id ?? id);
  head.onpointerleave = () => act.hover(null);
  const grip = h("i", "win-apart-grip");
  grip.onpointerdown = (event) => drag(one, event, true);
  box.append(head, frame, grip);
  box.addEventListener("pointerdown", () => raise(one), true);
  Object.assign(box.style, styled(at));
  if (!lines) {
    lines = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    lines.id = "win-lines";
    el<HTMLElement>("app").append(lines);
  }
  lines.append(line);
  el<HTMLElement>("app").append(box);
  aparts.push(one);
  raise(one);
  return one;
}

/** Open a session in a window of its own, or bring the one it has to the front. The page's own talk lets go of it:
 *  a session is spoken to in one place. false: no window could be opened for it. */
export function openApart(id: string, target: ComparisonTarget = { id }): boolean {
  if (!state.sessions.has(id) || !canApart()) return false;
  const there = aparts.find((one) => one.id === id);
  if (there) {
    showApart(target);
    return true;
  }
  if (aparts.length >= MOST_APART) return false;
  if (state.comparison && (state.comparison.pinned === id || state.comparison.beside === id)) return false; // it is one of the two side by side
  const view = state.open === id && !state.comparison ? { tab: state.tab } : undefined;
  if (state.open === id) act.closeChat();
  state.docked = state.docked.filter((docked) => docked !== id);
  state.on.add(owner(id)?.id ?? id);

  const size = sizeNow();
  const at = placeFor(id, size);
  const one = stand(id, { ...target, ...(view && !target.tab && !target.item ? { tab: view.tab === "terminal" ? "talk" : view.tab } : {}) }, { ...at, ...size });
  // With no free place for it the windows are stood side by side, so that none lies under another: unless one was
  // put somewhere by hand, which says the person arranges them. One opened while they stand so joins them.
  if (spreadOn || (at.over >= 0.25 && aparts.length > 1 && !aparts.some((each) => each.byHand))) {
    spreadOn = true;
    layout();
    raise(one);
  }
  markSpread();
  act.render();
  if (!ticking) ticking = requestAnimationFrame(tie);
  return true;
}

/** The windows as they stand, for a page loaded again to stand them so (shown.ts). */
export function standing(): Pick<Talks, "aparts" | "under" | "spread"> {
  const height = (box: HTMLElement) => Number(box.style.zIndex);
  const chat = el<HTMLElement>("chat");
  const order = [...aparts].sort((one, other) => height(one.box) - height(other.box));
  return {
    aparts: order.map((one): Standing => ({
      id: one.id,
      side: (one.pane?.view()?.tab ?? one.pending?.tab) === "context" ? "context" : "talk",
      at: placeOf(one.box.style),
      ...(one.before ? { before: placeOf(one.before) } : {}),
      byHand: Boolean(one.byHand),
      rolled: one.box.classList.contains("rolled"),
    })),
    under: order.filter((one) => height(one.box) < height(chat)).length,
    spread: spreadOn,
  };
}

/** Stand the windows again as they stood before the page was loaded again, once the page's own talk is open. On a
 *  screen smaller than it was they are brought within reach. */
export function standAgain(was: Pick<Talks, "aparts" | "under" | "spread">) {
  if (!was.aparts.length || !canApart()) return;
  const screen = { w: window.innerWidth, h: window.innerHeight };
  const within = (at: Place) => onScreen(at, screen, { w: SIZE.minW, h: SIZE.minH });
  was.aparts.slice(0, MOST_APART).forEach((each, at) => {
    if (at && at === was.under) lift(el<HTMLElement>("chat"));
    const one = stand(each.id, { id: each.id, tab: each.side }, within(each.at));
    one.before = each.before && styled(within(each.before));
    one.byHand = each.byHand;
    one.box.classList.toggle("tall", Boolean(one.before));
    one.box.classList.toggle("rolled", each.rolled);
  });
  if (was.under >= aparts.length) lift(el<HTMLElement>("chat"));
  spreadOn = was.spread;
  markSpread();
  if (!ticking) ticking = requestAnimationFrame(tie);
}

/** Show something in a session's own window, when it has one. false: it has none. */
export function showApart(target: ComparisonTarget): boolean {
  const one = aparts.find((apart) => apart.id === target.id);
  if (!one) return false;
  one.box.classList.remove("rolled");
  raise(one);
  if (one.pane && state.sessions.has(one.id)) {
    if (target.item || target.span || target.tab) one.pane.show(target);
    one.pane.focus();
  } else one.pending = { ...one.pending, ...target };
  one.box.classList.remove("flash");
  void one.box.offsetWidth; // (so that the mark plays again)
  one.box.classList.add("flash");
  return true;
}

export function closeApart(id: string, quiet = false) {
  const at = aparts.findIndex((one) => one.id === id);
  if (at < 0) return;
  const [one] = aparts.splice(at, 1);
  one.pane?.clear(true);
  one.box.remove();
  one.line.remove();
  if (!aparts.length) spreadOn = false;
  else if (spreadOn) {
    // (the rest share the room it leaves)
    for (const each of aparts) if (each.before && !each.byHand) each.box.classList.remove("tall");
    layout();
    restack();
  }
  chatOrder();
  if (!quiet) act.render();
}

/** Bring the windows to what the page has read: the snapshot, the theme, each session's name and colour. A window
 *  whose session is no longer among the page's is closed. */
export function syncAparts() {
  chatOrder();
  if (!aparts.length) return;
  if (!canApart()) {
    for (const one of [...aparts]) closeApart(one.id, true);
    return;
  }
  const theme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  for (const one of [...aparts]) {
    const session = state.sessions.get(one.id);
    if (!session) {
      if (state.snap) closeApart(one.id, true);
      continue;
    }
    one.box.style.setProperty("--c", colorOf(owner(one.id)?.id ?? one.id));
    one.line.style.stroke = colorOf(owner(one.id)?.id ?? one.id);
    one.box.classList.toggle("running", session.activity === "running");
    one.box.classList.toggle("needs", mine(session));
    if (one.name.textContent !== session.title) one.name.textContent = session.title;
    one.name.title = about(session);
    one.mark.className = "client-mark " + session.client;
    const word = wordOf(session);
    if (one.word.textContent !== word) one.word.textContent = word;
    one.word.hidden = !word;
    one.frame.title = session.title;
    if (!one.pane || !state.snap) continue;
    if (one.sent !== state.snap || one.theme !== theme) {
      one.sent = state.snap;
      one.theme = theme;
      one.pane.update(state.snap, state.projects, theme);
    }
    if (one.pending) {
      one.pane.show(one.pending);
      one.pending = undefined;
    }
  }
}

/** Each window's line to its session's tile, kept up while there are windows: from the middle of the tile to the
 *  nearest place on the window's edge. No line while the tile is under the window, or not on the map. */
function tie() {
  ticking = 0;
  if (!aparts.length) return;
  for (const one of aparts) {
    const tile = document.querySelector<HTMLElement>('#world .tile[data-id="' + CSS.escape(owner(one.id)?.id ?? one.id) + '"]')?.getBoundingClientRect();
    const box = one.box.getBoundingClientRect();
    const stage = el<HTMLElement>("main").getBoundingClientRect();
    const x = tile ? tile.left + tile.width / 2 : 0;
    const y = tile ? tile.top + tile.height / 2 : 0;
    const seen = tile && tile.width > 0 && x > stage.left && x < stage.right && y > stage.top && y < stage.bottom && !(x > box.left && x < box.right && y > box.top && y < box.bottom);
    one.line.style.display = seen ? "" : "none";
    if (!seen) continue;
    one.line.setAttribute("x1", String(x));
    one.line.setAttribute("y1", String(y));
    one.line.setAttribute("x2", String(Math.max(box.left, Math.min(box.right, x))));
    one.line.setAttribute("y2", String(Math.max(box.top, Math.min(box.bottom, y))));
  }
  ticking = requestAnimationFrame(tie);
}

/** A frame's chat says it is there. undefined: the frame is none of these windows'. */
export function connectApart(source: Window, pane: ComparisonPane, dock: (slot: number) => void): ComparisonLink | undefined {
  const one = aparts.find((apart) => apart.frame.contentWindow === source);
  if (!one) return undefined;
  one.pane = pane;
  one.sent = null;
  one.pending ??= { id: one.id };
  queueMicrotask(syncAparts);
  const here = () => aparts.includes(one);
  return {
    basket: { get: () => state.basket, set: (pieces) => { state.basket = pieces; }, keep: keepBasket },
    drafts: state.drafts,
    untaken: state.untaken,
    otherSession: () => null,
    focus: () => { if (here()) raise(one); },
    minimize: () => {
      if (!here()) return;
      one.pane?.hush(); // (its box is out of sight: nothing is listened for behind it)
      one.box.classList.add("rolled");
    },
    close: () => closeApart(one.id),
    open: (target) => {
      if (!here()) return;
      if (target.id === one.id) pane.show(target);
      else act.openChat(target.id, target.item, target.span, target.atTop);
    },
    openElsewhere: (project, { id, item, span }) => { if (here()) act.openElsewhere(project, id, item, span); },
    openNew: () => { if (here()) act.openNew(); },
    addProject: async (project) => here() && act.addProject(project),
    refresh: () => (here() ? act.refresh() : Promise.resolve()),
    hover: (id) => { if (here()) act.hover(id); },
    turnOn: (ids) => {
      if (!here()) return;
      for (const id of ids) state.on.add(id);
      act.render();
    },
    carry: (pieces) => {
      const carry = startCarry(pieces);
      const offset = () => one.frame.getBoundingClientRect();
      return {
        to(x, y) { const box = offset(); carry.to(box.left + x, box.top + y); },
        drop(x, y) { const box = offset(); carry.drop(box.left + x, box.top + y); },
        cancel() { carry.cancel(); },
      };
    },
    dock: (slot) => { if (here()) dock(slot); },
    nextWaiting: () => { if (here()) document.querySelector<HTMLButtonElement>("#hub-bar .hub-need:not(:disabled)")?.click(); },
    trace: (piece, text) => { if (here()) act.openTrace(piece, text); },
  };
}
