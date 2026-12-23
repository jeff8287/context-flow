// A session kept at the top of the list, given a name of the person's own, or left out of the list: from its menu, with
// the way back, and from another screen, whose marks this one hears of from the server. What is hidden is out of sight
// everywhere, and what is pinned stands there whatever becomes of its project.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { eventually, home, idOf, onScreen, project, projectId, row, titleOf, type Screen } from "./screen.ts";

const pinnedAre = (screen: Screen, ...names: string[]) => eventually(async () => assert.deepEqual(await screen.pinned(), names));
const list = (screen: Screen) => screen.says("#list");
const isHidden = async (screen: Screen, name: string) => Boolean((await screen.snapshot("seat-api")).sessions.find((one) => one.id === idOf(name))?.hidden);
/** Hides a session from another screen, and waits until this one has left it out of its list. */
async function hideElsewhere(screen: Screen, name: string) {
  await screen.markElsewhere([name], { hide: true });
  await eventually(async () => assert.ok(!(await screen.isThere(row(name)))));
}

onScreen("a session is pinned to the top of the list from its menu, and let down again", async (screen) => {
  await screen.open("seat-api");
  await screen.fromMenuOfRow("fix", "목록 맨 위에 고정");
  await pinnedAre(screen, "fix");
  assert.equal((await screen.names(row("fix"))).length, 1, "it is not listed under its project too");
  await screen.fromMenuOfRow("fix", "고정 풀기");
  await pinnedAre(screen);
  assert.ok(await screen.isThere(row("fix")));
});

onScreen("a session is hidden from its menu, off the list and off the map, and undoing it brings both back", async (screen) => {
  await screen.open("seat-api");
  await screen.fromMenuOfRow("fix", "목록에서 숨기기");
  await eventually(async () => assert.ok(!(await screen.isThere(row("fix"))) && !(await screen.onMap()).includes("fix")));
  assert.ok((await list(screen)).includes("숨긴 세션 1개"));
  await screen.undo();
  await eventually(async () => assert.ok((await screen.isThere(row("fix"))) && (await screen.onMap()).includes("fix")));
  assert.ok(!(await list(screen)).includes("숨긴 세션"));
});

onScreen("a session given a name from its menu is called so everywhere, at the far end of a line and in an export too", async (screen) => {
  await screen.open("seat-api,seat-web");
  await screen.fromMenuOfRow("message", "별명 붙이기");
  await screen.write("#ask input", "별명 열하나");
  await screen.key("Enter");
  await eventually(async () => assert.match(await screen.says(row("message")), /^별명 열하나/));
  // a piece went from the one project to this session of the other: there too it has its new name
  const inSnapshot = JSON.stringify(await screen.snapshot("seat-api"));
  const inExport = JSON.stringify((await screen.api("/api/export?project=" + projectId("seat-api") + "," + projectId("seat-web") + "&as=json")).snapshot);
  for (const text of [inSnapshot, inExport]) {
    assert.ok(text.includes("별명 열하나"));
    assert.ok(!text.includes('"title":"' + titleOf("message") + '"'));
  }
});

onScreen("the window for a name says what the session is called without one, and an empty name brings that back", async (screen) => {
  await screen.open("seat-api");
  await screen.markElsewhere(["tests"], { name: "셋의 별명" });
  await eventually(async () => assert.match(await screen.says(row("tests")), /^셋의 별명/));
  await screen.fromMenuOfRow("tests", "별명 바꾸기");
  // (the name stands at the end, where no particle has to agree with it)
  assert.ok((await screen.says("#ask .ask-says")).endsWith("원래 이름으로 돌아갑니다: ‘" + titleOf("tests") + "’"));
  await screen.write("#ask input", "");
  await screen.key("Enter");
  await eventually(async () => assert.ok((await screen.says(row("tests"))).startsWith(titleOf("tests"))));
});

