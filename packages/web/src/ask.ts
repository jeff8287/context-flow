// A small window over the page that asks for some words before something is done: a name for a session, or what is to
// be said to several of them. One at a time. Esc, or a press beside it, shuts it with nothing done.
import { h } from "./state.ts";

let shown: { veil: HTMLElement; before: HTMLElement | null } | null = null;
export const asking = () => shown !== null;
export function closeAsk(): boolean {
  if (!shown) return false;
  const { veil, before } = shown;
  shown = null;
  veil.remove();
  if (before?.isConnected) before.focus({ preventScroll: true });
  return true;
}

/** Ask. body: what stands between the head and the buttons, the box to write in among it. go: the button that does
 *  it; done: says what stands in the way, or nothing when it was done. The window stays while done has not answered.
 *  sends: Enter in a box of several lines does not go, ⌘Enter does. */
export function ask(title: string, body: HTMLElement[], go: string, done: () => Promise<string | void> | string | void): HTMLButtonElement {
  closeAsk();
  const before = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  const veil = h("div");
  veil.id = "ask-veil";
  veil.tabIndex = -1; // a press on its words leaves the keys with it, not with the page behind
  const box = h("form");
  box.id = "ask";
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-label", title);
  const wrong = h("p", "ask-wrong");
  wrong.setAttribute("role", "alert");
  wrong.hidden = true;
  const foot = h("div", "ask-foot");
  const no = h("button", "chip-btn", "취소");
  no.type = "button";
  no.onclick = () => closeAsk();
  const yes = h("button", "ask-go", go);
  yes.type = "submit";
  foot.append(no, yes);
  box.append(h("b", "ask-title", title), ...body, wrong, foot);
  let busy = false;
  box.onsubmit = async (event) => {
    event.preventDefault();
    if (busy || yes.disabled) return;
    busy = true;
    yes.classList.add("busy");
    let trouble: string | void;
    try {
      trouble = await done();
    } catch (error) {
      trouble = (error as Error).message;
    }
    busy = false;
    yes.classList.remove("busy");
    if (!trouble) { if (shown?.veil === veil) closeAsk(); return; }
    wrong.textContent = trouble;
    wrong.hidden = false;
  };
  veil.onpointerdown = (event) => { if (event.target === veil && !busy) { event.preventDefault(); closeAsk(); } };
  veil.onkeydown = (event) => {
    event.stopPropagation(); // the page behind has its own keys
    if (event.isComposing) return; // a Korean word still being put together
    if (event.key === "Escape" && !busy) closeAsk();
    else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); box.requestSubmit(); }
    else if (event.key === "Tab") {
      // the keys stay in the window
      const all = [...box.querySelectorAll<HTMLElement>("input, textarea, button")].filter((one) => !(one as HTMLButtonElement).disabled);
      const at = all.indexOf(document.activeElement as HTMLElement);
      if (event.shiftKey ? at <= 0 : at === all.length - 1) { event.preventDefault(); all[event.shiftKey ? all.length - 1 : 0]?.focus(); }
    }
  };
  veil.append(box);
  document.body.append(veil);
  shown = { veil, before };
  box.querySelector<HTMLElement>("input, textarea")?.focus();
  return yes;
}
