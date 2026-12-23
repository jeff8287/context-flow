// What the list shows of the projects and their sessions, tried with made-up ones, without a page.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Project } from "../../core/src/model.ts";
import { arrange, calledBy, findable, fits, hasAll, ordered, plain, shownFirst, wordsOf, type Listed } from "../src/tree.ts";

const session = (id: string, activity: Listed["activity"], updatedAt: number, needs?: Listed["needs"]): Listed => ({ id, client: "codex", projectId: "p", title: id, activity, updatedAt, ...(needs ? { needs } : {}) });
const project = (id: string, more: Partial<Project> = {}): Project => ({ id, name: id, roots: ["/Users/someone/work/" + id], ...more });
const ids = (list: { id: string }[]) => list.map((one) => one.id);

test("under a project the sessions that wait on the person come first, then the ones at work, the ones waiting, the quiet ones", () => {
  const all = [session("old", "idle", 9), session("wait-old", "waiting", 2), session("run", "running", 1), session("put-away", "archived", 8), session("wait-new", "waiting", 5), session("ask", "running", 0, "approval")];
  assert.deepEqual(ids(ordered(all)), ["ask", "run", "wait-new", "wait-old", "old", "put-away"]);
  assert.deepEqual(["mine", "work", "waiting", "all"].map((kind) => ids(all.filter((one) => fits(one, kind as Parameters<typeof fits>[1])))), [["ask"], ["run"], ["wait-old", "wait-new"], ids(all)]);
});

test("before a project's fold stand the sessions at work, the ones kept in sight, and the ones spoken to last", () => {
  const waiting = Array.from({ length: 12 }, (_, at) => session("w" + at, "waiting", 100 - at));
  const all = [session("run", "running", 1), session("on-map", "idle", 3), session("quiet", "idle", 2), session("away", "archived", 50), ...waiting];
  const { first, rest } = shownFirst(all, (id) => id === "on-map");
  // the one at work and the one on the map, then the waiting ones up to eight rows in all
  assert.deepEqual(ids(first), ["run", "w0", "w1", "w2", "w3", "w4", "w5", "on-map"]);
  assert.deepEqual(ids(rest), ["w6", "w7", "w8", "w9", "w10", "w11", "quiet", "away"]);
  // a quiet project shows the three it was last in; what was put away stays behind the fold
  const quiet = shownFirst([session("a", "idle", 1), session("b", "idle", 4), session("c", "idle", 3), session("d", "idle", 2), session("e", "idle", 0), session("f", "archived", 9)], () => false);
  assert.deepEqual([ids(quiet.first), ids(quiet.rest)], [["b", "c", "d"], ["a", "e", "f"]]);
  // a fold that would hide one or two rows hides none, unless they were put away
  assert.deepEqual(ids(shownFirst([session("a", "idle", 1), session("b", "idle", 4), session("c", "idle", 3), session("d", "idle", 2)], () => false).rest), []);
  assert.deepEqual(ids(shownFirst([session("a", "waiting", 1), session("f", "archived", 9)], () => false).rest), ["f"]);
  // every session at work is shown, however many, and the three that moved last with them
  const busy = Array.from({ length: 11 }, (_, at) => session("r" + at, "running", at));
  assert.deepEqual(ids(shownFirst([...busy, ...waiting], () => false).first.slice(11)), ["w0", "w1", "w2"]);
  // a map that fills the rows by itself does not put a talk just begun elsewhere behind the fold
  const mapped = Array.from({ length: 8 }, (_, at) => session("m" + at, "waiting", at));
  const begun = shownFirst([...mapped, session("begun", "waiting", 200), ...waiting], (id) => id.startsWith("m"));
  assert.deepEqual([ids(begun.first).slice(0, 3), begun.first.length, ids(begun.rest).includes("begun")], [["begun", "w0", "w1"], 11, false]);
});

test("while the projects off the map are few they are listed as given; once they are many, the ones worked in lately first", () => {
  const day = 24 * 60 * 60_000;
  const now = 100 * day;
  const few = [project("on"), project("a"), project("found", { found: true }), project("b"), project("hidden", { hidden: true })];
  const listed = arrange(few, ["on"], {}, now);
  assert.deepEqual([ids(listed.near), ids(listed.far), ids(listed.gone), listed.recent], [["a", "b", "found"], [], ["hidden"], false]);
  const many = [project("on"), ...Array.from({ length: 14 }, (_, at) => project("p" + at, at > 11 ? { found: true } : {}))];
  const activity = { p3: now - day, p13: now - 2 * day, p7: now - 3 * day, p1: now - 40 * day, on: now };
  const split = arrange(many, ["on"], activity, now, 2);
  assert.deepEqual([ids(split.near), split.recent], [["p3", "p13"], true]);
  // the rest in the order given, the ones found from the folders last; one worked in long ago is not "lately"
  assert.deepEqual(ids(split.far), ["p0", "p1", "p2", "p4", "p5", "p6", "p7", "p8", "p9", "p10", "p11", "p12"]);
  // nothing known of when they were worked in: the first of them as given
  const blind = arrange(many, ["on"], {}, now, 2);
  assert.deepEqual([ids(blind.near), blind.far.length, blind.recent], [["p0", "p1"], 12, false]);
});

test("a project is found by its name or folder, and several words are each looked for", () => {
  const one = project("seat-api", { name: "좌석 API", roots: ["/Users/someone/work/seat-api"] });
  assert.ok(findable(one).includes("~/work/seat"));
  assert.ok(findable(one).includes(plain("좌석".normalize("NFD"))));
  assert.deepEqual(wordsOf("  API   문서 "), ["api", "문서"]);
  assert.ok(hasAll(plain("API 문서 갱신 seat-api"), wordsOf("seat 문서")));
  assert.ok(!hasAll(plain("API 문서 갱신"), wordsOf("seat 문서")));
});

test("a session the person gave a name of their own is found by that name and by the client's", () => {
  const session = { id: "a", client: "codex", projectId: "p", title: "야간 청소", given: "만료된 예약 정리 배치", activity: "idle", updatedAt: 1 } as Listed;
  assert.deepEqual(["야간", "만료된", "좌석"].map((word) => calledBy(session, plain(word))), [true, true, false]);
  assert.ok(!calledBy({ ...session, given: undefined }, plain("만료된")));
});
