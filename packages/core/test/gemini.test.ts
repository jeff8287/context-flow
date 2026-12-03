import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { geminiFolders, readGeminiSessions } from "../src/gemini.ts";
import { pieceBlock, transferLinks } from "../src/links.ts";
import type { Project } from "../src/model.ts";

const time = (seconds: number) => new Date(Date.UTC(2026, 11, 3, 0, 0, seconds)).toISOString();
const hash = (root: string) => createHash("sha256").update(root).digest("hex");
const project = (...roots: string[]): Project => ({ id: "test", name: "test", roots });
const record = (id: string, root: string, messages: unknown[], updated = 10) => ({
  sessionId: id, projectHash: hash(root), startTime: time(0), lastUpdated: time(updated), kind: "main", messages,
});
const message = (id: string, type: string, content: unknown, at: number, more = {}) => ({ id, type, content, timestamp: time(at), ...more });
const call = (id: string, name: string, status: string, args: object, resultDisplay?: unknown) => ({ id, name, status, timestamp: time(3), args, resultDisplay });

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "cf-gemini-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const put = (slug: string, file: string, data: unknown) => {
    const dir = join(home, "tmp", slug, "chats");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, file), JSON.stringify(data));
    return dir;
  };
  return { home, put };
}

test("Gemini CLI tracks successful file operations and uses native IDs across rewrites", (t) => {
  const { home, put } = fixture(t);
  const root = join(home, "repos", "site");
  writeFileSync(join(home, "projects.json"), JSON.stringify({ projects: { [root]: "site-1" } }));
  const first = message("user-1", "user", [{ text: "wrapped prompt" }], 1, { displayContent: [{ text: "사용자가 쓴 글" }, { inlineData: {} }] });
  const tools = message("model-1", "gemini", "파일을 확인합니다", 2, { model: "gemini-2.5-flash-lite", toolCalls: [
    call("create", "write_file", "success", { file_path: "new.txt" }, { filePath: join(root, "new.txt"), isNewFile: true, fileDiff: "@@ -0,0 +1 @@\n+new" }),
    call("edit", "replace", "success", { file_path: "old.txt" }, { isNewFile: false, fileDiff: "@@ -1 +1 @@\n-old\n+new" }),
    call("replace-create", "replace", "success", { file_path: "another.txt", new_string: "new" }, "Created another.txt"),
    call("failed", "write_file", "error", { file_path: "failed.txt" }, { isNewFile: true }),
    call("cancelled", "replace", "cancelled", { file_path: "cancelled.txt" }, { isNewFile: false }),
    call("shell", "run_shell_command", "success", { command: "printf x > shell.txt" }, "finished"),
  ] });
  const answer = message("model-2", "gemini", [{ thought: true, text: "private reasoning" }, { text: "완료했습니다." }], 4);
  const old = message("user-2", "user", "되감기 전의 글", 5);
  const file = "session-test.json";
  put("site-1", file, record("test-id", root, [first, tools, answer, old]));
  const { transcripts: [before], notes } = readGeminiSessions(project(root), home);
  assert.deepEqual(notes, []);
  assert.equal(before.open, true);
  assert.equal(before.session.client, "gemini");
  assert.equal(before.session.model, "gemini-2.5-flash-lite");
  assert.deepEqual(before.session.counts, { prompts: 2, answers: 2, changes: 3 });
  assert.deepEqual(before.items.filter((item) => item.kind === "change").map((item) => [item.path, item.operation, item.at]), [
    [join(root, "new.txt"), "create", Date.parse(time(3))],
    [join(root, "old.txt"), "edit", Date.parse(time(3))],
    [join(root, "another.txt"), "create", Date.parse(time(3))],
  ]);
  assert.deepEqual(before.items.filter((item) => item.kind === "answer").map((item) => [item.text, item.final, item.turnId]), [
    ["파일을 확인합니다", undefined, "user-1"], ["완료했습니다.", true, "user-1"],
  ]);
  assert.equal(before.items[0].text, "사용자가 쓴 글");

  const revised = message("user-3", "user", "되감기 후의 글", 6);
  put("site-1", file, record("test-id", root, [first, tools, answer, revised], 11));
  const after = readGeminiSessions(project(root), home).transcripts[0];
  assert.deepEqual(after.items.slice(0, -1).map((item) => item.id), before.items.slice(0, -1).map((item) => item.id));
  assert.notEqual(after.items.at(-1)?.id, before.items.at(-1)?.id);
  assert.equal(after.items.at(-1)?.text, "되감기 후의 글");
});

test("Gemini CLI resolves registry, ownership marker and legacy hash without guessing project names", (t) => {
  const { home, put } = fixture(t);
  const root = join(home, "one", "site");
  const foreign = join(home, "other", "site");
  const nested = join(root, "nested");
  const prompt = message("u", "user", "a prompt", 1);
  writeFileSync(join(home, "projects.json"), JSON.stringify({ projects: { [root]: "current", [foreign]: "collision" } }));

  put("current", "session-current.json", record("own", root, [prompt]));
  put(hash(root), "session-copy.json", record("own", root, [prompt], 5));
  put(hash(root), "session-old.json", record("legacy", root, [prompt]));
  put("site", "session-other.json", record("unregistered", foreign, [prompt]));
  const marked = put("collision", "session-nested.json", record("nested", nested, [prompt]));
  writeFileSync(join(marked, "..", ".project_root"), nested);
  put("current", "notes.json", record("ignored", root, [prompt]));
  put("current", "session-wrong-root.json", record("wrong-hash", foreign, [prompt]));
  writeFileSync(join(home, "tmp", "current", "chats", "session-truncated.json"), "{");

  const found = readGeminiSessions({ ...project(root), not: [nested] }, home);
  assert.deepEqual(found.transcripts.map((one) => one.session.id).sort(), ["legacy", "own"]);
  assert.match(found.notes[0], /2개/);
  assert.equal(found.transcripts.find((one) => one.session.id === "own")?.session.updatedAt, Date.parse(time(10)));
  assert.deepEqual([...geminiFolders(home).keys()].sort(), [root, nested]);
  assert.equal(readGeminiSessions(project(foreign), home).transcripts.length, 0);
});

