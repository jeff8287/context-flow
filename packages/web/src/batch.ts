// The same thing said to several sessions, from the press to the end of it: a card that lists who it went to and what
// became of it with each. The sessions may be of projects that are not on the map, and what waits for a turn to end may
// go much later: what is known of them is what the server says became of what was said (core sent.ts).
import { hear, standing, summary, type One } from "./said.ts";
import { act, colorOf, el, h, state } from "./state.ts";

interface Batch {
  text: string;
  all: One[];
  /** Say it again to these. */
  again: (to: One[]) => void;
  /** It was shut with some left that did not get it. */
  left: () => void;
  box: HTMLElement;
  /** Whether each of them is listed, or only how many stand how. */
  open: boolean;
  /** The timer that folds it once all are under way, or puts it away once all have ended well. */
  timer: number;
}
const batches = new Set<Batch>();
const SEEN = 12_000; // as long as any card stands once it is seen

/** Whether a card here already says how it goes with this session (and with this very thing said to it). */
export const inBatch = (session: string, id?: string) => [...batches].some((batch) => batch.all.some((one) => one.session.id === session && (one.id === undefined ? !one.refused : id === undefined || one.id === id)));

export function startBatch(text: string, all: One[], then: Pick<Batch, "again" | "left">): { drawn: () => void } {
  const box = h("div", "toast batch");
  const batch: Batch = { text, all, ...then, box, open: true, timer: 0 };
  batches.add(batch);
  el<HTMLElement>("toasts").prepend(box);
  box.setAttribute("role", "status");
  draw(batch);
  return { drawn: () => { for (const one of all) hear(one, state.sent); draw(batch); } };
}

/** What became of what was said has changed: the cards that tell of it are drawn again. */
export function hearBatches(): void {
  for (const batch of batches) {
    for (const one of batch.all) hear(one, state.sent);
    draw(batch);
  }
}

function shut(batch: Batch) {
  window.clearTimeout(batch.timer);
  batches.delete(batch);
  batch.box.remove();
}

function draw(batch: Batch) {
  const { box, all } = batch;
  const stands = all.map((one) => standing(one, state.sent !== null));
  const bad = stands.filter((one) => one.tone === "bad").length;
  const view = JSON.stringify([batch.open, stands]);
  if (box.dataset.view === view) return;
  const worse = bad > Number(box.dataset.bad ?? 0);
  box.dataset.view = view;
  box.dataset.bad = String(bad);
  if (worse) batch.open = true; // what went wrong is not left folded
  const head = h("button", "batch-head");
  head.type = "button";
  head.setAttribute("aria-expanded", String(batch.open));
  head.append(h("b", "", "세션 " + all.length + "개에 보낸 말"), h("span", bad ? "bad" : "", summary(stands)));
  head.title = batch.text;
  head.onclick = () => { batch.open = !batch.open; window.clearTimeout(batch.timer); batch.timer = -1; draw(batch); };
  const close = h("button", "batch-shut", "×");
  close.type = "button";
  close.title = "닫기. 보낸 말은 그대로 갑니다";
  close.setAttribute("aria-label", "닫기");
  close.onclick = () => { if (stands.some((one) => one.again)) batch.left(); shut(batch); };
  box.replaceChildren(head, close);
  if (batch.open) {
    const list = h("ul", "batch-list");
    all.forEach((one, at) => {
      const { word, why, tone } = stands[at];
      const line = h("li");
      const go = h("button", "");
      go.type = "button";
      if (state.on.has(one.session.id)) go.style.setProperty("--c", colorOf(one.session.id));
      go.append(h("i", "client-mark " + one.session.client), h("b", "", one.session.title), h("span", tone, word));
      go.title = "누르면 이 세션의 대화를 엽니다";
      go.onclick = () => (state.sessions.has(one.session.id) ? act.openChat(one.session.id) : act.openElsewhere(one.project, one.session.id));
      line.append(go);
      if (why) line.append(h("p", tone, why));
      list.append(line);
    });
    box.append(list);
  }
  const going = all.some((one) => !one.id && !one.refused); // (some are still being sent it)
  const again = all.filter((_, at) => stands[at].again);
  if (again.length && !going) {
    const more = h("button", "toast-act", (again.length === all.length ? "" : again.length + "개에 ") + "다시 보내기…");
    more.type = "button";
    more.onclick = () => { shut(batch); batch.again(again); };
    box.append(more);
  }
  // Once all are under way it is folded to a line, and once all have ended well it goes. What went wrong stays until it is shut.
  if (batch.timer > 0) window.clearTimeout(batch.timer);
  if (bad || going) return;
  const over = stands.every((one) => one.over);
  if (!over && (batch.timer < 0 || !batch.open)) return; // (folded already, or folded and opened by hand)
  batch.timer = window.setTimeout(function pass() {
    // (nobody is looking, or the pointer is on it: it waits)
    if (document.visibilityState !== "visible" || !document.hasFocus() || box.matches(":hover, :focus-within")) { batch.timer = window.setTimeout(pass, 2000); return; }
    if (over) return shut(batch);
    batch.timer = 0;
    batch.open = false;
    draw(batch);
  }, SEEN);
}