onScreen("undoing a hiding leaves what was done to the map since as it is", async (screen) => {
  await screen.open("seat-api");
  await screen.fromMenuOfRow("tests", "목록에서 숨기기");
  await screen.fromMenuOfRow("docs", "지도에서 내리기");
  await screen.undo();
  await eventually(async () => assert.ok((await screen.onMap()).includes("tests")));
  assert.ok(!(await screen.onMap()).includes("docs"));
});

onScreen("of several hidden together, the one that was hidden before goes off the map too and stays hidden when that is undone", async (screen) => {
  await screen.open("seat-api");
  await hideElsewhere(screen, "fix");
  assert.ok((await screen.onMap()).includes("fix"), "hidden elsewhere, it is still on this map");
  await screen.press("#list .hidden-fold");
  await screen.pick("fix", "tests");
  await screen.fromMenuOfRow("tests", "모두 목록에서 숨기기");
  await eventually(async () => assert.ok(!(await screen.onMap()).some((name) => name === "fix" || name === "tests")));
  await screen.undo();
  await eventually(async () => assert.equal(await isHidden(screen, "tests"), false));
  assert.equal(await isHidden(screen, "fix"), true);
});

onScreen("a pinned session hidden and brought back stands where it stood among the pinned ones", async (screen) => {
  await screen.open("seat-api");
  await screen.fromMenuOfRow("cause", "목록 맨 위에 고정");
  await pinnedAre(screen, "cause");
  await screen.fromMenuOfRow("docs", "목록 맨 위에 고정");
  await pinnedAre(screen, "cause", "docs");
  await screen.fromMenuOfRow("cause", "목록에서 숨기기");
  await pinnedAre(screen, "docs");
  await screen.undo();
  await pinnedAre(screen, "cause", "docs");
});

onScreen("hidden sessions stay off the map when their project is put on it", async (screen) => {
  await screen.open("seat-api");
  const before = (await screen.onMap()).length;
  // (the first would come as one worked in last; the other two have lines to sessions of their project, which must not
  // bring those along as if they were of another)
  const hidden = ["slow", "guide", "gemini"];
  await screen.markElsewhere(hidden, { hide: true });
  await screen.fromMenuOfProject("seat-web", "지도에 함께 올리기");
  await eventually(async () => assert.ok((await screen.onMap()).length > before));
  const shown = await screen.onMap();
  assert.deepEqual(shown.filter((name) => hidden.includes(name)), []);
});

onScreen("a pinned session is told of as it is now when its project leaves the map", async (screen) => {
  await screen.open("seat-api,seat-web");
  await screen.fromMenuOfRow("dedupe", "목록 맨 위에 고정");
  await pinnedAre(screen, "dedupe");
  await screen.fromMenuOfProject("seat-api", "지도에서 내리기");
  await eventually(async () => assert.ok(!(await screen.onMap()).includes("cause")));
  await eventually(async () => assert.match(await screen.says("#list .pins .row"), /허용 기다림/));
  assert.ok((await screen.asked("/api/sessions?project=" + projectId("seat-api"))).length, "its project was read for it");
});

onScreen("what another screen marks shows here at once, also on sessions that only the list has", async (screen) => {
  await screen.open("seat-web");
  await screen.fromMenuOfProject("seat-api", "펴기");
  await eventually(async () => assert.ok(await screen.isThere(row("docs"))));
  await screen.markElsewhere(["docs"], { hide: true });
  await screen.markElsewhere(["tests"], { name: "셋의 별명" });
  await screen.markElsewhere(["form"], { pin: true });
  await eventually(async () => assert.ok((await list(screen)).includes("숨긴 세션 1개") && (await list(screen)).includes("셋의 별명"), await list(screen)));
  await pinnedAre(screen, "form");
});

onScreen("the box that goes anywhere does not count a hidden session among those that wait", async (screen) => {
  await screen.open("seat-web");
  await screen.fromMenuOfProject("seat-api", "펴기");
  await eventually(async () => assert.ok(await screen.isThere(row("dedupe"))));
  const waits = () => screen.ask<boolean>(`Boolean([...document.querySelectorAll(".jump-row.project")].find((one) => one.textContent.includes("seat-api")).querySelector(".row-bang"))`);
  await screen.press("#jump");
  assert.equal(await waits(), true);
  await screen.key("Escape");
  await hideElsewhere(screen, "dedupe");
  await screen.press("#jump");
  assert.equal(await waits(), false);
});

