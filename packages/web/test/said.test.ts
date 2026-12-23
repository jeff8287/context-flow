// What the person is told of what was said from here: in a notice, in the list, and on the card that follows one thing
// said to several.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Sent, SentNow, SessionHead } from "../../core/src/model.ts";
import { noticeLine, noticesOf, noticesOfSent } from "../src/notice.ts";
import { hear, standing, summary, summaryParts, type One } from "../src/said.ts";
import { atWork, fits, mine, ordered, shownFirst } from "../src/tree.ts";

const sent = (session: string, state: Sent["state"], more: Partial<Sent> = {}): Sent => ({ id: "of " + session, session, project: "p", projectName: "P", title: "title of " + session, client: "codex", said: 4000, from: 4000, at: 5000, state, ...more });
const tells = (list: Sent[], server = "one"): SentNow => ({ at: 1, server, sent: list });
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
  const at = (madeAt: number, activity: string, answers: number, list?: Sent[], asked: Record<string, number> = {}) => ({
    madeAt, overlaps: [], sessions: ["a", "b", "c", "d"].map((id) => session(id, activity, answers)),
    items: Object.entries(asked).map(([sessionId, when]) => ({ id: sessionId, sessionId, kind: "prompt", at: when, label: "" })) as never,
    ...(list ? { sent: tells(list) } : {}),
  });
  const list = [sent("a", "failed"), sent("b", "stopped"), sent("c", "done")];
  const told = (madeAt: number, asked?: Record<string, number>, what = list) => noticesOf(at(madeAt, "running", 0), at(madeAt + 1000, "waiting", 1, what, asked)).map((one) => [one.sessionId, one.of]);
  assert.deepEqual(told(5000, { a: 4001, b: 4001, c: 4001 }), [["c", "of c"], ["d", undefined]]); // (of: the card that follows it says so)
  // also when it was seen by then, and when the record says only minutes later that the session is no more at work
  assert.deepEqual(told(125_000, { a: 4001 }, [sent("a", "failed", { seen: true }), sent("b", "stopped")]), [["c", undefined], ["d", undefined]]);
  // it says nothing of a turn that was begun since, in whichever program; nor does a reservation that never went
  assert.deepEqual(told(60_000, { a: 50_000, b: 50_000, c: 50_000 }), [["a", undefined], ["b", undefined], ["c", undefined], ["d", undefined]]);
  // a command, or a wake-up by a task of its own, is no request in the record: what came of it a while after tells
  const answered = (when: number) => ["a", "b"].map((id) => ({ id, sessionId: id, kind: "answer", at: when, label: "" })) as never;
  const end = (when: number) => noticesOf(at(60_000, "running", 0), { ...at(61_000, "waiting", 1, list), items: answered(when) }).map((one) => one.sessionId);
  assert.deepEqual([end(5400), end(50_000)], [["c", "d"], ["a", "b", "c", "d"]]); // (the first: what the broken turn still left)
  assert.deepEqual(told(5000, {}, [sent("a", "failed", { reserved: true, from: undefined })]).map(([id]) => id), ["a", "b", "c", "d"]);
  // what Orca took ends when Orca's turn does: that is news
  assert.deepEqual(told(5000, {}, [sent("a", "given")])[0], ["a", undefined]);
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
  const seen = [sent("a", "waiting"), sent("a", "running"), sent("a", "asks"), sent("a", "running"), sent("a", "done")].map((now) => { hear(one, tells([now])); return standing(one, true); });
  assert.deepEqual(seen.map((now) => [now.word, Boolean(now.over)]), [["예약함", false], ["답하는 중", false], ["허용 기다림", false], ["답하는 중", false], ["끝남", true]]);
  // something else said to it since does not change how this ended; nor does its being told of no more
  hear(one, tells([sent("a", "failed", { id: "another", said: 9000 })]));
  hear(one, tells([], "another server"));
  assert.equal(standing(one, true).word, "끝남");
});

