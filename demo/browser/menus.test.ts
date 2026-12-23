// The menus a right press opens, each on what it is of; and what is chosen from them that changes the map, with the way
// back from it. (What marks a session, a pin or a name or hiding, is in marks.test.ts.)
import assert from "node:assert/strict";
import { SAID, eventually, line, onScreen, project, projectId, row, tile, titleOf, type Spot } from "./screen.ts";

const has = (rows: string[], ...wanted: string[]) => { for (const one of wanted) assert.ok(rows.some((label) => label.startsWith(one)), "‘" + one + "’ is not among " + JSON.stringify(rows)); };
const hasNot = (rows: string[], ...unwanted: RegExp[]) => { for (const one of unwanted) assert.ok(!rows.some((label) => one.test(label)), one + " is among " + JSON.stringify(rows)); };

onScreen("a right press on a session opens the menu of it, the same on its tile as on its row", async (screen) => {
  await screen.open("seat-api");
  const onTile = await screen.menuOf(tile("tests"));
  assert.equal(onTile.title, titleOf("tests"));
  has(onTile.rows, "대화 열기", "따로 뜨는 창으로 열기", "지도에서 내리기", "요약해서 바구니에 담기", "목록 맨 위에 고정", "별명 붙이기…", "목록에서 숨기기");
  await screen.key("Escape");
  assert.equal(await screen.menu(), null);
  assert.deepEqual(await screen.menuOf(row("tests") + " .row-open"), onTile);
  assert.deepEqual(await screen.pickedRows(), [], "it is asked about, not picked");
});

onScreen("a right press on a line of the map opens the menu of the two sessions it ties", async (screen) => {
  await screen.open("seat-api");
  const onWords = await screen.menuOf(line("fix", "docs"));
  assert.equal(onWords.title, "‘" + titleOf("fix") + "’ → ‘" + titleOf("docs") + "’");
  has(onWords.rows, "오간 맥락 보기", "두 세션 나란히 보기", "두 세션만 지도에 남기기", "두 세션 고르기");
  await screen.key("Escape");
  // and on the line itself: the first place along it that nothing lies over
  const onLine = await screen.ask<Spot | null>(`(() => {
    const words = document.querySelector(${JSON.stringify(line("fix", "docs"))});
    const path = document.querySelector('#links [data-a="' + words.dataset.a + '"][data-b="' + words.dataset.b + '"] path.press');
    for (let part = 0.1; part < 1; part += 0.05) {
      const on = path.getPointAtLength(path.getTotalLength() * part).matrixTransform(path.getScreenCTM());
      if (document.elementFromPoint(on.x, on.y) === path) return [on.x, on.y];
    }
    return null;
  })()`);
  assert.ok(onLine, "the line can be pressed nowhere");
  assert.deepEqual(await screen.menuOf(onLine), onWords);
  await screen.choose("두 세션 고르기");
  assert.deepEqual((await screen.pickedTiles()).sort(), ["docs", "fix"]);
});

onScreen("a right press on a project opens the menu of it, in the list and at the head of its area on the map", async (screen) => {
  await screen.open("seat-api,seat-web");
  const inList = await screen.menuOf(project("seat-api") + " .ph-name");
  assert.equal(inList.title, "seat-api");
  has(inList.rows, "접기", "이 프로젝트만 보기", "지도에서 내리기", "펴진 세션", "여기서 새 세션…", "목록에서 빼기");
  await screen.key("Escape");
  const onMap = await screen.menuOf(`.zone-name[data-project="${projectId("seat-api")}"]`);
  assert.equal(onMap.title, "seat-api");
  has(onMap.rows, "이 영역을 화면에 맞추기", "이 프로젝트만 보기", "이 영역의 세션", "목록에서 빼기");
});

onScreen("a right press on words in a talk opens the menu of what can be done with them", async (screen) => {
  await screen.open("seat-api");
  await screen.openTalk("cause");
  has((await screen.menuOf(SAID)).rows, "조각으로 담기", "고쳐 보내기…", "글 복사", "이 말이 오간 길 보기");
  await screen.choose("조각으로 담기");
  assert.equal(await screen.ask("document.querySelectorAll('#chat .basket .piece').length"), 1, "what was chosen was done");
});

onScreen("a right press on the empty map opens the menu of the map", async (screen) => {
  await screen.open("seat-api");
  has((await screen.menuOf(await screen.emptyGround())).rows, "새 세션…", "한눈에 들어오게 맞추기", "시간 흐름 펴기", "지도의 세션", "모두 지도에서 내리기");
});

onScreen("a right press on one of several picked sessions is about all of them, on another it is about that one", async (screen) => {
  await screen.open("seat-api");
  await screen.pick("fix", "tests");
  const many = await screen.menuOf(tile("tests"));
  assert.equal(many.title, "세션 2개");
  has(many.rows, "창으로 함께 열기", "둘을 나란히 보기", "이것들만 지도에 남기기", "같은 말 보내기…", "모두 맨 위에 고정", "고른 것만 내보내기…");
  await screen.key("Escape");
  assert.equal((await screen.pickedRows()).length, 2, "Escape shuts the menu alone");
  assert.equal((await screen.menuOf(tile("docs"))).title, titleOf("docs"));
  assert.deepEqual(await screen.pickedRows(), []);
});

