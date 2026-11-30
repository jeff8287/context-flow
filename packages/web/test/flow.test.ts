// A session as its turns, along a tile that grows with them: tried with made-up items and sessions, without a page.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ItemHead, Session, Step } from "../../core/src/model.ts";
import { BAND_MOST, bandOf, barOf, BAR_LEAST, CARD, cardBox, cardFor, cardsFit, cardsOf, fitRows, forkTurn, inWindow, LEAST, LENS_SHARE, lensDeepest, lensOf, lensOnto, lensStretch, straight, unlens, matchAgents, NAME_ROOM, nestRows, OPEN_H, OPEN_W, opens, PAUSE, PER_MINUTE, REST, roomOf, ROW, rowsOf, TICK, timelineOf, turnAt, turnsBySession, turnsOf, type Row } from "../src/flow.ts";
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

const MIN = 60_000;
/** Turns at the given minutes: each a request, then an answer `took` minutes later. */
const timed = (session: string, ...turns: [number, number][]) => turnsOf(turns.flatMap(([at, took], n) => [{ ...item(session, 2 * n, "prompt"), at: at * MIN }, { ...item(session, 2 * n + 1, "answer"), at: (at + took) * MIN }]));

test("a session is laid along the time it was at work: each turn as long as it took, pauses of more than a quarter of an hour folded", () => {
  const turns = timed("s", [0, 3], [5, 1], [60, 2], [62, 0]);
  const line = timelineOf(turns);
  // 3 minutes; 2 minutes of the person's own between; 1 minute; a pause of 54 minutes folded to REST; 2 minutes; at once
  assert.deepEqual(line.spans, [{ from: 0, to: 3 }, { from: 5, to: 6 }, { from: 6 + REST, to: 8 + REST }, { from: 8 + REST, to: 8 + REST + LEAST }]);
  assert.deepEqual(line.rests, [6 + REST / 2]);
  assert.equal(line.total, 8 + REST + LEAST);
  // a long pause within a turn is folded too
  const within = turnsOf([{ ...item("w", 0, "prompt"), at: 0 }, { ...item("w", 1, "answer"), at: 2 * MIN }, { ...item("w", 2, "answer"), at: 3 * 60 * MIN }]);
  assert.deepEqual(timelineOf(within), { spans: [{ from: 0, to: 2 + REST }], rests: [2 + REST / 2], total: 2 + REST });
  // a turn at work runs on until now, unless now is a long pause away
  assert.equal(timelineOf(timed("r", [0, 1]), 4 * MIN).total, 4);
  assert.equal(timelineOf(timed("r", [0, 1]), 4 * 60 * MIN).total, 1 + REST);
  assert.deepEqual(timelineOf([]), { spans: [], rests: [], total: 0 });
  assert.ok(PAUSE === 15 * MIN);
});

/** One turn that works steadily for so many minutes: an answer every five. */
const steady = (session: string, minutes: number) => turnsOf([{ ...item(session, 0, "prompt"), at: 0 }, ...Array.from({ length: minutes / 5 }, (_, n) => ({ ...item(session, n + 1, "answer"), at: (n + 1) * 5 * MIN }))]);

test("every session is drawn on one scale: its bar as long as its working time, its tile as long as that or its name", () => {
  const hour = timelineOf(steady("h", 60));
  assert.equal(barOf(hour), 60 * PER_MINUTE);
  assert.equal(roomOf(hour), Math.max(60 * PER_MINUTE, NAME_ROOM));
  const moment = timelineOf(timed("m", [0, 0]));
  assert.equal(barOf(moment), Math.max(BAR_LEAST, LEAST * PER_MINUTE));
  assert.equal(roomOf(moment), NAME_ROOM); // a short session's tile is as long as its name needs; its bar stays short
  assert.equal(barOf(timelineOf(steady("t", 120))), 2 * barOf(hour));
});

