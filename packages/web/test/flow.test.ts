// A session as its turns, along a tile that grows with them: tried with made-up items and sessions, without a page.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ItemHead, Session, Step } from "../../core/src/model.ts";
import { bandOf, CARD, cardOf, fitRows, FOLD, forkTurn, inWindow, LINK, matchAgents, nestRows, OPEN_H, OPEN_W, ROW, rowsOf, stripOf, turnAt, turnsBySession, turnsOf, type Row, type Strip } from "../src/flow.ts";
import { GX, H, W, WMAX, layout, placeZones, tileWidth, widthOf } from "../src/place.ts";
import type { Flow } from "../src/state.ts";

const item = (sessionId: string, n: number, kind: ItemHead["kind"], at = n): ItemHead => ({ id: sessionId + ":" + n, sessionId, turnId: null, kind, at, size: 10, label: kind + " " + n });
const session = (id: string, prompts = 1): Session => ({
  id, client: "claude", projectId: "p", cwd: "/work/app", title: id, model: null, startedAt: 1000, updatedAt: 1000, origin: "user", parentId: null,
  activity: "idle", nowFile: null, recordPath: null, counts: { prompts, answers: prompts, changes: 0 },
});
const flow = (from: string, to: string): Flow => ({ from, to, links: [{ id: from + ">" + to, grade: "recorded", kind: "fork", from: { sessionId: from, at: 1 }, to: { sessionId: to, at: 1 } }], waiting: [], at: 1 });

test("a turn is a request and what came after it; what came before any request is a turn of its own", () => {
  const turns = turnsOf([item("s", 0, "answer"), item("s", 1, "prompt"), item("s", 2, "answer"), item("s", 3, "change"), item("s", 4, "change"), item("s", 5, "prompt"), item("s", 6, "prompt"), item("s", 7, "answer")]);
  assert.deepEqual(turns.map((turn) => [turn.n, turn.id, turn.items.length, turn.answers, turn.changes]), [[0, "s:0", 1, 1, 0], [1, "s:1", 4, 1, 2], [2, "s:5", 1, 0, 0], [3, "s:6", 2, 1, 0]]);
  assert.equal(turns[0].prompt, null);
  assert.equal(turns[2].prompt?.id, "s:5"); // a request with nothing after it yet (the turn under way)
  assert.deepEqual(turnsOf([]), []);
  // the items of many sessions, as the snapshot has them: each session's in its own order
  const by = turnsBySession([item("a", 0, "prompt"), item("b", 0, "prompt"), item("a", 1, "answer"), item("a", 2, "prompt"), item("b", 1, "answer")]);
  assert.deepEqual([...by].map(([id, turns]) => [id, turns.map((turn) => turn.id)]), [["a", ["a:0", "a:2"]], ["b", ["b:0"]]]);
});

test("a tile grows with its session's turns, slowly, and never past its longest", () => {
  assert.equal(tileWidth(0), W);
  assert.equal(tileWidth(1), W);
  const steps = [2, 4, 8, 16, 32, 64].map(tileWidth);
  assert.ok(steps.every((w, at) => at === 0 || w > steps[at - 1]), "longer with more turns");
  assert.ok(steps[1] - steps[0] === steps[2] - steps[1], "each doubling adds the same");
  assert.ok(tileWidth(2) - W < 40, "slowly");
  assert.equal(tileWidth(100_000), WMAX);
  assert.equal(widthOf(session("x", 8)), tileWidth(8));
});

