// Map same-request frames (never enclosing non-members, off-map count & menu, hover highlight)
// and timeline/lanes evidence-grade dashes, folded-gap tooltips, and drawer legend symbols.
import assert from "node:assert/strict";
import { HOLDING, eventually, idOf, onScreen, row, tile, type Screen } from "./screen.ts";

const BOX = "#ask textarea";

async function sayTo(screen: Screen, words: string, ...all: string[]) {
  await screen.pick(...all);
  await screen.fromMenuOfRow(all[0], "같은 말 보내기");
  await screen.write(BOX, words);
  await screen.key("Enter", HOLDING.pick);
  await screen.key("Escape");
}

onScreen("same-request frames enclose only member tiles, note off-map receivers, highlight on hover, and have a menu", async (screen) => {
  await screen.open("seat-api");
  // turn ci off so one of the three receivers is off-map
  await screen.bringOut("ci");
  if (await screen.isThere(tile("ci"))) await screen.press(row("ci") + " .sw");
  await eventually(async () => assert.equal(await screen.isThere(tile("ci")), false));

  const longPrompt = "예약 API의 오류 응답 형식을 한 번에 점검하고, 중복 요청 시 상태 코드와 재시도 안내 문구를 통일한 초안을 핵심 변경 파일과 함께 세 줄로 정리해 주세요.";
  assert.ok(longPrompt.length >= 80);
  await sayTo(screen, longPrompt, "docs", "tests", "ci");

  // wait until the map draws the same-request frames for docs and tests
  await eventually(async () => {
    const names = await screen.ask<string[]>("[...document.querySelectorAll('#world .same-name')].map((one) => one.textContent)");
    assert.ok(names.some((text) => text.includes("같은 요청")), names.join(", "));
  }, 15_000);

  const check = await screen.ask<{
    frames: number;
    primaryText: string;
    nonMembersInside: string[];
    membersOutside: string[];
  }>(`(() => {
    const members = new Set([${JSON.stringify(idOf("docs"))}, ${JSON.stringify(idOf("tests"))}]);
    const frames = [...document.querySelectorAll("#world .same")].map((one) => one.getBoundingClientRect());
    const tiles = [...document.querySelectorAll("#world .tile")].map((one) => ({ id: one.dataset.id, rect: one.getBoundingClientRect() }));
    const overlap = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    const nonMembersInside = tiles.filter((t) => !members.has(t.id) && frames.some((f) => overlap(f, t.rect))).map((t) => t.id);
    const membersOutside = tiles.filter((t) => members.has(t.id) && !frames.some((f) => overlap(f, t.rect))).map((t) => t.id);
    const primary = document.querySelector("#world .same-name:not(.part)");
    return { frames: frames.length, primaryText: primary?.textContent ?? "", nonMembersInside, membersOutside };
  })()`);
  assert.equal(check.frames, 2, "docs and tests are separated by non-member tiles, so they get separate frames");
  assert.deepEqual(check.nonMembersInside, [], "no non-member tile may lie inside a same-request frame");
  assert.deepEqual(check.membersOutside, [], "every on-map member must be framed");
  assert.match(check.primaryText, /지도 밖 1/);

  // hover the primary label: member tiles & frames light up, non-members dim
  await screen.hover("#world .same-name:not(.part)");
  const lit = await screen.ask<{ focus: boolean; tiles: string[]; frames: number }>(`(() => ({
    focus: document.getElementById("world").classList.contains("focus"),
    tiles: [...document.querySelectorAll("#world .tile.lit")].map((one) => one.dataset.id).sort(),
    frames: document.querySelectorAll("#world .same.lit").length,
  }))()`);
  assert.equal(lit.focus, true);
  assert.deepEqual(lit.tiles, [idOf("docs"), idOf("tests")].sort());
  assert.equal(lit.frames, 2);

  // right-click the label: dedicated menu can put the off-map receiver on the map
  await screen.menuOf("#world .same-name:not(.part)");
  const opened = await screen.menu();
  assert.ok(opened?.rows.includes("지도 밖 세션 1개 올리기"), opened?.rows.join(", "));
  assert.ok(opened?.rows.includes("받은 세션 2개 고르기"), opened?.rows.join(", "));
  await screen.choose("지도 밖 세션 1개 올리기");
  await eventually(async () => assert.equal(await screen.isThere(tile("ci")), true));
  await eventually(async () => assert.doesNotMatch(await screen.says("#world .same-name:not(.part)"), /지도 밖/));
});

onScreen("timeline arrows follow evidence grade dashes, folded rests show tooltips, and legend adds drawer marks while open", async (screen) => {
  await screen.open("seat-api");
  assert.equal(await screen.ask("document.querySelectorAll('#legend .lane-leg').length"), 0, "no lane legend while drawer is closed");
  await screen.press("#lanes-toggle");
  await eventually(async () => assert.equal(await screen.isThere("#drawer:not([hidden])"), true));

  const lanes = await screen.ask<{
    recordedDash: string[];
    readDash: string[];
    foundDash: string[];
    readTips: string[];
    foundTips: string[];
    foldTips: string[];
    legendLabels: string[];
  }>(`(() => {
    const dash = (sel) => [...document.querySelectorAll(sel)].map((one) => getComputedStyle(one).strokeDasharray);
    const tips = [...document.querySelectorAll("#lanes .lane-press title")].map((one) => one.textContent ?? "");
    return {
      recordedDash: dash("#lanes .lane-flow:not(.read):not(.found) path:not(.head)"),
      readDash: dash("#lanes .lane-flow.read path:not(.head)"),
      foundDash: dash("#lanes .lane-flow.found path:not(.head)"),
      readTips: tips.filter((t) => t.includes("읽었다고")),
      foundTips: tips.filter((t) => t.includes("글자를 견줘")),
      foldTips: [...document.querySelectorAll("#lanes .lane-fold-hit title")].map((one) => one.textContent ?? ""),
      legendLabels: [...document.querySelectorAll("#legend .lane-leg")].map((one) => one.textContent ?? ""),
    };
  })()`);
  assert.ok(lanes.recordedDash.length > 0 && lanes.recordedDash.every((d) => d === "none"), "recorded arrows stay solid: " + lanes.recordedDash);
  assert.ok(lanes.readDash.length > 0 && lanes.readDash.every((d) => d !== "none"), "read arrows are long-dashed: " + lanes.readDash);
  assert.ok(lanes.foundDash.length > 0 && lanes.foundDash.every((d) => d !== "none"), "paste arrows are dashed: " + lanes.foundDash);
  assert.notEqual(lanes.readDash[0], lanes.foundDash[0], "read and paste dashes are distinct");
  assert.ok(lanes.readTips.length > 0, "read arrow tooltip notes evidence grade");
  assert.ok(lanes.foundTips.length > 0, "paste arrow tooltip notes evidence grade");
  assert.ok(lanes.foldTips.length > 0 && lanes.foldTips.every((t) => /쉼/.test(t)), "folded rest has hover tooltip: " + lanes.foldTips);
  assert.ok(lanes.legendLabels.includes("요청") && lanes.legendLabels.includes("답"), "legend adds drawer marks: " + lanes.legendLabels);

  // closing the drawer removes lane legend items
  await screen.press("#lanes-toggle");
  await eventually(async () => assert.equal(await screen.ask("document.querySelectorAll('#legend .lane-leg').length"), 0));
});