test("turns too narrow to read are put together by the clock's units, finer as the map is zoomed in, never over a folded pause", () => {
  // a morning: twelve turns of half a minute, one every two minutes from 09:00, a long one at 09:30, a pause, two more
  const nine = new Date(2026, 10, 30, 9, 0).getTime() / MIN;
  const spec: [number, number][] = [...Array.from({ length: 12 }, (_, n): [number, number] => [nine + 2 * n, 0.5]), [nine + 30, 12], [nine + 120, 0.5], [nine + 122, 0.5]];
  const turns = timed("c", ...spec);
  const line = timelineOf(turns);
  const bar = barOf(line);
  const at = (k: number) => cardsOf(turns, line, bar, k);
  const runs = (cards: ReturnType<typeof at>) => cards.map((one) => (one.from === one.to ? String(one.from) : one.from + "-" + one.to + (one.label ? " " + one.label : "")));
  // every turn is in exactly one card, in order
  for (const k of [0.5, 1, 2, 4, 8, 16, 64]) {
    const cards = at(k);
    assert.deepEqual(cards.flatMap((one) => Array.from({ length: one.to - one.from + 1 }, (_, n) => one.from + n)), turns.map((_, n) => n), "k " + k);
    assert.ok(cards.every((one, n) => n === 0 || one.x >= cards[n - 1].x + cards[n - 1].w - 1e-9));
  }
  // far: the morning's short turns go together by the quarter or the hour; the long one stands alone once it is wide enough
  const far = runs(at(1));
  assert.ok(far.includes("12"), "the twelve-minute turn stands alone: " + far);
  assert.ok(far.some((one) => one.startsWith("0-")), "the short ones go together: " + far);
  // a lot never reaches over the folded pause before 11:00
  for (const k of [0.25, 1, 4]) assert.ok(at(k).every((one) => !(one.from <= 12 && one.to >= 13)), "over the pause at k " + k);
  // closer, the lots get finer, and in the end every turn stands alone
  const counts = [1, 2, 4, 8, 16, 64].map((k) => at(k).length);
  assert.ok(counts.every((n, i) => i === 0 || n >= counts[i - 1]), "finer as it zooms in: " + counts);
  assert.equal(at(64).length, turns.length);
  // the same zoom, the same lots; and a lot is said by its time of day
  assert.deepEqual(runs(at(2)), runs(at(2)));
  assert.ok(at(1).filter((one) => one.label).every((one) => /^\d\d:\d\d$|시|^\d\d-\d\d$|^$/.test(one.label!)), JSON.stringify(at(1).map((one) => one.label)));
  // from far off the same, with marks as narrow as TICK
  assert.ok(cardsOf(turns, line, bar, 1, TICK).length >= at(1).length);
});

test("a line meets the card its turn is in; a card opens once it is large enough, and then takes the whole room for cards", () => {
  const turns = timed("o", [0, 10], [10.5, 0.2], [10.8, 0.2], [11.1, 10]);
  const line = timelineOf(turns);
  const bar = barOf(line);
  const k = 2;
  const cards = cardsOf(turns, line, bar, k);
  const band = bandOf(bar, H, k);
  assert.ok(cardsFit(band.h * k));
  assert.ok(!cardsFit(bandOf(bar, H, 0.5).h * 0.5), "from far off: no room for cards");
  // the two short turns between are one lot: a line to either meets it
  const lot = cardFor(cards, 1)!;
  assert.deepEqual([lot.from, lot.to], [1, 2]);
  assert.deepEqual(cardBox(cards, 2, band, k), cardBox(cards, 1, band, k));
  assert.equal(cardBox(cards, 9, band, k), null);
  assert.ok(cardBox(cards, 0, band, k)!.h <= 46 / k + 1e-9);
  // opening: a turn of its own, wide and tall enough on the screen
  const alone = cardFor(cards, 0)!;
  assert.ok(!opens(lot, 50, 100), "a lot never opens");
  assert.equal(opens(alone, k, band.h), alone.w * k >= OPEN_W && band.h * k >= OPEN_H);
  assert.ok(opens({ from: 0, to: 0, w: OPEN_W / 8 }, 8, OPEN_H / 8));
  assert.ok(!opens({ from: 0, to: 0, w: OPEN_W / 8 - 0.01 }, 8, OPEN_H / 8));
  assert.equal(cardBox(cards, 0, band, k, true)!.h, band.h);
  assert.ok(ROW > 0 && CARD > TICK);
});