test("tiles that are not all as wide still stand apart: a column is as wide as its widest tile", () => {
  const sessions = [session("a", 40), session("b", 1), session("c", 1), session("d", 300), session("e", 3), session("f", 1)];
  const spots = layout(sessions, [flow("a", "b"), flow("a", "c")], [], 2000);
  const box = (id: string) => ({ x: spots.get(id)!.x, y: spots.get(id)!.y, r: spots.get(id)!.x + widthOf(sessions.find((one) => one.id === id)!), b: spots.get(id)!.y + H });
  const ids = sessions.map((one) => one.id);
  for (const one of ids) for (const other of ids) {
    if (one === other) continue;
    const [p, q] = [box(one), box(other)];
    assert.ok(p.r <= q.x || q.r <= p.x || p.b <= q.y || q.b <= p.y, one + " and " + other + " overlap");
  }
  // b and c stand one column on from a, past a's whole width and the room for the line between
  assert.equal(spots.get("b")!.x, tileWidth(40) + GX);
  assert.equal(spots.get("c")!.x, spots.get("b")!.x);
  // what nothing ties goes row after row, each as wide as its tile
  assert.equal(spots.get("e")!.x - spots.get("d")!.x, tileWidth(300) + 14);
  // a project's frame holds its widest tile
  const placed = placeZones([{ id: "p", sessions }], [flow("a", "b"), flow("a", "c")], [], { each: 2000, rows: [["p"]] });
  const frame = placed.frames.get("p")!;
  for (const id of ids) assert.ok(box(id).r + placed.shift.get("p")!.x <= frame.x + frame.w, id + " sticks out of its frame");
});

const pick = (strip: Strip) => (strip.look === "cards" ? { look: strip.look, from: strip.from, open: strip.open } : strip);

test("a tile shows ticks from far off, cards close up, and folds the oldest turns that do not fit", () => {
  assert.deepEqual(stripOf(12, 150, 3), { look: "ticks", per: 1 }); // no room in height for cards
  assert.deepEqual(stripOf(200, 150, 3), { look: "ticks", per: 6 }); // a tick for every few turns where each would be too thin
  assert.deepEqual(stripOf(5, CARD * 1.5, 80), { look: "ticks", per: 1 }); // not wide enough for two cards
  assert.deepEqual(pick(stripOf(5, CARD * 5, ROW)), { look: "cards", from: 0, open: false }); // all fit
  const some = stripOf(40, CARD * 6, 60);
  assert.equal(some.look, "cards");
  if (some.look === "cards") {
    assert.equal(40 - some.from, Math.floor((CARD * 6 - FOLD) / CARD)); // the newest that fit beside the folded ones
    assert.ok(some.from > 0);
  }
  // zoomed further in, fewer are folded, and in the end none
  const room = (k: number) => bandOf(400, H, k);
  const folded = [1, 2, 4, 8, 16, 32].map((k) => { const band = room(k); const strip = stripOf(60, band.w * k, band.h * k); return strip.look === "cards" ? strip.from : 60; });
  assert.ok(folded.every((n, at) => at === 0 || n <= folded[at - 1]), "fewer folded the further in: " + folded);
  assert.equal(folded.at(-1), 0);
  assert.equal(folded[0], 60, "from the fitted map only ticks");
  // the room for the turns grows as the map is zoomed in, and is none at all from far off
  assert.equal(room(0.5).h, 0);
  assert.ok(room(1.4).h * 1.4 >= ROW);
});

test("of hundreds of cards only those in the window, and a few beside it, are made", () => {
  assert.deepEqual(inWindow(100, 0, 10_000, 1000), [0, 14]); // a hundred pixels each, the window the first ten of them
  assert.deepEqual(inWindow(100, -5000, 5000, 1000), [46, 64]);
  assert.deepEqual(inWindow(100, 2000, 12_000, 1000), [0, 0]); // all of it beyond the window
  assert.deepEqual(inWindow(0, 0, 100, 1000), [0, 0]);
});

test("a line meets the turn it is about: the one that holds its item, or the one under way by then; a fork, the last its parent had said", () => {
  // turns begin at 10, 20 and 30
  const turns = turnsOf([item("p", 0, "prompt", 10), item("p", 1, "answer", 12), item("p", 2, "prompt", 20), item("p", 3, "change", 22), item("p", 4, "prompt", 30), item("p", 5, "answer", 31)]);
  assert.equal(turnAt(turns, "p:3"), 1); // the item's own turn
  assert.equal(turnAt(turns, "p:5", 0), 2);
  assert.equal(turnAt(turns, "elsewhere:1", 25), 1); // an item of another session (a subagent's): by the time
  assert.equal(turnAt(turns, undefined, 5), 0); // before any turn: the first
  assert.equal(turnAt(turns), 2); // nothing to go by: the last
  assert.equal(turnAt([], "p:1", 10), -1);
  // a fork made before the third request knows the first two turns: it left after the second
  assert.equal(forkTurn(turns, "p:4", 99), 1);
  assert.equal(forkTurn(turns, "p:0", 99), 0); // before the first request: at the first turn all the same
  assert.equal(forkTurn(turns, undefined, 21), 1); // where it was made is not told: the turn under way when it was
});

