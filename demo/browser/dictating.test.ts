// Words spoken into a box (web/src/dictate.ts), with a listener of the test's own in the place of the browser's: where
// the words go, what stays of what is typed meanwhile, the other tongue, the ends of a listening, and that only one
// box is listened for. No microphone is opened: every page and frame is given the stand-in before its own script
// runs, and a test presses the button only after it has seen that the stand-in is what the page would start.
// What the browsers' own listeners do with a real voice is not tried here (#165).
import assert from "node:assert/strict";
import { HOLDING, SAID, eventually, onScreen, titleOf, type Screen } from "./screen.ts";

/** The stand-in: it hears what the test says it hears. state: new, on, or ended. window.mics: every one that was made
 *  in this page or frame, in order. window.micRefuses: the error the next one ends with as soon as it is started.
 *  window.noMic: the browser has no listener. */
const STAND_IN = `(() => {
  const made = (window.mics = []);
  class Listener {
    constructor() { this.lang = ""; this.continuous = false; this.interimResults = false; this.onresult = this.onerror = this.onend = null; this.state = "new"; made.push(this); }
    start() {
      this.state = "on";
      const refused = window.micRefuses;
      if (refused) setTimeout(() => { this.onerror?.({ error: refused }); this.end(); }, 0);
    }
    stop() { if (this.state === "on") setTimeout(() => this.end(), 0); }
    abort() { this.stop(); }
    end() { if (this.state === "ended") return; this.state = "ended"; this.onend?.(); }
    /** All it has heard since it began, as the browser tells it: each phrase with whether it is finished. */
    hear(phrases) { this.onresult?.({ resultIndex: 0, results: phrases.map(([transcript, isFinal]) => ({ isFinal, 0: { transcript } })) }); }
  }
  Listener.standIn = true;
  for (const name of ["SpeechRecognition", "webkitSpeechRecognition"]) Object.defineProperty(window, name, { configurable: true, get: () => (window.noMic ? undefined : Listener), set() {} });
})()`;

const BOX = ".composer textarea";
const MIC = ".composer .mic";
const NOTE = ".mic-note";
const FOLD = "#chat .win-controls .win-btn[title^='아래 독으로 최소화']";
/** The window a session has to itself, as an expression in the page: its document is another one. */
const WINDOW = `document.querySelector(".win-apart iframe").contentWindow`;
type Phrase = [string, boolean];

let given = false;
/** Opens the screen with the stand-in in every page and frame of it. */
async function open(screen: Screen) {
  if (!given) await screen.page.send("Page.addScriptToEvaluateOnNewDocument", { source: STAND_IN });
  given = true;
  await screen.open("seat-api");
}
/** What is asked of the page, or of the window of its own (where: WINDOW). */
const of = (screen: Screen, where = "window") => ({
  ask: <T>(expression: string) => screen.ask<T>(`((window) => { const document = window.document; return ${expression}; })(${where})`),
  /** No listener but the stand-in can be started there. */
  async safe() {
    assert.ok(await this.ask<boolean>("window.SpeechRecognition?.standIn === true && window.webkitSpeechRecognition?.standIn === true"), "the browser's own listener would be started");
  },
  box() { return this.ask<string>(`document.querySelector("${BOX}").value`); },
  note() { return this.ask<string>(`(() => { const note = document.querySelector("${NOTE}"); return note.hidden ? "" : note.innerText.replace(/\\s+/g, " ").trim(); })()`); },
  on() { return this.ask<boolean>(`document.querySelector("${MIC}").classList.contains("on")`); },
  /** The listeners made there so far: the tongue each listens for and how it stands. */
  mics() { return this.ask<string[]>("window.mics.map((one) => one.lang + ' ' + one.state)"); },
  hear(...phrases: Phrase[]) { return this.ask(`window.mics.at(-1).hear(${JSON.stringify(phrases)})`); },
});
/** Presses the microphone of the page's own chat, once it is sure what that starts. */
async function pressMic(screen: Screen) {
  await of(screen).safe();
  await screen.press("#chat " + MIC);
}
/** Types where the caret is, as a hand on the keys does while the listening goes on. */
async function typeIn(screen: Screen, words: string) {
  await screen.page.send("Input.insertText", { text: words });
  await screen.rest();
}

onScreen("words spoken go in where the caret was, are not written twice when they are told again, and leave what a hand typed meanwhile", async (screen) => {
  await open(screen);
  await screen.openTalk("docs");
  const chat = of(screen);
  await screen.write("#chat " + BOX, "먼저 쓴 말");
  await pressMic(screen);
  assert.deepEqual(await chat.mics(), ["ko-KR on"]);
  assert.ok(await chat.on());
  assert.match(await chat.note(), /^듣는 중 \(한국어\)/);
  await chat.hear(["좌석", false]);
  assert.equal(await chat.box(), "먼저 쓴 말 좌석");
  await chat.hear(["좌석 예약을", true], [" 막아 주세요", false]);
  await chat.hear(["좌석 예약을", true], [" 막아 주세요", false]); // (told again, all of it)
  assert.equal(await chat.box(), "먼저 쓴 말 좌석 예약을 막아 주세요");
  // a hand goes on after the words: the phrase still being said is not written over it, and the next goes after it
  await typeIn(screen, " (손으로 쓴 말)");
  await chat.hear(["좌석 예약을", true], [" 막아 주세요", true], [" 시험도 고쳐 주세요", false]);
  assert.equal(await chat.box(), "먼저 쓴 말 좌석 예약을 막아 주세요 (손으로 쓴 말) 시험도 고쳐 주세요");
  // nothing was sent by speaking
  assert.deepEqual(await screen.asked("/api/send"), []);
});

