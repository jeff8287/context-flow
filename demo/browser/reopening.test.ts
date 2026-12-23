// What is open when the page is loaded again, as the button for a newer version does: the talk and the windows that
// were open stand where they stood, and a talk that was folded away is not taken for looked at.
import assert from "node:assert/strict";
import { SAID, eventually, idOf, onScreen, projectId, row, titleOf, type Screen } from "./screen.ts";

const REASON = "데모 에이전트의 한도에 닿았습니다";
const FOLD = "#chat .win-controls .win-btn[title^='아래 독으로 최소화']";
const docked = (name: string) => `#win-dock .dock-item[data-session="${idOf(name)}"] .dock-go`;
const stateIn = (screen: Screen, name: string) => screen.says(row(name) + " .row-meta");
/** What another screen, or a plugin, says to a session: this page has no part in it. */
const elsewhere = (screen: Screen, name: string, text: string) => screen.api<{ turn: string }>("/api/send", { project: projectId("seat-api"), session: idOf(name), text });

/** The page is loaded again, in the same window, and has drawn its map. */
async function again(screen: Screen) {
  await screen.ask("(() => { window.left = true; })()");
  await screen.page.send("Page.reload", {});
  await screen.page.wait("!window.left && document.querySelectorAll('#world .tile').length > 0", "the map was not drawn again", 20_000);
  await screen.rest();
}
/** What stands open: the talk of the page's own pane and where the pane is, each window with its place, and the dock. */
const open = (screen: Screen) => screen.ask<{ talk: string | null; folded: boolean; at: number[] | null; windows: (string | number)[][]; dock: string[] }>(`(() => {
  const place = (one) => { const at = one.getBoundingClientRect(); return [at.left, at.top, at.width, at.height].map(Math.round); };
  const chat = document.getElementById("chat");
  const folded = chat.classList.contains("minimized");
  return {
    talk: chat.hidden ? null : chat.querySelector(".chat-title h2")?.textContent ?? null,
    folded,
    at: chat.hidden || folded ? null : place(chat),
    windows: [...document.querySelectorAll(".win-apart")].map((one) => [one.querySelector(".win-apart-name").textContent, ...place(one)]),
    dock: [...document.querySelectorAll("#win-dock .dock-item")].map((one) => one.dataset.session),
  };
})()`);
/** Whether the talk in the window of a session has been read. */
const readInWindow = (screen: Screen) => screen.ask<boolean>(`Boolean(document.querySelector(".win-apart iframe")?.contentDocument?.querySelector("${SAID}"))`);

onScreen("the talk and the window that were open stand where they stood when the page is loaded again, and not when it is opened anew", async (screen) => {
  await screen.open("seat-api");
  await screen.fromMenuOfRow("ci", "따로 뜨는 창으로 열기");
  await eventually(async () => assert.ok(await readInWindow(screen)));
  // the window is carried elsewhere by its head: it is that place it comes back to
  const head = await screen.spot(".win-apart-head .win-apart-name");
  await screen.drag(head, [head[0] + 150, head[1] + 40]);
  await screen.openTalk("docs");
  const before = await open(screen);
  assert.equal(before.talk, titleOf("docs"));
  assert.deepEqual(before.windows.map(([name]) => name), [titleOf("ci")]);

  await again(screen);
  await eventually(async () => assert.deepEqual(await open(screen), before));
  await screen.spot(SAID);
  await eventually(async () => assert.ok(await readInWindow(screen), "the window has no talk in it"));

  await screen.open("seat-api"); // by its address: a page that is new
  assert.deepEqual(await open(screen), { talk: null, folded: false, at: null, windows: [], dock: [] });
});

onScreen("a talk that was folded away is folded still when the page is loaded again: what failed in it stays marked until it is unfolded", async (screen) => {
  await screen.open("seat-api");
  await screen.openTalk("docs");
  await screen.press(FOLD);
  assert.ok((await open(screen)).folded);
  await elsewhere(screen, "docs", "도중에 실패해 주세요");
  await eventually(async () => assert.match(await stateIn(screen, "docs"), /답하지 못함/));

  await again(screen);
  assert.deepEqual(await open(screen), { talk: titleOf("docs"), folded: true, at: null, windows: [], dock: [idOf("docs")] });
  await eventually(async () => assert.ok(await screen.isThere(SAID), "the talk was not read behind its fold"));
  await screen.rest();
  assert.deepEqual(await screen.asked("/api/sent/seen"), [], "it was taken for looked at");
  assert.match(await stateIn(screen, "docs"), /답하지 못함/);

  await screen.press(docked("docs"));
  await eventually(async () => assert.equal(await screen.says("#chat .talk .turn-error"), REASON));
  await eventually(async () => assert.doesNotMatch(await stateIn(screen, "docs"), /답하지 못함/));
});
