// The steps of a turn, read from the record of each client: which turn each was taken in, how it came out, and a record
// that grows while it is read.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import type { Client, Session, Step } from "../src/model.ts";
import { countSteps, doingOf, readSteps, stepsIn, type Steps } from "../src/steps.ts";
import { stepWords } from "../src/util.ts";

const T0 = Date.UTC(2026, 11, 3, 0, 0, 0);
const time = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();
const line = (record: unknown) => JSON.stringify(record) + "\n";
const told = (steps: Steps, turn: string) => (steps.turns.get(turn) ?? []).map((step) => [step.name, step.what, step.state]);
function folder(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "cf-steps-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const of = (client: Client, id: string, recordPath: string | null, origin: Session["origin"] = "user") => ({ client, id, recordPath, origin });

test("a Claude Code record gives its steps by the request they followed, as they stand when it is read; it is read on as it grows, and anew when it was written anew", async (t) => {
  const path = join(folder(t), "talk.jsonl");
  const asked = (uuid: string, text: string, at: number, more = {}) => line({ type: "user", uuid, timestamp: time(at), message: { role: "user", content: text }, ...more });
  const uses = (id: string, name: string, input: unknown, at: number, more = {}) => line({ type: "assistant", uuid: "a" + id, timestamp: time(at), message: { role: "assistant", content: [{ type: "text", text: "봅니다" }, { type: "tool_use", id, name, input }] }, ...more });
  const came = (id: string, at: number, failed = false, more = {}) => line({ type: "user", uuid: "r" + id, timestamp: time(at), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "x".repeat(50), ...(failed ? { is_error: true } : {}) }] }, ...more });
  writeFileSync(path,
    uses("t0", "Bash", { command: "before any request" }, 0)
    + asked("u1", "테스트를 돌려 줘", 1)
    + uses("t1", "Bash", { command: "npm test", description: "Run the tests" }, 2) + came("t1", 3, true)
    + uses("s1", "Read", { file_path: "/of/a/subagent.ts" }, 3, { isSidechain: true })
    + uses("t2", "Read", { file_path: "/repo/app.ts" }, 4) + came("t2", 5)
    + line({ type: "user", uuid: "m1", isMeta: true, timestamp: time(5), message: { role: "user", content: "a note of the client's own" } })
    + uses("t3", "Edit", { file_path: "/repo/app.ts" }, 6) + came("t3", 7)
    + "not a record \"tool_use\"\n"
    + asked("u2", "이번엔 린트", 8)
    + uses("t4", "Bash", { command: "npm run lint" }, 9));
  const session = of("claude", "c1", path);
  const first = await readSteps(session);
  assert.deepEqual(told(first, "u1"), [["Bash", "Run the tests", "failed"], ["Read", "/repo/app.ts", "done"], ["Edit", "/repo/app.ts", "done"]]);
  assert.equal(first.turns.get("u1")![1].at, T0 + 4000);
  assert.deepEqual([told(first, "u2"), first.current], [[["Bash", "npm run lint", "running"]], "u2"]);

  // read on: the end of a step already known, half a line that is not whole yet, then the rest of it
  const next = uses("t5", "Bash", { command: "ls" }, 11);
  appendFileSync(path, came("t4", 10) + next.slice(0, 40));
  assert.deepEqual(told(await readSteps(session), "u2"), [["Bash", "npm run lint", "done"]]);
  appendFileSync(path, next.slice(40));
  const [one, two] = await Promise.all([readSteps(session), readSteps(session)]); // asked twice at once: read once
  assert.deepEqual(told(one, "u2"), [["Bash", "npm run lint", "done"], ["Bash", "ls", "running"]]);
  assert.deepEqual(told(two, "u2"), told(one, "u2"));

  // written anew, and shorter: nothing of what was there before is left
  writeFileSync(path, asked("v1", "새로", 1) + uses("t9", "Read", { file_path: "/b.ts" }, 2) + came("t9", 3));
  const anew = await readSteps(session);
  assert.deepEqual([[...anew.turns.keys()], told(anew, "v1")], [["v1"], [["Read", "/b.ts", "done"]]]);

  // a subagent's own record says of every line that it is a subagent's
  const side = join(folder(t), "agent.jsonl");
  writeFileSync(side, asked("w1", "찾아 줘", 1, { isSidechain: true }) + uses("t1", "Grep", { pattern: "seat" }, 2, { isSidechain: true }) + came("t1", 3, false, { isSidechain: true }));
  assert.deepEqual(told(await readSteps(of("claude", "sub", side, "subagent")), "w1"), [["Grep", "seat", "done"]]);
  assert.equal((await readSteps(of("claude", "gone", join(folder(t), "none.jsonl")))).current, null);
  assert.equal((await readSteps(of("claude", "none", null))).turns.size, 0);
});

