// What goes from the screen to several sessions at once: the same words, or the pieces kept in the basket. It is tried
// with the answers of the server coming late, or not coming, since that is where words are lost or said twice; the
// stand-ins of the demo then answer for real.
import assert from "node:assert/strict";
import { HOLDING, SAID, eventually, idOf, onScreen, projectId, titleOf, type Screen } from "./screen.ts";

const BOX = "#ask textarea";
const inTheBox = (screen: Screen) => screen.ask<string>(`document.querySelector("${BOX}").value`);
/** Opens the window that says the same to all that are picked, from the row of one of them. */
const sayTheSame = (screen: Screen, from: string) => screen.fromMenuOfRow(from, "같은 말 보내기");
const send = (screen: Screen) => screen.key("Enter", HOLDING.pick); // ⌘Enter, or Ctrl+Enter
/** The requests the records of a session's project have of it, as they were typed. */
const saidTo = async (screen: Screen, name: string) => (await screen.snapshot("seat-api")).items.filter((one) => one.sessionId === idOf(name) && one.kind === "prompt").map((one) => one.label);

/** Keeps the first thing said in a session's talk as a piece in the basket. */
async function keepAPiece(screen: Screen, from: string) {
  await screen.openTalk(from);
  await screen.menuOf(SAID);
  await screen.choose("조각으로 담기");
  assert.equal(await screen.ask("document.querySelectorAll('#chat .basket .piece').length"), 1);
}

onScreen("Escape after a press on the words of the window shuts that window alone", async (screen) => {
  await screen.open("seat-api");
  await screen.pick("tests", "docs");
  await sayTheSame(screen, "tests");
  await screen.press("#ask .ask-title");
  await screen.key("Escape");
  assert.ok(!(await screen.isThere("#ask")));
  assert.deepEqual((await screen.pickedRows()).sort(), ["docs", "tests"]);
});

onScreen("words that were written and not sent are in the box again the next time", async (screen) => {
  await screen.open("seat-api");
  await screen.pick("tests", "docs");
  await sayTheSame(screen, "tests");
  await screen.write(BOX, "다시 볼 말");
  await screen.key("Escape");
  await sayTheSame(screen, "tests");
  assert.equal(await inTheBox(screen), "다시 볼 말");
});

onScreen("words that got to nobody are said to have failed, session by session, and are in the box again", async (screen) => {
  await screen.open("seat-api");
  await screen.pick("tests", "docs");
  await sayTheSame(screen, "tests");
  await screen.write(BOX, "다시 볼 말");
  await screen.breakOff("/api/send");
  await send(screen);
  await eventually(async () => assert.equal((await screen.batches())[0]?.says, "세션 2개에 보낸 말 · 보내지 못함 2"));
  const [said] = await screen.batches();
  assert.deepEqual(said.rows.sort(), ["docs", "tests"].map((name) => titleOf(name) + " · 보내지 못함 · 서버에 닿지 않습니다").sort());
  await screen.press("#toasts .batch-shut"); // (shut with words that got to nobody, it leaves them for the next time)
  await screen.mend();
  await sayTheSame(screen, "tests");
  assert.equal(await inTheBox(screen), "다시 볼 말");
});

onScreen("words still on their way get to the sessions they were written for when another project is put on the map", async (screen) => {
  await screen.open("seat-api");
  await screen.pick("cause", "tests", "docs");
  await sayTheSame(screen, "tests");
  await screen.write(BOX, "모두에게 하는 말");
  const late = await screen.hold("/api/send");
  await send(screen);
  await screen.showOnly("seat-web");
  await late.letGo();
  await eventually(async () => assert.equal((await screen.batches())[0]?.says, "세션 3개에 보낸 말 · 끝남 3"));
  const sent = (await screen.asked("/api/send")).map((body) => JSON.parse(body) as { session: string; project: string });
  assert.deepEqual(sent.map((one) => [one.session, one.project]).sort(), ["cause", "tests", "docs"].map((name) => [idOf(name), projectId("seat-api")]).sort());
  for (const name of ["cause", "tests", "docs"]) {
    await eventually(async () => assert.equal((await saidTo(screen, name)).filter((words) => words === "모두에게 하는 말").length, 1, name + " was told once"));
  }
});

