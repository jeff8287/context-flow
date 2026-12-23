// Picking several sessions, on the map and in the list, with a real mouse: what takes one up, what lets it go, and what
// must do neither. Which keys mean what is tried without a page in packages/web/test; here it is what the hand does.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOLDING, SAID, eventually, home, idOf, onScreen, projectId, row, tile, titleOf, type Screen, type Spot } from "./screen.ts";

const beside = ([x, y]: Spot, by: number): Spot => [x + by, y];

onScreen("a press on the empty map lets go of what is picked, also when the hand slips a pixel or two", async (screen) => {
  await screen.open("seat-api");
  for (const slip of [0, 1, 2]) {
    await screen.press(tile("fix"), { keys: HOLDING.pick });
    assert.deepEqual(await screen.pickedTiles(), ["fix"]);
    const ground = await screen.emptyGround();
    await screen.drag(ground, beside(ground, slip), 0, 1);
    assert.deepEqual(await screen.pickedTiles(), [], "after a slip of " + slip);
  }
});

onScreen("dragging the map moves it and keeps what is picked", async (screen) => {
  await screen.open("seat-api");
  await screen.press(tile("fix"), { keys: HOLDING.pick });
  const [x, y] = await screen.emptyGround();
  await screen.hover([x, y]); // (a tile stands a little higher while the pointer is on it)
  const before = await screen.spot(tile("fix"));
  await screen.drag([x, y], [x + 60, y - 20]);
  const after = await screen.spot(tile("fix"));
  assert.deepEqual([Math.round(after[0] - before[0]), Math.round(after[1] - before[1])], [60, -20]);
  assert.deepEqual(await screen.pickedTiles(), ["fix"]);
});

/** The tiles that a frame from one place to another touches, as they stand on the page. */
const touched = (screen: Screen, from: Spot, to: Spot) => screen.ask<string[]>(`(() => {
  const [left, right] = [${from[0]}, ${to[0]}].sort((a, b) => a - b);
  const [top, bottom] = [${from[1]}, ${to[1]}].sort((a, b) => a - b);
  return [...document.querySelectorAll("#world .tile")].filter((one) => {
    const box = one.getBoundingClientRect();
    return box.left < right && box.right > left && box.top < bottom && box.bottom > top;
  }).map((one) => one.dataset.id);
})()`);

onScreen("a frame drawn with Shift held takes the tiles it touches, beside what was picked before", async (screen) => {
  await screen.open("seat-api");
  await screen.press(tile("cause"), { keys: HOLDING.pick });
  // from below the last column up to the middle of its upper tile
  const ground = await screen.emptyGround();
  const [x] = await screen.spot(tile("dedupe"));
  const [, y] = await screen.spot(tile("batch"));
  const from: Spot = [x + 40, ground[1]];
  const to: Spot = [x - 40, y];
  const inFrame = await touched(screen, from, to);
  assert.ok(inFrame.length > 1 && !inFrame.includes(idOf("cause")), "the frame is of use to this test only when it takes some and not the one picked");
  await screen.carry(from, to, HOLDING.range);
  assert.ok(await screen.isThere("#sweep"), "the frame is seen while it is drawn");
  await screen.letGo(to, HOLDING.range);
  assert.ok(!(await screen.isThere("#sweep")));
  assert.deepEqual((await screen.pickedTiles()).map(idOf).sort(), [idOf("cause"), ...inFrame].sort());
});

onScreen("Escape gives up a frame, and letting the button go after that lets go of nothing", async (screen) => {
  await screen.open("seat-api");
  await screen.press(tile("fix"), { keys: HOLDING.pick });
  await screen.press(tile("tests"), { keys: HOLDING.pick });
  const from = await screen.emptyGround();
  const map = await screen.ask<{ right: number; top: number }>("document.getElementById('map').getBoundingClientRect().toJSON()");
  const to: Spot = [map.right - 30, map.top + 60];
  await screen.carry(from, to, HOLDING.range);
  assert.ok((await screen.pickedTiles()).length > 2);
  await screen.key("Escape");
  assert.deepEqual((await screen.pickedTiles()).sort(), ["fix", "tests"]);
  await screen.letGo(to); // Shift was let go before the button was
  assert.deepEqual((await screen.pickedTiles()).sort(), ["fix", "tests"]);
  await screen.press(await screen.emptyGround());
  assert.deepEqual(await screen.pickedTiles(), [], "the next press on the empty map lets go again");
});

