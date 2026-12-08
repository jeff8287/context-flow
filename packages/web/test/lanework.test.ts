// What the time drawer draws for each lane, tried with made-up items and links, without a page.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ItemHead, Link, Session } from "../../core/src/model.ts";
import { MINUTE } from "../src/axis.ts";
import { crossingsOf, doingWords, marksOf, momentsOf, movedOf, stretchesOf } from "../src/lanework.ts";
import { turnsBySession } from "../src/turns.ts";

const item = (sessionId: string, n: number, kind: ItemHead["kind"], at: number, final = false): ItemHead => ({ id: sessionId + ":" + n, sessionId, turnId: null, kind, at, size: 10, label: kind + " " + n, ...(final ? { final } : {}) });
const session = (id: string, startedAt: number, more: Partial<Session> = {}) => ({ id, startedAt, activity: "idle", ...more }) as Session;
const link = (kind: Link["kind"], from: Link["from"], to: Link["to"]): Link => ({ id: kind + ":" + from.sessionId + ">" + to.sessionId, grade: "recorded", kind, from, to });
const a = [item("a", 0, "prompt", 10), item("a", 1, "answer", 12), item("a", 2, "change", 13), item("a", 3, "answer", 14, true), item("a", 4, "prompt", 40), item("a", 5, "answer", 41, true)];
const b = [item("b", 0, "prompt", 20), item("b", 1, "answer", 22, true)];
const sub = [item("s", 0, "answer", 21)];

test("the axis is laid over what the shown sessions said, when they began, and now while one is at work", () => {
  assert.deepEqual(momentsOf([...a, ...b], [session("a", 5)], 999), [10, 12, 13, 14, 40, 41, 5]);
  assert.deepEqual(momentsOf(b, [session("b", 19, { activity: "running" })], 999), [20, 22, 19, 999]);
});

test("a lane's stretches run from a request until the next, and its marks are its requests, the answers that ended a turn and its changes", () => {
  assert.deepEqual(stretchesOf(a).map((one) => [one.a, one.b, one.first.id]), [[10, 14, "a:0"], [40, 41, "a:4"]]);
  const marks = marksOf(a);
  assert.deepEqual([marks.prompt.map((one) => one.id), marks.answer.map((one) => one.id), marks.change.map((one) => one.id)], [["a:0", "a:4"], ["a:3", "a:5"], ["a:2"]]);
});

test("context that moved crosses at the turns of both lanes, and is drawn between them where it arrived; a subagent's goes with the session it hangs off", () => {
  const owner = (id: string) => (id === "s" ? "b" : id);
  const piece = link("transfer", { sessionId: "a", at: 12, itemId: "a:1" }, { sessionId: "b", at: 20, itemId: "b:0" });
  const mine = link("transfer", { sessionId: "s", at: 21, itemId: "s:0" }, { sessionId: "a", at: 40, itemId: "a:4" });
  const inside = link("subagent", { sessionId: "b", at: 20 }, { sessionId: "s", at: 21 });
  const turns = turnsBySession([...a, ...b, ...sub]);
  const crossings = crossingsOf([piece, mine, inside], new Set(["a", "b"]), owner, turns);
  assert.deepEqual(crossings.get("a")!.map((one) => [one.turn, one.at, one.other, one.out]), [[0, 12, "b", true], [1, 40, "b", false]]);
  assert.deepEqual(crossings.get("b")!.map((one) => [one.at, one.other, one.out]), [[20, "a", false], [21, "a", true]]);
  assert.deepEqual(movedOf([piece, mine, inside], new Set(["a", "b"]), owner).map((one) => [one.from, one.to, one.at]), [["a", "b", 20], ["b", "a", 40]]);
  // a lane not shown takes none
  assert.deepEqual(movedOf([piece], new Set(["a"]), owner), []);
});

test("what a session was doing at a moment is the last thing it did by then, unless it had been idle for longer than the gap", () => {
  assert.equal(doingWords(a, "a", 13), "변경 · change 2");
  assert.equal(doingWords(a, "a", 14 + 31 * MINUTE), "");
  assert.equal(doingWords(a, "a", 5), "");
});
