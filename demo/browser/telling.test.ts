// What the screen says became of what was said: on the card that follows one thing said to several, on a card for each
// session, in the list, and at the foot of the talk. The stand-ins fail when they are asked to (demo/agent.ts).
import assert from "node:assert/strict";
import { HOLDING, SAID, eventually, idOf, onScreen, project, projectId, row, tile, titleOf, type Screen } from "./screen.ts";

const BOX = "#ask textarea";
const REASON = "데모 에이전트의 한도에 닿았습니다";
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Says one thing to several sessions, by the window for that. */
async function sayTo(screen: Screen, words: string, ...all: string[]) {
  await screen.pick(...all);
  await screen.fromMenuOfRow(all[0], "같은 말 보내기");
  await screen.write(BOX, words);
  await screen.key("Enter", HOLDING.pick);
  await screen.key("Escape"); // (lets go of the picked ones)
}
const line = (screen: Screen) => async () => (await screen.batches())[0]?.says;
/** What another screen, or a plugin, says to a session: this page has no part in it. */
const elsewhere = (screen: Screen, name: string, text: string) => screen.api<{ turn: string }>("/api/send", { project: projectId("seat-api"), session: idOf(name), text });
const stateIn = (screen: Screen, name: string) => screen.says(row(name) + " .row-meta");
const box = (screen: Screen) => screen.ask<string>("document.querySelector('#chat .composer textarea').value");

onScreen("the card says who did not get it and why, and only that one is said it again, once", async (screen) => {
  await screen.open("seat-api");
  await screen.breakOff("/api/send", `"session":"${idOf("docs")}"`);
  await sayTo(screen, "하는 일을 알려 주세요", "docs", "ci", "tests");
  await eventually(async () => assert.equal(await line(screen)(), "세션 3개에 보낸 말 · 보내지 못함 1 · 끝남 2"));
  assert.equal((await screen.batches())[0].act, "1개에 다시 보내기…");
  await screen.mend();
  // the window for it is opened and shut again: nothing is lost by that
  await screen.press("#toasts .toast-act", { saying: "1개에" });
  assert.equal(await screen.ask(`document.querySelector("${BOX}").value`), "하는 일을 알려 주세요");
  await screen.key("Escape");
  assert.equal(await line(screen)(), "세션 3개에 보낸 말 · 보내지 못함 1 · 끝남 2");
  await screen.press("#toasts .toast-act", { saying: "1개에" });
  await screen.key("Enter", HOLDING.pick);
  await eventually(async () => assert.deepEqual((await screen.batches()).map((one) => one.says), ["세션 1개에 보낸 말 · 끝남 1", "세션 2개에 보낸 말 · 끝남 2"]));
  const said = (await screen.snapshot("seat-api")).items.filter((one) => one.kind === "prompt" && one.label === "하는 일을 알려 주세요").map((one) => one.sessionId);
  assert.deepEqual(said.sort(), ["docs", "ci", "tests"].map(idOf).sort());
});

onScreen("the card shut while the words are still going out comes back when one of them is refused", async (screen) => {
  await screen.open("seat-api");
  const late = await screen.hold("/api/send", `"session":"${idOf("ci")}"`);
  await sayTo(screen, "하는 일을 알려 주세요", "docs", "ci");
  await eventually(async () => assert.match((await line(screen)()) ?? "", /보내는 중 1/));
  await screen.press("#toasts .batch-shut");
  assert.deepEqual(await screen.batches(), []);
  await late.breakOff();
  await eventually(async () => assert.match((await line(screen)()) ?? "", /보내지 못함 1/));
});

onScreen("the card goes on following a turn while another message is reserved behind it, and says when that is taken back", async (screen) => {
  await screen.open("seat-api");
  await sayTo(screen, "NOTES.md를 고쳐 주세요", "docs", "ci");
  await eventually(async () => assert.equal(await line(screen)(), "세션 2개에 보낸 말 · 허용 기다림 2"));
  const { followUp } = await screen.api("/api/follow-up", { project: projectId("seat-api"), session: idOf("docs"), text: "그다음에 할 말" });
  await wait(300);
  assert.equal(await line(screen)(), "세션 2개에 보낸 말 · 허용 기다림 2");
  await screen.api("/api/follow-up/cancel", { session: idOf("docs"), id: followUp.id });
  for (const name of ["docs", "ci"]) {
    const { turn } = await screen.api("/api/turn/active?session=" + idOf(name));
    await screen.api("/api/turn/stop", { turn });
  }
  await eventually(async () => assert.equal(await line(screen)(), "세션 2개에 보낸 말 · 멈춤 2"));
});