test("only what the session did not act on is offered to be said again", () => {
  const of = (now: Partial<Sent>, state: Sent["state"] = "failed") => { const one: One = { session: head("a", "waiting"), project: "p", id: "of a" }; hear(one, tells([sent("a", state, now)])); return one; };
  assert.deepEqual(standing(of({ error: "한도", unsaid: true }), true), { word: "답하지 못함", tone: "bad", over: true, why: "한도", again: true });
  assert.equal(standing(of({ error: "끊김" }), true).again, undefined);
  assert.deepEqual([standing(of({ reserved: true, unsaid: true }), true).word, standing(of({ reserved: true }), true).again], ["보내지 못함", undefined]);
  assert.deepEqual(standing({ session: head("a", "waiting"), project: "p", refused: "없음" }, true), { word: "보내지 못함", why: "없음", tone: "bad", again: true, over: true });
  assert.equal(standing({ session: head("a", "waiting"), project: "p", refused: "그 사이에 갔습니다", none: true }, true).again, undefined);
  // a server that says nothing of the kind: that it was sent is all there is to say
  assert.deepEqual(standing({ session: head("a", "waiting"), project: "p", id: "x" }, false), { word: "보냄", tone: "good", over: true });
  assert.equal(summary([{ word: "끝남", tone: "good" }, { word: "예약함", tone: "" }, { word: "끝남", tone: "good" }]), "끝남 2 · 예약함 1");
  assert.deepEqual(
    summaryParts([{ word: "끝남", tone: "good" }, { word: "보내지 못함", tone: "bad" }, { word: "끝남", tone: "good" }]),
    [{ text: "보내지 못함 1", bad: true }, { text: "끝남 2", bad: false }],
  );
  assert.equal(summary([{ word: "끝남", tone: "good" }, { word: "답하지 못함", tone: "bad" }]), "답하지 못함 1 · 끝남 1");
});

test("that a session is not told of says nothing by itself: only another server knows no more of a turn under way", () => {
  const of = (state: Sent["state"]) => { const one: One = { session: head("a", "waiting"), project: "p", id: "of a" }; hear(one, tells([sent("a", state)])); return one; };
  const word = (one: One) => standing(one, true).word;
  const under = of("running");
  hear(under, tells([sent("a", "waiting", { id: "reserved since", said: 9000 })]));
  assert.equal(word(under), "답하는 중");
  hear(under, tells([], "two"));
  assert.deepEqual([word(under), standing(under, true).tone, standing(under, true).again], ["알 수 없음", "bad", undefined]);
  // the next server may know after all: it was told which turns the one before broke off
  hear(under, tells([sent("a", "failed", { error: "멈췄습니다" })], "two"));
  assert.equal(word(under), "답하지 못함");
  // one that waits is on the disk: until a server takes it over nothing is known to have happened to it
  const waits = of("waiting");
  hear(waits, tells([], "two"));
  assert.deepEqual([word(waits), standing(waits, true).over], ["예약함", undefined]);
  hear(waits, tells([sent("a", "stopped", { reserved: true, error: "예약을 취소했습니다" })], "two"));
  assert.deepEqual([word(waits), standing(waits, true).why, standing(waits, true).over], ["멈춤", "예약을 취소했습니다", true]);
});

test("one that came to nothing is not offered again once the person has said something else to that session", () => {
  const failed: One = { session: head("a", "waiting"), project: "p", id: "of a" };
  const first = sent("a", "failed", { unsaid: true, error: "한도" });
  hear(failed, tells([first, sent("a", "waiting", { id: "reserved while it was at it", said: 4500 })]));
  assert.equal(standing(failed, true).again, true);
  hear(failed, tells([{ ...first, seen: true }, sent("a", "done", { id: "said by hand", said: 6000 })]));
  assert.deepEqual([standing(failed, true).again, standing(failed, true).tone], [undefined, ""]);
  assert.match(standing(failed, true).why!, /^한도 · 그 뒤에/);
  const refused: One = { session: head("b", "waiting"), project: "p", refused: "없음", at: 5000 };
  hear(refused, tells([sent("b", "running", { said: 4000 })]));
  assert.equal(standing(refused, true).again, true);
  hear(refused, tells([sent("b", "running", { said: 6000 })]));
  assert.equal(standing(refused, true).again, undefined);
  // a reservation sent again goes by the same id: how it failed the first time is not taken for how it is now
  const again: One = { session: head("a", "waiting"), project: "p", id: "of a", at: 5001 };
  hear(again, tells([first]));
  assert.equal(standing(again, true).word, "보냄");
  hear(again, tells([{ ...first, state: "running", at: 5002 }]));
  assert.equal(standing(again, true).word, "답하는 중");
  // that sending it again was refused may be no more than an answer that never came: what became of it says so
  const unheard: One = { session: head("a", "waiting"), project: "p", reserved: first, refused: "서버에 닿지 않습니다", at: 6000 };
  hear(unheard, tells([first]));
  assert.deepEqual([standing(unheard, true).word, standing(unheard, true).again], ["보내지 못함", true]);
  hear(unheard, tells([{ ...first, state: "waiting", unsaid: undefined, at: 5500 }]));
  assert.equal(standing(unheard, true).word, "예약함");
});
