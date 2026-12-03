// The white line of the time drawer and the talk of the pane, kept at one moment.
import assert from "node:assert/strict";
import { test } from "node:test";
import { doingAt, rowAt, topOf, turn } from "../src/playhead.ts";

test("the talk is at what stands at the top of its page: the innermost of what reaches over it, or the first under it", () => {
  const rows = [
    { top: -300, bottom: -100, at: 10 },
    { top: -100, bottom: 400, at: 20 }, // a stretch of work, opened
    { top: -40, bottom: 60, at: 25 }, // a message in it
    { top: 400, bottom: 500, at: 30 },
  ];
  assert.equal(topOf(rows, 0), 25);
  assert.equal(topOf(rows, 100), 20);
  assert.equal(topOf([{ top: 20, bottom: 80, at: 7 }, { top: 90, bottom: 99, at: 8 }], 0), 7); // a gap at the top: the first under it
  assert.equal(topOf([{ top: -90, bottom: -20, at: 7 }], 0), 7); // all of it above: the last
  assert.equal(topOf([], 0), null);
});

test("the line dragged to a moment, the talk goes to the last thing said by then, or else the first", () => {
  const rows = [{ id: "a", at: 10 }, { id: "b", at: 20 }, { id: "c", at: 30 }];
  assert.equal(rowAt(rows, 25)?.id, "b");
  assert.equal(rowAt(rows, 20)?.id, "b");
  assert.equal(rowAt(rows, 99)?.id, "c");
  assert.equal(rowAt(rows, 5)?.id, "a");
  assert.equal(rowAt([], 5), null);
});

test("the line gone out of the drawer turns it a page along time, and stands a quarter in from the other edge", () => {
  assert.equal(turn(500, 100, 800), 0);
  assert.equal(turn(100, 100, 800), 0);
  assert.equal(turn(950, 100, 800), 950 - 300); // gone out at the right: then at 300, a quarter in from the left
  assert.equal(turn(40, 100, 800), 40 - 700); // gone out at the left: then at 700, a quarter in from the right
});

test("what another session was doing at the moment of the line: the last thing it did by then, unless it had gone idle", () => {
  const things = [{ id: "a", at: 100 }, { id: "c", at: 300 }, { id: "b", at: 200 }]; // not in order
  assert.equal(doingAt(things, 250, 60)?.id, "b");
  assert.equal(doingAt(things, 200, 60)?.id, "b");
  assert.equal(doingAt(things, 290, 60), null); // ninety after its last: idle
  assert.equal(doingAt(things, 50, 60), null); // before it began
  assert.equal(doingAt([], 50, 60), null);
});
