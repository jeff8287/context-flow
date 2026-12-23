// What became of what was said from here, as every screen is told of it; and the messages that wait for a turn to end,
// kept on the disk so that they outlive the server that was to send them.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Sent, SentNow, TurnEvent } from "../src/model.ts";
import { sentLog } from "../src/sent.ts";
import { dropFollowUp, followUpElsewhere, keepFollowUp, takeFollowUps, touchFollowUp } from "../src/store.ts";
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
    states.push(log.of("a")?.state);
    turn.emit(event);
  }
  states.push(log.of("a")?.state);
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
    return log.of(id)!;
  };
  assert.deepEqual([fail("once", [{ t: "done", ok: false, error: "한도" }]).unsaid, log.of("once")!.error], [true, "한도"]);
  assert.equal(fail("midway", [{ t: "text", d: "x" }, { t: "done", ok: false, error: "끊김" }]).unsaid, undefined);
  // Orca does not say whether it took the words: they are not offered to be said a second time
  assert.equal(fail("maybe", [{ t: "done", ok: false, error: "?", maybe: true }]).unsaid, undefined);
  assert.equal(fail("orca", [{ t: "step", kind: "orca", label: "" }, { t: "done", ok: true }]).state, "given");
});

test("a turn the person stops is no failure, and what is said next takes the place of what was", () => {
  const log = sentLog(() => {});
  const first = made("t1");
  log.goes(who("a"), first);
  log.stops(first);
  first.emit({ t: "done", ok: false, error: "멈췄습니다" });
  assert.equal(log.of("a")?.state, "stopped");
  const second = made("t2");
  log.goes(who("a"), second);
  const third = made("t3");
  log.goes(who("a"), third);
  second.emit({ t: "done", ok: false, error: "늦은 소식" }); // of what was said before: nothing of what is now
  assert.deepEqual([log.of("a")?.id, log.of("a")?.state], ["t3", "running"]);
  assert.equal(log.drop("a", "t2"), false);
  assert.equal(log.drop("a", "t3"), true);
  assert.equal(log.of("a"), undefined);
});

test("a reservation goes by one id from the wait to the end, and its words are kept when it could not be sent", () => {
  const log = sentLog(() => {});
  log.waits(who("a"), "r1");
  assert.equal(log.of("a")?.state, "waiting");
  const turn = made("t1");
  log.goes(who("a"), turn, "r1");
  assert.deepEqual([log.of("a")?.id, log.of("a")?.state], ["r1", "running"]);
  log.kept(who("a"), "r1", "세션을 찾지 못했습니다");
  assert.deepEqual(told(log.now()), [["a", "r1", "failed", "세션을 찾지 못했습니다", true, true]]);
  log.kept(who("a"), "r1", "?", true);
  assert.equal(log.of("a")?.unsaid, undefined);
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
  assert.deepEqual([takeFollowUps("two"), followUpElsewhere("s1", "two"), followUpElsewhere("s1", "one")], [[], true, false]);
  assert.equal(touchFollowUp("s1", "one"), true);
  // its keeper has not said so for a while
  const long = (Date.now() - 60_000) / 1000;
  utimesSync(path, long, long);
  assert.equal(followUpElsewhere("s1", "two"), false);
  const [taken] = takeFollowUps("two");
  assert.deepEqual(taken.kept, { ...kept, keeper: "two" });
  assert.ok(Math.abs(taken.since / 1000 - long) < 1);
  // the first one comes back (its computer slept): it is no longer its own to send, or to clear away
  assert.equal(touchFollowUp("s1", "one"), false);
  dropFollowUp("s1", "one");
  assert.equal(existsSync(path), true);
  assert.deepEqual(takeFollowUps("two"), []);
  // let go of, it is taken at once
  keepFollowUp({ ...taken.kept, keeper: "" });
  assert.equal(takeFollowUps("three").length, 1);
  dropFollowUp("s1", "three");
  assert.equal(existsSync(path), false);
  // no session's name leads out of the folder
  assert.throws(() => keepFollowUp({ session: "../x", keeper: "one" }));
}));