onScreen("the card is there until it was seen: its time begins when the person is back", async (screen) => {
  await screen.open("seat-api");
  // the twelve seconds a card stands, and the two between looks, pass faster; and the person looks elsewhere
  await screen.ask(`(() => {
    const real = window.setTimeout;
    window.setTimeout = (run, ms, ...more) => real(run, ms === 12000 ? 900 : ms === 2000 ? 100 : ms, ...more);
    document.hasFocus = () => Boolean(window.back);
  })()`);
  await sayTo(screen, "하는 일을 알려 주세요", "docs", "ci");
  await eventually(async () => assert.equal(await line(screen)(), "세션 2개에 보낸 말 · 끝남 2"));
  await wait(1500);
  assert.equal(await line(screen)(), "세션 2개에 보낸 말 · 끝남 2");
  await screen.page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 700, y: 600 });
  await screen.ask("(() => { window.back = true; })()");
  await wait(500);
  assert.equal(await line(screen)(), "세션 2개에 보낸 말 · 끝남 2");
  await eventually(async () => assert.deepEqual(await screen.batches(), []), 3000);
});

onScreen("what changes on the card leaves the key's place on it, and a card that stays hides nothing that ends later", async (screen) => {
  await screen.open("seat-api");
  await sayTo(screen, "바로 실패해 주세요", "docs", "ci");
  await eventually(async () => assert.equal(await line(screen)(), "세션 2개에 보낸 말 · 답하지 못함 2"));
  assert.deepEqual((await screen.batches())[0].rows.sort(), ["docs", "ci"].map((name) => titleOf(name) + " · 답하지 못함 · " + REASON).sort());
  await screen.ask("(() => { document.querySelector('#toasts .batch-head').focus(); })()");
  await screen.key("Enter");
  assert.deepEqual((await screen.batches())[0].rows, [], "one press folds it");
  // the talk goes on with one of them by hand: that one is not offered again, and its end is told of
  await elsewhere(screen, "ci", "이제 괜찮은지 알려 주세요");
  await eventually(async () => assert.ok((await screen.cards()).some((card) => card.startsWith(titleOf("ci") + " · 끝났습니다")), (await screen.cards()).join("\n")));
  assert.equal((await screen.batches())[0].act, "1개에 다시 보내기…");
  assert.ok(await screen.ask("document.activeElement?.className === 'batch-head'"));
});

onScreen("a turn that failed is told of with why, is marked until its talk is looked at, and is never said to have ended", async (screen) => {
  await screen.open("seat-api");
  await screen.bringOut("docs");
  await elsewhere(screen, "docs", "도중에 실패해 주세요");
  await eventually(async () => assert.equal(await screen.newestCard(), titleOf("docs") + " · 보낸 말에 답하지 못했습니다 · " + REASON));
  await eventually(async () => assert.match(await stateIn(screen, "docs"), /답하지 못함/));
  await screen.openTalk("docs");
  await eventually(async () => assert.equal(await screen.says("#chat .talk .turn-error"), REASON));
  await eventually(async () => assert.doesNotMatch(await stateIn(screen, "docs"), /답하지 못함/));
  await screen.openTalk("ci");
  await screen.ask("(() => { document.getElementById('refresh').click(); })()");
  await wait(1500);
  assert.ok(!(await screen.cards()).some((card) => card.includes("끝났습니다")), (await screen.cards()).join("\n"));
});

onScreen("words no session took are in the box again when its talk is opened, though it was shut when they failed", async (screen) => {
  await screen.open("seat-api");
  await screen.openTalk("docs");
  await screen.write("#chat .composer textarea", "한참 생각하고 바로 실패해 주세요");
  await screen.key("Enter", HOLDING.pick);
  await screen.openTalk("ci");
  await eventually(async () => assert.match(await screen.newestCard(), /보낸 말에 답하지 못했습니다/));
  assert.equal(await box(screen), "");
  await screen.openTalk("docs");
  await eventually(async () => assert.equal(await box(screen), "한참 생각하고 바로 실패해 주세요"));
  assert.equal(await screen.says("#chat .talk .turn-error"), REASON);
});

