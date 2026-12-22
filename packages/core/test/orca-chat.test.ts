// Tests for reading Orca structured chat sessions (agent-session-domain.db) and continuing them via `orca agent`.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { PIECE_MARK } from "../src/links.ts";
import { settleActivity, noLive } from "../src/live.ts";
import type { Project, Session, TurnEvent } from "../src/model.ts";
import { orcaChatFolders, orcaChatFoldersOf, orcaChatPlace, readOrcaChatReply, readOrcaChatSessions, readOrcaDoing } from "../src/orca-chat.ts";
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
  console.log(JSON.stringify({ ok: true, result: { requestId: "req-123", sessionId: arg1, acceptedText: arg2 } }));
  process.exit(0);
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
    assert.ok(events.some((e) => e.t === "step" && e.kind === "tool"));
    assert.ok(events.some((e) => e.t === "text" && e.d === "Orca 채팅에서 보낸 답장입니다."));
    assert.deepEqual(events.at(-1), { t: "done", ok: true });
  } finally {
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
