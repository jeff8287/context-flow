// Which turn each end of a line is at, and the dots a tile shows close up: tried with made-up items, without a page.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ItemHead, Link } from "../../core/src/model.ts";
import type { Flow } from "../src/state.ts";
import { dotsOf, endPlace, endTurn, flowTurns, forkTurn, turnAt, turnsBySession, turnsOf, turnsWithLines } from "../src/turns.ts";

const item = (sessionId: string, n: number, kind: ItemHead["kind"], at = n): ItemHead => ({ id: sessionId + ":" + n, sessionId, turnId: null, kind, at, size: 10, label: kind + " " + n });
const link = (kind: Link["kind"], from: Link["from"], to: Link["to"]): Link => ({ id: kind + ":" + from.sessionId + ">" + to.sessionId, grade: kind === "paste" ? "paste" : "recorded", kind, from, to });
const flow = (from: string, to: string, links: Link[], waiting: Flow["waiting"] = []): Flow => ({ from, to, links, waiting, at: 0 });

// p: turns begin at 10, 20 and 30. c and d: one turn each.
const items = [
  item("p", 0, "prompt", 10), item("p", 1, "answer", 12), item("p", 2, "prompt", 20), item("p", 3, "change", 22), item("p", 4, "answer", 24), item("p", 5, "prompt", 30), item("p", 6, "answer", 31),
  item("c", 0, "prompt", 40), item("c", 1, "answer", 41), item("d", 0, "prompt", 50), item("d", 1, "answer", 51), item("d", 2, "prompt", 55),
];
const by = turnsBySession(items);
const p = by.get("p")!;

test("a turn is a request and what came after it, until the next request", () => {
  assert.deepEqual(p.map((turn) => [turn.n, turn.id, turn.at, turn.end, turn.items.length]), [[1, "p:0", 10, 12, 2], [2, "p:2", 20, 24, 3], [3, "p:5", 30, 31, 2]]);
  // what was said before any request is a turn of its own, numbered 0
  assert.deepEqual(turnsOf([item("s", 0, "answer"), item("s", 1, "prompt")]).map((turn) => turn.n), [0, 1]);
  assert.deepEqual(turnsOf([]), []);
});

test("an end is at the turn that holds its item, or the one under way at its time; a fork, after the last its parent had said", () => {
  assert.equal(turnAt(p, "p:3"), 1);
  assert.equal(turnAt(p, "elsewhere:1", 25), 1); // an item of another session (a subagent's): by the time
  assert.equal(turnAt(p, undefined, 5), 0); // before any turn: the first
  assert.equal(turnAt([], "p:1", 10), -1);
  assert.equal(forkTurn(p, "p:5", 99), 1); // made before the third request: it knows the first two turns
  assert.equal(forkTurn(p, undefined, 21), 1); // where it was made is not told: the turn under way when it was
});

test("the turns lines leave and come into: a fork's parent and child, a piece, a paste, a line with no item, a piece set to wait", () => {
  // two forks of p from different turns: before its second request, and (made later) before its third
  const early = link("fork", { sessionId: "p", at: 21, itemId: "p:2" }, { sessionId: "c", at: 21 });
  const late = link("fork", { sessionId: "p", at: 60, itemId: "p:5" }, { sessionId: "d", at: 60 });
  assert.deepEqual([endTurn(early, "from", p), endTurn(late, "from", p)], [0, 1]);
  assert.deepEqual([endTurn(early, "to", by.get("c")!), endTurn(late, "to", by.get("d")!)], [0, 0]); // a child comes in at its first turn
  // a fork made after all its parent had said: the last turn
  assert.equal(endTurn(link("fork", { sessionId: "p", at: 40 }, { sessionId: "c", at: 40 }), "from", p), 2);
  // a session made by another (a subagent, a session it spawned) leaves at the turn under way when it was made
  assert.equal(endTurn(link("spawn", { sessionId: "p", at: 23 }, { sessionId: "c", at: 23 }), "from", p), 1);
  // a piece and a paste: the turn of the item they came from, and of the request they went with
  const piece = link("transfer", { sessionId: "p", at: 24, itemId: "p:4" }, { sessionId: "d", at: 55, itemId: "d:2" });
  const paste = link("paste", { sessionId: "p", at: 12, itemId: "p:1" }, { sessionId: "c", at: 40, itemId: "c:0" });
  assert.deepEqual([endTurn(piece, "from", p), endTurn(piece, "to", by.get("d")!)], [1, 1]);
  assert.deepEqual([endTurn(paste, "from", p), endTurn(paste, "to", by.get("c")!)], [0, 0]);
  // a piece set to wait leaves its item's turn and has come into none yet
  const waiting = { id: "w", at: 70, from: { sessionId: "p", itemId: "p:6", start: 0, end: 1 }, to: { sessionId: "c" }, chars: 1, excerpt: "x", missed: false };
  assert.deepEqual(flowTurns(flow("p", "c", [], [waiting]), by), { links: [], waiting: [2] });
});

