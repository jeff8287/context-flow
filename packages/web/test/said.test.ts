// What the person is told of what was said from here: in a notice, in the list, and on the card that follows one thing
// said to several.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Sent, SessionHead } from "../../core/src/model.ts";
import { noticeLine, noticesOf, noticesOfSent } from "../src/notice.ts";
import { hear, standing, summary, type One } from "../src/said.ts";
import { atWork, fits, mine, ordered, shownFirst } from "../src/tree.ts";

const sent = (session: string, state: Sent["state"], more: Partial<Sent> = {}): Sent => ({ id: "of " + session, session, project: "p", projectName: "P", title: "title of " + session, client: "codex", at: 5000, state, ...more });
const head = (id: string, activity: SessionHead["activity"], more: Partial<SessionHead> = {}): SessionHead => ({ id, client: "codex", projectId: "p", title: id, activity, updatedAt: 1, ...more });

test("what failed is told of wherever its session is; that a turn ended or asks only where no map tells of it", () => {
  const here = (id: string) => id.startsWith("on");
  const after = [sent("on-fail", "failed", { error: "한도" }), sent("off-fail", "failed", { error: "없음", reserved: true, unsaid: true }), sent("on-done", "done"), sent("off-done", "done"), sent("on-ask", "asks"), sent("off-ask", "asks"), sent("off-stop", "stopped"), sent("off-given", "given"), sent("off-run", "running")];
  const told = noticesOfSent([], after, here);
  assert.deepEqual(told.map((one) => [one.sessionId, one.kind, one.project]), [["on-fail", "failed", undefined], ["off-fail", "unsent", "p"], ["off-done", "done", "p"], ["off-ask", "approval", "p"]]);
  assert.deepEqual(told.slice(0, 2).map(noticeLine), ["보낸 말에 답하지 못했습니다 · 한도", "예약한 말을 보내지 못했습니다 · 없음"]);
  // told once; the same session failing at another thing said to it is told of again
  assert.deepEqual(noticesOfSent(after, after, here), []);
  assert.equal(noticesOfSent(after, [sent("on-fail", "failed", { id: "another" })], here).length, 1);
});

test("a turn from here that failed, or was stopped, is not told of as one that ended", () => {
  const session = (id: string, activity: string, answers: number) => ({ id, title: id, client: "codex", origin: "user", activity, startedAt: 1, updatedAt: 1, counts: { prompts: 1, answers, changes: 0 } }) as never;
  const at = (madeAt: number, activity: string, answers: number, list?: Sent[]) => ({ madeAt, overlaps: [], items: [], sessions: ["a", "b", "c", "d"].map((id) => session(id, activity, answers)), ...(list ? { sent: { at: 1, sent: list } } : {}) });
  const before = at(1000, "running", 0);
  const list = [sent("a", "failed"), sent("b", "stopped", { at: 1500 }), sent("c", "done")];
  assert.deepEqual(noticesOf(before, at(2000, "waiting", 1, list)).map((one) => one.sessionId), ["c", "d"]);
  // one stopped long before says nothing of a turn that ended since
  assert.deepEqual(noticesOf(at(60_000, "running", 0), at(61_000, "waiting", 1, list)).map((one) => one.sessionId), ["b", "c", "d"]);
});

test("a session whose last message came to nothing waits on the person: it stands first and before the fold", () => {
  const broken = head("broken", "waiting", { failed: sent("broken", "failed"), updatedAt: 0 });
  const all = [head("run", "running"), head("ask", "running", { needs: "approval" }), broken, ...Array.from({ length: 12 }, (_, at) => head("w" + at, "waiting", { updatedAt: 10 + at }))];
  assert.deepEqual([mine(broken), atWork(broken), fits(broken, "mine"), fits(broken, "waiting")], [true, false, true, false]);
  assert.deepEqual(ordered(all).slice(0, 3).map((one) => one.id), ["ask", "broken", "run"]);
  assert.ok(shownFirst(all, () => false).first.includes(broken));
});

test("the card follows each session by the very thing said to it, to its end", () => {
  const one: One = { session: head("a", "waiting"), project: "p" };
  assert.equal(standing(one, true).word, "보내는 중");
  one.id = "of a";
  const seen = [sent("a", "waiting"), sent("a", "running"), sent("a", "asks"), sent("a", "running"), sent("a", "done")].map((now) => { hear(one, [now]); return standing(one, true); });
  assert.deepEqual(seen.map((now) => [now.word, Boolean(now.over)]), [["예약함", false], ["답하는 중", false], ["허용 기다림", false], ["답하는 중", false], ["끝남", true]]);
  // something else said to it since does not change how this ended; nor does its being told of no more
  hear(one, [sent("a", "failed", { id: "another" })]);
  hear(one, []);
  assert.equal(standing(one, true).word, "끝남");
});

test("only what the session did not act on is offered to be said again", () => {
  const of = (now: Partial<Sent>, state: Sent["state"] = "failed") => { const one: One = { session: head("a", "waiting"), project: "p", id: "of a" }; hear(one, [sent("a", state, now)]); return one; };
  assert.deepEqual(standing(of({ error: "한도", unsaid: true }), true), { word: "답하지 못함", tone: "bad", over: true, why: "한도", again: true });
  assert.equal(standing(of({ error: "끊김" }), true).again, undefined);
  assert.deepEqual([standing(of({ reserved: true, unsaid: true }), true).word, standing(of({ reserved: true }), true).again], ["보내지 못함", undefined]);
  assert.deepEqual(standing({ session: head("a", "waiting"), project: "p", refused: "없음" }, true), { word: "보내지 못함", why: "없음", tone: "bad", again: true, over: true });
  // one that waited and is gone was taken back; one that was under way and is gone was the old server's
  const waited = of({}, "waiting");
  hear(waited, []);
  assert.deepEqual([standing(waited, true).word, standing(waited, true).why], ["멈춤", "예약을 취소했습니다"]);
  const under = of({}, "running");
  hear(under, []);
  assert.match(standing(under, true).why!, /서버가 다시 시작/);
  // a server that says nothing of the kind: that it was sent is all there is to say
  assert.deepEqual(standing({ session: head("a", "waiting"), project: "p", id: "x" }, false), { word: "보냄", tone: "good", over: true });
  assert.equal(summary([{ word: "끝남", tone: "good" }, { word: "예약함", tone: "" }, { word: "끝남", tone: "good" }]), "끝남 2 · 예약함 1");
});
