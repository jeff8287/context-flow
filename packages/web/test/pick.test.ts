// Picking several sessions: what a press with keys held means, and what is picked after it. No page is needed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { meets, NONE, partOf, pickKept, pickMore, pickOne, pickRange, pressOf, type Picked } from "../src/pick.ts";

const keys = (held: string) => ({ metaKey: held.includes("⌘"), ctrlKey: held.includes("⌃"), shiftKey: held.includes("⇧"), altKey: held.includes("⌥") });
const ids = (picked: Picked) => [...picked.ids].join("");
const LIST = [..."abcdefg"];

test("⌘ picks one, Shift a range and ⌥ opens a window; elsewhere Ctrl is what ⌘ is on a Mac", () => {
  assert.deepEqual(["", "⌘", "⇧", "⌥", "⌘⇧", "⌘⌥"].map((held) => pressOf(keys(held), true)), ["open", "one", "range", "window", "range", "one"]);
  assert.equal(pressOf(keys("⌃"), true), "open"); // on a Mac it is the press that asks for the menu
  assert.deepEqual(["⌃", "⌘", "⌥", "⌃⇧"].map((held) => pressOf(keys(held), false)), ["one", "open", "window", "range"]);
});

test("a press adds one or takes it away, and when the last is taken away nothing is picked", () => {
  const two = pickOne(pickOne(NONE, "b"), "d");
  assert.deepEqual([ids(two), two.last], ["bd", "d"]);
  const one = pickOne(two, "d");
  assert.deepEqual([ids(one), one.last], ["b", "b"]); // a range is taken from one that is still picked
  assert.equal(pickOne(one, "b"), NONE);
  assert.deepEqual([ids(NONE), NONE.last], ["", null]); // what was there before is not changed in place
});

test("a range goes from the one picked last, either way, and is stretched again from the same place", () => {
  const down = pickRange(pickOne(NONE, "c"), "e", LIST);
  assert.deepEqual([ids(down), down.last], ["cde", "c"]);
  assert.equal([...pickRange(down, "a", LIST).ids].sort().join(""), "abcde"); // what was picked before stays
  // with none picked yet it goes from the session whose talk is open; with none open, only the one pressed is picked
  assert.equal(ids(pickRange(NONE, "d", LIST, "b")), "bcd");
  assert.equal(ids(pickRange(NONE, "d", LIST)), "d");
  assert.equal(ids(pickRange(NONE, "d", LIST, "z")), "d");
  // the one picked last is not in the list now (its project was folded): the range goes from the open one, or is one
  assert.equal(ids(pickRange(pickOne(NONE, "z"), "d", LIST, "c")), "zcd");
  assert.equal(ids(pickRange(pickOne(NONE, "z"), "d", LIST)), "zd");
});

test("what a frame touched is added, and what is gone from the screen is let go", () => {
  const some = pickMore(pickOne(NONE, "a"), ["b", "c"]);
  assert.deepEqual([ids(some), some.last], ["abc", "c"]);
  assert.equal(pickMore(some, []), some); // nothing new: nothing to draw again
  assert.equal(pickKept(some, () => true), some);
  const left = pickKept(some, (id) => id !== "c");
  assert.deepEqual([ids(left), left.last], ["ab", "b"]);
  assert.equal(pickKept(some, () => false), NONE);
});

test("a frame is the same whichever corner it was begun at, and touches a tile it laps over but not one it only meets", () => {
  const part = partOf(100, 80, 20, 10);
  assert.deepEqual(part, partOf(20, 10, 100, 80));
  assert.ok(meets(part, { left: 90, top: 70, right: 200, bottom: 200 }));
  assert.ok(!meets(part, { left: 100, top: 10, right: 200, bottom: 80 }));
  assert.ok(meets(part, { left: 0, top: 0, right: 500, bottom: 500 })); // drawn wholly inside a tile
});