test("of hundreds of cards only those in the window, and a little beside it, are made", () => {
  const cards = Array.from({ length: 100 }, (_, n) => ({ from: n, to: n, x: n * 100, w: 90 }));
  const seen = inWindow(cards, 0, 1, 1000);
  assert.equal(seen[0].from, 0);
  assert.ok(seen.length < 20 && seen.at(-1)!.x <= 1250);
  assert.equal(inWindow(cards, -5000, 1, 1000)[0].from, 47); // the bar begins far to the left of the window
  assert.deepEqual(inWindow(cards, 20_000, 1, 1000), []);
});

test("a lens widens the stretch of a session's work under it and presses the rest to either side, keeping the bar's ends and the order of all on it", () => {
  const total = 100;
  const bar = 1000;
  // not turned: as it is
  const flat = lensOf(total, bar, 1, 30);
  for (const m of [0, 10, 55, 100]) assert.equal(flat(m), straight(total, bar)(m));
  for (const power of [1.5, 4, 50]) {
    const lens = lensOf(total, bar, power, 30);
    assert.equal(lens(0), 0);
    assert.ok(Math.abs(lens(total) - bar) < 1e-9, "the bar keeps its end");
    const marks = Array.from({ length: 101 }, (_, m) => lens(m));
    assert.ok(marks.every((x, n) => n === 0 || x >= marks[n - 1]), "the order is kept");
    const { from, to } = lensStretch(total, power, 30);
    assert.ok(Math.abs(to - from - total / power) < 1e-9);
    assert.ok(lens(to) - lens(from) >= bar * Math.min(1, LENS_SHARE) - 1e-9, "the stretch under the lens takes its share");
    assert.ok(lens(to) - lens(from) >= (to - from) * (bar / total) - 1e-9, "and is no narrower than it was");
    if (power >= 4) assert.ok(lens(to) - lens(from) > 2 * (to - from) * (bar / total), "turned in further: much wider");
    // undone: the minute at a place
    for (const m of [3, 30, 77]) assert.ok(Math.abs(unlens(lens, total, lens(m)) - m) < 1e-6);
  }
  // near an end, the stretch keeps inside the session
  assert.deepEqual(lensStretch(100, 10, 1), { from: 0, to: 10 });
  assert.deepEqual(lensStretch(100, 10, 99), { from: 90, to: 100 });
  // and goes no further in than the turn it is about filling it, or twelve seconds
  assert.equal(lensDeepest(10), 50);
  assert.equal(lensDeepest(10, 2), 5);
  assert.equal(lensDeepest(0.1), 1);
  // a lens is about the turn nearest where it is turned: a pause has nothing to show
  const line = timelineOf(timed("f", [0, 4], [10, 2]));
  assert.deepEqual(lensOnto(line, 1), { focus: 2, long: 4 });
  assert.deepEqual(lensOnto(line, 7.5), { focus: 11, long: 2 }); // between the two, nearer the second
  assert.deepEqual(lensOnto(timelineOf([]), 3), { focus: 3, long: 0.2 });
});

test("through a lens, the turns under it stand alone and those pressed aside go together; the room for the cards never outgrows the window", () => {
  // sixty turns of a minute, one every two minutes
  const turns = timed("l", ...Array.from({ length: 60 }, (_, n): [number, number] => [n * 2, 1]));
  const line = timelineOf(turns);
  const bar = 600;
  const k = 1;
  const plain = cardsOf(turns, line, bar, k);
  const near = lensOf(line.total, bar, 60, 60); // two minutes under the lens, in six tenths of the bar
  const looked = cardsOf(turns, line, bar, k, CARD, near);
  const alone = (cards: ReturnType<typeof cardsOf>) => cards.filter((one) => one.from === one.to && one.w * k >= CARD).map((one) => one.from);
  assert.deepEqual(alone(plain), []); // at this zoom every turn is too narrow
  assert.ok(alone(looked).length > 0 && alone(looked).every((n) => n >= 28 && n <= 31), "those under the lens stand alone: " + alone(looked));
  assert.ok(looked[0].to - looked[0].from > 0 && looked.at(-1)!.to - looked.at(-1)!.from > 0, "those pressed aside go together");
  assert.ok(looked.at(-1)!.x + looked.at(-1)!.w <= bar + 1e-9);
  // the room for the cards: at most BAND_MOST pixels high on the screen
  for (const z of [1, 8, 40, 160]) assert.ok(bandOf(bar, H, z).h * z <= BAND_MOST + 1e-9);
});