onScreen("a row pressed with Shift held takes the run from the one picked last, and another press stretches it the other way", async (screen) => {
  await screen.open("seat-api");
  const listed = await screen.names("#list .row");
  assert.ok(listed.length > 5);
  const withShift = (name: string) => screen.press(row(name) + " .row-open", { keys: HOLDING.range });
  await screen.pick(listed[2]);
  await withShift(listed[4]);
  assert.deepEqual(await screen.pickedRows(), listed.slice(2, 5));
  await withShift(listed[1]);
  assert.deepEqual(await screen.pickedRows(), listed.slice(1, 5));
  assert.equal(await screen.says("#pick-bar b"), "세션 4개 고름");
  assert.ok(!(await screen.isThere("#chat:not([hidden])")), "no talk was opened by it");
});

onScreen("Alt held, a press opens the session in a window of its own and leaves the open talk as it is", async (screen) => {
  await screen.open("seat-api");
  await screen.openTalk("cause");
  for (const [name, place] of [["tests", tile("tests")], ["docs", row("docs") + " .row-open"]]) {
    await screen.press(place, { keys: HOLDING.window });
    // a window is a page of its own: what was said comes into it a moment later
    await eventually(async () => {
      const words = await screen.ask<string>(`document.querySelector('.win-apart[data-apart="${idOf(name)}"] iframe')?.contentDocument.querySelector("[data-item]")?.textContent ?? ""`);
      assert.ok(words, "the window of ‘" + titleOf(name) + "’ has nothing in it");
    });
    assert.equal(await screen.says("#chat .chat-title h2"), titleOf("cause"));
  }
  assert.deepEqual(await screen.pickedRows(), []);
});

onScreen("what is picked is told to a screen reader: on the tile, on the row, and as a count", async (screen) => {
  await screen.open("seat-api");
  await screen.press(tile("fix"), { keys: HOLDING.pick });
  await screen.press(tile("tests"), { keys: HOLDING.pick });
  const pressed = (what: string) => screen.ask<string | null>(`document.querySelector(${JSON.stringify(what)}).getAttribute("aria-pressed")`);
  assert.equal(await pressed(tile("fix")), "true");
  assert.equal(await pressed(row("fix") + " .row-open"), "true");
  assert.equal(await pressed(tile("cause")), null, "one that is not picked is no switch");
  assert.equal(await screen.ask("document.getElementById('pick-said').textContent"), "세션 2개 고름");
});

onScreen("a picked tile that has the keys is ringed twice, so that both can be seen", async (screen) => {
  await screen.open("seat-api");
  await screen.press(tile("fix"), { keys: HOLDING.pick });
  await screen.key("Tab"); // (the ring is drawn for who goes by the keys)
  await screen.ask(`document.querySelector(${JSON.stringify(tile("fix"))}).focus()`);
  assert.equal(await screen.ask(`getComputedStyle(document.querySelector(${JSON.stringify(tile("fix"))})).outlineStyle`), "double");
});

onScreen("a piece let go on the bar of what is picked begins nothing", async (screen) => {
  await screen.open("seat-api");
  await screen.openTalk("cause");
  await screen.press(tile("fix"), { keys: HOLDING.pick });
  await screen.press(tile("tests"), { keys: HOLDING.pick });
  await screen.hover(SAID);
  await screen.drag(await screen.spot(SAID + " .acts .grab"), await screen.spot("#pick-bar b"));
  assert.equal(await screen.says("#chat .chat-title h2"), titleOf("cause"), "the talk is still there, and no new session is begun");
  assert.ok(await screen.isThere(SAID));
});

