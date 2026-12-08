// The way of a piece as rows, read downwards: tried with made-up steps, without a page.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ItemHead, Link, TraceStep } from "../../core/src/model.ts";
import { farNote, wayOf, type Hop, type Stop } from "../src/way.ts";

const head = (sessionId: string, n: number, kind: ItemHead["kind"], at: number, path?: string): ItemHead => ({ id: sessionId + ":" + n, sessionId, turnId: null, kind, at, size: 10, label: kind + " " + n, ...(path ? { path } : {}) });
const link = (kind: Link["kind"], from: Link["from"], to: Link["to"], more: Partial<Link> = {}): Link => ({ id: kind + ":" + from.sessionId + ">" + to.sessionId, grade: kind === "paste" ? "paste" : "recorded", kind, from, to, ...more });
const heads = new Map([head("a", 1, "answer", 10), head("b", 1, "prompt", 20), head("b", 2, "change", 25, "/repo/app/tally.py"), head("c", 1, "prompt", 30)].map((one) => [one.id, one]));

test("a way reads from where its text first appeared, through the piece, to each place it went, set in under the place it went from", () => {
  const steps: TraceStep[] = [
    { dir: "back", depth: 1, link: link("transfer", { sessionId: "a", at: 10, itemId: "a:1", start: 0, end: 5 }, { sessionId: "b", at: 20, itemId: "b:1" }, { excerpt: "TOTAL", chars: 5 }) },
    { dir: "onward", depth: 1, link: link("paste", { sessionId: "b", at: 25, itemId: "b:2", start: 0, end: 5 }, { sessionId: "c", at: 30, itemId: "c:1", start: 4, end: 9 }, { excerpt: "TOTAL", chars: 120 }) },
    { dir: "onward", depth: 2, link: link("fork", { sessionId: "c", at: 31 }, { sessionId: "d", at: 32 }) },
  ];
  const rows = wayOf({ piece: { sessionId: "b", itemId: "b:2", start: 0, end: 5 }, text: "TOTAL", steps }, heads, 99);
  const said = rows.map((row) => (row.stop ? ["stop", row.sessionId, row.note, row.depth, row.text] : ["hop", (row as Hop).words, row.depth, (row as Hop).found]));
  assert.deepEqual(said, [
    ["stop", "a", "처음 나온 곳 · 답변", 0, "TOTAL"],
    ["hop", "조각으로 보냄", 0, false],
    ["stop", "b", "따라가는 조각 · 변경 · tally.py", 0, "TOTAL"],
    ["hop", "붙여넣기 흔적 · 120자 같음", 0, true],
    ["stop", "c", "지시", 1, "TOTAL"],
    ["hop", "갈라짐", 1, false],
    ["stop", "d", "세션을 시작하며", 2, "갈라져 나올 때까지의 대화 전체"],
  ]);
  // a stop opens its talk at the stretch that went, with what a paste matched
  assert.deepEqual((rows[4] as Stop).span, { start: 4, end: 9, parts: undefined });
  assert.equal((rows[2] as Stop).self, true);
});

test("a stop in what a session left behind says so, a stop off the map says which project, and a piece with no record of its own takes the time given", () => {
  const far = { project: "p2", projectName: "seat-web", title: "화면", client: "claude" as const, sessionId: "z" };
  const steps: TraceStep[] = [{ dir: "back", depth: 1, far, link: link("transfer", { sessionId: "z", at: 5, itemId: "z:1" }, { sessionId: "b", at: 6, itemId: "gone:1" }, { excerpt: "말" }) }];
  const rows = wayOf({ piece: { sessionId: "b", itemId: "gone:1", start: 0, end: 1 }, text: "말", steps, left: { "gone:1": { kind: "prompt", at: 7 } } }, heads, 99);
  assert.equal((rows[0] as Stop).far?.projectName, "seat-web");
  assert.equal((rows[1] as Hop).from, undefined); // what came from off the map has no colour here
  assert.equal((rows[1] as Hop).words, "조각으로 보냄 · 프로젝트 사이");
  assert.deepEqual([(rows[2] as Stop).note, (rows[2] as Stop).at], ["따라가는 조각 · 지시 · 고치거나 되감기 전의 말", 7]);
  assert.equal(farNote(far), "프로젝트 seat-web · 지도에 없음");
  assert.equal((wayOf({ piece: { sessionId: "x", itemId: "x:9", start: 0, end: 1 }, text: "말", steps: [] }, heads, 99)[0] as Stop).at, 99);
});