test("Gemini CLI's JSONL records replay message updates, metadata and rewind", (t) => {
  const { home, put } = fixture(t);
  const root = join(home, "repo");
  const file = "session-current.jsonl";
  const dir = put("repo", file, null);
  writeFileSync(join(dir, "..", ".project_root"), root);
  const { messages: _, ...header } = record("current", root, []);
  const first = message("u1", "user", [{ text: "first prompt" }], 1);
  const tools = message("g1", "gemini", "", 2, { model: "gemini-3.1-flash-lite", toolCalls: [
    call("old-call", "write_file", "pending", { file_path: "out.txt" }),
  ] });
  const finished = { ...tools, toolCalls: [call("old-call", "write_file", "success", { file_path: "out.txt" }, { isNewFile: true, fileDiff: "+out" })] };
  const removed = message("u2", "user", "rewound prompt", 4);
  const restored = message("u3", "user", "new prompt", 5);
  const finalAnswer = message("g3", "gemini", "after rewind", 6);
  writeFileSync(join(dir, file), [
    header, first, tools, finished, message("g2", "gemini", "before rewind", 3), removed,
    { $rewindTo: "u2" }, restored, finalAnswer,
    { $patch: { updates: [{ id: "g3", content: "updated reply" }], removeIds: ["g2"], orderIds: ["u3", "g3"] } },
    { $set: { lastUpdated: time(15), summary: "Updated title" } },
  ].map((row) => JSON.stringify(row)).join("\n") + "\n{");
  const { transcripts: [found], notes } = readGeminiSessions(project(root), home);
  assert.deepEqual(notes, []);
  assert.equal(found.session.title, "Updated title");
  assert.equal(found.session.updatedAt, Date.parse(time(15)));
  assert.deepEqual(found.items.map((item) => [item.kind, item.text]), [
    ["prompt", "first prompt"], ["change", "+out"], ["prompt", "new prompt"], ["answer", "updated reply"],
  ]);
  assert.equal(found.items[1].id, "current:g1:change:old-call");
  assert.equal(found.items.at(-1)?.turnId, "u3");
  assert.equal(found.open, false);
});

test("what a BeforeAgent hook put with a prompt is read beside it, and the session context Gemini CLI 0.72 writes first is no prompt", (t) => {
  const { home, put } = fixture(t);
  const root = join(home, "repo");
  const file = "session-hooked.jsonl";
  const dir = put("repo", file, null);
  writeFileSync(join(dir, "..", ".project_root"), root);
  const { messages: _, ...header } = record("hooked", root, []);
  const block = pieceBlock({ id: "cf321", from: "‘a’ (Codex)", kind: "답변", text: "TOTAL <b>" });
  // as Gemini CLI 0.72 writes it: the hook's < and > escaped, in a text part of its own after what was typed
  const sent = "<hook_context>(실어 보낸 맥락)\n\n" + block.replaceAll("<", "&lt;").replaceAll(">", "&gt;") + "</hook_context>";
  writeFileSync(join(dir, file), [
    header,
    message("ctx", "user", [{ text: "<session_context>\nThis is the Gemini CLI.\n</session_context>" }], 1),
    message("u1", "user", [{ text: "이어서 해줘" }, { text: sent }], 2, { displayContent: [{ text: "이어서 해줘" }] }),
    message("g1", "gemini", "TOTAL을 받았습니다", 3),
    message("u2", "user", [{ text: "조각 없는 요청" }, { text: "<hook_context>상관없는 안내</hook_context>" }], 4),
  ].map((row) => JSON.stringify(row)).join("\n"));
  const { transcripts: [found] } = readGeminiSessions(project(root), home);
  assert.deepEqual(found.session.counts, { prompts: 2, answers: 1, changes: 0 });
  assert.equal(found.session.title, "이어서 해줘");
  assert.deepEqual(found.items.map((item) => [item.kind, item.text, item.added ?? null]), [
    ["prompt", "이어서 해줘", "(실어 보낸 맥락)\n\n" + block], ["answer", "TOTAL을 받았습니다", null], ["prompt", "조각 없는 요청", null],
  ]);
  const links = transferLinks([{ id: "cf321", at: 1, from: { sessionId: "a", itemId: "a:1", start: 0, end: 5 }, to: { sessionId: "hooked" }, text: "TOTAL", via: "hook" }],
    [{ id: "a:1", sessionId: "a", turnId: null, kind: "answer", at: 0, text: "TOTAL" }, ...found.items]);
  assert.deepEqual(links.map((link) => [link.id, link.to.itemId]), [["transfer:cf321", "hooked:u1:prompt"]]);
});
