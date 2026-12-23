// What became of what was said from here, as every screen is told of it; and the messages that wait for a turn to end,
// kept on the disk so that they outlive the server that was to send them.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Sent, SentNow, TurnEvent } from "../src/model.ts";
import { sentLog } from "../src/sent.ts";
import { dropFollowUp, followUpElsewhere, keepBroken, keepFollowUp, takeBroken, takeFollowUps, touchFollowUp } from "../src/store.ts";
import type { Turn } from "../src/talk.ts";

/** A turn whose events the test gives. */
function made(id: string): Turn & { emit(event: TurnEvent): void } {
  const hearers = new Set<(event: TurnEvent) => void>();
  const turn = {
    id, sessionId: "s", events: [] as TurnEvent[], done: false, endedAt: 0,
    listen(hear: (event: TurnEvent) => void) { hearers.add(hear); return () => { hearers.delete(hear); }; },
    answer: () => false, stop: () => {},
    emit(event: TurnEvent) { turn.events.push(event); if (event.t === "done") turn.done = true; for (const hear of hearers) hear(event); },
  };
  return turn;
}
const who = (session: string) => ({ session, project: "p", projectName: "P", title: "title of " + session, client: "claude" as const });
const told = (now: SentNow | undefined) => now?.sent.map((one) => [one.session, one.id, one.state, one.error, Boolean(one.unsaid), Boolean(one.reserved)]);

test("a turn is told of as it goes: at work, asking, at work again, ended", async () => {
  const heard: SentNow[] = [];
  const log = sentLog((now) => heard.push(now));
  const turn = made("t1");
  const states: (string | undefined)[] = [];
  log.goes(who("a"), turn);
  for (const event of [{ t: "text", d: "x" }, { t: "ask", id: "1", title: "", detail: "" }, { t: "ask", id: "2", title: "", detail: "" }, { t: "answered", id: "1", allow: true }, { t: "answered", id: "2", allow: false }, { t: "done", ok: true }] as TurnEvent[]) {
    states.push(log.one("t1")?.state);
    turn.emit(event);
  }
  states.push(log.one("t1")?.state);
  assert.deepEqual(states, ["running", "running", "asks", "asks", "asks", "running", "done"]);
  // all that changed at one time is told of once, and later tellings are newer
  await Promise.resolve();
  assert.equal(heard.length, 1);
  assert.deepEqual(told(heard[0]), [["a", "t1", "done", undefined, false, false]]);
  log.goes(who("b"), made("t2"));
  await Promise.resolve();
  assert.equal(heard.length, 2);
  assert.ok(heard[1].at > heard[0].at);
});

test("one that fails says why, and whether it can be said again", () => {
  const log = sentLog(() => {});
  const fail = (id: string, events: TurnEvent[]): Sent => {
    const turn = made("turn of " + id);
    log.goes(who(id), turn);
    events.forEach((event) => turn.emit(event));
    return log.one("turn of " + id)!;
  };
  assert.deepEqual([fail("once", [{ t: "done", ok: false, error: "한도" }]).unsaid, log.one("turn of once")!.error], [true, "한도"]);
  assert.equal(fail("midway", [{ t: "text", d: "x" }, { t: "done", ok: false, error: "끊김" }]).unsaid, undefined);
  // Orca does not say whether it took the words: they are not offered to be said a second time
  assert.equal(fail("maybe", [{ t: "done", ok: false, error: "?", maybe: true }]).unsaid, undefined);
  assert.equal(fail("orca", [{ t: "step", kind: "orca", label: "" }, { t: "done", ok: true }]).state, "given");
});

test("a turn the person stops is no failure", () => {
  const log = sentLog(() => {});
  const first = made("t1");
  log.goes(who("a"), first);
  log.stops(first);
  first.emit({ t: "done", ok: false, error: "멈췄습니다" });
  assert.deepEqual([log.one("t1")?.state, log.one("t1")?.error], ["stopped", undefined]);
});

