import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { antigravityFolders, readAntigravitySessions } from "../src/antigravity.ts";
import { pieceBlock, transferLinks } from "../src/links.ts";
import type { Project } from "../src/model.ts";

// Steps written the way Gemini.app 1.150.3 writes them (field numbers read off its records).
const bytes = (...parts: Uint8Array[]) => Buffer.concat(parts);
function varint(value: number): Buffer {
  const out: number[] = [];
  for (; value >= 128; value = Math.floor(value / 128)) out.push((value % 128) + 128);
  out.push(value);
  return Buffer.from(out);
}
function field(number: number, value: number | string | Uint8Array): Buffer {
  if (typeof value === "number") return bytes(varint(number * 8), varint(value));
  const body = typeof value === "string" ? Buffer.from(value) : value;
  return bytes(varint(number * 8 + 2), varint(body.length), body);
}
const T0 = Date.UTC(2026, 11, 3, 0, 0, 0);
const meta = (id: string, at: number) => field(5, bytes(field(1, bytes(field(1, Math.floor(at / 1000)), field(2, (at % 1000) * 1e6))), field(35, id)));
/** A step as a row of the steps table: its type and status are kept in their own columns as well as in the payload. */
interface Step { type: number; status: number; payload: Uint8Array }
const step = (type: number, status: number, ...body: Uint8Array[]): Step => ({ type, status, payload: bytes(field(1, type), field(4, status), ...body) });
const said = (id: string, at: number, text: string) => step(14, 3, meta(id, at), field(19, field(2, text)));
const answer = (id: string, at: number, text: string, calls = 0) =>
  step(15, 3, meta(id, at), field(20, bytes(field(1, text), ...Array.from({ length: calls }, () => field(7, field(2, "write_file"))))));
const result = (type: string, body: Uint8Array) => field(140, field(2, field(6, bytes(field(1, "type.googleapis.com/exa.cortex.core.tools." + type), field(2, body)))));
const edited = (id: string, at: number, status: number, path: string, kind: number, lines: [number, string][]) =>
  step(132, status, meta(id, at), result("FileEdit", bytes(field(1, kind), field(2, path), field(3, field(3, bytes(...lines.map(([sign, text]) => field(3, bytes(...(text ? [field(1, text)] : []), field(2, sign))))))))));
const ran = (id: string, at: number) => step(132, 3, meta(id, at), result("RunCommand", field(6, "printf x > shell.txt")));
/** A system message a PreInvocation hook put in the conversation, as the app writes it. */
const injected = (id: string, at: number, text: string) =>
  step(101, 3, meta(id, at), field(114, bytes(field(1, "The following system message was injected by a PreInvocation hook:\n" + text), field(3, "hook_json_PreInvocation"))));

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "cf-antigravity-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, "conversations"));
  const list = new DatabaseSync(join(home, "conversation_summaries.db"));
  list.exec("create table conversation_summaries (conversation_id text, title text, workspace_uris text, last_modified_time datetime, status text, not_fully_idle numeric, nesting_depth integer)");
  const summary = (id: string, folder: string, status = "CASCADE_RUN_STATUS_IDLE", depth = 0) =>
    list.prepare("insert into conversation_summaries values (?, ?, ?, ?, ?, 0, ?)").run(id, "제목 " + id, JSON.stringify(["file://" + encodeURI(folder)]), "2026-12-03 00:05:00.123456+00:00", status, depth);
  const steps = (id: string, rows: Step[]) => {
    const db = new DatabaseSync(join(home, "conversations", id + ".db"));
    db.exec("drop table if exists steps; create table steps (idx integer primary key, step_type integer, status integer, step_payload blob)");
    const insert = db.prepare("insert into steps values (?, ?, ?, ?)");
    for (const [idx, row] of rows.entries()) insert.run(idx, row.type, row.status, row.payload);
    db.close();
  };
  return { home, summary, steps, close: () => list.close() };
}
const project = (...roots: string[]): Project => ({ id: "p", name: "p", roots });