onScreen("a talk in a window that is rolled up is not looked at: what fails in it stays marked until it is unrolled", async (screen) => {
  await screen.open("seat-api");
  await screen.fromMenuOfRow("docs", "따로 뜨는 창으로 열기");
  const roll = (up: boolean) => screen.ask(`(() => { document.querySelector(".win-apart").classList.toggle("rolled", ${up}); })()`);
  await eventually(async () => assert.ok(await screen.ask(`Boolean(document.querySelector(".win-apart iframe")?.contentDocument?.querySelector("${SAID}"))`)));
  await roll(true);
  await elsewhere(screen, "docs", "도중에 실패해 주세요");
  await eventually(async () => assert.match(await stateIn(screen, "docs"), /답하지 못함/));
  await screen.ask("(() => { document.getElementById('refresh').click(); })()");
  await wait(1200);
  assert.match(await stateIn(screen, "docs"), /답하지 못함/);
  await roll(false);
  await eventually(async () => assert.doesNotMatch(await stateIn(screen, "docs"), /답하지 못함/));
});

onScreen("the button for what needs the person goes to each session that failed", async (screen) => {
  await screen.open("seat-api");
  for (const name of ["docs", "ci"]) await elsewhere(screen, name, "도중에 실패해 주세요");
  await eventually(async () => assert.match(await stateIn(screen, "docs") + (await stateIn(screen, "ci")), /답하지 못함.*답하지 못함/));
  const been: string[] = [];
  for (let press = 0; press < 3; press += 1) {
    await screen.press("#hub-bar .hub-need");
    await wait(700); // (it is looked at, and is out of the line)
    been.push(await screen.says("#chat .chat-title h2"));
  }
  for (const name of ["docs", "ci"]) assert.ok(been.includes(titleOf(name)), "it went to " + been.join(", "));
  assert.equal(new Set(been).size, 3);
});

onScreen("a failure in a project that was taken off the map stands in the list all the same", async (screen) => {
  await screen.open("seat-api");
  // (after it is opened it reads the other projects ahead, once: this one is on the map then)
  await eventually(async () => assert.deepEqual(await screen.ask(`["seat-web", "seat-ops"].map((name) => [...document.querySelectorAll("#list .ph")].some((one) => one.querySelector(".ph-name").textContent === name && /\\d/.test(one.querySelector(".ph-count")?.textContent ?? "")))`), [true, true]));
  await elsewhere(screen, "docs", "한참 생각하고 바로 실패해 주세요");
  await screen.showOnly("seat-web");
  const mine = () => screen.says(project("seat-api") + " .row-bang");
  assert.equal(await mine(), ""); // (the list knows nothing of its sessions)
  await eventually(async () => assert.match(await screen.newestCard(), /보낸 말에 답하지 못했습니다/));
  await eventually(async () => assert.equal(await mine(), "2")); // (the other one waits to be allowed something)
});

onScreen("a talk that a trace is drawn over is not looked at: what fails in it is told of, and stays marked until the trace is closed", async (screen) => {
  await screen.open("seat-api");
  await screen.openTalk("docs");
  await elsewhere(screen, "docs", "한참 생각하고 도중에 실패해 주세요");
  await screen.menuOf(SAID);
  await screen.choose("이 말이 오간 길 보기");
  await eventually(async () => assert.equal(await screen.says("#chat .chat-title h2"), "조각이 지나온 길"));
  await eventually(async () => assert.match(await screen.newestCard(), /보낸 말에 답하지 못했습니다/));
  await wait(500);
  assert.match(await stateIn(screen, "docs"), /답하지 못함/);
  await screen.press("#chat .chat-head .icon[title='따라가기 끝내기']");
  await eventually(async () => assert.equal(await screen.says("#chat .talk .turn-error"), REASON));
  await eventually(async () => assert.doesNotMatch(await stateIn(screen, "docs"), /답하지 못함/));
});

const COMPOSER = "#chat .composer textarea";
const LEFT = "#chat .composer .untaken .follow-up";

onScreen("words the session did not take stand over the box while something else is written, until they are put in it", async (screen) => {
  await screen.open("seat-api");
  await screen.openTalk("docs");
  const words = "한참 생각하고 바로 실패해 주세요. 오류 응답 절에는 재시도하는 예시도 하나 넣어 주세요";
  await screen.write(COMPOSER, words);
  await screen.key("Enter", HOLDING.pick);
  await screen.write(COMPOSER, "그 사이에 쓴 말");
  await eventually(async () => assert.match(await screen.says(LEFT), /^보내지 못한 말 한참 생각하고 바로 실패해 주세요/));
  assert.ok(await screen.ask(`(() => { const room = document.querySelector("#chat .composer").getBoundingClientRect(); return [...document.querySelectorAll("${LEFT} button")].every((one) => one.getBoundingClientRect().right <= room.right); })()`), "its buttons are in sight, however long the words are");
  assert.equal(await box(screen), "그 사이에 쓴 말");
  await screen.key("Enter", HOLDING.pick);
  await eventually(async () => assert.equal(await box(screen), ""));
  // also when the talk was shut meanwhile
  await screen.openTalk("ci");
  await screen.openTalk("docs");
  assert.match(await screen.says(LEFT), /^보내지 못한 말/);
  assert.equal(await box(screen), "", "it is not put in the box by itself, where the next press would send it");
  await screen.press(LEFT + " button", { saying: "입력칸에 넣기" });
  assert.equal(await box(screen), words);
  assert.equal(await screen.isThere(LEFT), false);
});

