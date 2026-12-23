// npm run demo:shots: takes the walk-through's pictures (docs/img) again, from the demo as the screen is now. It starts
// the demo on records of its own and goes through the steps of docs/DEMO.md in their order in a headless Chrome,
// pressing, typing and dragging as a person does, and writes a picture wherever the walk-through shows one. A step
// that does not come out as the walk-through says stops it, and a picture of where it stopped is left.
// Two pictures of USAGE.md are taken by hand, since a headless browser shows neither: the browser's window that asks
// to install the app (28-install.png) and the page shown while the server is off (29-server-off.png).
//   CONTEXT_FLOW_CHROME=<path>   the browser to drive, where it is not in one of the usual places
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findChrome, launch, sleep } from "./chrome.ts";
import type { Snapshot } from "../packages/core/src/model.ts";
import { assignColours, colourHistory, paint } from "../packages/core/src/session-colours.ts";

process.removeAllListeners("warning"); // node:sqlite still announces itself as experimental
// Records of its own, so that a demo running at the time is not disturbed. Outside the repository, in a folder every
// computer has: the steps of a session show whole paths, and the pictures are public. (Not in the system's temporary
// folder: the tool takes files there for scratch notes, not shared work.)
const home = join(process.platform === "darwin" ? "/Users/Shared" : "/var/tmp", "context-flow-shots");
// other people of this computer can write there too, and what is in the folder is erased before the first picture
const left = lstatSync(home, { throwIfNoEntry: false });
if (left && left.uid !== process.getuid?.()) quit("그림을 찍는 동안 쓸 폴더(" + home + ")를 다른 사용자가 이미 쓰고 있습니다. 그 폴더를 치운 뒤 다시 해 주세요.");
// and two of these at once, from two checkouts, would write into the same records and erase them under each other
const mark = home + ".pid";
const other = existsSync(mark) ? Number(readFileSync(mark, "utf8")) : 0;
if (other && runs(other)) quit("그림을 찍는 일이 이미 하나 돌고 있습니다(프로세스 " + other + "). 끝난 뒤 다시 해 주세요.");
writeFileSync(mark, String(process.pid));
process.on("exit", () => rmSync(mark, { force: true }));
process.env.CONTEXT_FLOW_DEMO_HOME = home; // read by world.ts when it is loaded, and by the stand-ins this starts
const { unfit } = await import("./make.ts");
const { stage } = await import("./stage.ts");
const { AGY_SESSION, GEMINI_APP_SESSION, GEMINI_SESSION, MODEL, OUTSIDE, PROJECTS, ROOT, SESSIONS } = await import("./world.ts");
const { serve } = await import("../packages/core/src/server.ts");

const SIZE = { width: 1440, height: 900 };
const OUT = join(ROOT, "docs", "img");
const dist = join(ROOT, "packages", "web", "dist");

function runs(pid: number): boolean {
  try { return process.kill(pid, 0); } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; } // (asks whether there is such a process, and sends it nothing)
}
function quit(why: string): never {
  console.error(why);
  process.exit(1);
}
if (!existsSync(join(dist, "index.html"))) quit("화면이 아직 빌드되지 않았습니다. npm run demo:shots 로 시작하거나 npm run build 를 먼저 돌려 주세요.");
const chrome = findChrome();
if (!chrome) quit("Chrome을 찾지 못했습니다. CONTEXT_FLOW_CHROME=<Chrome이나 Chromium 실행 파일의 경로> 로 알려 주세요.");
const unfitWhy = unfit();
if (unfitWhy) quit(unfitWhy);

await stage();
const served = serve(0, dist);
const at = "http://127.0.0.1:" + (await served.ready);
let browser: Awaited<ReturnType<typeof launch>>;
try {
  browser = await launch(chrome, SIZE);
} catch (error) {
  await served.close();
  rmSync(home, { recursive: true, force: true });
  quit("Chrome을 띄우지 못했습니다. " + (error as Error).message);
}
const { page, close } = browser;

// ---------- what is on the page ----------

const quoted = (words: string) => JSON.stringify(words);
const tile = (name: string) => "#world .tile[data-id=\"" + SESSIONS[name].id + "\"]";
/** The label of the line from one session to another. */
const line = (from: string, to: string) => "#world .pill[data-a=\"" + SESSIONS[from].id + "\"][data-b=\"" + SESSIONS[to].id + "\"]";
/** The first thing a selector finds whose words begin so (with no words, the first it finds). */
const first = (selector: string, words = "") => "[...document.querySelectorAll(" + quoted(selector) + ")].find((one) => one.textContent.trim().startsWith(" + quoted(words) + "))";
const showing = (title: string) => "document.querySelector('#chat .chat-title h2')?.textContent === " + quoted(title);
const talkSays = (words: string) => "(document.querySelector('#chat .talk')?.innerText ?? '').includes(" + quoted(words) + ")";
const tiles = () => page.eval<number>("document.querySelectorAll('#world .tile').length");
const waiting = "[...document.querySelectorAll('#world .pill')].some((one) => one.textContent.includes('대기'))";
const composer = "#chat .composer textarea";
/** The box of the model a session is carried on with (the foot also has one for where to send, and one for how hard to think). */
const modelBox = "#chat .composer-foot .model:not(.way, .effort) select";
const closer = "#chat .chat-head [title=\"닫기\"]";

// ---------- what a person does ----------

/** Presses a thing on the page. */
async function press(selector: string, words = "") {
  const found = await page.eval<boolean>("(() => { const one = " + first(selector, words) + "; one?.click(); return Boolean(one); })()");
  if (!found) throw new Error("화면에 없습니다: " + selector + (words ? " ‘" + words + "’" : ""));
  await sleep(300);
}
/** Types into a box, over whatever it had. */
async function write(selector: string, words: string) {
  await page.eval("(() => { const box = document.querySelector(" + quoted(selector) + "); box.focus(); box.select(); return true; })()");
  await page.type(words);
}
async function goto(projects: string, least: number) {
  await page.goto(at + "/?project=" + projects);
  await page.wait("document.querySelectorAll('#world .tile').length >= " + least, "지도가 그려지지 않았습니다: " + projects);
}
/** Presses a session's box in the list, which puts it on the map or takes it off. One that stands behind its
 *  project's fold is brought out first. */