test("the cards of a tile stand side by side in the room for them, a link apart, the folded ones first", () => {
  const k = 3;
  const band = bandOf(400, H, k);
  for (const [count, wide] of [[5, band.w * k], [60, band.w * k]] as const) {
    const strip = stripOf(count, wide, band.h * k);
    assert.equal(strip.look, "cards");
    if (strip.look !== "cards") continue;
    const shown = Array.from({ length: count - strip.from }, (_, n) => cardOf(400, H, k, count, strip, strip.from + n)!);
    shown.forEach((card, n) => {
      assert.ok(card.x >= band.x - 1e-9 && card.x + card.w <= band.x + band.w + 1e-9, "inside the room");
      if (n) assert.ok(Math.abs(card.x - (shown[n - 1].x + shown[n - 1].w) - LINK / k) < 1e-9, "a link apart");
      assert.equal(card.y, band.y);
    });
    if (strip.from) {
      const folded = cardOf(400, H, k, count, strip, 0)!;
      assert.deepEqual(cardOf(400, H, k, count, strip, strip.from - 1), folded); // every folded turn is at the folded card
      assert.ok(Math.abs(shown[0].x - (folded.x + folded.w) - LINK / k) < 1e-9);
      assert.ok(Math.abs(folded.w * k - (FOLD - LINK)) < 1e-9);
    }
  }
  assert.equal(cardOf(400, H, 1, 5, { look: "ticks", per: 1 }, 2), null); // from far off there are no cards to meet
  assert.equal(cardOf(400, H, k, 5, { look: "cards", from: 0, each: 60, open: false }, 5), null);
});

test("a card opens once it is large enough, and an open card reaches down to the tile's foot", () => {
  const few = stripOf(3, 3 * OPEN_W + 2 * LINK, OPEN_H); // three cards just wide enough, a link between each two
  assert.ok(few.look === "cards" && few.open && Math.abs(few.each - OPEN_W) < 1e-9);
  const narrow = stripOf(3, 3 * OPEN_W + 2 * LINK - 3, OPEN_H);
  assert.ok(narrow.look === "cards" && !narrow.open, "not wide enough");
  const low = stripOf(3, 3 * OPEN_W + 2 * LINK, OPEN_H - 1);
  assert.ok(low.look === "cards" && !low.open, "not tall enough");
  // the card of a turn that has opened takes the whole height of the room for the cards
  const k = 8;
  const band = bandOf(274, H, k);
  const strip = stripOf(3, band.w * k, band.h * k);
  assert.ok(strip.look === "cards" && strip.open);
  assert.equal(cardOf(274, H, k, 3, strip, 1)!.h, band.h);
  const shut = stripOf(3, band.w * 1.6, band.h * 1.6);
  assert.ok(shut.look === "cards" && !shut.open);
  assert.ok(cardOf(274, H, 1.6, 3, shut, 1)!.h < bandOf(274, H, 1.6).h + 1e-9);
});