test("the Gemini app's steps give its requests, answers and the files it made or changed; a failed write and a shell command are no change", (t) => {
  const { home, summary, steps, close } = fixture(t);
  const root = join(home, "repo with space");
  summary("c1", root);
  close();
  steps("c1", [
    said("u1", T0, "파일을 만들어 줘"),
    answer("r1", T0 + 1000, "", 1),
    edited("e1", T0 + 2000, 3, join(root, "created.txt"), 1, [[1, "alpha"], [1, ""]]),
    answer("r2", T0 + 3000, "고칩니다", 1),
    edited("e2", T0 + 4000, 3, join(root, "existing.txt"), 3, [[2, "before"], [1, "after"], [3, ""]]),
    edited("e3", T0 + 5000, 7, join(root, "directory-target"), 1, [[1, "test"]]),
    ran("c", T0 + 6000),
    answer("r3", T0 + 7000, "DONE"),
  ]);
  const { transcripts: [found], notes } = readAntigravitySessions(project(root), home);
  assert.deepEqual(notes, []);
  assert.equal(found.open, false);
  assert.deepEqual([found.session.client, found.session.title, found.session.cwd, found.session.startedAt], ["antigravity", "제목 c1", root, T0]);
  assert.equal(found.session.updatedAt, Date.UTC(2026, 11, 3, 0, 5, 0, 123)); // the list says it was touched after its last step
  assert.deepEqual(found.session.counts, { prompts: 1, answers: 2, changes: 2 });
  assert.deepEqual(found.items.map((item) => [item.id, item.kind, item.turnId, item.final ?? false]), [
    ["c1:u1", "prompt", "u1", false], ["c1:e1", "change", "u1", false], ["c1:r2", "answer", "u1", false], ["c1:e2", "change", "u1", false], ["c1:r3", "answer", "u1", true],
  ]);
  assert.deepEqual(found.items.filter((item) => item.kind === "change").map((item) => [item.path, item.operation, item.text]), [
    [join(root, "created.txt"), "create", "+alpha\n+"], [join(root, "existing.txt"), "edit", "-before\n+after\n "],
  ]);
});

test("a step undone in the Gemini app is gone from its record; the steps kept keep their ids though a new step takes the old place", (t) => {
  const { home, summary, steps, close } = fixture(t);
  const root = join(home, "repo");
  summary("c1", root);
  close();
  const first = [said("u1", T0, "첫 요청"), answer("r1", T0 + 1000, "DONE")];
  steps("c1", [...first, said("u2", T0 + 2000, "되감을 요청"), answer("r2", T0 + 3000, "DONE2")]);
  const before = readAntigravitySessions(project(root), home).transcripts[0].items.map((item) => item.id);
  steps("c1", [...first, said("u3", T0 + 4000, "되감은 뒤의 요청"), answer("r3", T0 + 5000, "DONE3")]);
  const after = readAntigravitySessions(project(root), home).transcripts[0].items;
  assert.deepEqual(before, ["c1:u1", "c1:r1", "c1:u2", "c1:r2"]);
  assert.deepEqual(after.map((item) => item.id), ["c1:u1", "c1:r1", "c1:u3", "c1:r3"]);
  assert.equal(after[2].text, "되감은 뒤의 요청");
});

test("Gemini app conversations are of the project their folder is in; one kept in the old encrypted form, and a step not understood, are counted", (t) => {
  const { home, summary, steps, close } = fixture(t);
  const root = join(home, "repo");
  const inner = join(root, "inner");
  summary("here", root, "CASCADE_RUN_STATUS_RUNNING");
  summary("elsewhere", join(home, "other"));
  summary("nested", inner);
  summary("child", root, "CASCADE_RUN_STATUS_IDLE", 1);
  summary("old", root);
  close();
  steps("here", [said("u1", T0, "작업 중"), { type: 15, status: 3, payload: Buffer.from([0x0a, 0xff]) }]);
  steps("elsewhere", [said("u1", T0, "다른 곳")]);
  steps("nested", [said("u1", T0, "안쪽")]);
  steps("child", [said("u1", T0, "하위 대화")]);
  writeFileSync(join(home, "conversations", "old.pb"), Buffer.from([1, 2, 3]));
  const { transcripts, notes } = readAntigravitySessions({ ...project(root), not: [inner] }, home);
  assert.deepEqual(transcripts.map((one) => [one.session.id, one.open]), [["here", true]]);
  assert.deepEqual(notes, ["Gemini 앱 대화 1개는 기록이 암호화된 예전 형식이라 읽지 못했습니다.", "Gemini 앱 기록에서 모양을 알아보지 못한 단계 1개는 뺐습니다."]);
  assert.deepEqual([...antigravityFolders(home).keys()].sort(), [root, inner, join(home, "other")].sort());
  assert.equal(antigravityFolders(home).get(root), Date.UTC(2026, 11, 3, 0, 5, 0, 123));
});

