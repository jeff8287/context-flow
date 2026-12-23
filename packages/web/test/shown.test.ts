import test from "node:test";
import assert from "node:assert/strict";
import { readShown, shownAgain } from "../src/shown.ts";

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