onScreen("words the session did not take are found in the window its talk was moved to meanwhile", async (screen) => {
  await screen.open("seat-api");
  await screen.openTalk("docs");
  await screen.write(COMPOSER, "한참 생각하고 바로 실패해 주세요");
  await screen.key("Enter", HOLDING.pick);
  await screen.fromMenuOfRow("docs", "따로 뜨는 창으로 열기");
  await eventually(async () => assert.equal(await screen.ask(`document.querySelector(".win-apart iframe")?.contentDocument?.querySelector("${COMPOSER}")?.value ?? null`), "한참 생각하고 바로 실패해 주세요"));
});

onScreen("the card shut before all of it was over comes back with what was not taken; two that are shut leave both their words", async (screen) => {
  await screen.open("seat-api");
  await sayTo(screen, "한참 생각하고 바로 실패해 주세요", "docs", "ci");
  await eventually(async () => assert.match((await line(screen)()) ?? "", /답하는 중 2/));
  await screen.press("#toasts .batch-shut");
  assert.deepEqual(await screen.batches(), []);
  await eventually(async () => assert.equal(await line(screen)(), "세션 2개에 보낸 말 · 답하지 못함 2"));
  assert.ok(!(await screen.cards()).some((card) => card.includes("보낸 말에 답하지 못했습니다")), "the card says it, and no other one does");
  await sayTo(screen, "이것도 바로 실패해 주세요", "tests", "cause");
  await eventually(async () => assert.deepEqual((await screen.batches()).map((one) => one.says), Array(2).fill("세션 2개에 보낸 말 · 답하지 못함 2")));
  for (let card = 0; card < 2; card += 1) await screen.press("#toasts .batch-shut");
  await screen.pick("docs", "ci");
  await screen.fromMenuOfRow("docs", "같은 말 보내기");
  const kept = await screen.ask<string>(`document.querySelector("${BOX}").value`);
  assert.ok(kept.includes("한참 생각하고") && kept.includes("이것도 바로"), kept);
});

onScreen("a reservation that failed is sent again in its place, also after the server was not reached; its row says the words it has now", async (screen) => {
  await screen.open("seat-api");
  await elsewhere(screen, "docs", "한참 생각해 주세요");
  await eventually(async () => assert.match(await stateIn(screen, "docs"), /작업 중/));
  await sayTo(screen, "바로 실패해 주세요", "docs", "ci");
  await eventually(async () => assert.equal(await line(screen)(), "세션 2개에 보낸 말 · 보내지 못함 1 · 답하지 못함 1"));
  await screen.openTalk("docs");
  await eventually(async () => assert.match(await screen.says("#chat .composer .reserved"), /예약 전송 실패/));
  await screen.breakOff("/api/follow-up/again");
  await screen.breakOff("/api/send");
  const again = async (words: string) => {
    await screen.press("#toasts .toast-act", { saying: "다시" });
    await screen.write(BOX, words);
    await screen.key("Enter", HOLDING.pick);
  };
  await again("고친 말로 바로 실패해 주세요");
  await eventually(async () => assert.equal(await line(screen)(), "세션 2개에 보낸 말 · 보내지 못함 2"));
  await screen.mend();
  await again("또 고친 말로 바로 실패해 주세요");
  await eventually(async () => assert.equal(await line(screen)(), "세션 2개에 보낸 말 · 보내지 못함 1 · 답하지 못함 1"));
  await eventually(async () => assert.match(await screen.says("#chat .composer .reserved"), /또 고친 말로/));
});

