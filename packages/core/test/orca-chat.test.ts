// Tests for reading Orca structured chat sessions (agent-session-domain.db) and continuing them via `orca agent`.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { PIECE_MARK } from "../src/links.ts";
import { settleActivity, noLive } from "../src/live.ts";
import type { Project, Session, TurnEvent } from "../src/model.ts";
import { orcaChatFolders, orcaChatFoldersOf, orcaChatPlace, orcaHeld, orcaSteps, readOrcaChatReply, readOrcaChatSessions, readOrcaDoing } from "../src/orca-chat.ts";
import { canStart, listModels, startTurn } from "../src/talk.ts";

function createTestDb(home: string): DatabaseSync {
  mkdirSync(home, { recursive: true });
  const db = new DatabaseSync(join(home, "agent-session-domain.db"));
  db.exec(`
    CREATE TABLE agent_session_records (
      session_id TEXT PRIMARY KEY,
      record_json TEXT NOT NULL,
      adopted_native_id TEXT GENERATED ALWAYS AS (
        CASE WHEN json_valid(record_json) THEN json_extract(record_json, '$.providerHandleChain[#-1].handle.sessionId') END
      ) VIRTUAL
    );
    CREATE TABLE journal_chat_state (
      session_id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      epoch TEXT NOT NULL
    );
    CREATE TABLE journal_items (
      session_id TEXT NOT NULL,
      epoch TEXT NOT NULL,
      item_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      sequence INTEGER NOT NULL,
      sequence_index INTEGER NOT NULL DEFAULT 0,
      hidden INTEGER NOT NULL DEFAULT 0,
      kind TEXT,
      message_role TEXT,
      turn_id TEXT,
      prompt INTEGER NOT NULL DEFAULT 0,
      assistant_prose INTEGER NOT NULL DEFAULT 0,
      lifecycle_state TEXT,
      turn_completed_at REAL,
      payload_json TEXT NOT NULL,
      PRIMARY KEY(session_id, epoch, item_id)
    );
  `);
  return db;
}

const project = (root: string): Project => ({ id: "p1", name: "proj", roots: [root] });

