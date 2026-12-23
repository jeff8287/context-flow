// The words that went to a session and that it did not take: they are never lost, nor said to be back when they may
// have gone in.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Sent } from "../../core/src/model.ts";
import { hearUntaken, letGo, toOffer, wentOut, type AllUntaken } from "../src/untaken.ts";

const sent = (id: string, state: Sent["state"], more: Partial<Sent> = {}): Sent => ({ id, session: "s", project: "p", projectName: "P", title: "", client: "codex", said: 1, from: 1, at: 2, state, ...more });
const texts = (all: AllUntaken) => (all.get("s") ?? []).map((one) => [one.text, one.now, one.shown]);
const went = (...ids: string[]) => { const all: AllUntaken = new Map(); for (const id of ids) wentOut(all, "s", { turn: id, text: "words of " + id, pieces: [] }); return all; };

test("words are kept until it is known that the session took them", () => {
  const all = went("a", "b", "c", "d", "e", "f");
  hearUntaken(all, [sent("a", "done"), sent("b", "failed", { error: "끊김" }), sent("c", "failed", { unsaid: true, seen: true }), sent("d", "failed", { maybe: true }), sent("e", "running"), sent("f", "stopped"), sent("g", "done")]);
  assert.deepEqual(texts(all), [["words of c", "back", undefined], ["words of d", "doubt", undefined], ["words of e", undefined, undefined], ["words of f", undefined, undefined]]);
  letGo(all, "s", "c");
  for (const id of ["d", "e", "f"]) letGo(all, "s", id);
  assert.equal(all.size, 0);
});

test("they go back into the box when it is free, else they stand over it; and those that may have gone in always do", () => {
  const all = went("a", "b");
  assert.deepEqual(toOffer(all, "s", true), { shown: [] }); // (nothing is known of them yet)
  hearUntaken(all, [sent("a", "failed", { unsaid: true })]);
  assert.equal(toOffer(all, "s", true).fill?.turn, "a");
  assert.deepEqual(toOffer(all, "s", false).shown.map((one) => one.turn), ["a"]);
  // once it stands there it is the person's to put back: the box being free again does not fill it by itself
  hearUntaken(all, [sent("b", "failed", { unsaid: true })]);
  assert.deepEqual([toOffer(all, "s", true).fill, texts(all).map((one) => one[2])], [undefined, [true, true]]);
  const doubted = went("c");
  hearUntaken(doubted, [sent("c", "failed", { maybe: true })]);
  assert.deepEqual([toOffer(doubted, "s", true).fill, toOffer(doubted, "s", true).shown.length], [undefined, 1]);
});
