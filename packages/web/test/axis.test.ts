// The time axis of the drawer: folding idle time, zooming along it, and what is kept when it is drawn again.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Axis, cluster, FOLD, fold, GAP, LEAST, marks, MINUTE, MOST, SECOND, unitFor } from "../src/axis.ts";

const T = Date.UTC(2026, 10, 27, 9, 0); // 09:00 UTC
const near = (a: number, b: number, by = 1) => assert.ok(Math.abs(a - b) <= by, a + " is not near " + b);

test("idle time is folded: each span takes its own length, and a fold between two takes a fixed width", () => {
  const spans = fold([T, T + 10 * MINUTE, T + 10 * MINUTE + GAP + 1, T + 3 * 60 * MINUTE]);
  assert.equal(spans.length, 3);
  assert.deepEqual(spans.map((span) => [span.u, span.len]), [[0, 10 * MINUTE], [10 * MINUTE, LEAST], [10 * MINUTE + LEAST, LEAST]]);
  const axis = new Axis(spans, 100, 1000, null);
  assert.ok(axis.fitted);
  near(axis.x(T), 100);
  near(axis.x(T + 10 * MINUTE), 100 + 10 * MINUTE * axis.k); // the end of the first span
  near(axis.x(T + 3 * 60 * MINUTE + LEAST), 1100); // the end of everything, at the right edge
  // a moment in a fold is drawn where the span after it begins
  assert.equal(axis.x(T + 20 * MINUTE), axis.x(T + 10 * MINUTE + GAP + 1));
  near(axis.x(T + 10 * MINUTE + GAP + 1) - axis.x(T + 10 * MINUTE), FOLD, 1e-6);
});

test("with more spans than folds of the full width leave room for, the folds take half the room, everything fits and zooming goes closer", () => {
  // 80 spans, a day apart: 79 folds of the full width would be wider than the room
  const spans = fold(Array.from({ length: 80 }, (_, n) => T + n * 24 * 60 * MINUTE));
  const axis = new Axis(spans, 0, 800, null);
  assert.ok(axis.fold < FOLD);
  near(axis.fold * 79, 400, 1e-6);
  assert.ok(axis.fitted);
  near(axis.x(T), 0);
  near(axis.x(T + 79 * 24 * 60 * MINUTE + LEAST), 800); // the last span ends at the right edge
  const view = axis.zoom(1.6, 400)!;
  assert.ok(view);
  const zoomed = new Axis(spans, 0, 800, view);
  assert.ok(!zoomed.fitted);
  assert.equal(zoomed.fold, axis.fold); // a fold keeps its width when zoomed
  near(zoomed.x(axis.at(400)), 400, 2);
});

test("the place a moment is drawn at gives the moment back", () => {
  const spans = fold([T, T + 20 * MINUTE, T + 5 * 60 * MINUTE, T + 5 * 60 * MINUTE + 8 * MINUTE]);
  for (const view of [null, { from: T + 2 * MINUTE, to: T + 5 * 60 * MINUTE + MINUTE }]) {
    const axis = new Axis(spans, 40, 800, view);
    for (const at of [T, T + 7 * MINUTE, T + 20 * MINUTE, T + 5 * 60 * MINUTE + 3 * MINUTE]) near(axis.at(axis.x(at)), at, 1 / axis.k + 1);
  }
});

test("zooming keeps the moment under the pointer where it is, and goes no further than fit and no closer than MOST", () => {
  const spans = fold([T, T + 60 * MINUTE, T + 3 * 60 * MINUTE]);
  const fitted = new Axis(spans, 0, 1000, null);
  const x = 300;
  const under = fitted.at(x);
  const view = fitted.zoom(4, x)!;
  assert.ok(view);
  const zoomed = new Axis(spans, 0, 1000, view);
  near(zoomed.k, fitted.k * 4, fitted.k * 0.01);
  near(zoomed.x(under), x, 2);
  assert.equal(zoomed.zoom(1 / 100, x), null); // out past everything: fitted again
  const closest = new Axis(spans, 0, 1000, zoomed.zoom(1e9, x));
  near(closest.k, MOST, MOST * 0.001);
  near(closest.x(under), x, 2);
});