test("readOrcaChatSessions parses prompts, answers, diffs, reads, approval/question needs, and deduplicates native IDs", () => {
  const dir = mkdtempSync(join(tmpdir(), "cf-orca-chat-"));
  const root = "/Users/example/orca-repo";
  const orcaDir = join(dir, "orca");
  const now = Date.now();
  const db = createTestDb(orcaDir);

  try {
    const insertRec = db.prepare("INSERT INTO agent_session_records(session_id, record_json) VALUES (?, ?)");
    const insertState = db.prepare("INSERT INTO journal_chat_state(session_id, workspace_id, epoch) VALUES (?, ?, ?)");
    const insertItem = db.prepare(`
      INSERT INTO journal_items(session_id, epoch, item_id, ordinal, sequence, hidden, kind, message_role, turn_id, prompt, assistant_prose, lifecycle_state, turn_completed_at, payload_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // 1. Completed session unique to Orca
    insertRec.run("orca-chat-1", JSON.stringify({
      sessionId: "orca-chat-1",
      provider: "antigravity",
      conversationName: "",
      location: { executionHostId: "local", workspaceId: `ws-uuid::${root}` },
      options: { model: "gemini-4-neon" },
      createdAt: now - 10_000,
      updatedAt: now - 2_000,
      lastTurn: { state: "settled", at: now - 2_000 },
    }));
    insertState.run("orca-chat-1", `ws-uuid::${root}`, "ep-1");
    insertItem.run("orca-chat-1", "ep-1", "i1", 1, 1, 0, "message", "user", null, 1, 0, null, null, JSON.stringify({
      observedAt: now - 9_000,
      turnScope: { kind: "thread" },
      body: { kind: "message", role: "user", blocks: [{ type: "text", text: `첫 요청\n\n${PIECE_MARK}p1" from="a" kind="answer">\n조각\n</context-piece>` }] },
    }));
    insertItem.run("orca-chat-1", "ep-1", "i2", 2, 2, 0, "tool-call", null, null, 0, 0, "completed", null, JSON.stringify({
      observedAt: now - 8_000,
      body: { kind: "tool-call", name: "read_file", state: "completed", input: { file_path: join(root, "src/index.ts") } },
    }));
    insertItem.run("orca-chat-1", "ep-1", "i3", 3, 3, 0, "diff", null, null, 0, 0, null, null, JSON.stringify({
      observedAt: now - 7_000,
      body: { kind: "diff", path: "src/app.ts", patch: { head: "+export const ok = true;" } },
    }));
    insertItem.run("orca-chat-1", "ep-1", "i4", 4, 4, 0, "message", "assistant", null, 0, 1, null, null, JSON.stringify({
      observedAt: now - 5_000,
      body: { kind: "message", role: "assistant", blocks: [{ type: "text", text: "수정 완료했습니다." }] },
    }));
    insertItem.run("orca-chat-1", "ep-1", "t1", 5, 5, 0, "turn", "user", "turn-1", 0, 0, "completed", now - 2_000, JSON.stringify({
      observedAt: now - 2_000,
      body: { kind: "turn", turnId: "turn-1", state: "completed" },
    }));
    // Item from an old epoch must be ignored because journal_chat_state pins ep-1
    insertItem.run("orca-chat-1", "ep-old", "i-old", 1, 1, 0, "message", "user", null, 1, 0, null, null, JSON.stringify({
      observedAt: now - 50_000,
      body: { kind: "message", role: "user", blocks: [{ type: "text", text: "오래된 에포크" }] },
    }));

    // 2. Running session waiting for approval
    insertRec.run("orca-chat-wait", JSON.stringify({
      sessionId: "orca-chat-wait",
      provider: "claude",
      conversationName: "승인 대기 채팅",
      location: { executionHostId: "local", workspaceId: `ws-uuid::${root}` },
      createdAt: now - 30_000,
      updatedAt: now - 5_000,
      lastTurn: { state: "open", at: now - 5_000 },
    }));
    insertItem.run("orca-chat-wait", "ep-w", "w1", 1, 1, 0, "message", "user", null, 1, 0, null, null, JSON.stringify({
      observedAt: now - 20_000,
      body: { kind: "message", role: "user", blocks: [{ type: "text", text: "명령 실행해줘" }] },
    }));
    insertItem.run("orca-chat-wait", "ep-w", "w2", 2, 2, 0, "turn", null, "t-wait", 0, 0, "running", null, JSON.stringify({
      observedAt: now - 15_000,
      body: { kind: "turn", turnId: "t-wait", state: "running" },
    }));
    insertItem.run("orca-chat-wait", "ep-w", "w3", 3, 3, 0, "approval", null, null, 0, 0, "pending", null, JSON.stringify({
      observedAt: now - 5_000,
      body: { kind: "approval", title: "Run tests" },
    }));

    // 3. Adopted native session already loaded by Claude/Codex must be deduplicated
    insertRec.run("orca-adopted", JSON.stringify({
      sessionId: "orca-adopted",
      provider: "codex",
      conversationName: "중복 스레드",
      location: { executionHostId: "local", workspaceId: `ws-uuid::${root}` },
      providerHandleChain: [{ handle: { sessionId: "native-codex-1" } }],
      createdAt: now - 40_000,
      updatedAt: now - 10_000,
    }));
    insertItem.run("orca-adopted", "ep-a", "a1", 1, 1, 0, "message", "user", null, 1, 0, null, null, JSON.stringify({
      observedAt: now - 10_000,
      body: { kind: "message", role: "user", blocks: [{ type: "text", text: "중복 테스트" }] },
    }));

    // 4. Empty stub & remote SSH session must be ignored
    insertRec.run("orca-empty", JSON.stringify({
      sessionId: "orca-empty",
      provider: "claude",
      location: { executionHostId: "local", workspaceId: `ws-uuid::${root}` },
      createdAt: now,
      updatedAt: now,
    }));
    insertRec.run("orca-remote", JSON.stringify({
      sessionId: "orca-remote",
      provider: "claude",
      location: { executionHostId: "ssh:server", workspaceId: `ws-uuid::${root}` },
      createdAt: now,
      updatedAt: now,
    }));
    insertItem.run("orca-remote", "ep-r", "r1", 1, 1, 0, "message", "user", null, 1, 0, null, null, JSON.stringify({
      observedAt: now,
      body: { kind: "message", role: "user", blocks: [{ type: "text", text: "원격 채팅" }] },
    }));

    // 5. A folder Orca opened without a worktree: Orca names the place "<folder>::workspace:<id>"
    const named = `${root}::workspace:1f0c-77`;
    insertRec.run("orca-folder", JSON.stringify({
      sessionId: "orca-folder",
      provider: "claude",
      conversationName: "폴더 작업공간",
      location: { executionHostId: "local", workspaceId: `ws-uuid::${named}` },
      createdAt: now - 6_000,
      updatedAt: now - 4_000,
      lastTurn: { state: "settled", at: now - 4_000 },
    }));
    insertItem.run("orca-folder", "ep-f", "f1", 1, 1, 0, "message", "user", null, 1, 0, null, null, JSON.stringify({
      observedAt: now - 6_000,
      body: { kind: "message", role: "user", blocks: [{ type: "text", text: "폴더에서 한 요청" }] },
    }));

    const existing = new Set(["native-codex-1"]);
    const res = readOrcaChatSessions(project(root), orcaDir, existing, now);
    assert.equal(res.notes.length, 0);
    assert.equal(res.transcripts.length, 3);
    // the folder workspace's session worked in the folder, and is of its project; Orca's name for the place is kept beside
    assert.equal(res.transcripts.find((t) => t.session.id === "orca-folder")!.session.cwd, root);
    assert.equal(orcaChatPlace("orca-folder"), named);
    assert.equal(orcaChatPlace("orca-chat-1"), undefined);

    const first = res.transcripts.find((t) => t.session.id === "orca-chat-1")!;
    assert.equal(first.session.client, "orca");
    assert.equal(first.session.title, "첫 요청");
    assert.equal(first.session.model, "gemini-4-neon");
    assert.deepEqual(first.session.counts, { prompts: 1, answers: 1, changes: 1 });
    assert.equal(first.items.length, 3);
    assert.equal(first.items.find((i) => i.kind === "answer")?.final, true);
    assert.equal(first.items.find((i) => i.kind === "change")?.path, join(root, "src/app.ts"));
    assert.equal(first.reads.length, 1);
    assert.equal(first.reads[0].path, join(root, "src/index.ts"));
    assert.equal(first.open, false);

    const waiting = res.transcripts.find((t) => t.session.id === "orca-chat-wait")!;
    assert.equal(waiting.open, true);
    assert.equal(waiting.asks, true);
    settleActivity(waiting.session, { open: waiting.open, since: 0, asks: waiting.asks, asksInput: waiting.asksInput }, noLive, now);
    assert.equal(waiting.session.activity, "running");
    assert.equal(waiting.session.needs, "approval");

    // Folders & lookup helpers
    const folders = orcaChatFolders(orcaDir);
    assert.ok(folders.has(root));
    assert.deepEqual([...folders.keys()].filter((folder) => folder.includes("::")), []);
    assert.deepEqual(orcaChatFoldersOf("orca-chat-1", orcaDir), [root]);
    assert.deepEqual(orcaChatFoldersOf("native-codex-1", orcaDir), [root]);
    assert.equal(readOrcaChatReply("orca-chat-1", orcaDir), "수정 완료했습니다.");
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("startTurn continues an Orca chat session via orca agent send + wait + DB reply", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cf-orca-talk-"));
  const orcaHome = join(dir, "orca");
  const prevHome = process.env.CONTEXT_FLOW_ORCA_HOME;
  const prevOrca = process.env.CONTEXT_FLOW_ORCA;

  const db = createTestDb(orcaHome);
  db.prepare("INSERT INTO agent_session_records(session_id, record_json) VALUES (?, ?)").run("orca-chat-send", JSON.stringify({
    sessionId: "orca-chat-send",
    provider: "antigravity",
    location: { executionHostId: "local", workspaceId: `w::${dir}` },
  }));
  db.close();

  const mockBin = join(dir, "mock-orca.mjs");
  writeFileSync(mockBin, `#!/usr/bin/env node
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
const [, , sub, cmd, arg1, arg2] = process.argv;
if (sub === "agent" && cmd === "send") {
  console.log(JSON.stringify({ ok: true, result: { requestId: "req-123", sessionId: arg1, acceptedText: arg2.slice("--text=".length) } }));
  process.exit(0);
}
if (sub === "agent" && cmd === "wait" && process.env.CF_TEST_ORCA_BUSY) {
  console.log(JSON.stringify({ ok: true, result: { status: "timed_out" } }));
  process.exit(2);
}
if (sub === "agent" && cmd === "wait" && arg1 === "req-123") {
  const db = new DatabaseSync(join(process.env.CONTEXT_FLOW_ORCA_HOME, "agent-session-domain.db"));
  db.prepare("INSERT INTO journal_items(session_id, epoch, item_id, ordinal, sequence, hidden, kind, message_role, prompt, assistant_prose, payload_json) VALUES (?, ?, ?, ?, ?, 0, ?, ?, 0, 1, ?)").run(
    "orca-chat-send", "ep1", "ans-1", 1, 1, "message", "assistant",
    JSON.stringify({ body: { kind: "message", role: "assistant", blocks: [{ type: "text", text: "Orca 채팅에서 보낸 답장입니다." }] } })
  );
  db.close();
  console.log(JSON.stringify({ ok: true, result: { status: "done", outcome: "success" } }));
  process.exit(0);
}
process.exit(1);
`);
  chmodSync(mockBin, 0o755);

  process.env.CONTEXT_FLOW_ORCA_HOME = orcaHome;
  process.env.CONTEXT_FLOW_ORCA = mockBin;

  try {
    assert.equal(canStart("orca"), true);
    assert.deepEqual(await listModels("orca"), []);

    const session: Session = {
      id: "orca-chat-send",
      client: "orca",
      projectId: "p1",
      cwd: dir,
      title: "Orca 대화",
      model: null,
      startedAt: 1,
      updatedAt: 2,
      origin: "user",
      parentId: null,
      activity: "waiting",
      nowFile: null,
      recordPath: join(orcaHome, "agent-session-domain.db"),
      counts: { prompts: 1, answers: 0, changes: 0 },
    };

    const events: TurnEvent[] = [];
    const turn = startTurn(session, "테스트 메시지");
    await new Promise<void>((resolve) => {
      turn.listen((e) => {
        events.push(e);
        if (e.t === "done") resolve();
      });
    });

    assert.equal(turn.events[0]?.t, "prompt");
    assert.ok(events.some((e) => e.t === "step" && e.kind === "orca"));
    assert.ok(events.some((e) => e.t === "text" && e.d === "Orca 채팅에서 보낸 답장입니다."));
    assert.deepEqual(events.at(-1), { t: "done", ok: true });

    // Orca is still at it when the wait is over: that is no failure, and nothing is said to have been answered
    process.env.CF_TEST_ORCA_BUSY = "1";
    const long = startTurn(session, "오래 걸리는 일");
    await new Promise<void>((resolve) => { long.listen((e) => { if (e.t === "done") resolve(); }); });
    assert.deepEqual(long.events.filter((e) => e.t !== "prompt").map((e) => (e.t === "step" ? e.kind : e.t === "done" ? e.ok : e.t)), ["orca", "tool", true]);
  } finally {
    delete process.env.CF_TEST_ORCA_BUSY;
    if (prevHome === undefined) delete process.env.CONTEXT_FLOW_ORCA_HOME;
    else process.env.CONTEXT_FLOW_ORCA_HOME = prevHome;
    if (prevOrca === undefined) delete process.env.CONTEXT_FLOW_ORCA;
    else process.env.CONTEXT_FLOW_ORCA = prevOrca;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readOrcaDoing tells the steps and last words of a turn Orca is running, by Orca's id or the client's", () => {
  const dir = mkdtempSync(join(tmpdir(), "cf-orca-doing-"));
  const orcaDir = join(dir, "orca");
  const now = Date.now();
  const db = createTestDb(orcaDir);
  try {
    const insertRec = db.prepare("INSERT INTO agent_session_records(session_id, record_json) VALUES (?, ?)");
    const insertState = db.prepare("INSERT INTO journal_chat_state(session_id, workspace_id, epoch) VALUES (?, ?, ?)");
    const insertItem = db.prepare(`
      INSERT INTO journal_items(session_id, epoch, item_id, ordinal, sequence, hidden, kind, message_role, turn_id, prompt, assistant_prose, lifecycle_state, turn_completed_at, payload_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const row = (session: string, id: string, at: number, kind: string, role: string | null, prompt: number, state: string | null, body: unknown, hidden = 0) =>
      insertItem.run(session, "ep", id, at, at, hidden, kind, role, null, prompt, 0, state, null, JSON.stringify({ observedAt: now - 1000 + at, body }));

    // a turn under way: an earlier turn that ended, then a request, the mark of its turn, words and steps
    insertRec.run("orca-busy", JSON.stringify({ sessionId: "orca-busy", provider: "claude", providerHandleChain: [{ handle: { sessionId: "native-claude-9" } }] }));
    insertState.run("orca-busy", "ws", "ep");
    row("orca-busy", "p0", 1, "message", "user", 1, null, { kind: "message", role: "user", blocks: [{ type: "text", text: "앞선 요청" }] });
    row("orca-busy", "t0", 2, "turn", null, 0, "completed", { kind: "turn", state: "completed" });
    row("orca-busy", "old", 3, "tool-call", null, 0, "completed", { kind: "tool-call", name: "Bash", input: { command: "echo old" } });
    row("orca-busy", "p1", 4, "message", "user", 1, null, { kind: "message", role: "user", blocks: [{ type: "text", text: "테스트 돌려줘" }] });
    row("orca-busy", "t1", 5, "turn", null, 0, "running", { kind: "turn", state: "running" });
    row("orca-busy", "s1", 6, "tool-call", null, 0, "completed", { kind: "tool-call", name: "Read", input: { file_path: "/repo/src/app.ts" } });
    row("orca-busy", "m1", 7, "message", "reasoning", 0, "completed", { kind: "message", role: "reasoning", blocks: [{ type: "text", text: "먼저 테스트를\n돌려 봅니다." }] });
    row("orca-busy", "s2", 8, "tool-call", null, 0, "failed", { kind: "tool-call", name: "Bash", input: { command: "npm run lint" } });
    row("orca-busy", "gone", 9, "tool-call", null, 0, "running", { kind: "tool-call", name: "Hidden", input: {} }, 1);
    row("orca-busy", "s3", 10, "tool-call", null, 0, "running", { kind: "tool-call", name: "Bash", input: { command: "npm test -- --watch=false", description: "Run the tests once" } });

    for (const id of ["orca-busy", "native-claude-9"]) {
      const doing = readOrcaDoing(id, 5, orcaDir);
      assert.ok(doing, id);
      assert.deepEqual(doing.steps.map((step) => [step.name, step.what, step.state]), [
        ["Read", "/repo/src/app.ts", "done"],
        ["Bash", "npm run lint", "failed"],
        ["Bash", "Run the tests once", "running"], // what the step says of itself, before its command
      ]);
      assert.equal(doing.count, 3); // the step of the turn before is not of this one, the hidden row is not told
      assert.equal(doing.said, "먼저 테스트를\n돌려 봅니다.");
      assert.equal(doing.at, now - 1000 + 10);
      assert.equal(doing.asks, undefined);
    }
    // only the last steps are told when the turn has more, and all of them are counted
    const few = readOrcaDoing("orca-busy", 2, orcaDir)!;
    assert.deepEqual([few.steps.map((step) => step.what), few.count], [["npm run lint", "Run the tests once"], 3]);
    // a request said while the turn runs (to steer it) is no end of the turn: what follows it is of the turn too
    row("orca-busy", "p2", 11, "message", "user", 1, null, { kind: "message", role: "user", blocks: [{ type: "text", text: "린트는 건너뛰어" }] });
    row("orca-busy", "s4", 12, "tool-call", null, 0, "completed", { kind: "tool-call", name: "Edit", input: { file_path: "/repo/src/app.ts" } });
    row("orca-busy", "a1", 13, "approval", null, 0, "pending", { kind: "approval", title: "Run: rm -rf dist" });
    const steered = readOrcaDoing("orca-busy", 5, orcaDir)!;
    assert.deepEqual([steered.count, steered.steps.at(-1)?.name, steered.asks], [4, "Edit", "Run: rm -rf dist"]);
    // one that was asked later and is settled does not hide the one still waiting
    row("orca-busy", "a2", 14, "approval", null, 0, "resolved", { kind: "approval", title: "Run: ls", resolution: "allowed" });
    assert.equal(readOrcaDoing("orca-busy", 5, orcaDir)!.asks, "Run: rm -rf dist");

    // a turn that has ended, a chat Orca does not know, and a home with no database: nothing is being done
    insertRec.run("orca-rest", JSON.stringify({ sessionId: "orca-rest", provider: "codex" }));
    insertState.run("orca-rest", "ws", "ep");
    row("orca-rest", "p1", 1, "message", "user", 1, null, { kind: "message", role: "user", blocks: [{ type: "text", text: "요청" }] });
    row("orca-rest", "t1", 2, "turn", null, 0, "completed", { kind: "turn", state: "completed" });
    row("orca-rest", "s1", 3, "tool-call", null, 0, "completed", { kind: "tool-call", name: "Bash", input: { command: "ls" } });
    assert.equal(readOrcaDoing("orca-rest", 5, orcaDir), null);
    assert.equal(readOrcaDoing("nobody", 5, orcaDir), null);
    assert.equal(readOrcaDoing("orca-busy", 5, join(dir, "none")), null);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the sessions of a client's own that Orca holds as chats are known by the client's id; one on another host is not of the records here", () => {
  const dir = mkdtempSync(join(tmpdir(), "cf-orca-held-"));
  const db = createTestDb(join(dir, "orca"));
  try {
    const put = db.prepare("INSERT INTO agent_session_records(session_id, record_json) VALUES (?, ?)");
    const held = (native: string, host?: string) => JSON.stringify({ providerHandleChain: [{ handle: { sessionId: native } }], ...(host ? { location: { executionHostId: host } } : {}) });
    put.run("chat-a", held("native-a", "local"));
    put.run("chat-b", held("native-b"));
    put.run("chat-c", held("native-c", "ssh:other"));
    put.run("chat-d", JSON.stringify({ provider: "codex" })); // Orca's alone
    assert.deepEqual([...orcaHeld(join(dir, "orca"))], [["native-a", "chat-a"], ["native-b", "chat-b"]]);
    assert.equal(orcaHeld(join(dir, "none")).size, 0);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the steps of a chat only Orca keeps are of the turns its talk is read in", () => {
  const dir = mkdtempSync(join(tmpdir(), "cf-orca-steps-"));
  const root = "/Users/example/orca-repo";
  const home = join(dir, "orca");
  const db = createTestDb(home);
  const now = Date.now();
  try {
    db.prepare("INSERT INTO agent_session_records(session_id, record_json) VALUES (?, ?)").run("chat-1", JSON.stringify({ sessionId: "chat-1", provider: "antigravity", location: { executionHostId: "local", workspaceId: "w::" + root }, updatedAt: now }));
    db.prepare("INSERT INTO journal_chat_state(session_id, workspace_id, epoch) VALUES (?, ?, ?)").run("chat-1", "w::" + root, "ep");
    const insert = db.prepare("INSERT INTO journal_items(session_id, epoch, item_id, ordinal, sequence, hidden, kind, message_role, prompt, assistant_prose, lifecycle_state, payload_json) VALUES ('chat-1', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    const row = (id: string, at: number, kind: string, role: string | null, state: string | null, body: object, more: { hidden?: number; epoch?: string } = {}) =>
      insert.run(more.epoch ?? "ep", id, at, at, more.hidden ?? 0, kind, role, role === "user" ? 1 : 0, role === "assistant" ? 1 : 0, state, JSON.stringify({ observedAt: now + at, body: { kind, ...body } }));
    const words = (text: string) => ({ blocks: [{ type: "text", text }] });
    row("old", 1, "tool-call", null, "completed", { name: "Bash", input: { command: "of an epoch before" } }, { epoch: "ep0" });
    row("p1", 2, "message", "user", null, { role: "user", ...words("첫 요청") });
    row("t1", 3, "turn", null, "completed", { state: "completed" });
    row("s1", 4, "tool-call", null, "completed", { name: "view_file", input: { AbsolutePath: "/a.ts" } });
    row("s2", 5, "tool-call", null, "failed", { name: "run_command", input: { CommandLine: "npm test" } });
    row("hid", 6, "tool-call", null, "completed", { name: "Hidden", input: {} }, { hidden: 1 });
    row("a1", 7, "message", "assistant", null, { role: "assistant", ...words("답") });
    row("p2", 8, "message", "user", null, { role: "user", ...words("다음 요청") });
    row("s3", 9, "tool-call", null, "running", { name: "run_command", input: { CommandLine: "npm start" } });
    const steps = orcaSteps("chat-1", home);
    const [talk] = readOrcaChatSessions(project(root), home).transcripts;
    assert.ok(talk, "the talk is read");
    const turns = talk.items.filter((item) => item.kind === "prompt").map((item) => item.turnId!);
    assert.deepEqual([...steps.turns.keys()].filter((turn) => !talk.items.some((item) => item.turnId === turn)), []); // each has its place in the talk
    assert.equal(steps.current, turns.at(-1));
    const all = [...steps.turns.values()].flat();
    assert.deepEqual(all.map((step) => [step.id, step.what, step.state]), [["s1", "/a.ts", "done"], ["s2", "npm test", "failed"], ["s3", "npm start", "running"]]);
    assert.equal(all[0].at, now + 4);
    assert.deepEqual(orcaSteps("nobody", home), { turns: new Map(), current: null });
    assert.deepEqual(orcaSteps("chat-1", join(dir, "none")), { turns: new Map(), current: null });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a session Orca holds is spoken to by way of Orca, once; when Orca has no such chat open the client itself is started, and when Orca refuses that is told and nothing else is tried", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cf-orca-through-"));
  const home = join(dir, "orca");
  const calls = join(dir, "calls");
  const before = { home: process.env.CONTEXT_FLOW_ORCA_HOME, orca: process.env.CONTEXT_FLOW_ORCA, claude: process.env.CONTEXT_FLOW_CLAUDE };
  const db = createTestDb(home);
  db.prepare("INSERT INTO agent_session_records(session_id, record_json) VALUES (?, ?)").run("chat-1", JSON.stringify({ providerHandleChain: [{ handle: { sessionId: "native-1" } }] }));
  db.prepare("INSERT INTO journal_chat_state(session_id, workspace_id, epoch) VALUES ('chat-1', 'w', 'ep')").run();
  // a turn Orca is running, so that it is seen to be at it
  db.prepare("INSERT INTO journal_items(session_id, epoch, item_id, ordinal, sequence, kind, message_role, prompt, lifecycle_state, payload_json) VALUES ('chat-1', 'ep', 'p1', 1, 1, 'message', 'user', 1, NULL, '{}'), ('chat-1', 'ep', 't1', 2, 2, 'turn', NULL, 0, 'running', '{}'), ('chat-1', 'ep', 's1', 3, 3, 'tool-call', NULL, 0, 'running', '{\"body\":{\"name\":\"Bash\"}}')").run();
  db.close();
  const put = (name: string, body: string) => {
    const path = join(dir, name);
    writeFileSync(path, "#!" + process.execPath + "\n" + body);
    chmodSync(path, 0o755);
    return path;
  };
  // the stand-in for Orca: MODE says how it is
  const orca = put("orca.cjs", `
    require("node:fs").appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + "\\n");
    const [, , , cmd] = process.argv;
    const mode = process.env.CF_TEST_ORCA;
    if (cmd === "show" && mode === "down") { console.error("Orca is not running"); process.exit(1); }
    if (cmd === "show") console.log(JSON.stringify({ ok: true, result: { places: mode === "shut" ? [{ kind: "history" }] : [{ kind: "chat" }] } }));
    if (cmd === "send" && mode === "refuses") { console.log(JSON.stringify({ ok: false, error: { message: "no seat" } })); process.exit(1); }
    if (cmd === "send") console.log(JSON.stringify({ ok: true, result: { requestId: "r1" } }));
  `);
  const claude = put("claude.cjs", `
    require("node:fs").appendFileSync(${JSON.stringify(calls)}, "claude\\n");
    const out = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
    require("node:readline").createInterface({ input: process.stdin }).once("line", () => { out({ type: "result", is_error: false }); });
  `);
  process.env.CONTEXT_FLOW_ORCA_HOME = home;
  process.env.CONTEXT_FLOW_ORCA = orca;
  process.env.CONTEXT_FLOW_CLAUDE = claude;
  const session: Session = { id: "native-1", client: "claude", projectId: "p1", cwd: dir, title: "", model: null, startedAt: 1, updatedAt: 2, origin: "user", parentId: null, activity: "waiting", nowFile: null, inOrca: true, recordPath: null, counts: { prompts: 1, answers: 1, changes: 0 } };
  const run = async (mode: string, through?: string) => {
    process.env.CF_TEST_ORCA = mode;
    rmSync(calls, { force: true });
    const turn = startTurn(session, "--말로 시작하는 요청\n둘째 줄", through ? { through } : {});
    const done = await new Promise<TurnEvent>((resolve) => turn.listen((event) => { if (event.t === "done") resolve(event); }));
    return { done, events: turn.events, calls: existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [] };
  };
  const show = JSON.stringify(["agent", "show", "chat-1", "--json"]);
  const send = JSON.stringify(["agent", "send", "chat-1", "--text=--말로 시작하는 요청\n둘째 줄", "--json"]);
  try {
    const sent = await run("open", "chat-1");
    assert.deepEqual([sent.done, sent.calls], [{ t: "done", ok: true }, [show, send]]);
    assert.deepEqual(sent.events.map((event) => event.t), ["prompt", "step", "done"]);
    assert.equal((sent.events[1] as { kind: string }).kind, "orca"); // (the screen keeps what was said in sight until the record has it)
    assert.ok(Date.now() - (sent.events[0] as { at: number }).at < 60_000);
    for (const mode of ["shut", "down"]) {
      const own = await run(mode, "chat-1");
      assert.deepEqual([own.done.t === "done" && own.done.ok, own.calls], [true, [show, "claude"]], mode);
    }
    const refused = await run("refuses", "chat-1");
    assert.deepEqual(refused.calls, [show, send]);
    assert.match((refused.done as { error?: string }).error ?? "", /Orca 채팅에 보내지 못했습니다.*Orca에서 이 채팅을 확인해 주세요.*no seat/); // (it did not say that nothing came of it)
    assert.ok(!refused.events.some((event) => event.t === "step")); // not taken: the words go back in the box
    assert.deepEqual((await run("open")).calls, ["claude"]); // asked for apart
    process.env.CONTEXT_FLOW_ORCA = "off";
    assert.deepEqual((await run("open", "chat-1")).calls, ["claude"]);
  } finally {
    for (const [name, value] of [["CONTEXT_FLOW_ORCA_HOME", before.home], ["CONTEXT_FLOW_ORCA", before.orca], ["CONTEXT_FLOW_CLAUDE", before.claude]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    delete process.env.CF_TEST_ORCA;
    rmSync(dir, { recursive: true, force: true });
  }
});