onScreen("the other tongue is listened for from the line under the box, and from then on; Esc ends the listening and leaves the talk open", async (screen) => {
  await open(screen);
  await screen.openTalk("docs");
  const chat = of(screen);
  await pressMic(screen);
  await screen.press("#chat " + NOTE + " button", { saying: "English로 듣기" });
  await eventually(async () => assert.deepEqual(await chat.mics(), ["ko-KR ended", "en-US on"]));
  assert.match(await chat.note(), /^듣는 중 \(English\)/);
  await chat.hear(["keep two reservations apart", true]);
  assert.equal(await chat.box(), "keep two reservations apart");
  await screen.key("Escape");
  await eventually(async () => assert.deepEqual(await chat.mics(), ["ko-KR ended", "en-US ended"]));
  assert.equal(await chat.on(), false);
  assert.equal(await chat.note(), "");
  assert.equal(await screen.says("#chat .chat-title h2"), titleOf("docs"), "Esc shut the talk as well");
  assert.equal(await screen.isThere("#chat.minimized"), false, "Esc folded the talk as well");
  assert.equal(await chat.box(), "keep two reservations apart");
  // the next listening is in the tongue that was chosen
  await pressMic(screen);
  assert.equal((await chat.mics()).at(-1), "en-US on");
});

onScreen("a listener that ends by itself leaves the words and the button off; the next one writes on from the caret", async (screen) => {
  await open(screen);
  await screen.openTalk("docs");
  const chat = of(screen);
  await pressMic(screen);
  await chat.hear(["오류 응답 절을 고쳐 주세요", true]);
  await chat.ask("window.mics.at(-1).end()"); // (as a browser does after a silence)
  assert.equal(await chat.on(), false);
  assert.equal(await chat.box(), "오류 응답 절을 고쳐 주세요");
  await pressMic(screen);
  assert.deepEqual(await chat.mics(), ["ko-KR ended", "ko-KR on"]);
  await chat.hear(["예시도 하나 넣어 주세요", true]);
  assert.equal(await chat.box(), "오류 응답 절을 고쳐 주세요 예시도 하나 넣어 주세요");
});

onScreen("the listening ends when its words are sent, when another talk takes the box's place and when the talk is folded away; what is heard after is not written", async (screen) => {
  await open(screen);
  await screen.openTalk("docs");
  const chat = of(screen);
  // sent
  await pressMic(screen);
  await chat.hear(["하는 일을 알려 주세요", true]);
  await screen.key("Enter", HOLDING.pick);
  await eventually(async () => assert.deepEqual(await chat.mics(), ["ko-KR ended"]));
  assert.equal((await screen.asked("/api/send")).length, 1);
  await chat.ask(`window.mics[0].hear([["하는 일을 알려 주세요", true], [" 뒤늦게 들린 말", true]])`);
  assert.equal(await chat.box(), "");
  // another talk
  await pressMic(screen);
  await screen.openTalk("ci");
  await eventually(async () => assert.deepEqual(await chat.mics(), ["ko-KR ended", "ko-KR ended"]));
  assert.equal(await chat.on(), false);
  await chat.ask(`window.mics[1].hear([["다른 대화에 들린 말", true]])`);
  assert.equal(await chat.box(), "");
  // folded away
  await pressMic(screen);
  await screen.press(FOLD);
  await eventually(async () => assert.deepEqual((await chat.mics()).at(-1), "ko-KR ended"));
});

onScreen("only one box is listened for: the microphone of a window of its own ends the listening in the page's talk", async (screen) => {
  await open(screen);
  await screen.fromMenuOfRow("ci", "따로 뜨는 창으로 열기");
  const apart = of(screen, WINDOW);
  await eventually(async () => assert.ok(await apart.ask<boolean>(`Boolean(document.querySelector("${SAID}"))`)));
  // (out of the way of the page's own talk)
  const head = await screen.spot(".win-apart-head .win-apart-name");
  await screen.drag(head, [head[0] + 150, head[1] + 40]);
  await screen.openTalk("docs");
  const chat = of(screen);
  await pressMic(screen);
  assert.deepEqual(await chat.mics(), ["ko-KR on"]);
  await apart.safe();
  const mic = await screen.ask<[number, number]>(`(() => {
    const frame = document.querySelector(".win-apart iframe").getBoundingClientRect();
    const one = ${WINDOW}.document.querySelector("${MIC}").getBoundingClientRect();
    return [frame.left + one.left + one.width / 2, frame.top + one.top + one.height / 2];
  })()`);
  await screen.press(mic);
  await eventually(async () => assert.deepEqual([await chat.mics(), await apart.mics()], [["ko-KR ended"], ["ko-KR on"]]));
  assert.deepEqual([await chat.on(), await apart.on()], [false, true]);
  await apart.hear(["캐시 키를 확인해 주세요", true]);
  assert.deepEqual([await chat.box(), await apart.box()], ["", "캐시 키를 확인해 주세요"]);
});

onScreen("a press says why nothing is listened for: the microphone is refused, or the browser has no listener", async (screen) => {
  await open(screen);
  await screen.openTalk("docs");
  const chat = of(screen);
  await chat.ask("(() => { window.micRefuses = 'not-allowed'; })()");
  await pressMic(screen);
  await eventually(async () => assert.match(await chat.note(), /^마이크를 쓸 수 없습니다/));
  assert.equal(await chat.on(), false);
  await chat.ask("(() => { window.micRefuses = ''; window.noMic = true; })()");
  assert.ok(await chat.ask<boolean>("window.SpeechRecognition === undefined && window.webkitSpeechRecognition === undefined"));
  await screen.press("#chat " + MIC);
  assert.match(await chat.note(), /^이 브라우저는 받아쓰기를 하지 못합니다/);
  assert.equal((await chat.mics()).length, 1, "a listener was made all the same");
});