test("moving along time stops at the two ends", () => {
  const spans = fold([T, T + 2 * 60 * MINUTE]);
  const zoomed = new Axis(spans, 0, 500, new Axis(spans, 0, 500, null).zoom(5, 0));
  assert.equal(zoomed.p0, 0);
  const far = new Axis(spans, 0, 500, zoomed.pan(1e9));
  near(far.x(T + 2 * 60 * MINUTE + LEAST), 500);
  const back = new Axis(spans, 0, 500, far.pan(-1e9));
  near(back.x(T), 0);
});

test("a stretch chosen fills the room, and the range bar says where the view lies in the whole", () => {
  const spans = fold([0, 20, 40, 60, 80, 100].map((m) => T + m * MINUTE)); // one span, with nothing folded
  const fitted = new Axis(spans, 0, 1000, null);
  assert.deepEqual(fitted.share(), { a: 0, b: 1 });
  const axis = new Axis(spans, 0, 1000, fitted.between(T + 40 * MINUTE, T + 50 * MINUTE));
  near(axis.x(T + 40 * MINUTE), 0);
  near(axis.x(T + 50 * MINUTE), 1000);
  const share = axis.share();
  near(share.a * 1000, 400, 1);
  near(share.b * 1000, 500, 1);
  near(axis.atShare(0.4), T + 40 * MINUTE, MINUTE / 10);
  // narrower than the closest zoom: as close as it goes, about the middle
  const tight = new Axis(spans, 0, 1000, fitted.between(T + 60 * MINUTE, T + 60 * MINUTE + SECOND));
  near(tight.k, MOST, MOST * 0.001);
  near(tight.x(T + 60 * MINUTE), 500, 30);
});

test("a view kept from before is shown again with other spans, and one beyond them all is clamped", () => {
  const every = [0, 20, 40, 60].map((m) => T + m * MINUTE);
  const spans = fold(every);
  const view = { from: T + 10 * MINUTE, to: T + 20 * MINUTE };
  const more = fold([...every, T + 61 * MINUTE]); // a new record came in after the view
  const axis = new Axis(more, 0, 600, view);
  near(axis.x(view.from), 0);
  near(axis.x(view.to), 600);
  assert.ok(new Axis(spans, 0, 600, { from: T - 9e9, to: T + 9e9 }).fitted); // wider than everything: fitted
});

test("the clock is read in the finest step whose marks stand apart, at whole steps of the local clock", () => {
  assert.equal(unitFor(64 / (10 * SECOND)), 10 * SECOND);
  assert.equal(unitFor(64 / (10 * SECOND) * 0.99), 30 * SECOND);
  assert.equal(unitFor(1e-12), 1440 * MINUTE);
  const span = { a: T + 7 * MINUTE, b: T + 40 * MINUTE, u: 0, len: 33 * MINUTE };
  assert.deepEqual(marks(span, 10 * MINUTE, () => 0), [T + 10 * MINUTE, T + 20 * MINUTE, T + 30 * MINUTE, T + 40 * MINUTE]);
  // a day begins at the local midnight: nine hours ahead of UTC, 15:00 UTC
  const days = { a: T, b: T + 29 * 60 * MINUTE, u: 0, len: 29 * 60 * MINUTE };
  assert.deepEqual(marks(days, 1440 * MINUTE, () => -540), [Date.UTC(2026, 10, 27, 15, 0)]);
});

test("neighbours closer than a few pixels go together", () => {
  assert.deepEqual(cluster([0, 3, 5, 20, 22, 40], (x) => x, 6), [[0, 3, 5], [20, 22], [40]]);
  assert.deepEqual(cluster([], (x: number) => x, 6), []);
});