test("what is reserved while a turn is at work hides nothing of that turn", () => {
  const log = sentLog(() => {});
  const turn = made("t1");
  log.goes(who("a"), turn);
  log.waits(who("a"), "r1", Date.now() - 1000);
  turn.emit({ t: "ask", id: "1", title: "", detail: "" });
  assert.deepEqual(told(log.now())?.map((one) => one.slice(1, 3)), [["r1", "waiting"], ["t1", "asks"]]);
  turn.emit({ t: "done", ok: false, error: "한도" });
  assert.deepEqual([log.one("t1")?.state, log.one("t1")?.seen, log.one("r1")?.state], ["failed", undefined, "waiting"]);
  // then the reservation goes, by itself, after a new start of the server or not: that the turn failed the person did
  // not know when they said it
  log.waits(who("a"), "r1", log.one("r1")!.said);
  log.goes(who("a"), made("t2"), "r1");
  assert.deepEqual([log.one("t1")?.state, log.one("t1")?.seen, log.one("r1")?.state], ["failed", undefined, "running"]);
  // what they say now takes the place of it, though it is still known
  log.goes(who("a"), made("t3"));
  assert.deepEqual([log.one("t1")?.state, log.one("t1")?.seen], ["failed", true]);
});

test("a failure is marked until it is seen, and told of a while longer; words that are kept stay marked", () => {
  const log = sentLog(() => {});
  const turn = made("t1");
  log.goes(who("a"), turn);
  assert.equal(log.seen("a", "t1"), false); // (it has not failed)
  turn.emit({ t: "done", ok: false, error: "한도" });
  assert.equal(log.seen("a", "another"), false);
  assert.equal(log.seen("a", "t1"), true);
  assert.equal(log.seen("a", "t1"), false);
  assert.deepEqual([log.one("t1")?.state, log.one("t1")?.seen], ["failed", true]);
  log.kept(who("b"), "r1", "없음");
  assert.equal(log.seen("b", "r1"), false);
});

test("a reservation goes by one id from the wait to the end, and its words are kept when it could not be sent", () => {
  const log = sentLog(() => {});
  log.waits(who("a"), "r1", 1000);
  assert.equal(log.one("r1")?.state, "waiting");
  const turn = made("t1");
  log.goes(who("a"), turn, "r1");
  assert.deepEqual([log.one("r1")?.said, log.one("r1")?.state], [1000, "running"]);
  log.kept(who("a"), "r1", "세션을 찾지 못했습니다");
  assert.deepEqual(told(log.now()), [["a", "r1", "failed", "세션을 찾지 못했습니다", true, true]]);
  assert.deepEqual([log.one("r1")?.said, typeof log.one("r1")?.from], [1000, "number"]); // (a turn was begun with it)
  log.kept(who("a"), "r1", "?", true);
  assert.equal(log.one("r1")?.unsaid, undefined);
  log.ends("r1", "예약을 취소했습니다");
  assert.deepEqual(told(log.now()), [["a", "r1", "stopped", "예약을 취소했습니다", false, true]]);
  assert.equal(log.one("r1")?.from, undefined); // (no turn of the session ended with that)
});

test("what Orca took is not broken off with the wait for it, by the person or by the server's end; an answer that was heard is", () => {
  const log = sentLog(() => {});
  const begun = (id: string, ...events: TurnEvent[]) => {
    const turn = made(id);
    log.goes(who(id), turn);
    events.forEach((event) => turn.emit(event));
    return turn;
  };
  const took: TurnEvent = { t: "step", kind: "orca", label: "" };
  const waiting = begun("waiting", took);
  begun("own", { t: "step", kind: "tool", label: "" });
  assert.deepEqual(log.under().map((one) => one.id), ["own"]);
  log.stops(waiting);
  waiting.emit({ t: "done", ok: false, error: "멈췄습니다" });
  begun("answered", took, { t: "text", d: "x" }, { t: "done", ok: true });
  begun("handed", took, { t: "done", ok: true });
  begun("lost", took, { t: "done", ok: false, error: "끊김" });
  assert.deepEqual(["waiting", "answered", "handed", "lost"].map((id) => [log.one(id)?.state, log.one(id)?.unsaid]), [["given", undefined], ["done", undefined], ["given", undefined], ["failed", undefined]]);
});