test("only the turns lines are at get dots: once each, however many lines leave them; files both changed get none", () => {
  const two = [link("transfer", { sessionId: "p", at: 24, itemId: "p:4" }, { sessionId: "c", at: 40, itemId: "c:0" }), link("paste", { sessionId: "p", at: 22, itemId: "p:3" }, { sessionId: "c", at: 40, itemId: "c:0" })];
  const used = turnsWithLines([flow("p", "c", two), flow("p", "d", [link("fork", { sessionId: "p", at: 60, itemId: "p:5" }, { sessionId: "d", at: 60 })])], by);
  assert.deepEqual([...used], [["p", [1]], ["c", [0]], ["d", [0]]]); // the second turn of p is one dot for three lines
  // a flow is all that draws a dot: two sessions that changed the same file are no flow, and have none
  assert.deepEqual([...turnsWithLines([], by)], []);
});

test("dots stand the same distance apart whatever lies between them, about the middle; neighbours are put together where they do not fit, and come apart zoomed in", () => {
  assert.deepEqual(dotsOf([0, 7, 30], 200, 20, 40), [{ turns: [0], at: -40 }, { turns: [7], at: 0 }, { turns: [30], at: 40 }]);
  assert.deepEqual(dotsOf([4, 4, 2], 200, 20, 40), [{ turns: [2], at: -20 }, { turns: [4], at: 20 }]); // a turn once
  assert.deepEqual(dotsOf([3], 200, 20, 40), [{ turns: [3], at: 0 }]); // one dot: in the middle, where lines met the tile from further off
  assert.deepEqual(dotsOf([0, 1, 2, 3], 60, 20, 40).map((dot) => dot.at), [-30, -10, 10, 30]); // as far apart as the room allows
  // nine turns where four dots fit: neighbours together, each dot two or three
  const tight = dotsOf([1, 2, 3, 4, 5, 6, 7, 8, 9], 60, 20, 40);
  assert.deepEqual(tight.map((dot) => dot.turns), [[1, 2], [3, 4], [5, 6], [7, 8, 9]]);
  // zoomed in twice as far, the same room holds dots half as far apart on the map: seven, and then all nine
  assert.equal(dotsOf([1, 2, 3, 4, 5, 6, 7, 8, 9], 60, 10, 40).length, 7);
  assert.equal(dotsOf([1, 2, 3, 4, 5, 6, 7, 8, 9], 60, 7.5, 40).length, 9);
  assert.deepEqual(dotsOf([], 60, 20, 40), []);
});

test("the drawer puts an end where the map's dot for it is: a fork made later from an earlier answer at the end of that turn", () => {
  const late = link("fork", { sessionId: "p", at: 60, itemId: "p:5" }, { sessionId: "d", at: 60 });
  assert.deepEqual(endPlace(late, "from", p), { turn: 1, at: 24, item: "p:2" }); // not at 60, which is after the third turn began
  const early = link("fork", { sessionId: "p", at: 26, itemId: "p:5" }, { sessionId: "c", at: 26 });
  assert.deepEqual(endPlace(early, "from", p), { turn: 1, at: 26, item: "p:2" }); // its own time lies in that turn
  assert.deepEqual(endPlace(early, "to", by.get("c")!), { turn: 0, at: 26, item: "c:0" }); // the child's own time, before its first item
  const piece = link("transfer", { sessionId: "p", at: 24, itemId: "p:4" }, { sessionId: "d", at: 55, itemId: "d:2" });
  assert.deepEqual(endPlace(piece, "from", p), { turn: 1, at: 24, item: "p:4" }); // its own item
});
