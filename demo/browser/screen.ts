// What the browser tests stand on: the demo as "npm run demo" stages it, and a headless Chrome that looks at it.
//
// Every test begins from the start: the records are made anew and served by a server of their own, so that the page
// remembers nothing and no test leaves anything to the next (that takes a twentieth of a second). The browser is
// started once for each file. Files run side by side, each in a process, a folder and a browser of its own.
//
// A test presses, drags and types with real mouse and key events, as a person does, and it never waits for a length of
// time. What is to be pressed is waited for until it stands still with nothing lying over it; after a press the page is
// given until it asks the server for nothing more; and what comes later still is looked for until it is there
// (eventually). A request can be held back or broken off (hold, breakOff), so that "late" and "failed" are things a
// test does, not things it hopes for.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { Snapshot } from "../../packages/core/src/model.ts";
import { findChrome, launch, type Page, type Spot } from "../chrome.ts";

export type { Spot };

/** Nothing can be tried: say why, and let the file fail. (It is not skipped: that would look as if all were well.) */
function giveUp(why: string): never {
  console.error(why);
  process.exit(1);
}
const chrome = findChrome();
if (!chrome) giveUp("Chrome을 찾지 못해 브라우저 시험을 돌릴 수 없습니다. CONTEXT_FLOW_CHROME=<Chrome이나 Chromium 실행 파일의 경로> 로 알려 주세요.");

// Beside the demo's own records, as demo.test.ts has it: the tool takes files in the system's temporary folder for
// scratch notes. world.ts reads the name of the folder when it is loaded, so it is said before that.
export const home = mkdtempSync(join(dirname(dirname(fileURLToPath(import.meta.url))), "home-test-browser-"));
process.on("exit", () => rmSync(home, { recursive: true, force: true }));
// Stopped half way (Ctrl+C, or the runner giving up), a process ends without its "exit" being heard, and would leave
// the folder and the browser behind: it is ended from here instead.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(1));
process.env.CONTEXT_FLOW_DEMO_HOME = home;
process.env.CONTEXT_FLOW_ORCA = "off";
process.env.CONTEXT_FLOW_NO_OSASCRIPT = "1"; // no window of the computer's own terminal is opened
delete process.env.CONTEXT_FLOW_ORCA_HISTORY;
delete process.env.CONTEXT_FLOW_DEMO_ANSWERS;
delete process.env.CONTEXT_FLOW_PROJECTS;
const { unfit } = await import("../make.ts");
const { stage } = await import("../stage.ts");
const { AGY_SESSION, GEMINI_APP_SESSION, GEMINI_SESSION, OUTSIDE_SESSION, PROJECTS, ROOT, SESSIONS } = await import("../world.ts");
const { serve } = await import("../../packages/core/src/server.ts");

const dist = join(ROOT, "packages", "web", "dist");
if (!existsSync(join(dist, "index.html"))) giveUp("화면이 아직 빌드되지 않았습니다. npm run test:browser 로 돌리거나 npm run build 를 먼저 돌려 주세요.");
const why = unfit();
if (why) giveUp(why);

// Each test has a server of its own, and each says where it listens: that is not what is looked for among the results.
const { log } = console;
console.log = (...said: unknown[]) => { if (!String(said[0]).startsWith("context-flow: http")) log(...said); };

// ---------- what the tests call things ----------

/** The demo's sessions by their short names: the ones of world.ts, and the four it keeps apart from those. */
const BY_NAME: Record<string, { id: string; title: string }> = { ...SESSIONS, gemini: GEMINI_SESSION, geminiApp: GEMINI_APP_SESSION, agy: AGY_SESSION, outside: OUTSIDE_SESSION };
export const idOf = (name: string) => BY_NAME[name].id;
export const titleOf = (name: string) => BY_NAME[name].title;
const nameOf = (id: string) => Object.keys(BY_NAME).find((name) => BY_NAME[name].id === id) ?? id;
export const projectId = (name: string) => Object.values(PROJECTS).find((one) => one.name === name)!.id;

const MAC = process.platform === "darwin";
const ALT = 1;
const SHIFT = 8;
/** The keys a press can be made with, as Chrome counts them. pick: the one that picks a session, which is ⌘ on a Mac
 *  and Ctrl elsewhere. window: the one that opens a session in a window of its own. */
export const HOLDING = { pick: MAC ? 4 : 2, range: SHIFT, window: ALT };
const CODES: Record<string, number> = { Enter: 13, Escape: 27, Tab: 9 };