test("an open turn lists what happened in it in order, leaves out the steps that only changed a file, and folds the middle when it does not fit", () => {
  const items = [item("s", 0, "prompt", 10), item("s", 1, "answer", 11), item("s", 2, "change", 14), item("s", 3, "answer", 15), item("s", 4, "prompt", 20), item("s", 5, "answer", 21)];
  const [first, second] = turnsOf(items);
  const step = (n: number, after: string | null, kind: Step["kind"], label: string, failed = false): Step => ({ id: "s~" + n, sessionId: "s", turnId: null, after, at: 10 + n, kind, tool: kind, label, ...(failed ? { failed } : {}) });
  const steps = [step(0, null, "read", "README.md"), step(1, "s:0", "search", "TODO"), step(2, "s:1", "command", "npm test", true), step(3, "s:1", "edit", "a.ts"), step(4, "s:1", "agent", "Explore · 원인"), step(5, "s:4", "web", "docs")];
  assert.deepEqual(rowsOf(first, steps, true).map((row) => [row.kind, row.label, row.item, Boolean(row.failed)]), [
    ["read", "README.md", "s:0", false], // before anything was said: in the first turn
    ["search", "TODO", "s:0", false],
    ["answer", "answer 1", "s:1", false],
    ["command", "npm test", "s:1", true],
    ["agent", "Explore · 원인", "s:1", false], // (the Edit is said by the change that follows)
    ["change", "s:2".replace("s:2", items[2].label), "s:2", false],
    ["answer", "answer 3", "s:3", false],
  ]);
  assert.deepEqual(rowsOf(second, steps).map((row) => row.kind), ["web", "answer"]);
  assert.deepEqual(rowsOf(first, steps, false).map((row) => row.kind)[0], "search"); // not the first turn: what came before anything is not its own
  // folded: the first lines and the last, and how many lie between
  const rows = rowsOf(first, steps, true);
  assert.deepEqual(fitRows(rows, 10), rows);
  const fitted = fitRows(rows, 5);
  assert.deepEqual(fitted.map((row) => row.folded ?? row.kind), ["read", "search", "answer", 3, "answer"]);
  assert.equal(fitted.length, 5);
  assert.deepEqual(fitRows(rows, 2).map((row) => row.folded), [7]);
});

test("a call of a subagent is matched with the subagent that began after it, in order; one begun before any call is nobody's", () => {
  const call = (n: number, at: number): Step => ({ id: "p~" + n, sessionId: "p", turnId: null, after: null, at, kind: "agent", tool: "Task", label: "일 " + n });
  const kid = (id: string, startedAt: number): Session => ({ ...session(id), origin: "subagent", parentId: "p", startedAt });
  const other: Step = { ...call(9, 50_000), kind: "command", tool: "Bash" };
  const matched = matchAgents([call(2, 100_000), other, call(1, 10_000), call(3, 200_000)], [kid("late", 205_000), kid("early", 2_000), kid("first", 12_000), kid("second", 101_000)]);
  assert.deepEqual([...matched], [["p~1", "first"], ["p~2", "second"], ["p~3", "late"]]); // "early" began before any call: nobody's
  assert.deepEqual([...matchAgents([call(1, 10_000)], [])], []);
  assert.deepEqual([...matchAgents([call(1, 10_000), call(2, 20_000)], [kid("one", 9_000)])], [["p~1", "one"]]); // (a few seconds of leeway for clocks)
});

test("what a subagent did goes under the call that made it, as far as the room left over allows", () => {
  const row = (kind: Row["kind"], label: string): Row => ({ kind, label, item: label });
  const rows = [row("answer", "a"), row("agent", "call"), row("answer", "b")];
  const inner = [null, ["x1", "x2", "x3", "x4", "x5"].map((label) => row("command", label)), null];
  assert.deepEqual(nestRows(rows, inner, 3).map((one) => one.label), ["a", "call", "b"]); // no room left: as it was
  assert.deepEqual(nestRows(rows, inner, 4).map((one) => one.label), ["a", "call", "b"]); // one line left over is too little to say anything
  const some = nestRows(rows, inner, 7); // four left over: the subagent's first lines and its last, the middle folded
  assert.deepEqual(some.map((one) => one.folded ?? one.label), ["a", "call", "x1", "x2", 2, "x5", "b"]);
  assert.deepEqual(some.map((one) => one.depth ?? 0), [0, 0, 1, 1, 1, 1, 0]);
  assert.deepEqual(nestRows(rows, inner, 20).map((one) => one.label), ["a", "call", "x1", "x2", "x3", "x4", "x5", "b"]);
  // too many lines of its own: folded as before, and nothing under the calls
  assert.deepEqual(nestRows([...rows, ...rows, ...rows], [...inner, ...inner, ...inner], 5).map((one) => one.folded ?? one.label), ["a", "call", "b", 5, "b"]);
});