onScreen("with every session of an area picked, a press takes one off or opens it, also when the hand slips", async (screen) => {
  await screen.open("seat-api,seat-web");
  await screen.menuOf(`.zone-name[data-project="${projectId("seat-api")}"]`);
  await screen.choose("이 영역의 세션");
  const all = await screen.pickedTiles();
  assert.ok(all.length > 2);
  const one = await screen.spot(tile("fix"));
  await screen.drag(one, beside(one, 2), HOLDING.pick, 1);
  assert.deepEqual(await screen.pickedTiles(), all.filter((name) => name !== "fix"));
  await screen.press(one, { keys: HOLDING.pick });
  assert.equal((await screen.pickedTiles()).length, all.length);
  await screen.drag(one, beside(one, 2), 0, 1);
  await eventually(async () => assert.equal(await screen.says("#chat .chat-title h2"), titleOf("fix")));
  assert.deepEqual(await screen.pickedTiles(), []);
});

onScreen("opening an exported record lets go of what is picked, a pinned session too", async (screen) => {
  await screen.open("seat-api");
  await screen.markElsewhere(["tests"], { pin: true });
  await eventually(async () => assert.deepEqual(await screen.pinned(), ["tests"]));
  await screen.pick("tests");
  assert.deepEqual(await screen.pickedRows(), ["tests"]);
  const file = join(home, "seat-web.json");
  writeFileSync(file, JSON.stringify(await screen.api("/api/export?project=" + projectId("seat-web") + "&as=json")));
  await screen.page.files("#bundle-file", [file]);
  await eventually(async () => assert.ok(await screen.isThere("#frozen:not([hidden])"), "the exported record is not open"));
  assert.ok(await screen.isThere("#pick-bar[hidden]"));
  assert.deepEqual(await screen.pickedRows(), []);
});

onScreen("the tip of a row says which keys pick it and which opens a window", async (screen) => {
  await screen.open("seat-api");
  const tip = await screen.ask<string>(`document.querySelector(${JSON.stringify(row("fix") + " .row-open")}).title`);
  const [pick, window] = process.platform === "darwin" ? ["⌘나 Shift를 누른 채", "⌥을 누른 채"] : ["Ctrl이나 Shift를 누른 채", "Alt를 누른 채"];
  assert.ok(tip.includes(pick) && tip.includes(window), tip);
});

onScreen("an active status chip keeps readable text while hovered in both light and dark themes", async (screen) => {
  await screen.open("seat-api");
  for (const dark of [false, true]) {
    if (dark) await screen.press("#theme");
    await screen.press("#chips .chip", { saying: "답 기다림" });
    await screen.hover("#chips .chip.on");
    const colours = await screen.ask<{ color: string; bg: string }>("(() => { const s = getComputedStyle(document.querySelector('#chips .chip.on')); return { color: s.color, bg: s.backgroundColor }; })()");
    assert.notEqual(colours.color, colours.bg, "theme=" + (dark ? "dark" : "light") + ": " + JSON.stringify(colours));
    await screen.press("#chips .chip.on");
  }
});

onScreen("Escape inside the search box, composer, or IME composition keeps picked sessions", async (screen) => {
  await screen.open("seat-api");
  await screen.pick("fix", "tests", "docs");
  // search box: Escape clears the search query without clearing picked sessions
  await screen.write("#find", "테스트");
  await screen.key("Escape");
  assert.equal(await screen.ask("document.getElementById('find').value"), "");
  assert.deepEqual((await screen.pickedRows()).sort(), ["docs", "fix", "tests"]);
  // composer textarea: Escape does not clear picked sessions
  await screen.openTalk("cause");
  await screen.pick("fix", "tests");
  await screen.write("#chat .composer textarea", "초안");
  await screen.key("Escape");
  assert.deepEqual((await screen.pickedRows()).sort(), ["fix", "tests"]);
  // IME composition Escape outside fields does not clear picked sessions
  await screen.ask("(() => { document.activeElement?.blur(); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true })); })()");
  assert.deepEqual((await screen.pickedRows()).sort(), ["fix", "tests"]);
  // plain Escape outside fields still clears picked sessions
  await screen.key("Escape");
  assert.deepEqual(await screen.pickedRows(), []);
});