async function box(id: string) {
  const row = "#list .row[data-id=\"" + id + "\"]";
  if (!(await page.eval<boolean>("document.querySelector(" + quoted(row) + ") !== null"))) {
    await page.eval("(() => { for (const one of document.querySelectorAll('#list .rest-fold[aria-expanded=false]')) one.click(); return true; })()");
    await sleep(200);
  }
  await press(row + " .sw");
}
/** Opens a session's talk from its tile, putting it on the map first if it is not there. */
async function open(name: string) {
  const title = SESSIONS[name].title;
  if (!(await page.eval<boolean>("document.querySelector(" + quoted(tile(name)) + ") !== null"))) await box(SESSIONS[name].id);
  await press(tile(name));
  await page.wait(showing(title) + " && document.querySelector('#chat .talk .msg') !== null", "‘" + title + "’의 대화가 열리지 않았습니다");
  await sleep(500);
}
/** Sends what the box has, and waits until the answer says what it should. */
async function send(answer: string) {
  await press("#chat .composer .go");
  await page.wait(talkSays(answer), "답에 ‘" + answer + "’가 오지 않았습니다", 20_000);
  await sleep(3500); // the screen reads the record again once the turn is over
}
/** Selects, as a person does by dragging over it, the paragraph of an answer that begins with these words. */
async function selectParagraph(words: string) {
  await page.eval("(() => {"
    + " const runs = [...document.querySelectorAll('#chat .talk .msg.agent [data-o]')];"
    + " const from = runs.findIndex((one) => one.textContent.includes(" + quoted(words) + "));"
    + " let to = from;"
    + " while (runs[to + 1] && runs[to + 1].textContent !== '\\n') to += 1;"
    + " runs[from].scrollIntoView({ block: 'center' });"
    + " const range = document.createRange();"
    + " range.setStart(runs[from].firstChild, runs[from].textContent.indexOf(" + quoted(words) + "));"
    + " range.setEnd(runs[to].firstChild, runs[to].textContent.length);"
    + " getSelection().removeAllRanges();"
    + " getSelection().addRange(range);"
    + " return true; })()");
  await page.wait("!document.getElementById('pick').hidden", "글을 골라도 ‘담기’가 뜨지 않았습니다");
}
/** Presses the request of the open talk that says these words, to say it again. */
async function redo(request: string) {
  await page.eval("(() => { const one = " + request + "; one.scrollIntoView({ block: 'center' }); one.querySelector('.acts .redo').click(); return true; })()");
  await page.wait("!document.querySelector('#chat .redo-bar').hidden", "고쳐 보내기가 시작되지 않았습니다");
  await sleep(300);
}
const scrollTalk = (to: "end" | "start") => page.eval("document.querySelector('#chat .talk').scrollTop = " + (to === "end" ? "1e6" : "0") + "; true");
/** Something typed in a session's own window, as "npm run demo:say" does it. */
function say(name: string, words: string) {
  const run = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", join(ROOT, "demo", "agent.ts"), "say", name, words], { encoding: "utf8" });
  if (run.status !== 0) throw new Error("demo:say가 실패했습니다: " + run.stderr);
}
/** A place on the map with nothing on it: where the pointer rests while a picture is taken, and where a piece is let
 *  go to start a new session. */
async function empty(): Promise<[number, number]> {
  const spot = await page.eval<[number, number] | null>("(() => {"
    + " const box = document.getElementById('stage').getBoundingClientRect();"
    + " for (let y = box.bottom - 90; y > box.top + 60; y -= 30) for (let x = box.left + 40; x < box.right - 40; x += 30) {"
    + "   const one = document.elementFromPoint(x, y);"
    + "   if (one && ['map', 'world', 'links'].includes(one.id)) return [x, y];"
    + " }"
    + " return null; })()");
  if (!spot) throw new Error("지도에 빈 곳이 없습니다");
  return spot;
}
let taken = 0;
/** Takes a picture of the screen as it is, with the pointer resting on an empty part of the map (or, with no rest,
 *  where it is). */
async function shot(name: string, settle = 600, rest = true) {
  if (rest) await page.move(await empty());
  await sleep(settle);
  await page.shot(join(OUT, name + ".png"));
  taken += 1;
  console.log("  " + name + ".png");
}
/** What the screen says at a step whose words the walk-through repeats, for whoever takes the pictures to check. */
async function note(what: string, expression: string) {
  console.log("    " + what + ": " + (await page.eval<string>(expression)));
}
/** Fits the map in the window, then zooms it in to k with the wheel about a tile, as a person does. */
async function zoomAbout(selector: string, k: number) {
  await press("#fit");
  await sleep(400);
  const fitted = await page.eval<number>("Number(getComputedStyle(document.getElementById('world')).getPropertyValue('--k'))");
  const spot = await page.at(selector);
  if (!spot) throw new Error("지도에 없습니다: " + selector);
  await page.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: spot[0], y: spot[1], deltaX: 0, deltaY: -Math.log2(k / fitted) / 0.002 });
  await sleep(600);
}
/** Puts sessions on the map that are not on it. */
async function putOn(ids: string[]): Promise<string[]> {
  const put: string[] = [];
  for (const id of ids) {
    if (await page.eval<boolean>("document.querySelector('#world .tile[data-id=\"" + id + "\"]') !== null")) continue;
    await box(id);
    put.push(id);
  }
  return put;
}

