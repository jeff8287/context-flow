// Words spoken into the microphone, written into the box of a request. The browser turns the speech into words (the
// Web Speech API); nothing of it passes through this tool's server. Chrome sends the sound to Google to be turned
// into words, Safari to Apple: the button says so. Nothing is sent to the session by speaking: the words are put in
// the box where the caret was, and the person sends them.
import { h } from "./state.ts";

interface Heard { isFinal: boolean; 0: { transcript: string } }
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { resultIndex: number; results: ArrayLike<Heard> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

const MIC = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="7.5" y="2.5" width="5" height="9" rx="2.5"/><path d="M4.5 9.5a5.5 5.5 0 0 0 11 0M10 15v2.5"/></svg>';
const ASK = "말로 쓰기. 브라우저가 소리를 글로 바꿉니다 (Chrome은 Google, Safari는 Apple 서버를 거칩니다). 보내지는 않습니다";
const WHY: Record<string, string> = {
  "not-allowed": "마이크를 쓸 수 없습니다. 주소창의 사이트 설정에서 마이크를 허용해 주세요",
  "service-not-allowed": "이 브라우저에서는 받아쓰기가 꺼져 있습니다. macOS 받아쓰기(입력칸에서 🎤 키)를 쓰면 됩니다",
  "audio-capture": "마이크를 찾지 못했습니다",
  network: "이 브라우저는 말을 글로 바꾸는 서비스에 닿지 못했습니다. Chrome이나 Safari에서 열거나 macOS 받아쓰기(입력칸에서 🎤 키)를 쓰면 됩니다",
  "language-not-supported": "이 브라우저는 이 말을 받아쓰지 못합니다",
};

const maker = (): (new () => Recognition) | undefined => {
  const here = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return here.SpeechRecognition ?? here.webkitSpeechRecognition;
};

/** The one box being spoken into, of every chat on the page and in its windows: one microphone, one listener.
 *  stop(drop): end it; drop: what is heard after that is not written (the box is gone, or its words were sent). */
type Listening = { stop(drop?: boolean): void };
const shared = (): { now?: Listening } => {
  let top: Window = window;
  try {
    if (window.parent !== window && window.parent.location.origin === location.origin) top = window.parent;
  } catch { /* a page of another origin holds this one: it keeps to itself */ }
  return ((top as unknown as { contextFlowDictation?: { now?: Listening } }).contextFlowDictation ??= {});
};

/** The listening that goes into a box of this document (the page's chat, or the chat of one window), if any. */
let here: Listening | undefined;

/** End the listening that goes into a box of this document. The chat does it when the box that is spoken into goes
 *  away (another session is opened in its place, the chat is shut): no microphone stays open behind a box that is
 *  not there. A window's chat is another document, and its listening is its own. */
export function stopDictation() {
  here?.stop(true);
}
window.addEventListener("pagehide", stopDictation);

/** The tongue that is listened for: Korean, as the screen speaks, until the person says English (and back). The
 *  browser's own language says little of what is dictated to an agent. */
const TONGUES = [["ko-KR", "한국어"], ["en-US", "English"]] as const;
function tongue(): string {
  try {
    const kept = localStorage.getItem("cf-dictate-lang");
    if (TONGUES.some(([code]) => code === kept)) return kept!;
  } catch { /* storage may be shut off */ }
  return "ko-KR";
}

/** A button that takes words by voice into box, and the line under the box that says what goes on. The button is
 *  there whether or not the browser can listen: where it cannot, a press says so and what to use instead. */
export function dictation(box: HTMLTextAreaElement): { mic: HTMLButtonElement; note: HTMLElement; stop(drop?: boolean): void } {
  const mic = h("button", "mic");
  mic.type = "button";
  mic.innerHTML = MIC;
  mic.title = ASK;
  mic.setAttribute("aria-label", "말로 쓰기");
  mic.setAttribute("aria-pressed", "false");
  const note = h("div", "mic-note");
  note.hidden = true;
  note.setAttribute("role", "status");
  /** The listener, from its start until the browser says it has ended (after stop, the last words still come). */
  let rec: Recognition | undefined;
  /** It was asked to end: the button is off, and what still comes is written unless it is to be dropped. */
  let ending = false;
  let dropped = false;
  /** The tongue to begin listening in again once the listener that is ending has ended. */
  let restart = "";
  let fading = 0;
  const say = (kind: "listening" | "error" | "", text: string) => {
    window.clearTimeout(fading);
    note.dataset.kind = kind;
    note.textContent = text;
    note.hidden = !text;
    if (kind === "error") fading = window.setTimeout(() => { note.hidden = true; }, 7000);
  };
  const off = () => {
    mic.classList.remove("on");
    mic.setAttribute("aria-pressed", "false");
    mic.title = ASK;
    if (note.dataset.kind === "listening") say("", "");
    window.removeEventListener("keydown", escape, true);
  };
  const ended = () => {
    rec = undefined;
    const all = shared();
    if (all.now === mine) all.now = undefined;
    if (here === mine) here = undefined;
    off();
  };
  const stop = (drop = false) => {
    const going = rec;
    if (!going) return;
    dropped ||= drop;
    if (drop) restart = ""; // (not begun again in another tongue either)
    if (ending && !drop) return;
    ending = true;
    off();
    try {
      if (drop) going.abort();
      else going.stop(); // (what it has heard and not yet said still comes, and then its end)
    } catch {
      ended();
    }
  };
  const mine: Listening = { stop };
  // Esc ends the listening wherever the caret is, before it shuts or folds the chat
  const escape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !rec || ending) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    stop();
  };
  const listening = (lang: string) => {
    say("listening", "");
    const other = TONGUES.find(([code]) => code !== lang)!;
    const swap = h("button", "", other[1] + "로 듣기");
    swap.type = "button";
    swap.onclick = () => {
      try {
        localStorage.setItem("cf-dictate-lang", other[0]);
      } catch { /* the choice then lasts for this listening only */ }
      stop();
      restart = other[0];
    };
    note.append("듣는 중 (" + TONGUES.find(([code]) => code === lang)![1] + ") · 말이 입력칸에 적힙니다 · 마이크나 Esc로 끝냅니다 ", swap);
    note.hidden = false;
  };
  const begin = (lang: string) => {
    const Rec = maker();
    if (!Rec) return say("error", "이 브라우저는 받아쓰기를 하지 못합니다. Chrome이나 Safari에서 열거나 macOS 받아쓰기(입력칸에서 🎤 키)를 쓰면 됩니다");
    if (box.disabled || !box.isConnected) return;
    try {
      shared().now?.stop();
    } catch { /* the window that held it is gone, and its listener with it */ }
    const made = new Rec();
    made.lang = lang;
    made.continuous = true;
    made.interimResults = true;
    // The words go where the caret was when the speaking began; what was after it stays after them. Every result
    // lays the words out again from what was heard since then (some browsers tell all of it again each time).
    let before = "";
    let after = "";
    let gap = "";
    /** The results from this one on are written: those before it were written and then changed by hand. */
    let from = 0;
    let count = 0;
    let wrote = box.value;
    /** The first result that was not finished at the last hearing (as many as were heard, when all were), and what
     *  those unfinished ones said then: the phrase still being said. */
    let open = 0;
    let saying = "";
    /** Of the results written from `from` on, the words that were written already before a change by hand: only
     *  what is heard of that phrase beyond them is written now. */
    let had = "";
    const anchor = () => {
      const at = box.selectionStart ?? box.value.length;
      before = box.value.slice(0, at);
      after = box.value.slice(box.selectionEnd ?? at);
      gap = before && !/\s$/.test(before) ? " " : "";
    };
    anchor();
    // What the person types or corrects while it listens is theirs: the words heard so far stay as they now stand,
    // and what is heard next goes where the caret now is.
    const typed = () => {
      if (rec !== made || box.value === wrote) return;
      wrote = box.value; // (what stands now is what was written: taken back by hand, it stays taken back)
      // (a phrase that is still being said goes on being written, from where it was heard to)
      from = open;
      had = saying;
      anchor();
    };
    box.addEventListener("input", typed);
    made.onresult = (event) => {
      if (rec !== made || dropped) return;
      if (!box.isConnected || !box.getClientRects().length) return stop(true); // (gone, or folded out of sight)
      count = event.results.length;
      open = count;
      for (let i = count - 1; i >= 0 && !event.results[i].isFinal; i -= 1) open = i;
      saying = "";
      for (let i = open; i < count; i += 1) saying += event.results[i][0].transcript;
      let spoken = "";
      for (let i = from; i < count; i += 1) spoken += event.results[i][0].transcript;
      // as much of it as was written before a change by hand is passed over
      let same = 0;
      while (same < had.length && same < spoken.length && had[same] === spoken[same]) same += 1;
      // (heard otherwise now from its start: as many words as were written are passed over, not the same letters)
      if (same < had.length && had.trim()) spoken = spoken.trim().split(/\s+/).slice(had.trim().split(/\s+/).length).join(" ");
      else spoken = spoken.slice(same);
      spoken = spoken.replace(/^\s+/, "");
      wrote = before + (spoken ? gap + spoken : "") + after;
      box.value = wrote;
      const caret = box.value.length - after.length;
      box.setSelectionRange(caret, caret);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    };
    made.onerror = (event) => {
      if (rec !== made) return;
      const why = WHY[event.error];
      if (why) say("error", why);
    };
    made.onend = () => {
      box.removeEventListener("input", typed);
      if (rec !== made) return;
      ended();
      const again = dropped ? "" : restart;
      restart = "";
      if (again && box.isConnected) begin(again);
    };
    try {
      made.start();
    } catch {
      box.removeEventListener("input", typed);
      return say("error", "받아쓰기를 시작하지 못했습니다");
    }
    rec = made;
    ending = false;
    dropped = false;
    shared().now = mine;
    here = mine;
    mic.classList.add("on");
    mic.setAttribute("aria-pressed", "true");
    mic.title = "듣는 중. 누르면 끝냅니다 (Esc)";
    listening(lang);
    window.addEventListener("keydown", escape, true);
    box.focus();
  };
  mic.onclick = () => {
    if (rec && !ending) return stop();
    if (rec) return; // (ending: its last words are still coming)
    begin(tongue());
  };
  return { mic, note, stop };
}