onScreen("the batch card draws approval waits inside the row and colours only failed counts red", async (screen) => {
  await screen.open("seat-api");
  await sayTo(screen, "NOTES.md를 고쳐 주세요", "docs", "ci");
  await eventually(async () => assert.equal(await line(screen)(), "세션 2개에 보낸 말 · 허용 기다림 2"));
  const askBox = await screen.ask<{ border: string; fits: boolean }>(`(() => {
    const btn = document.querySelector("#toasts .batch-list button");
    const word = btn.querySelector("span.tone-ask");
    return { border: getComputedStyle(word).borderTopWidth, fits: word.getBoundingClientRect().height <= btn.getBoundingClientRect().height };
  })()`);
  assert.deepEqual(askBox, { border: "0px", fits: true });
  for (const name of ["docs", "ci"]) {
    const { turn } = await screen.api("/api/turn/active?session=" + idOf(name));
    await screen.api("/api/turn/stop", { turn });
  }
  await eventually(async () => assert.equal(await line(screen)(), "세션 2개에 보낸 말 · 멈춤 2"));
  await screen.press("#toasts .batch-shut");

  // partial failure on two fresh waiting sessions: only the failed part of the summary is red
  await screen.breakOff("/api/send", `"session":"${idOf("tests")}"`);
  await sayTo(screen, "하는 일을 알려 주세요", "tests", "cause");
  await eventually(async () => assert.equal(await line(screen)(), "세션 2개에 보낸 말 · 보내지 못함 1 · 끝남 1"));
  const spans = await screen.ask<{ text: string; color: string }[]>(`
    [...document.querySelectorAll("#toasts .batch-how span")].map((one) => ({ text: one.textContent, color: getComputedStyle(one).color }))
  `);
  assert.equal(spans.length, 2);
  assert.equal(spans[0].text, "보내지 못함 1");
  assert.equal(spans[0].color, "rgb(208, 69, 63)");
  assert.equal(spans[1].text, "끝남 1");
  assert.notEqual(spans[1].color, "rgb(208, 69, 63)");
});

onScreen("a failed tile matches the row's red mark and stays marked when zoomed far out", async (screen) => {
  await screen.open("seat-api");
  await screen.bringOut("docs");
  await elsewhere(screen, "docs", "도중에 실패해 주세요");
  await eventually(async () => assert.match(await stateIn(screen, "docs"), /답하지 못함/));
  // wait until the snapshot reflects that the turn stopped so the tile is unfilled and its text turns red too
  await eventually(async () => assert.equal(await screen.isThere(tile("docs") + ".failed:not(.running)"), true));
  const colours = await screen.ask<{ rowBg: string; tileBg: string; tileWord: string }>(`(() => ({
    rowBg: getComputedStyle(document.querySelector(${JSON.stringify(row("docs") + " .row-bang.bad")})).backgroundColor,
    tileBg: getComputedStyle(document.querySelector(${JSON.stringify(tile("docs") + " .bang.bad")})).backgroundColor,
    tileWord: getComputedStyle(document.querySelector(${JSON.stringify(tile("docs") + " .tile-status span.bad")})).color,
  }))()`);
  assert.equal(colours.tileBg, colours.rowBg);
  assert.equal(colours.tileWord, "rgb(208, 69, 63)");
  // zoom out below FAR (0.75): the corner warning badge becomes visible even though .tile-meta hides
  await screen.press("#zoom-out");
  await screen.press("#zoom-out");
  await eventually(async () => assert.equal(await screen.ask("document.getElementById('world').dataset.level"), "far"));
  const far = await screen.ask<{ display: string; width: number }>(`(() => {
    const el = document.querySelector(${JSON.stringify(tile("docs") + " .tile-far-bad")});
    return { display: getComputedStyle(el).display, width: el.getBoundingClientRect().width };
  })()`);
  assert.notEqual(far.display, "none");
  assert.ok(far.width > 0);
});

onScreen("a reserved message shows on the row and tile, and can be cancelled from the session menu", async (screen) => {
  await screen.open("seat-api");
  await elsewhere(screen, "docs", "NOTES.md를 고쳐 주세요");
  await eventually(async () => assert.match(await stateIn(screen, "docs"), /허용 기다림/));
  await screen.api("/api/follow-up", { project: projectId("seat-api"), session: idOf("docs"), text: "그다음에 할 말" });
  await eventually(async () => assert.equal(await screen.says(row("docs") + " .row-reserved"), "예약"));
  await eventually(async () => assert.equal(await screen.says(tile("docs") + " .chipx.reserved"), "예약"));
  await screen.menuOf(row("docs") + " .row-open");
  const opened = await screen.menu();
  assert.ok(opened?.rows.includes("예약한 말 보기"), opened?.rows.join(", "));
  assert.ok(opened?.rows.includes("예약 취소"), opened?.rows.join(", "));
  await screen.choose("예약 취소");
  await eventually(async () => assert.match(await screen.newestCard(), /예약을 취소했습니다/));
  await eventually(async () => assert.equal(await screen.isThere(row("docs") + " .row-reserved"), false));
  await eventually(async () => assert.equal(await screen.isThere(tile("docs") + " .chipx.reserved"), false));
  const { turn } = await screen.api("/api/turn/active?session=" + idOf("docs"));
  if (turn) await screen.api("/api/turn/stop", { turn });
});
