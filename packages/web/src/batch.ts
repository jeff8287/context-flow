// The same thing said to several sessions, from the press to the end of it: a card that lists who it went to and what
// became of it with each. The sessions may be of projects that are not on the map, and what waits for a turn to end may
// go much later: what is known of them is what the server says became of what was said (core sent.ts).
import { hear, standing, summaryParts, type One, type Standing } from "./said.ts";
import { act, colorOf, el, h, state } from "./state.ts";

interface Batch {
  text: string;
  all: One[];
  /** Say it again to these. gone: called once it is really said again: another card follows it from then on. */
  again: (to: One[], gone: () => void) => void;
  /** It was shut with some left that did not get it. */
  left: () => void;
  parts: Parts;
  lines: Map<One, Line>;
  /** Whether each of them is listed, or only how many stand how. */
  open: boolean;
  /** It was folded or opened by hand: it is not folded by itself any more. */
  hand: boolean;
  /** It was shut before all of it was over: it comes back if one of them turns out not to have taken it. */
  shut: boolean;
  /** How it stood when it was last drawn, and how many of them had come to nothing. */
  view: string;
  bad: number;
  /** The timer that folds it once all are under way, or puts it away once all have ended well. */
  timer: number;
}
interface Parts { box: HTMLElement; head: HTMLButtonElement; title: HTMLElement; how: HTMLElement; says: HTMLElement; list: HTMLElement; more: HTMLButtonElement }
interface Line { line: HTMLElement; word: HTMLElement; why: HTMLElement }
const batches = new Set<Batch>();
const SEEN = 12_000; // as long as any card stands once it is seen

/** Whether a card here already says how it goes with this very thing said to the session. */
export const inBatch = (session: string, id: string | undefined) => id !== undefined && [...batches].some((batch) => !batch.shut && batch.all.some((one) => one.session.id === session && (one.id === undefined ? !one.refused : one.id === id)));

export function startBatch(text: string, all: One[], then: Pick<Batch, "again" | "left">): { drawn: () => void } {
  const batch: Batch = { text, all, ...then, parts: made(), lines: new Map(), open: true, hand: false, shut: false, view: "", bad: 0, timer: 0 };
  const { box, head, more } = batch.parts;
  head.title = text;
  head.onclick = () => { batch.open = !batch.open; batch.hand = true; draw(batch); };
  box.querySelector<HTMLButtonElement>(".batch-shut")!.onclick = () => {
    const stands = standings(batch);
    if (stands.some((one) => one.again) && !sending(batch)) batch.left();
    else if (!stands.every((one) => one.over)) { // (one may be refused yet, or fail before it answers)
      window.clearTimeout(batch.timer);
      batch.shut = true;
      box.remove();
      return;
    }
    away(batch);
  };
  more.onclick = () => {
    const those = batch.all.filter((one) => standing(one, true).again);
    batch.again(those, () => {
      batch.all = batch.all.filter((one) => !those.includes(one));
      if (batch.all.length) draw(batch);
      else away(batch);
    });
  };
  batches.add(batch);
  el<HTMLElement>("toasts").prepend(box);
  draw(batch);
  return {
    drawn: () => {
      for (const one of batch.all) hear(one, state.sent);
      show(batch);
    },
  };
}

/** What became of what was said has changed: the cards that tell of it are drawn again. */
export function hearBatches(): void {
  for (const batch of batches) {
    for (const one of batch.all) hear(one, state.sent);
    show(batch);
  }
}

/** Draw it, if it is there to be seen. One that was shut is there again once words of it are left that got to nobody,
 *  and is let go once there can be none. */
function show(batch: Batch) {
  if (batch.shut && !sending(batch)) {
    const stands = standings(batch);
    if (stands.some((one) => one.again)) {
      batch.shut = false;
      batch.open = true;
      batch.view = "";
      el<HTMLElement>("toasts").prepend(batch.parts.box);
    } else if (stands.every((one) => one.over)) away(batch);
  }
  if (!batch.shut) draw(batch);
}

const sending = (batch: Batch) => batch.all.some((one) => !one.id && !one.refused);
const standings = (batch: Batch) => batch.all.map((one) => standing(one, state.sent !== null));

function away(batch: Batch) {
  window.clearTimeout(batch.timer);
  batches.delete(batch);
  batch.parts.box.remove();
}

