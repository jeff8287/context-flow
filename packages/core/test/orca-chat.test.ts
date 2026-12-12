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
import { orcaChatFolders, orcaChatFoldersOf, readOrcaChatReply, readOrcaChatSessions } from "../src/orca-chat.ts";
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

    const existing = new Set(["native-codex-1"]);
    const res = readOrcaChatSessions(project(root), orcaDir, existing, now);
    assert.equal(res.notes.length, 0);
    assert.equal(res.transcripts.length, 2);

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