/** Where things are on the page. */
export const tile = (name: string) => `#world .tile[data-id="${idOf(name)}"]`;
export const row = (name: string) => `#list .row[data-id="${idOf(name)}"]`;
export const project = (name: string) => `#list .ph[data-project="${projectId(name)}"]`;
/** The words that stand on the line from one session to another. */
export const line = (from: string, to: string) => `#world .pill[data-a="${idOf(from)}"][data-b="${idOf(to)}"]`;
export const SAID = "#chat .talk [data-item]"; // something said in the talk that is open

/** Checks again and again until it holds: what comes of a press a moment later is waited for with this. If it never
 *  holds, it fails the way it failed last. */
export async function eventually(check: () => Promise<void>, ms = 10_000): Promise<void> {
  for (const end = Date.now() + ms; ; await delay(40)) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > end) throw error;
    }
  }
}

// ---------- put into every page before its own script ----------

/** window.wire: the requests the page makes, noted, counted while they are under way, and held back or broken off by a rule.
 *  window.stand: looking for a thing until it can be pressed, and waiting until the page is at rest. */
const IN_PAGE = `(() => {
  const real = window.fetch.bind(window);
  const wire = window.wire = { underway: 0, rules: [], held: [], asked: [] };
  window.fetch = async (url, options) => {
    const body = String(options?.body ?? "");
    wire.asked.push({ path: String(url), body });
    const rule = wire.rules.find((one) => String(url).includes(one.path) && body.includes(one.having));
    if (rule) {
      await rule.held;
      if (rule.broken) throw new TypeError("Failed to fetch");
    }
    wire.underway += 1;
    try {
      const response = await real(url, options);
      await response.clone().arrayBuffer(); // it is under way until all of it is there
      return response;
    } finally {
      wire.underway -= 1;
    }
  };

  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const find = (selector, saying) => [...document.querySelectorAll(selector)].find((one) => one.textContent.trim().startsWith(saying));
  window.stand = {
    find,
    async spot(selector, saying, ms) {
      let why = "";
      let stood = "";
      let still = 0;
      for (const end = performance.now() + ms; performance.now() < end; await frame()) {
        const one = find(selector, saying);
        if (!one) { why = "there is none"; continue; }
        // only what scrolls by itself is scrolled: the map is moved by hand
        if (one.closest("#list, #chat .talk")) one.scrollIntoView({ block: "center", behavior: "instant" });
        const box = one.getBoundingClientRect();
        const x = box.left + box.width / 2;
        const y = box.top + box.height / 2;
        const over = document.elementFromPoint(x, y);
        const stands = [x, y, box.width, box.height].join();
        still = stands === stood ? still + 1 : 0;
        stood = stands;
        if (!box.width || !box.height) why = "it is not shown";
        else if (!one.contains(over)) why = "it lies under " + (over ? over.tagName.toLowerCase() + (over.id ? "#" + over.id : "") + (over.classList[0] ? "." + over.classList[0] : "") : "nothing: it is out of the window");
        else if (still < 2) why = "it does not stand still";
        else return { at: [x, y] };
      }
      return { why };
    },
    async rest(ms) {
      let still = 0;
      for (const end = performance.now() + ms; performance.now() < end; await frame()) {
        still = wire.underway ? 0 : still + 1;
        if (still > 2) return true;
      }
      return false;
    },
  };
})()`;

// ---------- a page, as a person has it before them ----------

type How = { saying?: string; keys?: number; button?: "left" | "right" };