function made(): Parts {
  const box = h("div", "toast batch");
  const head = h("button", "batch-head");
  head.type = "button";
  const title = h("b");
  const how = h("span", "batch-how");
  head.append(title, how);
  const close = h("button", "batch-shut", "×");
  close.type = "button";
  close.title = "닫기. 보낸 말은 그대로 갑니다";
  close.setAttribute("aria-label", "닫기");
  const says = h("p", "batch-says"); // (heard, not seen: only how many stand how, not the whole list at every change)
  says.setAttribute("role", "status");
  const list = h("ul", "batch-list");
  const more = h("button", "toast-act");
  more.type = "button";
  box.append(head, close, says, list, more);
  return { box, head, title, how, says, list, more };
}

function lineOf(one: One): Line {
  const line = h("li");
  const go = h("button");
  go.type = "button";
  const word = h("span");
  go.append(h("i", "client-mark " + one.session.client), h("b", "", one.session.title), word);
  go.title = "누르면 이 세션의 대화를 엽니다";
  go.onclick = () => (state.sessions.has(one.session.id) ? act.openChat(one.session.id) : act.openElsewhere(one.project, one.session.id));
  const why = h("p");
  line.append(go, why);
  return { line, word, why };
}

const put = (node: HTMLElement, text: string) => { if (node.textContent !== text) node.textContent = text; };

/** Say how it stands. What is there stays there and only its words change: a key's place, and how far the list was
 *  scrolled, are kept. */
function draw(batch: Batch) {
  const { all, lines, parts } = batch;
  const stands = standings(batch);
  const bad = stands.filter((one) => one.tone === "bad").length;
  if (bad > batch.bad) batch.open = true; // what went wrong is not left folded
  batch.bad = bad;
  put(parts.title, "세션 " + all.length + "개에 보낸 말");
  const pieces = summaryParts(stands);
  const howKey = JSON.stringify(pieces);
  if (parts.how.dataset.view !== howKey) {
    parts.how.dataset.view = howKey;
    const nodes: (HTMLElement | string)[] = [];
    pieces.forEach((part, index) => {
      if (index) nodes.push(" · ");
      nodes.push(h("span", part.bad ? "tone-bad" : "", part.text));
    });
    parts.how.replaceChildren(...nodes);
  }
  put(parts.says, parts.title.textContent + ": " + parts.how.textContent);
  parts.head.setAttribute("aria-expanded", String(batch.open));
  parts.list.hidden = !batch.open;
  for (const [one, { line }] of lines) if (!all.includes(one)) { line.remove(); lines.delete(one); }
  all.forEach((one, at) => {
    const { word, why, tone } = stands[at];
    let row = lines.get(one);
    if (!row) {
      row = lineOf(one);
      lines.set(one, row);
      parts.list.append(row.line);
    }
    if (state.on.has(one.session.id)) row.line.style.setProperty("--c", colorOf(one.session.id));
    else row.line.style.removeProperty("--c");
    row.word.className = tone ? "tone-" + tone : "";
    put(row.word, word);
    row.why.className = tone ? "tone-" + tone : "";
    row.why.hidden = !why;
    put(row.why, why ?? "");
  });
  const again = stands.filter((one) => one.again).length;
  parts.more.hidden = !again || sending(batch);
  put(parts.more, (again === all.length ? "" : again + "개에 ") + "다시 보내기…");
  const view = JSON.stringify([batch.open, batch.hand, stands]);
  if (view !== batch.view) rest(batch, stands);
  batch.view = view;
}

/** Once all are under way it is folded to a line, and once all have ended well it goes. What went wrong stays until it
 *  is shut. Its time runs only while it can be seen: after the person comes back to it, it begins anew. */
function rest(batch: Batch, stands: Standing[]) {
  window.clearTimeout(batch.timer);
  if (batch.bad || sending(batch)) return;
  const over = stands.every((one) => one.over);
  if (!over && (batch.hand || !batch.open)) return;
  let unseen = false;
  const pass = () => {
    if (document.visibilityState !== "visible" || !document.hasFocus() || batch.parts.box.matches(":hover, :focus-within")) {
      unseen = true;
      batch.timer = window.setTimeout(pass, 2000);
    } else if (unseen) {
      unseen = false;
      batch.timer = window.setTimeout(pass, SEEN);
    } else if (over) away(batch);
    else {
      batch.open = false;
      draw(batch);
    }
  };
  batch.timer = window.setTimeout(pass, SEEN);
}