test("what a PreInvocation hook put in a Gemini app conversation is read beside the prompt it went with", (t) => {
  const { home, summary, steps, close } = fixture(t);
  const root = join(home, "repo");
  summary("c1", root);
  close();
  const block = pieceBlock({ id: "cf654", from: "‘a’ (Codex)", kind: "답변", text: "TOTAL" });
  steps("c1", [
    said("u1", T0, "이어서 해줘"),
    injected("h1", T0 + 10, "(실어 보낸 맥락)\n\n" + block),
    answer("r1", T0 + 1000, "TOTAL을 받았습니다"),
    said("u2", T0 + 2000, "다음 요청"),
    injected("h2", T0 + 2010, "조각이 아닌 다른 훅의 안내"),
    answer("r2", T0 + 3000, "DONE"),
  ]);
  const [found] = readAntigravitySessions(project(root), home).transcripts;
  assert.deepEqual(found.items.map((item) => [item.id, item.kind, item.added?.includes('<context-piece id="cf654"') ?? null]), [
    ["c1:u1", "prompt", true], ["c1:r1", "answer", null], ["c1:u2", "prompt", null], ["c1:r2", "answer", null],
  ]);
  const links = transferLinks([{ id: "cf654", at: 1, from: { sessionId: "a", itemId: "a:1", start: 0, end: 5 }, to: { sessionId: "c1" }, text: "TOTAL", via: "hook" }],
    [{ id: "a:1", sessionId: "a", turnId: null, kind: "answer", at: 0, text: "TOTAL" }, ...found.items]);
  assert.deepEqual(links.map((link) => [link.id, link.to.itemId, link.to.at]), [["transfer:cf654", "c1:u1", T0]]);
});

test("the agy CLI's conversations are read where their steps are, as a client of their own: the model each turn ran on is known, and a turn the list says is idle is not open", (t) => {
  const { home, summary, steps, close } = fixture(t);
  const root = join(home, "repo");
  summary("cli", root);
  summary("busy", root, "CASCADE_RUN_STATUS_RUNNING");
  summary("app", root); // a row the CLI's list keeps of an app conversation, whose steps are not in this folder
  close();
  // the last call of a tool was refused: no answer comes after it
  const refused = [said("u1", T0, "파일을 고쳐줘"), answer("r1", T0 + 1000, "", 1), edited("e1", T0 + 2000, 7, join(root, "a.txt"), 3, [[1, "x"]])];
  steps("cli", refused);
  steps("busy", refused);
  const turns = new DatabaseSync(join(home, "conversations", "cli.db"));
  turns.exec("create table executor_metadata (idx integer primary key, data blob)");
  for (const [idx, model] of [[0, "gemini-4-hydrogen-medium"], [1, "gemini-4-hydrogen-low"]] as const) turns.prepare("insert into executor_metadata values (?, ?)").run(idx, field(10, field(1, field(28, model))));
  turns.close();
  const { transcripts, notes } = readAntigravitySessions(project(root), home, "agy");
  assert.deepEqual(notes, []);
  assert.deepEqual(transcripts.map((one) => [one.session.id, one.session.client, one.session.model, one.open, one.session.counts.changes]), [
    ["cli", "agy", "gemini-4-hydrogen-low", false, 0], ["busy", "agy", null, true, 0],
  ]);
  assert.deepEqual([...antigravityFolders(home).keys()], [root]);
});

test("a conversation whose tool call waits to be allowed says so, with what its list says of it, until the call is answered or a later request is made", (t) => {
  const { home, summary, steps, close } = fixture(t);
  const root = join(home, "repo");
  for (const id of ["asks", "allowed", "refused", "left", "again"]) summary(id, root, id === "asks" || id === "left" ? "CASCADE_RUN_STATUS_RUNNING" : "CASCADE_RUN_STATUS_IDLE");
  close();
  const asked = (status: number) => [said("u1", T0, "명령을 돌려줘"), answer("r1", T0 + 1000, "", 1), step(132, status, meta("c1", T0 + 2000))];
  steps("asks", asked(9)); // the client asked, and waits
  steps("allowed", [...asked(3), answer("r2", T0 + 3000, "DONE")]);
  steps("refused", [...asked(7), answer("r2", T0 + 3000, "하지 않았습니다")]);
  steps("left", asked(9)); // as a client that died while it waited leaves it: no different from one that waits
  steps("again", [...asked(9), said("u2", T0 + 4000, "됐어, 그만해"), answer("r2", T0 + 5000, "네")]); // an asked call of an earlier turn is not this turn's
  const { transcripts } = readAntigravitySessions(project(root), home, "agy");
  assert.deepEqual(transcripts.map((one) => [one.session.id, one.open, one.listed, one.asks]), [
    ["asks", true, true, true], ["allowed", false, false, false], ["refused", false, false, false], ["left", true, true, true], ["again", false, false, false],
  ]);
});