test("a long line is read whole though it is longer than what is read at a time", async (t) => {
  const path = join(folder(t), "long.jsonl");
  writeFileSync(path, line({ type: "user", uuid: "u1", timestamp: time(1), message: { role: "user", content: "가".repeat(900_000) } })
    + line({ type: "assistant", uuid: "a1", timestamp: time(2), message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Write", input: { file_path: "/long.txt", content: "나".repeat(900_000) } }] } }));
  const steps = await readSteps(of("claude", "long", path));
  assert.deepEqual(told(steps, "u1"), [["Write", "/long.txt", "running"]]);
});

test("a Codex record gives what was done as it was done, and the call that has not come back as under way", async (t) => {
  const path = join(folder(t), "rollout-2026-12-03T00-00-00-x1.jsonl");
  const event = (payload: unknown, at: number) => line({ timestamp: time(at), type: "event_msg", payload });
  const did = (turn: string, item: unknown, at: number) => event({ type: "item_completed", turn_id: turn, item, completed_at_ms: T0 + at * 1000 }, at);
  const response = (payload: unknown, at: number) => line({ timestamp: time(at), type: "response_item", payload });
  writeFileSync(path,
    line({ timestamp: time(0), type: "session_meta", payload: { id: "x1", cwd: "/repo" } })
    + event({ type: "task_started", turn_id: "q1" }, 1)
    + response({ type: "custom_tool_call", call_id: "c1", name: "exec", input: "await run({ cmd: \"npm test\" })" }, 2)
    + did("q1", { type: "CommandExecution", id: "i1", command: ["/bin/zsh", "-lc", "npm test"], status: "failed" }, 3)
    + response({ type: "custom_tool_call_output", call_id: "c1", output: "1" }, 3)
    + did("q1", { type: "Reasoning", id: "i2" }, 3)
    + did("q1", { type: "FileChange", id: "i3", changes: { "/repo/a.ts": {}, "/repo/b.ts": {} }, status: "completed" }, 4)
    + did("q1", { type: "McpToolCall", id: "i4", tool: "find", arguments: { query: "seat" }, status: "completed" }, 5)
    + event({ type: "task_complete", turn_id: "q1" }, 6)
    + event({ type: "task_started", turn_id: "q2" }, 7)
    + response({ type: "custom_tool_call", call_id: "c2", name: "exec", input: "await run({ cmd: \"git \\\"log\\\"\" })" }, 8)
    + response({ type: "function_call", call_id: "c3", name: "view", arguments: JSON.stringify({ path: "/repo/a.png" }) }, 9));
  const session = of("codex", "x1", path);
  const steps = await readSteps(session);
  assert.deepEqual(told(steps, "q1"), [["명령", "npm test", "failed"], ["고치기", "/repo/a.ts, /repo/b.ts", "done"], ["find", "seat", "done"]]);
  assert.deepEqual([told(steps, "q2"), steps.current], [[["명령", "git \"log\"", "running"], ["view", "/repo/a.png", "running"]], "q2"]);
  // called off: nothing is under way any more
  appendFileSync(path, event({ type: "turn_aborted", turn_id: "q2" }, 10));
  assert.deepEqual(told(await readSteps(session), "q2"), []);
});

test("a Gemini CLI conversation gives the tools it called, by the request before them", async (t) => {
  const path = join(folder(t), "session-1.json");
  const call = (id: string, name: string, status: string, args: object) => ({ id, name, status, args, timestamp: time(3) });
  writeFileSync(path, JSON.stringify({ sessionId: "g1", startTime: time(0), lastUpdated: time(9), messages: [
    { id: "ctx", type: "user", content: "<session_context>\nhere", timestamp: time(0) },
    { id: "u1", type: "user", content: [{ text: "고쳐 줘" }], timestamp: time(1) },
    { id: "m1", type: "gemini", content: "", timestamp: time(2), toolCalls: [call("a", "read_file", "success", { file_path: "a.ts" }), call("b", "replace", "error", { file_path: "a.ts" }), call("c", "run_shell_command", "cancelled", { command: "rm x" }), call("d", "run_shell_command", "executing", { command: "npm test" })] },
  ] }));
  const steps = await readSteps(of("gemini", "g1", path));
  assert.deepEqual(told(steps, "u1"), [["read_file", "a.ts", "done"], ["replace", "a.ts", "failed"], ["run_shell_command", "rm x", "cut"], ["run_shell_command", "npm test", "running"]]);
  assert.deepEqual([steps.current, [...steps.turns.keys()]], ["u1", ["u1"]]);
});

test("a conversation of the Gemini app or the agy CLI gives the tools it called, by the request before them", async (t) => {
  const home = folder(t);
  const before = process.env.CONTEXT_FLOW_AGY_HOME;
  process.env.CONTEXT_FLOW_AGY_HOME = home;
  t.after(() => { if (before === undefined) delete process.env.CONTEXT_FLOW_AGY_HOME; else process.env.CONTEXT_FLOW_AGY_HOME = before; });
  const varint = (value: number): Buffer => {
    const out: number[] = [];
    for (; value >= 128; value = Math.floor(value / 128)) out.push((value % 128) + 128);
    return Buffer.from([...out, value]);
  };
  const field = (number: number, value: number | string | Uint8Array): Buffer => {
    if (typeof value === "number") return Buffer.concat([varint(number * 8), varint(value)]);
    const body = Buffer.from(value as string);
    return Buffer.concat([varint(number * 8 + 2), varint(body.length), body]);
  };
  const meta = (id: string, at: number, called?: Buffer) => field(5, Buffer.concat([field(1, field(1, Math.floor((T0 + at * 1000) / 1000))), ...(called ? [field(4, called)] : []), field(35, id)]));
  const called = (name: string, given: unknown) => Buffer.concat([field(1, "call"), field(2, name), field(3, typeof given === "string" ? given : JSON.stringify(given))]);
  mkdirSync(join(home, "conversations"));
  const db = new DatabaseSync(join(home, "conversations", "k1.db"));
  db.exec("create table steps (idx integer primary key, step_type integer, status integer, step_payload blob)");
  const rows: [number, number, Buffer][] = [
    [14, 3, meta("u1", 1)],
    [132, 3, meta("s1", 2, called("view_file", { AbsolutePath: "/repo/a.ts" }))],
    [132, 7, meta("s2", 3, called("run_command", { CommandLine: "npm test", toolSummary: "Run tests" }))],
    [15, 3, meta("p1", 4)],
    [132, 6, meta("s3", 5, called("run_command", { CommandLine: "npm start" }))],
    [14, 3, meta("u2", 6)],
    [132, 9, meta("s4", 7, called("write_to_file", { TargetFile: "/repo/b.ts" }))],
  ];
  for (const [at, [type, status, payload]] of rows.entries()) db.prepare("insert into steps values (?, ?, ?, ?)").run(at, type, status, payload);
  db.close();
  const steps = await readSteps(of("agy", "k1", join(home, "conversations", "k1.db")));
  assert.deepEqual(told(steps, "u1"), [["view_file", "/repo/a.ts", "done"], ["run_command", "Run tests", "failed"], ["run_command", "npm start", "cut"]]);
  assert.deepEqual([told(steps, "u2"), steps.current, steps.turns.get("u1")![0].at], [[["write_to_file", "/repo/b.ts", "running"]], "u2", T0 + 2000]);
  assert.equal((await readSteps(of("agy", "none", join(home, "conversations", "none.db")))).turns.size, 0);
});

test("steps are counted for the turns that are over; of those, one whose end is not written was cut off; what a session is at is the last steps of the turn under way", () => {
  const step = (id: string, state: Step["state"], at = 1): Step => ({ id, name: "Bash", what: id, state, at });
  const steps: Steps = { turns: new Map([["one", [step("a", "done"), step("b", "failed"), step("c", "running")]], ["two", [step("d", "done", 5), step("e", "running", 6)]]]), current: "two" };
  assert.deepEqual(countSteps(steps, true), { one: [3, 1] });
  assert.deepEqual(countSteps(steps, false), { one: [3, 1], two: [2, 0] });
  assert.deepEqual(stepsIn(steps, "one", false).map((one) => one.state), ["done", "failed", "cut"]);
  assert.deepEqual(stepsIn(steps, "two", true).map((one) => one.state), ["done", "running"]);
  assert.deepEqual(stepsIn(steps, "three", false), []);
  assert.deepEqual(steps.turns.get("one")!.map((one) => one.state), ["done", "failed", "running"]); // (what is kept is not changed)
  assert.deepEqual(doingOf(steps, 1), { at: 6, steps: [step("e", "running", 6)], count: 2, said: "" });
  assert.equal(doingOf({ turns: steps.turns, current: "three" }, 5), null);
  assert.equal(doingOf({ turns: new Map(), current: null }, 5), null);
});

test("what a step is about: what it says of itself, else its command or file, else the first words given to it", () => {
  assert.equal(stepWords({ command: "npm test", description: "Run the tests" }), "Run the tests");
  assert.equal(stepWords({ CommandLine: "npm  test\n-- --once" }), "npm test -- --once");
  assert.equal(stepWords({ limit: 3, note: "first words" }), "first words");
  assert.equal(stepWords({ command: "", path: "/a" }), "/a");
  assert.deepEqual([stepWords("plain"), stepWords(null), stepWords({}), stepWords([])], ["plain", "", "", ""]);
  assert.equal(stepWords({ command: "x".repeat(500) }).length, 160);
});