console.log("데모의 그림을 다시 찍습니다 (" + SIZE.width + "×" + SIZE.height + ")");
try {
  // 1. the map, and the session that waits to be allowed something
  await goto("seat-api", 6);
  await note("목록", "[...document.querySelectorAll('#list .ph .ph-name, #list .group')].map((one) => one.textContent.trim().replace(/\\s+/g, ' ')).join(', ')");
  await shot("01-map", 900);

  // the menu of a session, and three sessions picked at once (USAGE.md)
  const title = (name: string) => "#list .row[data-id=\"" + SESSIONS[name].id + "\"] .row-title";
  /** Presses a place with a button of the mouse, with a key held (4 is the Mac's Command, 2 is Ctrl). */
  const mouse = async (selector: string, button: "left" | "right", modifiers = 0) => {
    const spot = await page.at(selector);
    if (!spot) throw new Error("화면에 없습니다: " + selector);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await page.send("Input.dispatchMouseEvent", { type, x: spot[0], y: spot[1], button, buttons: type === "mousePressed" ? (button === "right" ? 2 : 1) : 0, clickCount: 1, modifiers });
    }
    await sleep(300);
  };
  await mouse(title("fix"), "right");
  await page.wait("document.querySelectorAll('#menu .menu-row').length > 5", "세션의 메뉴가 뜨지 않았습니다");
  await shot("60-session-menu", 900, false); // an open menu leaves no empty map to rest on
  await page.key("Escape", 27);
  for (const name of ["cause", "fix", "tests"]) await mouse(title(name), "left", process.platform === "darwin" ? 4 : 2);
  await page.wait("document.querySelectorAll('#world .tile.picked').length === 3 && !document.getElementById('pick-bar').hidden", "세 세션이 골라지지 않았습니다");
  await shot("61-picked", 900);
  await page.key("Escape", 27);
  await page.wait("document.getElementById('pick-bar').hidden", "고르기가 풀리지 않았습니다");

  await open("dedupe");
  await shot("23-waiting");

  // a file one session changed and another then read: the line between them, and what it says
  await press(line("tests", "batch"));
  await page.wait("[...document.querySelectorAll('#chat .ctx-card')].some((one) => one.textContent.includes('reserve.py'))", "읽은 파일의 카드가 열리지 않았습니다");
  await note("읽음", "document.querySelector('#chat .ctx-card').innerText.replace(/\\s+/g, ' ')");
  await shot("57-read");

  // 2. the paste the tool found, and what it rests on
  await press(line("cause", "tests"));
  await page.wait("document.querySelector('#chat .ctx-card') !== null", "붙여넣기 선의 카드가 열리지 않았습니다");
  await shot("02-paste");
  await press("#chat .ctx-card button", "받은 자리");
  await page.wait(showing(SESSIONS.tests.title), "받은 자리가 열리지 않았습니다");
  await shot("03-paste-evidence", 900);

  // 3. a paragraph of an answer, kept as a piece (the talk opened afresh, without the stretch marked a step before)
  await press(closer);
  await open("tests");
  await selectParagraph("화면 쪽에서 알아야 할 것");
  await shot("04-pick");
  await press("#pick-hold");
  await page.wait("document.querySelector('#chat .basket .piece') !== null", "담은 조각이 입력칸 위에 없습니다");

  // 4. the piece sent to another session
  await open("docs");
  await press("#chat .basket .piece-body");
  await write(composer, "이 내용도 문서의 오류 응답 절에 반영해줘");
  await shot("05-attach");
  await send("함께 받은 조각 1개");
  await page.wait("document.querySelector(" + quoted(line("tests", "docs")) + ") !== null", "보낸 조각이 실선이 되지 않았습니다");
  await scrollTalk("end");
  await shot("07-sent");
  await press(line("tests", "docs"));
  await page.wait("document.querySelector('#chat .ctx-card') !== null", "선의 카드가 열리지 않았습니다");
  await shot("08-line");

  // 5. the piece set to wait on a session at work, and taken along by the hook when that session is spoken to
  await open("batch");
  await press("#chat .basket .piece-body");
  await press("#chat .composer .later");
  await page.wait(waiting + " && !document.querySelector('#chat .composer .waitbar').hidden", "걸어 둔 조각이 지도와 입력칸에 보이지 않습니다");
  await shot("09-queued");
  say("batch", "지우기 전에 몇 건인지 로그로 남겨줘");
  await page.wait("!" + waiting + " && document.querySelector(" + quoted(line("tests", "batch")) + ") !== null && " + talkSays("지우기 전에 몇 건인지"), "걸어 둔 조각이 실리지 않았습니다", 20_000);
  await sleep(1500);
  await scrollTalk("end");
  await shot("10-delivered");

  // 6. two projects on one map, and the piece the screen project was given, followed back
  await press(closer);
  const added = await page.eval<boolean>("(() => { const row = [...document.querySelectorAll('#list .ph')].find((one) => one.querySelector('.ph-name')?.textContent === 'seat-web'); row?.querySelector('.ph-map').click(); return Boolean(row); })()");
  if (!added) throw new Error("프로젝트 목록에 seat-web이 없습니다");
  await page.wait("document.querySelectorAll('#world .zone-name').length === 2", "두 프로젝트가 한 지도에 올라오지 않았습니다");
  await shot("06-two-projects", 900);
  await press(line("tests", "message"));
  await page.wait(first("#chat .ctx-card button", "역추적") + " !== undefined", "프로젝트를 넘는 선의 카드가 열리지 않았습니다");
  await press("#chat .ctx-card button", "역추적");
  await page.wait("document.querySelectorAll('#chat .trace-stop').length >= 3", "역추적이 열리지 않았습니다");
  await note("역추적", "document.querySelector('#chat .chat-title p').textContent");
  await shot("11-trace", 900);

  // the same piece, from the screen project alone: the way stops at the edge of the map, and goes on when asked
  await goto("seat-web", 2);
  await open("message");
  await press("#chat .tabs button", "맥락");
  await page.wait("document.querySelector('#chat .ctx-card.far') !== null", "맥락 탭에 다른 프로젝트와 주고받은 것이 없습니다");
  await shot("12-context-tab");
  await press("#chat .ctx-card.far button", "역추적");
  await page.wait("document.querySelector('#chat .trace-stop.far') !== null", "길이 프로젝트 경계에서 멈추지 않았습니다");
  await shot("13-trace-boundary", 900);
  await press("#chat .trace-stop.far");
  await page.wait("document.querySelector(" + quoted(tile("cause")) + ") !== null && document.querySelector('#chat .trace-stop.far') === null", "경계 너머로 이어 따라가지 않았습니다");
  await shot("14-trace-continued", 1200);

  // 7. a session that asks to be allowed something, answered on this screen
  await goto("seat-api", 6);
  await open("fix");
  await write(composer, "NOTES.md에 유일 제약을 건 이유를 한 줄 적어줘");
  await press("#chat .composer .go");
  await page.wait("document.querySelector('#chat .allow') !== null && document.querySelector(" + quoted(tile("fix") + ".needs") + ") !== null", "승인 카드가 뜨지 않았습니다", 20_000);
  await shot("15-approve");
  await press("#chat .allow");
  await page.wait(talkSays("NOTES.md에 한 줄을 적었습니다"), "허용한 뒤 답이 끝나지 않았습니다", 20_000);
  await sleep(3500);

  // 8. a new session begun from a piece, by letting the piece go on an empty part of the map
  const chip = await page.at("#chat .basket .piece-body");
  if (!chip) throw new Error("담아 둔 조각이 입력칸 위에 없습니다");
  await page.drag(chip, await empty());
  await page.wait(showing("새 세션") + " && document.querySelector('#chat .fresh-pieces .ctx-card') !== null", "조각을 빈 곳에 놓아도 새 세션 창이 열리지 않았습니다");
  await write(composer, "이 응답 규칙을 모바일 앱에서도 지키는지 점검해줘");
  await shot("16-new-session");
  await press("#chat .client[data-client=claude]");
  await page.wait(talkSays("직접 지정한 실행 파일 · 로그인됨"), "Claude Code 실행 파일과 로그인 상태가 보이지 않습니다");
  await shot("36-claude-setup");
  await press("#chat .client[data-client=codex]");
  const before = await tiles();
  await press("#chat .composer .go");
  await page.wait("document.querySelectorAll('#world .tile').length > " + before + " && " + talkSays("함께 받은 조각 1개"), "새 세션이 시작되지 않았습니다", 20_000);
  await sleep(3500);
  await shot("17-new-session-started");

  // 9. a request said again: a session forked off before it; then the answer once more, another way off the same place
  await open("docs");
  await redo("[...document.querySelectorAll('#chat .talk > .msg.user')].find((one) => one.textContent.includes('이 내용도 문서의 오류 응답 절에 반영해줘'))");
  await shot("26-redo");
  await write(composer, "이 내용은 오류 응답 절 말고 '자주 묻는 질문' 절에 넣어줘");
  const unforked = await tiles();
  await press("#chat .composer .go");
  await page.wait("(document.querySelector('#chat .chat-title h2')?.textContent ?? '').startsWith('이 내용은') && " + talkSays("물려받았"), "갈라져 나온 세션이 열리지 않았습니다", 20_000);
  await page.wait("document.querySelectorAll('#world .tile').length > " + unforked, "갈라져 나온 세션이 지도에 올라오지 않았습니다");
  await sleep(3500);
  await scrollTalk("start");
  await shot("27-forked");
  const forked = await tiles();
  await page.eval("[...document.querySelectorAll('#chat .talk > .msg.agent')].at(-1).querySelector('.acts .redo').click(); true"); // 다시 받기
  await page.wait("document.querySelectorAll('#world .tile').length > " + forked, "다시 받기가 세션을 갈라 내지 않았습니다", 20_000);
  await sleep(3500);
  await open("docs");
  await page.wait("document.querySelector('#chat .ways') !== null", "고쳐 보낸 요청에 갈래 표시가 없습니다");
  await page.eval("document.querySelector('#chat .ways').closest('.msg').scrollIntoView({ block: 'center' }); true");
  await note("갈래", "document.querySelector('#chat .ways').innerText.replace(/\\s+/g, ' ')");
  await shot("31-ways");

  // 10. what was said before a request was said again in the Codex app, or before a talk was taken back in Claude Code
  await goto("seat-web", 2);
  await open("map");
  await page.wait("document.querySelector('#chat details.gone') !== null", "고치기 전의 대화가 접혀 있지 않습니다");
  await shot("32-left-behind");
  await open("form");
  await press("#chat details.gone > summary");
  await shot("33-left-behind-open");
  await open("map");
  await press("#chat details.gone > summary");
  await page.eval("(() => { const words = document.querySelector('#chat details.gone .msg.was.agent .text'); words.scrollIntoView({ block: 'center' }); const range = document.createRange(); range.selectNodeContents(words); getSelection().removeAllRanges(); getSelection().addRange(range); return true; })()");
  await page.wait("!document.getElementById('pick').hidden", "접힌 말의 글을 골라도 ‘담기’가 뜨지 않았습니다");
  await shot("34-left-behind-pick");
  await press("#pick-hold");
  const kept = await page.eval<boolean>("(() => { const one = [...document.querySelectorAll('#chat .basket .piece-body')].find((chip) => chip.title.includes('고치거나 되감기 전의 말')); one?.click(); return Boolean(one); })()");
  if (!kept) throw new Error("접힌 말에서 담은 조각이 입력칸 위에 없습니다");
  await write(composer, "고치기 전의 답에 있던 문제도 참고해서, 예약 전에 확인 단계를 넣어줘");
  await send("함께 받은 조각 1개");
  await scrollTalk("end");
  await shot("35-left-behind-sent");

  // 11. a notice of a session spoken to elsewhere
  await goto("seat-api", 6);
  say("docs", "예시도 넣어줘");
  await page.wait("document.querySelector('#toasts .toast') !== null", "알림 카드가 뜨지 않았습니다", 20_000);
  await shot("24-notice");
  await press("#toasts .toast");
  await page.wait(showing(SESSIONS.docs.title), "알림 카드를 눌러도 대화가 열리지 않았습니다");
  await sleep(500);

  // a picture and a file sent with a request, with another model; then the request said again, and they come back
  const picture = join(home, "seat-map.png");
  const grabbed = await page.send("Page.captureScreenshot", { format: "png", clip: { x: 300, y: 200, width: 240, height: 150, scale: 1 } });
  writeFileSync(picture, Buffer.from(grabbed.data, "base64"));
  const log = join(home, "reserve-error.log");
  writeFileSync(log, "2026-11-27 12:01:07 ERROR reserve: UniqueViolation seat_id=7 slot=10:00\n2026-11-27 12:01:07 INFO  responded 409 SEAT_TAKEN\n");
  await page.files("#chat .composer input[type=file]", [picture, log]);
  await page.wait("document.querySelectorAll('#chat .composer .files .file').length === 2", "붙인 그림과 파일이 입력칸에 없습니다");
  await write(composer, "이 좌석 배치 그림과 오류 로그를 보고 문서에 예시를 넣어줘");
  await page.wait("document.querySelector('#chat .composer-foot option[value=\"demo-codex-mini\"]') !== null", "모델 목록이 오지 않았습니다");
  await page.eval("(() => { const choose = document.querySelector(" + quoted(modelBox) + "); choose.value = 'demo-codex-mini'; choose.dispatchEvent(new Event('change')); return true; })()");
  await shot("25-attach-files");
  await send("함께 받은 그림 1개");
  await redo("[...document.querySelectorAll('#chat .talk > .msg.user[data-item]')].at(-1)");
  await page.wait("document.querySelectorAll('#chat .composer .files .file').length === 2", "고쳐 보낼 때 그림과 파일이 다시 붙지 않았습니다");
  await write(composer, "이 좌석 배치 그림과 오류 로그를 보고, 예시는 표로 넣어줘");
  await page.eval("document.querySelector('#chat .talk > .redoing')?.scrollIntoView({ block: 'center' }); true");
  await shot("30-redo-files");
  await page.key("Escape", 27);

  // close up, time, finding, exporting
  await press(closer);
  await page.eval("document.querySelectorAll('#toasts .toast > button').forEach((one) => one.click()); true"); // the notices of the last steps, put away
  // close up, with the wheel about the session that found the cause: its two forks leave from the dots of two different
  // turns. (It and its later fork are put on the map for this, and taken off again after.)
  const putForCause = await putOn([SESSIONS.cause.id, SESSIONS.repro.id]);
  await zoomAbout(tile("cause"), 2);
  await page.wait("document.getElementById('world').dataset.level === 'near' && document.querySelectorAll(" + quoted(tile("cause") + " .turn-dot") + ").length === 2", "가까이에서 ‘" + SESSIONS.cause.title + "’에 턴 동그라미 둘이 보이지 않습니다");
  await note("‘" + SESSIONS.cause.title + "’의 동그라미", "[...document.querySelectorAll(" + quoted(tile("cause") + " .turn-n") + ")].map((one) => one.textContent).join(', ')");
  await shot("19-zoom-near", 900);
  for (const id of putForCause) await box(id);
  await press("#fit");
  await press("#lanes-toggle");
  await page.wait("!document.getElementById('drawer').hidden", "시간 흐름이 열리지 않았습니다");
  await shot("20-lanes", 900);
  await press("#lanes-toggle");
  await write("#find", "SEAT_TAKEN");
  await page.wait("document.querySelector('#list .hit') !== null", "대화의 글에서 찾지 못했습니다");
  await shot("21-find");
  await page.eval("(() => { const box = document.getElementById('find'); box.value = ''; box.dispatchEvent(new Event('input')); return true; })()");
  await press("#io");
  await page.wait("!document.getElementById('io-menu').hidden", "내보내기 메뉴가 열리지 않았습니다");
  await shot("18-export");

  // Gemini's record is visible in the list, on the map, in the talk and in the time drawer.
  await goto("seat-web", 2);
  const geminiId = '[data-id="' + GEMINI_SESSION.id + '"]';
  await box(GEMINI_SESSION.id);
  const geminiTile = "#world .tile" + geminiId;
  await page.wait("document.querySelector(" + quoted(geminiTile + " .tile-client.gemini") + ") !== null", "Gemini CLI의 지도 표식이 없습니다");
  await press(geminiTile);
  await page.wait(showing(GEMINI_SESSION.title) + " && document.querySelector('#chat .talk .work') !== null", "Gemini CLI 대화가 열리지 않았습니다");
  // (the work is left folded: opened, it shows where the demo keeps its records on this computer)
  await page.wait("document.querySelector('#chat .talk .work > summary')?.textContent.includes('만든 파일 seat-help.md')", "Gemini CLI가 만든 파일이 작업 과정에 없습니다");
  // it is carried on here, with the model the CLI is set to unless another is chosen; it is not said again or forked
  await page.wait("document.querySelector('#chat .composer textarea') !== null && !document.querySelector('#chat .redo, #chat .fork-end')", "Gemini CLI 대화에 입력칸이 없거나 고쳐 보내기가 보입니다");
  await page.wait("!document.querySelector('#chat .composer-foot').hidden && document.querySelector(" + quoted(modelBox + " option") + ")?.textContent === 'Gemini CLI 설정대로'", "Gemini CLI 세션의 모델 칸이 CLI의 설정을 말하지 않습니다");
  await press("#lanes-toggle");
  await page.wait("document.querySelector(" + quoted(".lane" + geminiId + " .lane-sw.gemini") + ") !== null", "Gemini CLI의 시간 흐름 표식이 없습니다");
  await shot("37-gemini-history", 900);

  // A piece set to wait for it goes with what is typed next in its terminal (demo:say stands for the terminal).
  await press("#lanes-toggle");
  await open("map");
  await page.eval("(() => { const one = [...document.querySelectorAll('#chat .talk .msg.agent')].find((msg) => msg.textContent.includes(" + quoted("컴포넌트를 만들었습니다") + ")); one.scrollIntoView({ block: 'center' }); one.querySelector('.acts .grab').click(); return true; })()");
  await page.wait("[...document.querySelectorAll('#chat .basket .piece-body')].some((one) => one.textContent.startsWith('`SeatMap`'))", "답변을 통째로 담지 못했습니다");
  await press(geminiTile);
  await page.wait(showing(GEMINI_SESSION.title), "Gemini CLI 대화가 다시 열리지 않았습니다");
  await press("#chat .basket .piece-body", "`SeatMap`");
  await press("#chat .composer .later");
  await page.wait(waiting + " && !document.querySelector('#chat .composer .waitbar').hidden", "Gemini CLI 세션에 걸어 둔 조각이 보이지 않습니다");
  say("gemini", "좌석 배치도의 동작과 맞게 안내 문구를 다시 봐줘");
  const geminiLine = "#world .pill[data-a=\"" + SESSIONS.map.id + "\"][data-b=\"" + GEMINI_SESSION.id + "\"]";
  await page.wait("!" + waiting + " && document.querySelector(" + quoted(geminiLine) + ") !== null && " + talkSays("함께 받은 조각 1개"), "Gemini CLI 세션에 걸어 둔 조각이 실리지 않았습니다", 20_000);
  await sleep(1500);
  await scrollTalk("end");
  await shot("39-gemini-piece");

  // The same session is carried on from here, over ACP: what it asks to be allowed is answered on this screen.
  await write(composer, "도움말 끝에 문의처를 한 줄 적어줘");
  await press("#chat .composer .go");
  await page.wait("document.querySelector('#chat .allow') !== null", "Gemini CLI 세션의 승인 카드가 뜨지 않았습니다", 20_000);
  await shot("49-gemini-talk");
  await press("#chat .allow");
  await page.wait(talkSays("NOTES.md에 한 줄을 적었습니다"), "허용한 뒤 Gemini CLI의 답이 끝나지 않았습니다", 20_000);
  await sleep(3500);

  // So is a conversation of the Gemini app's Code Mode, with its own shape.
  await goto("seat-web", 2);
  const appId = '[data-id="' + GEMINI_APP_SESSION.id + '"]';
  await box(GEMINI_APP_SESSION.id);
  const appTile = "#world .tile" + appId;
  await page.wait("document.querySelector(" + quoted(appTile + " .tile-client.antigravity") + ") !== null", "Gemini 앱의 지도 표식이 없습니다");
  await press(appTile);
  await page.wait(showing(GEMINI_APP_SESSION.title) + " && document.querySelector('#chat .talk .work > summary')?.textContent.includes('만든 파일 seat-legend.md')", "Gemini 앱 대화가 열리지 않았습니다");
  await page.wait("document.querySelector('#chat .composer.waits .waits-note')?.textContent.includes('Gemini 앱') && !document.querySelector('#chat .composer textarea, #chat .redo')", "Gemini 앱 대화에 실행 기능이 표시됩니다");
  if (await page.eval<boolean>("document.getElementById('drawer').hidden")) await press("#lanes-toggle");
  await page.wait("document.querySelector(" + quoted(".lane" + appId + " .lane-sw.antigravity") + ") !== null", "Gemini 앱의 시간 흐름 표식이 없습니다");
  await shot("38-gemini-app", 900);

  // A conversation of the agy CLI is carried on here like a Codex or Claude Code session: with the model it ran on,
  // and what it asks to be allowed answered on this screen.
  const agyId = '[data-id="' + AGY_SESSION.id + '"]';
  await box(AGY_SESSION.id);
  const agyTile = "#world .tile" + agyId;
  await page.wait("document.querySelector(" + quoted(agyTile + " .tile-client.agy") + ") !== null", "agy CLI의 지도 표식이 없습니다");
  await press(agyTile);
  await page.wait(showing(AGY_SESSION.title) + " && document.querySelector('#chat .composer textarea') !== null && !document.querySelector('#chat .redo')", "agy CLI 대화에 입력칸이 없거나 고쳐 보내기가 보입니다");
  await page.wait("!document.querySelector('#chat .composer-foot').hidden && document.querySelector(" + quoted(modelBox + " option") + ")?.textContent === " + quoted(MODEL.agy), "agy CLI 세션의 모델이 입력칸 아래에 없습니다");
  await write(composer, "확인 메일에 예약 취소 방법을 한 줄 적어줘");
  await press("#chat .composer .go");
  await page.wait("document.querySelector('#chat .allow') !== null", "agy CLI 세션의 승인 카드가 뜨지 않았습니다", 20_000);
  await page.wait("document.querySelector(" + quoted(".lane" + agyId + " .lane-sw.agy") + ") !== null", "agy CLI의 시간 흐름 표식이 없습니다");
  await shot("40-agy-cli", 900);
  await press("#chat .allow");
  await page.wait(talkSays("NOTES.md에 한 줄을 적었습니다"), "허용한 뒤 agy CLI의 답이 끝나지 않았습니다", 20_000);

  // A Codex session's agent sums up its talk, asked on a copy of the thread that is not kept, into the basket as a
  // piece to hand the work on with.
  const mapId = '[data-id="' + SESSIONS.map.id + '"]';
  await press("#world .tile" + mapId);
  await page.wait(showing(SESSIONS.map.title) + " && document.querySelector('#chat .sum-act') !== null", "Codex 세션에 요약 담기 단추가 없습니다");
  await press("#chat .sum-act");
  await page.wait("[...document.querySelectorAll('#chat .basket .piece-body')].some((one) => one.textContent.startsWith('요약 · '))", "Codex 세션의 요약이 바구니에 담기지 않았습니다", 20_000);
  await press("#chat .tab.t-context");
  await page.wait("[...document.querySelectorAll('#chat .ctx-card .ctx-meta span')].some((one) => one.textContent === '요약')", "맥락 탭에 요약 카드가 없습니다");
  await shot("41-summary", 900);

  // 16. start a new branch from a final answer or from the end of the active conversation
  await goto("seat-api", 6);
  await open("tests");
  await press("#chat .talk > .msg.agent .grab");
  await open("docs");
  const source = (name: string) => page.eval<string>("fetch('/api/talk?session=' + " + quoted(SESSIONS[name].id) + ").then((r) => r.text())");
  const docsBefore = await source("docs");
  const after = "#chat .talk > .msg.agent:has(.fork-after)";
  await write(composer, "아직 보내지 않은 원래 초안");
  await page.eval("document.querySelector(" + quoted(after) + ").scrollIntoView({ block: 'center' }); true");
  const answerSpot = await page.at(after);
  if (!answerSpot) throw new Error("Codex 첫 답이 보이지 않습니다");
  await page.move(answerSpot);
  await page.wait("getComputedStyle(document.querySelector(" + quoted(after + " .acts") + ")).opacity === '1'", "답에 마우스를 올려도 여기서 포크하기 단추가 보이지 않습니다");
  const forkSpot = await page.at(after + " .fork-after");
  if (!forkSpot) throw new Error("여기서 포크하기 단추가 보이지 않습니다");
  await page.click(forkSpot);
  await page.wait("document.querySelector('#chat .msg.agent.redoing') && document.querySelector('#chat .msg.user.after-redo')", "고른 답과 포크에서 빠질 요청이 표시되지 않았습니다");
  const cutoff = await page.eval<string>("document.querySelector('#chat .msg.user.after-redo').dataset.item");
  await page.key("Escape", 27);
  await page.wait("document.querySelector(" + quoted(composer) + ").value === '아직 보내지 않은 원래 초안'", "포크를 취소해도 원래 초안이 돌아오지 않았습니다");
  await press(after + " .fork-after");
  await press("#chat .basket .piece-body");
  const codexTitle = "오류 응답 문서의 다른 방향";
  await write("#chat .fork-title input", codexTitle);
  await write(composer, "여기까지의 내용을 바탕으로 오류 응답 예시를 하나 만들어줘.");
  await page.eval("document.querySelector('#chat .msg.redoing').scrollIntoView({ block: 'center' }); true");
  await shot("42-fork-after-answer");
  await press("#chat .composer .go");
  await page.wait(showing(codexTitle) + " && " + talkSays("요청 1개와 그 답까지") + " && " + talkSays("함께 받은 조각 1개"), "Codex가 고른 답까지의 대화와 붙인 조각을 받아야 합니다", 20_000);

  const linkFrom = (name: string, title: string, item: string | null) => {
    const { id, project } = SESSIONS[name];
    const url = "/api/snapshot?project=" + PROJECTS[project].id;
    return "fetch(" + quoted(url) + ").then((r) => r.json()).then((snap) => {"
      + "const child = snap.sessions.find((one) => one.title === " + quoted(title) + ");"
      + "return Boolean(child && snap.links.some((one) => one.kind === 'fork' && one.from.sessionId === " + quoted(id)
      + " && one.to.sessionId === child.id && (one.from.itemId ?? null) === " + JSON.stringify(item) + ")); })";
  };
  await page.wait(linkFrom("docs", codexTitle, cutoff), "Codex 갈라짐 선의 기록에 다음 요청이 표시되지 않았습니다");
  if (await source("docs") !== docsBefore) throw new Error("Codex 원래 대화가 바뀌었습니다");

  await goto("seat-web", 2);
  await open("form");
  const formBefore = await source("form");
  await press("#chat .fork-end");
  const claudeTitle = "예약 폼 키보드 회귀 테스트";
  await write("#chat .fork-title input", claudeTitle);
  await write(composer, "키보드만으로 예약 폼을 쓰는 테스트 사례를 알려줘.");
  await press("#chat .composer .go");
  await page.wait(showing(claudeTitle) + " && " + talkSays("요청 2개와 그 답까지"), "Claude Code가 되감기 뒤에 남은 두 턴을 받아야 합니다", 20_000);
  await page.wait(linkFrom("form", claudeTitle, null), "Claude Code 세션 끝에서 갈라짐 선이 생기지 않았습니다");
  await page.wait("[...document.querySelectorAll('#world .pill')].some((one) => one.dataset.a === " + quoted(SESSIONS.form.id) + " && one.textContent.includes('갈라짐'))", "Claude Code 갈라짐 선이 지도에 그려지지 않았습니다");
  if (await source("form") !== formBefore) throw new Error("Claude Code 원래 대화가 바뀌었습니다");
  await scrollTalk("start");
  await shot("43-fork-at-end");

  // one request given to a Codex and a Claude Code session: a frame round their two tiles with the request's
  // beginning on it, and in the talk the steps from one's answer to the other's
  await press(closer);
  await putOn([SESSIONS.slow.id, SESSIONS.slowToo.id]);
  await page.wait("document.querySelector('#world .same-name') !== null", "같은 요청을 받은 두 세션에 테두리가 없습니다");
  await press("#world .same-name");
  await page.wait(showing(SESSIONS.slow.title) + " && [...document.querySelectorAll('#chat .ways')].some((one) => one.textContent.includes('같은 요청'))", "같은 요청의 대화에 넘기기 막대가 없습니다");
  await note("같은 요청", "document.querySelector('#world .same-name').textContent + ' / ' + [...document.querySelectorAll('#chat .ways')].map((one) => one.innerText.replace(/\\s+/g, ' ')).join(', ')");
  await shot("55-same-request", 900);
  await press("#chat .ways button[aria-label='다음 세션']");
  await page.wait(showing(SESSIONS.slowToo.title) + " && " + talkSays("1.1MB"), "같은 요청의 다음 세션이 열리지 않았습니다");
  await shot("56-same-request-next");

  // 17. a session that was given context in nine turns: from further off its lines meet at one place, close up its
  // neighbouring turns are one dot that says how many, and further in each turn is a dot of its own
  await press(closer);
  await page.eval("document.querySelectorAll('#toasts .toast > button').forEach((one) => one.click()); true"); // the notice of the fork's answer, put away
  await putOn([SESSIONS.guide.id, SESSIONS.map.id, GEMINI_SESSION.id, GEMINI_APP_SESSION.id, AGY_SESSION.id]);
  const guide = tile("guide");
  const dotsOfGuide = "[...document.querySelectorAll(" + quoted(guide + " .turn-dot") + ")].map((one) => one.classList.contains('many') ? '(' + one.textContent + ')' : one.nextElementSibling?.textContent ?? '').join(' ')";
  await press("#fit");
  await page.wait("document.querySelector(" + quoted(guide) + ") !== null && document.querySelectorAll(" + quoted(guide + " .turn-dot") + ").length === 0", "맞춘 지도에서 ‘" + SESSIONS.guide.title + "’에 동그라미가 없어야 합니다");
  await shot("45-turns-far", 900);
  await zoomAbout(guide, 1.4);
  await page.wait("document.querySelectorAll(" + quoted(guide + " .turn-dot.many") + ").length > 0", "1.4배에서 ‘" + SESSIONS.guide.title + "’의 이웃한 턴이 한 동그라미로 합쳐지지 않았습니다");
  await note("1.4배의 동그라미 (괄호는 합친 수)", dotsOfGuide);
  await shot("46-turns-together", 900);
  await zoomAbout(guide, 2.4);
  await page.wait("document.querySelectorAll(" + quoted(guide + " .turn-dot") + ").length === 9 && document.querySelectorAll(" + quoted(guide + " .turn-dot.many") + ").length === 0", "2.4배에서 ‘" + SESSIONS.guide.title + "’의 턴 아홉이 따로 보이지 않습니다");
  await note("2.4배의 동그라미", dotsOfGuide);
  await shot("47-turns-apart", 900);

  // A conversation of the agy CLI is begun here too: the CLI opens it, with the model chosen in the window, and it
  // comes on the map as a session of its own.
  await goto("seat-web", 2);
  await press("#new-session");
  await page.wait(showing("새 세션") + " && document.querySelector('#chat .client[data-client=agy]') !== null", "새 세션 창에 agy CLI가 없습니다");
  await press("#chat .client[data-client=agy]");
  await page.wait("document.querySelector('#chat .fresh-model option[value=\"demo-agy-mini\"]') !== null", "agy CLI의 모델 목록이 오지 않았습니다");
  await page.eval("(() => { const pick = document.querySelector('#chat .fresh-model'); pick.value = 'demo-agy-mini'; pick.dispatchEvent(new Event('change')); return true; })()");
  await write(composer, "예약 확인 메일의 제목을 세 가지 지어줘");
  await note("agy CLI 새 세션", "document.querySelector('#chat .fresh-note').textContent");
  await shot("48-agy-new");
  const agyTiles = "document.querySelectorAll('#world .tile .tile-client.agy').length";
  const agyBefore = await page.eval<number>(agyTiles);
  await press("#chat .composer .go");
  await page.wait(agyTiles + " > " + agyBefore + " && " + talkSays("예약 확인 메일의 제목을 세 가지 지어줘") + " && " + talkSays("이번 답의 모델: demo-agy-mini"), "agy CLI의 새 세션이 시작되지 않았습니다", 20_000);

  // the project list: under the sidebar's projects, the folder the sidebar does not have, found from where a session worked
  await goto("seat-api", 6);
  await page.wait("[...document.querySelectorAll('#list .ph[data-beside]')].some((one) => one.textContent.includes(" + quoted(OUTSIDE.name) + ")) && document.querySelector('#list .proj-beside') !== null", "프로젝트 목록에 사이드바에 없는 폴더의 프로젝트가 없습니다");
  await note("프로젝트 목록", "[...document.querySelectorAll('#list .proj-beside, #list .ph .ph-name')].map((one) => one.textContent.trim()).join(', ')");
  // looked into where it stands in the list, without being put on the map: its sessions are read by name alone
  await press("#list .ph[data-beside] .ph-fold");
  await page.wait("document.querySelector('#list .ph[data-beside].exp + .row') !== null", "지도에 없는 프로젝트의 세션이 목록에 펴지지 않았습니다");
  await shot("44-projects-beside");
  await press("#list .ph[data-beside] .ph-fold");

  // 18. both themes: a family's colours, the bands while a sender is off, and a subagent's own talk and piece
  await putOn(["cause", "fix", "repro", "tests", "docs"].map((name) => SESSIONS[name].id));
  const snap = await page.eval<Snapshot>("fetch('/api/snapshot?project=demo-seat-api').then((r) => r.json())");
  const colours = assignColours(colourHistory(snap));
  const family = ["cause", "fix", "repro"].map((name) => colours.get(SESSIONS[name].id)!);
  if (family.some((one) => one.root !== family[0].root) || new Set(family.map((one) => one.hue)).size !== 3
    || family[0].step === family[1].step) throw new Error("데모에서 부모와 갈라진 세션의 색 단계가 구별되지 않습니다");
  const band = (name: string) => tile(name) + " .received-band";
  const row = (name: string) => '#list .row[data-id="' + SESSIONS[name].id + '"]';
  const css = (selector: string, property: string) => "getComputedStyle(document.querySelector(" + quoted(selector) + "))." + property;
  const is = (expression: string, wanted: string) => expression + " === " + quoted(wanted);
  for (const theme of ["light", "dark"] as const) {
    if (await page.eval("document.documentElement.dataset.theme") !== theme) await press("#theme");
    const swatch = (name: string) => {
      const { hue, step } = colours.get(SESSIONS[name].id)!;
      const hex = paint(theme, hue, step);
      return "rgb(" + [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join(", ") + ")";
    };
    for (const name of ["cause", "fix", "repro"]) {
      await page.wait(is(css(row(name) + " .sw", "backgroundColor"), swatch(name)), "계보 색이 목록에 없습니다: " + name);
    }
    await page.wait(is(css(band("tests"), "borderTopColor"), swatch("cause"))
      + " && document.querySelector(" + quoted(band("tests")) + ").offsetWidth === 16"
      + " && !document.querySelector(" + quoted(band("tests") + " .received-fill") + ")", "붙여넣기 띠의 길이나 테두리가 맞지 않습니다");
    await press(row("fix") + " .sw");
    await page.wait("!document.querySelector(" + quoted(tile("fix")) + ") && " + is(css(band("docs") + " .received-fill", "backgroundColor"), swatch("fix")), "보낸 세션을 끄자 받은 조각 띠가 사라졌습니다");
    await press(row("fix") + " .sw");
    if (theme === "dark") await shot("50-session-colours-dark");

    await press(line("tests", "docs"));
    await page.wait("document.querySelector('#chat .ctx-card') !== null", "서브에이전트가 보낸 조각을 열 수 없습니다");
    const helper = "스무 번 중 일곱 번";
    await page.eval("(() => { const card = [...document.querySelectorAll('#chat .ctx-card')].find((one) => one.textContent.includes(" + quoted(helper) + ")); const button = [...card.querySelectorAll('button')].find((one) => one.textContent === '나온 자리'); button.click(); return true; })()");
    await page.wait(talkSays("스무 번 중 일곱 번") + " && " + is(css("#chat .chat-head .sw", "backgroundColor"), swatch("tests")), "서브에이전트 대화창 머리에 주인의 색이 없습니다");
    await selectParagraph("스무 번 중 일곱 번");
    await page.wait(is(css("#pick", "backgroundColor"), swatch("tests")), "고른 자리의 단추에 주인의 색이 없습니다");
    if (theme === "dark") await shot("51-subagent-colour-dark");
    await press("#pick-hold");
    await press(closer);
    await open("docs");
    const ownerPiece = "Array.from(document.querySelectorAll('#chat .basket .piece')).some((one) => one.querySelector('.piece-body').title.includes("
      + quoted(helper) + ") && getComputedStyle(one).borderLeftColor === " + quoted(swatch("tests")) + ")";
    await page.wait(ownerPiece, "담은 서브에이전트 조각에 주인의 색이 없습니다");
    await press(closer);
  }


  // 19. a conclusion corrected later: the sessions that took in only the first are marked, until the new one reaches them
  if ((await page.eval("document.documentElement.dataset.theme")) === "dark") await press("#theme");
  await goto("seat-api", 6);
  await putOn(["cause", "fix", "repro", "tests"].map((name) => SESSIONS[name].id));
  await open("cause");
  await selectParagraph("중복 예약은");
  await press("#pick-conclude");
  await page.wait("document.querySelectorAll('#chat .concl').length === 1", "첫 결론이 표시되지 않았습니다");
  await selectParagraph("유일 제약은 데이터베이스가");
  await press("#pick-conclude");
  await page.wait("document.querySelectorAll('#chat .concl').length === 2", "고친 결론이 표시되지 않았습니다");
  // the second takes the place of the first
  await page.eval("(() => { const card = [...document.querySelectorAll('#chat .concl')].find((one) => one.textContent.includes('권합니다')); const choose = card.querySelector('select'); choose.value = choose.options[1].value; choose.dispatchEvent(new Event('change')); return true; })()");
  await page.wait("document.querySelectorAll('#world .chipx.stale').length >= 3 && document.querySelector('#chat .concl.stale') !== null", "지난 결론만 받은 세션에 표시가 붙지 않았습니다");
  await note("결론", "[...document.querySelectorAll('#chat .concl:not(.stale) .concl-label')].map((one) => one.textContent).join(', ')");
  await page.eval("document.querySelector('#chat .concl:not(.stale)').scrollIntoView({ block: 'center' }); true");
  await shot("58-conclusion", 900);
  // set to wait for the tests only, and then something is said to them in their own window
  await page.eval("(() => { const card = document.querySelector('#chat .concl:not(.stale)'); for (const who of card.querySelectorAll('.concl-who')) { const box = who.querySelector('input'); if (box && box.checked !== who.textContent.includes(" + quoted(SESSIONS.tests.title) + ")) box.click(); } return true; })()");
  await press("#chat .concl:not(.stale) .concl-send");
  await page.wait("[...document.querySelectorAll('#chat .concl-who')].some((one) => one.textContent.includes('걸어 둠'))", "새 결론을 걸어 두지 못했습니다");
  say("tests", "고친 결론대로 테스트를 맞춰줘");
  await page.wait("document.querySelector(" + quoted(tile("tests") + " .chipx.stale") + ") === null", "새 결론을 받은 세션의 표시가 사라지지 않았습니다", 20_000);
  await note("결론을 받은 뒤", "[...document.querySelectorAll('#chat .concl:not(.stale) .concl-label')].map((one) => one.textContent).join(', ')");
  await page.eval("document.querySelector('#chat .concl:not(.stale)').scrollIntoView({ block: 'center' }); true");
  await shot("59-conclusion-reached", 900);

  if (page.errors.length) {
    console.error("화면이 낸 오류:\n  " + page.errors.join("\n  "));
    process.exitCode = 1; // the pictures are all taken, but a screen that complains is not as it should be
  }
  console.log(taken + "장을 docs/img에 썼습니다. 28-install.png와 29-server-off.png는 손으로 찍는 그림이라 그대로 둡니다.");
} catch (error) {
  const where = join(tmpdir(), "context-flow-shots-stopped.png");
  await page.shot(where).catch(() => {});
  console.error("멈췄습니다: " + (error as Error).message + "\n멈춘 곳의 화면: " + where);
  process.exitCode = 1;
} finally {
  await close();
  await served.close();
  rmSync(home, { recursive: true, force: true });
}
process.exit();