function lookAt(page: Page, origin: string) {
  const ask = <T>(expression: string) => page.eval<T>(expression);
  const quoted = (words: string) => JSON.stringify(words);

  // ---------- the mouse and the keys ----------

  /** The middle of a thing, once it can be pressed there. saying: the first of them whose words begin so. */
  async function spot(what: string, saying = ""): Promise<Spot> {
    const found = await ask<{ at?: Spot; why?: string }>(`stand.spot(${quoted(what)}, ${quoted(saying)}, 10_000)`);
    if (!found.at) assert.fail("cannot be pressed: " + what + (saying ? " ‘" + saying + "’" : "") + " (" + found.why + ")");
    return found.at;
  }
  /** Until the page has asked for all it wants and has drawn what came of it. */
  async function rest() {
    assert.ok(await ask<boolean>("stand.rest(15_000)"), "the page did not come to rest: it goes on asking the server");
  }
  const mouse = (type: "mousePressed" | "mouseReleased" | "mouseMoved", [x, y]: Spot, keys: number, button: "none" | "left" | "right") => page.send("Input.dispatchMouseEvent", {
    type, x, y, button, modifiers: keys, clickCount: type === "mouseMoved" ? 0 : 1,
    buttons: type === "mouseReleased" || button === "none" ? 0 : button === "right" ? 2 : 1,
  });
  const hover = async (what: string | Spot) => { await mouse("mouseMoved", typeof what === "string" ? await spot(what) : what, 0, "none"); };
  async function press(what: string | Spot, { saying, keys = 0, button = "left" }: How = {}) {
    const at = typeof what === "string" ? await spot(what, saying) : what;
    await mouse("mouseMoved", at, keys, "none");
    // (sent together: nothing is drawn anew between the two)
    await Promise.all([mouse("mousePressed", at, keys, button), mouse("mouseReleased", at, keys, button)]);
    await rest();
  }
  /** The button goes down at one place and the pointer is carried to another, in steps, with the button still down. */
  async function carry(from: Spot, to: Spot, keys = 0, steps = 12) {
    await mouse("mouseMoved", from, keys, "none");
    await mouse("mousePressed", from, keys, "left");
    for (let step = 1; step <= steps; step += 1) {
      await mouse("mouseMoved", [from[0] + ((to[0] - from[0]) * step) / steps, from[1] + ((to[1] - from[1]) * step) / steps], keys, "left");
    }
  }
  async function letGo(at: Spot, keys = 0) {
    await mouse("mouseReleased", at, keys, "left");
    await rest();
  }
  async function drag(from: Spot, to: Spot, keys = 0, steps = 12) {
    await carry(from, to, keys, steps);
    await letGo(to, keys);
  }
  async function key(name: string, keys = 0) {
    const what = { key: name, code: name, windowsVirtualKeyCode: CODES[name], nativeVirtualKeyCode: CODES[name], modifiers: keys };
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", ...what, ...(name === "Enter" && !keys ? { text: "\r" } : {}) });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...what });
    await rest();
  }
  /** Types over whatever the box has. */
  async function write(what: string, words: string) {
    assert.ok(await ask<boolean>(`(() => { const box = document.querySelector(${quoted(what)}); box?.focus(); box?.select(); return Boolean(box); })()`), "there is no box to write in: " + what);
    if (words) await page.send("Input.insertText", { text: words });
    else for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    await rest();
  }

  // ---------- what is read off the page ----------

  /** The words of the first thing a selector finds, on one line; empty when there is none. */
  const says = (what: string) => ask<string>(`(document.querySelector(${quoted(what)})?.innerText ?? "").replace(/\\s+/g, " ").trim()`);
  const isThere = (what: string) => ask<boolean>(`document.querySelector(${quoted(what)}) !== null`);
  /** The sessions of the tiles or rows a selector finds, by their short names. */
  const names = async (what: string) => (await ask<string[]>(`[...document.querySelectorAll(${quoted(what)})].map((one) => one.dataset.id)`)).map(nameOf);
  const onMap = () => names("#world .tile");
  const pickedTiles = () => names("#world .tile.picked");
  const pickedRows = () => names("#list .row.picked");
  const pinned = () => names("#list .pins .row");
  /** The cards over the map, newest first: each as its title, its line, and what its button says in brackets. */
  const cards = () => ask<string[]>(`[...document.querySelectorAll("#toasts .toast")].map((one) => {
    const act = one.querySelector(".toast-act:not([hidden])");
    return one.querySelector("b").textContent + " · " + one.querySelector("span").textContent + (act ? " [" + act.textContent + "]" : "");
  })`);
  /** The cards that follow one thing said to several, newest first: each as its line, then each session with how it
   *  stands, as they are listed. */
  const batches = () => ask<{ says: string; rows: string[]; act: string }[]>(`[...document.querySelectorAll("#toasts .toast.batch")].map((one) => ({
    says: [...one.querySelectorAll(".batch-head > *")].map((part) => part.textContent).join(" · "),
    rows: one.querySelector(".batch-list").hidden ? [] : [...one.querySelectorAll(".batch-list li")].map((line) => line.innerText.replace(/\\s*\\n\\s*/g, " · ").trim()),
    act: one.querySelector(".toast-act:not([hidden])")?.textContent ?? "",
  }))`);
  const newestCard = async () => (await cards())[0] ?? "";
  const clearCards = () => ask(`document.getElementById("toasts").replaceChildren()`);
  /** The menu that is open: what it is of, and what can be chosen, with why one cannot be. Null when none is. */
  const menu = () => ask<{ title: string; rows: string[] } | null>(`(() => {
    const menu = document.getElementById("menu");
    return menu && {
      title: menu.querySelector(".menu-title")?.textContent ?? "",
      rows: [...menu.querySelectorAll(".menu-row")].map((one) => one.querySelector(".menu-label").textContent + (one.title ? " (" + one.title + ")" : "")),
    };
  })()`);
  /** A place of the map with nothing on it. */
  async function emptyGround(): Promise<Spot> {
    const found = await ask<Spot | null>(`(() => {
      const map = document.getElementById("map").getBoundingClientRect();
      for (let y = map.bottom - 120; y > map.top + 70; y -= 25) {
        for (let x = map.left + 60; x < map.right - 60; x += 25) {
          if (["map", "world", "links"].includes(document.elementFromPoint(x, y)?.id)) return [x, y];
        }
      }
      return null;
    })()`);
    return found ?? assert.fail("the map has no empty place");
  }

  // ---------- what a person does in several presses ----------

  /** The menu a right press on a thing opens. */
  async function menuOf(what: string | Spot) {
    await press(what, { button: "right" });
    return (await menu()) ?? assert.fail("a right press opens no menu: " + what);
  }
  /** Chooses from the menu that is open what begins with these words. */
  async function choose(label: string) {
    const rows = (await menu())?.rows ?? [];
    const found = rows.find((one) => one.startsWith(label));
    assert.ok(found && !found.endsWith(")"), "‘" + label + "’ cannot be chosen from " + JSON.stringify(rows));
    await press("#menu .menu-row", { saying: label });
  }
  /** Brings a session's row out from behind its project's fold, if it stands there. */
  async function bringOut(name: string) {
    const fold = "#list .rest-fold:not(.hidden-fold)[aria-expanded=false]";
    while (!(await isThere(row(name))) && (await isThere(fold))) await press(fold);
  }
  const fromMenuOfRow = async (name: string, label: string) => { await bringOut(name); await menuOf(row(name) + " .row-open"); await choose(label); };
  const fromMenuOfProject = async (name: string, label: string) => { await menuOf(project(name) + " .ph-name"); await choose(label); };
  const pick = async (...all: string[]) => { for (const name of all) { await bringOut(name); await press(row(name) + " .row-open", { keys: HOLDING.pick }); } };
  const undo = () => press("#toasts .toast-act", { saying: "되돌리기" });
  /** Opens a session's talk from its row, and waits for what was said in it. */
  async function openTalk(name: string) {
    await bringOut(name);
    await press(row(name) + " .row-open");
    await eventually(async () => assert.equal(await says("#chat .chat-title h2"), titleOf(name)));
    await spot(SAID);
  }
  /** Has one project on the map and no other. */
  async function showOnly(name: string) {
    await fromMenuOfProject(name, "이 프로젝트만 보기");
    await eventually(async () => {
      const shown = await onMap();
      assert.ok(shown.length && shown.every((one) => BY_NAME[one] && projectOf(one) === name), "the map has " + shown.join(", "));
    });
  }

  // ---------- the server, asked by someone else than this page ----------

  /** What another screen, or a plugin, would ask of the server. */
  async function api<T = any>(path: string, body?: unknown): Promise<T> {
    const response = await fetch(origin + path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body) });
    const got = await response.json();
    assert.equal(response.status, 200, path + ": " + JSON.stringify(got));
    return got as T;
  }
  /** Marks sessions as another screen would: this page hears of it from the server. */
  const markElsewhere = (all: string[], mark: { name?: string; pin?: boolean; hide?: boolean }) => api("/api/sessions/mark", { sessions: all.map(idOf), ...mark });
  const snapshot = (name: string) => api<Snapshot>("/api/snapshot?project=" + projectId(name));
  /** How many pieces wait to go to a session with what is said to it next. */
  const waitingFor = async (name: string) => (await snapshot(projectOf(name))).waiting.filter((one) => one.to.sessionId === idOf(name));

  // ---------- requests that come late, or not at all ----------

  /** What the page has asked of a path since it was opened: the body of each request, the first one first. */
  const asked = (path: string) => ask<string[]>(`wire.asked.filter((one) => one.path.includes(${quoted(path)})).map((one) => one.body)`);
  /** Holds back what the page asks of a path from now on, for as long as the test wants. having: only what has these
   *  words in it. letGo: it goes through now, and so does what is asked after it. breakOff: it comes to nothing, as
   *  when the server is not reached, and so does what is asked after it until mend is called. Several can be held at
   *  once, each let go by itself; of two that a request fits, the one made first has it. */
  async function hold(path: string, having = "") {
    const which = await ask<number>(`(() => {
      const rule = { path: ${quoted(path)}, having: ${quoted(having)}, broken: false };
      rule.held = new Promise((resolve) => { rule.release = resolve; });
      wire.rules.push(rule);
      return wire.held.push(rule) - 1;
    })()`);
    const rule = "wire.held[" + which + "]";
    return {
      letGo: async () => { await ask(`(() => { wire.rules = wire.rules.filter((one) => one !== ${rule}); ${rule}.release(); })()`); await rest(); },
      breakOff: async () => { await ask(`(() => { ${rule}.broken = true; ${rule}.release(); })()`); await rest(); },
    };
  }
  /** Everything the page asks of a path from now on comes to nothing, as when the server is not reached. */
  const breakOff = (path: string, having = "") => ask(`(() => { wire.rules.push({ path: ${quoted(path)}, having: ${quoted(having)}, broken: true }); })()`);
  /** Every request goes through again. (What is held stays held until it is let go.) */
  const mend = () => ask("(() => { wire.rules = []; })()");

  /** Opens the screen at an address, with everything it reads at first read. */
  async function open(projects: string) {
    await ask("(() => { window.left = true; })()");
    await page.send("Page.navigate", { url: origin + "/?project=" + projects });
    await page.wait("!window.left && document.querySelectorAll('#world .tile').length > 0", "the map of " + projects + " was not drawn", 20_000);
    await rest();
  }

  return {
    page, ask, open, spot, rest, hover, press, carry, letGo, drag, key, write,
    says, isThere, names, onMap, pickedTiles, pickedRows, pinned, cards, batches, newestCard, clearCards, menu, emptyGround,
    menuOf, choose, bringOut, fromMenuOfRow, fromMenuOfProject, pick, undo, openTalk, showOnly,
    api, markElsewhere, snapshot, waitingFor, asked, hold, breakOff, mend,
  };
}
export type Screen = ReturnType<typeof lookAt>;
/** The name of the project a session of the demo is of. */
const projectOf = (name: string) => (SESSIONS[name] ? PROJECTS[SESSIONS[name].project].name : name === "outside" ? "seat-ops" : PROJECTS.web.name);