onScreen("a pinned session of a project taken off the list is still listed and still counted", async (screen) => {
  await screen.open("seat-web");
  await screen.markElsewhere(["dedupe"], { pin: true });
  await pinnedAre(screen, "dedupe");
  await screen.fromMenuOfProject("seat-api", "목록에서 빼기");
  await eventually(async () => assert.ok(!(await screen.isThere(project("seat-api")))));
  await pinnedAre(screen, "dedupe");
  await eventually(async () => assert.match(await screen.says("#chips"), /^내 차례 1/));
});

onScreen("the foot of the list never says that more are on the map than there are", async (screen) => {
  await screen.open("seat-api");
  await screen.bringOut("repro");
  if (!(await screen.onMap()).includes("repro")) await screen.press(row("repro") + " .sw");
  await hideElsewhere(screen, "repro");
  for (const name of ["ci", "logs"]) {
    await screen.bringOut(name);
    await screen.press(row(name) + " .sw");
  }
  assert.equal((await screen.onMap()).length, 9);
  assert.match(await screen.says("#foot"), /^세션 9개 중 9개 켬/);
});

onScreen("a pinned session whose record is gone says so when it is pressed, and stands in nobody's way", async (screen) => {
  await screen.open("seat-api");
  const gone = "0de00000-0000-4000-8000-0000000000ff";
  await screen.markElsewhere(["tests"], { name: "셋의 별명" });
  const file = join(home, "flow", "marks.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), [gone]: { pinned: 5, last: { project: projectId("seat-web"), client: "claude", title: "사라진 세션", at: 5 } } }));
  await screen.open("seat-api");
  await screen.press("#list .pins .row .row-open");
  await eventually(async () => assert.match(await screen.newestCard(), /기록을 찾지 못했습니다.*\[고정 풀기\]/));
  const marked = await screen.api("/api/sessions/mark", { sessions: [idOf("cause"), gone], hide: true });
  assert.equal(marked.sessions.length, 2, "it can be marked together with one that is there");
});

onScreen("two pinned sessions pressed one after the other, while the first one's project is still being read, both come", async (screen) => {
  await screen.open("seat-api");
  await screen.markElsewhere(["form", "outside"], { pin: true });
  await pinnedAre(screen, "form", "outside");
  const late = await screen.hold("/api/snapshot");
  await screen.press(row("form") + " .row-open");
  assert.deepEqual(await screen.pinned(), ["form", "outside"], "the rows stay while the project is read");
  await screen.press(row("outside") + " .row-open");
  await late.letGo();
  await eventually(async () => {
    const shown = await screen.onMap();
    assert.ok(shown.includes("form") && shown.includes("outside"), "the map has " + shown.join(", "));
  });
  assert.equal(await screen.ask("document.querySelectorAll('.zone-name').length"), 3);
  assert.deepEqual((await screen.cards()).filter((card) => card.includes("못했습니다")), []);
});

onScreen("two marks heard while a button is held down come out in their order once it is let go", async (screen) => {
  await screen.open("seat-api");
  const at = await screen.emptyGround();
  // The page looks every 300 ms whether the button is still down, once for each mark it holds back. It is let go at
  // other moments between two looks each time, so that now the one and now the other is taken in first.
  for (const wait of [60, 130, 200, 270]) {
    await screen.carry(at, at, 0, 0);
    await screen.markElsewhere(["cause"], { pin: true });
    await delay(150);
    await screen.markElsewhere(["tests"], { pin: true });
    await delay(wait);
    await screen.letGo(at);
    await pinnedAre(screen, "cause", "tests");
    await delay(400); // (both have been taken in by then: neither is to take the other's place)
    await pinnedAre(screen, "cause", "tests");
    await screen.markElsewhere(["cause", "tests"], { pin: false });
    await pinnedAre(screen);
  }
});