/** With a folder of this tool's own that is empty to begin with. */
function own(run: (folder: string) => void) {
  const folder = mkdtempSync(join(tmpdir(), "cf-sent-"));
  const before = process.env.CONTEXT_FLOW_HOME;
  process.env.CONTEXT_FLOW_HOME = folder;
  try {
    run(folder);
  } finally {
    if (before === undefined) delete process.env.CONTEXT_FLOW_HOME;
    else process.env.CONTEXT_FLOW_HOME = before;
    rmSync(folder, { recursive: true, force: true });
  }
}

test("a message that waits is another server's only once the one that keeps it is gone, or has let it go", () => own((folder) => {
  const path = join(folder, "follow-ups", "s1.json");
  const kept = { session: "s1", keeper: "one", id: "r1", message: { text: "말" } };
  keepFollowUp(kept);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(join(folder, "follow-ups")), ["s1.json"]);
  // its keeper is there
  assert.deepEqual([takeFollowUps("two"), followUpElsewhere("s1", "two")?.id, followUpElsewhere("s1", "one")], [[], "r1", null]);
  assert.equal(touchFollowUp("s1", "one"), true);
  // its keeper has not said so for a while
  const long = (Date.now() - 60_000) / 1000;
  utimesSync(path, long, long);
  assert.equal(followUpElsewhere("s1", "two"), null);
  const [taken] = takeFollowUps("two");
  assert.deepEqual([taken.kept.keeper, taken.kept.id, taken.kept.message], ["two", "r1", kept.message]);
  assert.ok(Math.abs(taken.since / 1000 - long) < 1);
  // the first one comes back (its computer slept): it is no longer its own to send, or to clear away
  assert.equal(touchFollowUp("s1", "one"), false);
  dropFollowUp("s1", "one");
  assert.equal(existsSync(path), true);
  assert.deepEqual(takeFollowUps("two"), []);
  // sent by the second one and cleared away, it is not the first one's again
  const whole = readFileSync(path, "utf8");
  rmSync(path);
  assert.equal(touchFollowUp("s1", "one"), false);
  // the process that kept it is there no more: nobody waits to be sure
  const { pid } = spawnSync(process.execPath, ["-e", ""]);
  writeFileSync(path, JSON.stringify({ ...JSON.parse(whole), keeper: "crashed", at: pid }));
  assert.equal(followUpElsewhere("s1", "one"), null);
  // (said of another computer, that says nothing)
  writeFileSync(path, JSON.stringify({ ...JSON.parse(whole), keeper: "crashed", at: pid, of: "another computer" }));
  assert.equal(followUpElsewhere("s1", "one")?.id, "r1");
  writeFileSync(path, whole);
  // let go of, it is taken at once
  keepFollowUp({ ...taken.kept, keeper: "" });
  assert.equal(takeFollowUps("three").length, 1);
  dropFollowUp("s1", "three");
  assert.equal(existsSync(path), false);
  // no session's name leads out of the folder
  assert.throws(() => keepFollowUp({ session: "../x", keeper: "one" }));
}));

test("the turns a server broke off when it ended are told of once by the next one", () => own((folder) => {
  assert.deepEqual(takeBroken(), []);
  const log = sentLog(() => {});
  log.goes(who("a"), made("t1"));
  log.waits(who("b"), "r1");
  keepBroken(log.under());
  const next = sentLog(() => {});
  for (const one of takeBroken()) next.broke(one);
  assert.deepEqual(told(next.now())?.map((one) => one.slice(0, 3)), [["a", "t1", "failed"]]);
  assert.match(next.one("t1")?.error ?? "", /다시 시작되어/);
  assert.notEqual(next.now().server, log.now().server);
  assert.deepEqual([takeBroken(), existsSync(join(folder, "broken-off.json"))], [[], false]);
}));
