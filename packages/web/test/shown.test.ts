import test from "node:test";
import assert from "node:assert/strict";
import { onScreen, readShown, shownAgain, talksLeft, type Standing, type Talks } from "../src/shown.ts";

const projects: Record<string, string> = { a1: "a", a2: "a", a3: "a", b1: "b", b2: "b" };
const projectOf = (id: string) => projects[id];

test("a page loaded again shows the sessions that were on its map, not the ones a map opened anew would", () => {
  assert.deepEqual(shownAgain({ projects: ["a"], on: ["a3"], picked: [] }, ["a1", "a2"], projectOf), ["a3"]);
  assert.deepEqual(shownAgain({ projects: ["a"], on: [], picked: [] }, ["a1", "a2"], projectOf), [], "all of them were taken off");
});

test("a session whose record is not read yet stays on, to be seen once it is", () => {
  assert.deepEqual(shownAgain({ projects: ["a"], on: ["a1", "late"], picked: [] }, ["a2"], projectOf), ["a1", "late"]);
});

test("a project that was not on the map is shown as on a map opened anew", () => {
  assert.deepEqual(shownAgain({ projects: ["a"], on: ["a3"], picked: [] }, ["a1", "b1", "b2"], projectOf), ["a3", "b1", "b2"]);
});

test("what was kept is read back whole, or not at all", () => {
  const was = { projects: ["a"], on: ["a1"], picked: ["a2"] };
  assert.deepEqual(readShown(JSON.stringify(was)), was);
  for (const kept of [null, "", "{broken", "null", "3", "[]", '{"projects":["a"],"on":["a1"]}', '{"projects":["a"],"on":[1],"picked":[]}']) assert.equal(readShown(kept), null, String(kept));
});

const at = { x: 40, y: 60, w: 480, h: 600 };
const standing = (id: string): Standing => ({ id, side: "talk", at, byHand: false, rolled: false });
const talks: Talks = {
  open: "a1", side: "context", folded: true, focus: null, at, beside: { id: "a2", side: "talk", folded: false },
  docked: ["a1", "a2", "b1"], aparts: [standing("a3"), { ...standing("b1"), before: at, byHand: true, rolled: true }, standing("b2")], under: 2, spread: true,
};
const there = (...gone: string[]) => (id: string) => id in projects && !gone.includes(id);

test("the talks that were open are read back whole, or left out with the map still come back to", () => {
  const map = { projects: ["a"], on: ["a1"], picked: [] };
  assert.deepEqual(readShown(JSON.stringify({ ...map, talks })), { ...map, talks });
  const wrong = [undefined, null, 3, [], {}, { ...talks, side: "terminal" }, { ...talks, at: { ...at, x: null } }, { ...talks, beside: {} }, { ...talks, docked: [1] }, { ...talks, aparts: [{ id: "a3" }] }, { ...talks, under: "2" }];
  for (const one of wrong) assert.deepEqual(readShown(JSON.stringify({ ...map, talks: one })), map, JSON.stringify(one));
});

test("the talks of sessions that are still there are opened again as they stood", () => {
  assert.deepEqual(talksLeft(talks, there()), talks);
  const left = talksLeft(talks, there("a3", "a2"));
  assert.deepEqual([left.open, left.beside, left.docked, left.aparts.map((one) => one.id), left.under], ["a1", null, ["a1", "b1"], ["b1", "b2"], 1]);
});

test("with the left of two side by side gone, the right one is opened by itself, unless it was folded away", () => {
  const right = talksLeft(talks, there("a1"));
  assert.deepEqual([right.open, right.side, right.folded, right.beside], ["a2", "talk", false, null]);
  assert.equal(talksLeft({ ...talks, beside: { id: "a2", side: "talk", folded: true } }, there("a1")).open, null);
  assert.deepEqual(talksLeft({ ...talks, beside: { id: null, side: "talk", folded: false } }, there()).beside, { id: null, side: "talk", folded: false }, "the other was not chosen yet");
});

test("a window that would stand off a smaller screen is brought within reach", () => {
  const screen = { w: 1200, h: 800 };
  const least = { w: 340, h: 260 };
  assert.deepEqual(onScreen(at, screen, least), at);
  assert.deepEqual(onScreen({ x: 3000, y: 2000, w: 1900, h: 1100 }, screen, least), { x: 1120, y: 760, w: 1176, h: 732 });
  assert.deepEqual(onScreen({ x: -900, y: -50, w: 100, h: 100 }, screen, least), { x: -252, y: 8, w: 340, h: 260 });
});
