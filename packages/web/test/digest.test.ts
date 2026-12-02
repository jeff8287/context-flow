// How much of a lane the drawer shows when its turns are many: by turn, by where context moved, by where it was split.
import assert from "node:assert/strict";
import { test } from "node:test";
import { crowded, levelOf, MOVE_PX, runs, runWords, SPLIT_PX, TURN_PX } from "../src/digest.ts";

test("a lane is drawn by turn while its turns have room, then by where context moved, then by where it was split", () => {
  assert.equal(levelOf(600, 10, 3), "turns");
  assert.equal(levelOf(TURN_PX * 10, 10, 3), "turns");
  assert.equal(levelOf(TURN_PX * 10 - 1, 10, 3), "moves");
  assert.equal(levelOf(600, 200, 600 / MOVE_PX), "moves");
  assert.equal(levelOf(600, 200, 600 / MOVE_PX + 1), "splits");
  assert.equal(levelOf(100, 50, 0), "moves"); // nothing moved: one stretch for all the turns
  assert.equal(levelOf(0, 0, 0), "turns");
});

test("the stretches stop saying how many turns they hold once the splits stand close", () => {
  assert.equal(crowded(600, 0), false);
  assert.equal(crowded(SPLIT_PX * 5, 5), false);
  assert.equal(crowded(SPLIT_PX * 5 - 1, 5), true);
});

test("turns go into runs that end where context moved", () => {
  const turns = [{ a: 0, b: 5 }, { a: 10, b: 15 }, { a: 20, b: 25 }, { a: 30, b: 35 }];
  assert.deepEqual(runs(turns, []), [{ a: 0, b: 35, turns: 4 }]);
  assert.deepEqual(runs(turns, [17]), [{ a: 0, b: 15, turns: 2 }, { a: 20, b: 35, turns: 2 }]);
  // a cut within a turn: that turn stays whole, and the next begins a run
  assert.deepEqual(runs(turns, [12]), [{ a: 0, b: 15, turns: 2 }, { a: 20, b: 35, turns: 2 }]);
  // at the very moment a turn begins: before it; and then within it, so that the turn after it begins another run
  assert.deepEqual(runs(turns, [20]), [{ a: 0, b: 15, turns: 2 }, { a: 20, b: 35, turns: 2 }]);
  assert.deepEqual(runs(turns, [20, 21, 22]), [{ a: 0, b: 15, turns: 2 }, { a: 20, b: 25, turns: 1 }, { a: 30, b: 35, turns: 1 }]);
  // before the first turn and after the last: no run is cut
  assert.deepEqual(runs(turns, [-3, 99]), [{ a: 0, b: 35, turns: 4 }]);
  assert.deepEqual(runs([], [1]), []);
});

test("a run says '턴 N' with room, only N with less, and nothing with none or among close splits", () => {
  assert.equal(runWords(12, 60, false), "턴 12");
  assert.equal(runWords(12, 20, false), "12");
  assert.equal(runWords(12, 10, false), "");
  assert.equal(runWords(12, 600, true), "");
});