onScreen("a press beside a menu shuts it and does nothing else, a right press beside it opens the menu of what lies there", async (screen) => {
  await screen.open("seat-api");
  const docs = await screen.spot(tile("docs"));
  await screen.menuOf(tile("cause"));
  await screen.press(docs);
  assert.equal(await screen.menu(), null);
  assert.ok(!(await screen.isThere("#chat:not([hidden])")), "the talk of what lay there was not opened");
  await screen.menuOf(tile("cause"));
  assert.equal((await screen.menuOf(docs)).title, titleOf("docs"));
});

onScreen("one session left alone on the map, and the others brought back", async (screen) => {
  await screen.open("seat-api");
  const before = (await screen.onMap()).sort();
  await screen.fromMenuOfRow("fix", "이 세션만");
  assert.deepEqual(await screen.onMap(), ["fix"]);
  await screen.undo();
  assert.deepEqual((await screen.onMap()).sort(), before);
});

onScreen("undoing it once another project is on the map leaves that map alone and says so", async (screen) => {
  await screen.open("seat-api");
  await screen.fromMenuOfRow("fix", "이 세션만");
  await screen.showOnly("seat-web");
  const web = await screen.onMap();
  assert.ok(web.length > 1);
  await screen.undo();
  assert.match(await screen.newestCard(), /^되돌리지 못했습니다/);
  assert.deepEqual(await screen.onMap(), web);
});

onScreen("one session left alone says how many were taken off, also when its project comes on the map with it", async (screen) => {
  await screen.open("seat-api");
  const before = await screen.onMap();
  await screen.fromMenuOfProject("seat-web", "펴기");
  await screen.fromMenuOfRow("form", "이 세션만");
  await eventually(async () => assert.deepEqual(await screen.onMap(), ["form"]));
  assert.ok((await screen.newestCard()).includes("다른 세션 " + before.length + "개를 지도에서 내렸습니다"), await screen.newestCard());
});

onScreen("two sessions put side by side are both seen, also when the left one had been folded away", async (screen) => {
  await screen.open("seat-api");
  await screen.openTalk("tests");
  await screen.fromMenuOfRow("cause", "지금 대화와 나란히 보기");
  await eventually(async () => assert.ok(await screen.isThere("#app.chat-compare #comparison-pane:not([hidden])"), "they are not side by side"));
  await screen.press("#chat > .chat-head .win-btn[title^='아래 독으로 최소화']");
  assert.ok(await screen.isThere("#chat.minimized"));
  await screen.fromMenuOfRow("docs", "지금 대화와 나란히 보기");
  await eventually(async () => {
    const [left, right] = await screen.ask<number[]>("['#chat:not(.minimized)', '#comparison-pane'].map((one) => document.querySelector(one)?.offsetWidth ?? 0)");
    assert.ok(left > 100 && right > 100, "they are " + left + " and " + right + " wide");
  });
  assert.equal(await screen.says("#chat .chat-title h2"), titleOf("tests"));
});

onScreen("a client that cannot be told which session to go on with is offered its folder alone", async (screen) => {
  await screen.open("seat-api,seat-web");
  await screen.bringOut("geminiApp");
  const app = await screen.menuOf(row("geminiApp") + " .row-open");
  has(app.rows, "터미널에서 폴더 열기");
  hasNot(app.rows, /이어 쓰/);
  await screen.key("Escape");
  has((await screen.menuOf(row("tests") + " .row-open")).rows, "터미널에서 이어 쓰기", "이어 쓰기 명령 복사");
});

onScreen("a project taken off the list has a menu to put it back, and nothing that is of no use there", async (screen) => {
  await screen.open("seat-web");
  await screen.fromMenuOfProject("seat-api", "목록에서 빼기");
  await eventually(async () => assert.ok(!(await screen.isThere(project("seat-api")))));
  await screen.press("#list .proj-fold", { saying: "목록에서 뺀 프로젝트" });
  const gone = await screen.menuOf(project("seat-api") + ".gone");
  has(gone.rows, "목록에 다시 넣기");
  hasNot(gone.rows, /펴기|접기|빼기/);
  await screen.choose("목록에 다시 넣기");
  await eventually(async () => assert.ok(await screen.isThere(project("seat-api") + ":not(.gone)"), "it is not back on the list"));
});

onScreen("a list narrowed by a word has nothing to fold in the menu of a project", async (screen) => {
  await screen.open("seat-api");
  const fold = /^(펴기|접기)$/;
  assert.ok((await screen.menuOf(project("seat-api") + " .ph-name")).rows.some((label) => fold.test(label)));
  await screen.key("Escape");
  await screen.write("#find", "예약");
  hasNot((await screen.menuOf(project("seat-api") + " .ph-name")).rows, fold);
});

onScreen("exporting what is picked is said of that one time, and the export button is for the map again", async (screen) => {
  await screen.open("seat-api");
  await screen.pick("fix", "tests");
  await screen.fromMenuOfRow("fix", "고른 것만 내보내기");
  assert.match(await screen.says("#io-menu:not([hidden]) #io-what"), /^고른 세션 2개/);
  await screen.press("#io");
  assert.ok(await screen.isThere("#io-menu[hidden]"));
  await screen.press("#io");
  assert.match(await screen.says("#io-menu:not([hidden]) #io-what"), /^지도에 켠 세션/);
});