onScreen("words sent again after they failed leave alone what was begun since", async (screen) => {
  await screen.open("seat-api");
  await screen.pick("docs", "cause");
  await sayTheSame(screen, "docs");
  await screen.write(BOX, "첫째 말");
  const late = await screen.hold("/api/send");
  await send(screen);
  await sayTheSame(screen, "docs");
  await screen.write(BOX, "둘째 초안");
  await screen.key("Escape");
  await late.breakOff();
  await eventually(async () => assert.equal((await screen.batches())[0]?.says, "세션 2개에 보낸 말 · 보내지 못함 2"));
  await screen.mend();
  await screen.press("#toasts .toast-act", { saying: "다시 보내기" });
  assert.equal(await inTheBox(screen), "첫째 말");
  await send(screen);
  await eventually(async () => assert.deepEqual((await screen.batches()).map((one) => one.says), ["세션 2개에 보낸 말 · 끝남 2"])); // (it took the place of the first)
  await sayTheSame(screen, "docs");
  assert.equal(await inTheBox(screen), "둘째 초안");
});

onScreen("a summary that is done after its project left the map still says which project it is of", async (screen) => {
  await screen.open("seat-api");
  const late = await screen.hold("/api/summary");
  await screen.fromMenuOfRow("cause", "요약해서 바구니에 담기");
  await screen.showOnly("seat-web");
  await late.letGo();
  await eventually(async () => assert.match(await screen.newestCard(), /^요약을 바구니에 담았습니다/));
  await eventually(async () => {
    const [piece] = (await screen.api("/api/basket")).pieces;
    assert.equal(piece?.where?.project, projectId("seat-api"));
  });
});

onScreen("a piece given twice waits once, and taken back it is attached to the open talk again", async (screen) => {
  await screen.open("seat-api");
  await keepAPiece(screen, "cause");
  await screen.openTalk("tests");
  const attached = () => screen.ask<number>("document.querySelectorAll('#chat .basket .piece.on').length");
  await screen.press("#chat .basket .piece-body");
  assert.equal(await attached(), 1);

  await screen.fromMenuOfRow("docs", "바구니 조각");
  await eventually(async () => assert.match(await screen.newestCard(), /에 조각을 걸었습니다/));
  assert.equal((await screen.waitingFor("docs")).length, 1);
  assert.equal(await attached(), 0, "it goes with what is said there, not here");

  await screen.fromMenuOfRow("docs", "바구니 조각");
  await eventually(async () => assert.match(await screen.newestCard(), /이미 걸려 있습니다/));
  assert.equal((await screen.waitingFor("docs")).length, 1);

  await screen.undo();
  await eventually(async () => assert.equal(await attached(), 1));
  assert.equal((await screen.waitingFor("docs")).length, 0);
});

onScreen("a piece that cannot be taken back is said to be there still", async (screen) => {
  await screen.open("seat-api");
  await keepAPiece(screen, "cause");
  await screen.fromMenuOfRow("docs", "바구니 조각");
  await eventually(async () => assert.match(await screen.newestCard(), /에 조각을 걸었습니다/));
  await screen.breakOff("/api/queue/cancel");
  await screen.undo();
  await eventually(async () => assert.match(await screen.newestCard(), /^되돌리지 못한 조각이 있습니다/));
  assert.equal((await screen.waitingFor("docs")).length, 1);
});

onScreen("undoing what was taken back meanwhile says so, and not that it was undone", async (screen) => {
  await screen.open("seat-api");
  await keepAPiece(screen, "cause");
  await screen.fromMenuOfRow("docs", "바구니 조각");
  await eventually(async () => assert.match(await screen.newestCard(), /에 조각을 걸었습니다/));
  for (const { id } of await screen.waitingFor("docs")) await screen.api("/api/queue/cancel", { session: idOf("docs"), id });
  await screen.undo();
  await eventually(async () => assert.match(await screen.newestCard(), /이미 취소되었습니다/));
});

onScreen("of a piece given to several, the one it did not get to is told before the one where it waited already", async (screen) => {
  await screen.open("seat-api");
  await keepAPiece(screen, "tests");
  await screen.fromMenuOfRow("docs", "바구니 조각");
  await eventually(async () => assert.match(await screen.newestCard(), /에 조각을 걸었습니다/));
  await screen.clearCards();
  await screen.breakOff("/api/queue", `"session":"${idOf("cause")}"`);
  await screen.pick("docs", "cause", "fix");
  await screen.fromMenuOfRow("docs", "바구니 조각");
  await eventually(async () => assert.match(await screen.newestCard(), /에 조각을 걸었습니다/));
  const said = await screen.newestCard();
  assert.ok(said.includes(titleOf("fix") + "’ 세션에"), "the one it got to: " + said);
  assert.ok(said.includes("‘" + titleOf("cause") + "’: 서버에 닿지 않습니다") && !said.includes("이미 걸려"), said);
  assert.equal((await screen.waitingFor("fix")).length, 1);
});