// ---------- a test ----------

let browser: Awaited<ReturnType<typeof launch>> | null = null;
after(() => browser?.close());

/** A test of the screen. It is given the page before anything is open on it. It fails, besides what it checks, when
 *  the page complained of an error meanwhile. Where it stopped is kept as a picture. todo: it shows a fault that is
 *  known and not mended yet. */
export function onScreen(name: string, run: (screen: Screen) => Promise<void>, more: { todo?: string } = {}) {
  test(name, { timeout: 90_000, ...more }, async (t) => {
    if (!browser) {
      browser = await launch(chrome!, { width: 1440, height: 900 });
      await browser.page.send("Page.addScriptToEvaluateOnNewDocument", { source: IN_PAGE });
      // nothing glides or pulses, as for a person who asked their computer for that: the page has far less to draw
      await browser.page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    }
    const { page } = browser;
    await stage();
    const served = serve(0, dist);
    const screen = lookAt(page, "http://127.0.0.1:" + (await served.ready));
    page.errors.length = 0;
    try {
      await run(screen);
      assert.deepEqual(page.errors, [], "the page complained of an error");
    } catch (error) {
      const picture = join(tmpdir(), "context-flow-browser-stopped-" + name.replace(/[^a-z0-9]+/gi, "-").slice(0, 80) + ".png");
      await page.shot(picture).then(() => t.diagnostic("where it stopped: " + picture), () => {});
      if (page.errors.length) t.diagnostic("the page complained: " + page.errors.join("\n"));
      throw error;
    } finally {
      await page.send("Page.navigate", { url: "about:blank" });
      // a stand-in that still answers would write into the records of the next test
      await eventually(async () => {
        for (const { id } of Object.values(BY_NAME)) assert.equal((await screen.api("/api/turn/active?session=" + id)).turn, null, "a turn goes on");
      }).catch(() => {});
      await served.close();
    }
  });
}
