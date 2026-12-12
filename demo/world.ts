// The demo's made-up world: where its records are kept and what its sessions are called. Nothing here is anybody's
// real work. Everything the demo writes goes under demo/home, which can be deleted at any time.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
/** Where the demo keeps everything. Another folder can be named (the demo's own test does), so that two never meet. */
export const HOME = process.env.CONTEXT_FLOW_DEMO_HOME || join(ROOT, "demo", "home");
/** Stand-ins for the clients' records and Context Flow's home. */
export const CODEX = join(HOME, "codex");
export const CLAUDE = join(HOME, "claude");
export const GEMINI = join(HOME, "gemini");
export const ANTIGRAVITY = join(HOME, "antigravity");
export const AGY = join(HOME, "agy");
export const ORCA = join(HOME, "orca");
export const FLOW = join(HOME, "flow");
/** The folders the made-up sessions work in. */
export const WORK = join(HOME, "work");

export const PROJECTS = {
  api: { id: "demo-seat-api", name: "seat-api", root: join(WORK, "seat-api") },
  web: { id: "demo-seat-web", name: "seat-web", root: join(WORK, "seat-web") },
};

const id = (n: number) => "0de00000-0000-4000-8000-" + String(n).padStart(12, "0");
/** The sessions, by the short names the walk-through and "npm run demo:say" use. */
export const SESSIONS: Record<string, { id: string; client: "codex" | "claude"; project: keyof typeof PROJECTS; title: string }> = {
  cause: { id: id(1), client: "codex", project: "api", title: "예약 중복 원인 찾기" },
  fix: { id: id(2), client: "codex", project: "api", title: "예약 중복 원인 찾기 (2)" },
  tests: { id: id(3), client: "claude", project: "api", title: "예약 API 테스트 보강" },
  batch: { id: id(4), client: "claude", project: "api", title: "만료된 예약 정리 배치" },
  docs: { id: id(5), client: "codex", project: "api", title: "API 문서 갱신" },
  dedupe: { id: id(6), client: "claude", project: "api", title: "기존 중복 예약 정리" },
  ci: { id: id(7), client: "codex", project: "api", title: "CI 캐시 설정" },
  logs: { id: id(8), client: "codex", project: "api", title: "로깅 형식 정리" },
  repro: { id: id(9), client: "codex", project: "api", title: "예약 중복 원인 찾기 (3)" },
  guide: { id: id(10), client: "codex", project: "web", title: "좌석 화면 도움말 모으기" },
  message: { id: id(11), client: "claude", project: "web", title: "예약 실패 안내 문구" },
  map: { id: id(12), client: "codex", project: "web", title: "좌석 배치도 컴포넌트" },
  form: { id: id(13), client: "claude", project: "web", title: "예약 폼 접근성 점검" },
  // given the same request a minute apart, to compare what the two clients make of it
  slow: { id: id(18), client: "codex", project: "web", title: "좌석 화면이 느린 까닭" },
  slowToo: { id: id(19), client: "claude", project: "web", title: "좌석 화면이 느린 까닭 (견줘 보기)" },
};

export const GEMINI_SESSION = { id: id(14), title: "좌석 안내 문구 검토" };
/** A conversation of the Gemini app's Code Mode. */
export const GEMINI_APP_SESSION = { id: id(15), title: "좌석 범례 문서" };
/** A conversation of the agy CLI, carried on from the screen like a Codex or Claude Code session. */
export const AGY_SESSION = { id: id(16), title: "예약 확인 메일 문구" };
/** A folder the Codex sidebar does not have. A session worked there, so the folder is on the project list all the
 *  same, found from the folders, after the sidebar's projects. */
export const OUTSIDE = { name: "seat-ops", root: join(WORK, "seat-ops") };
/** The Claude Code session that worked there. */
export const OUTSIDE_SESSION = { id: id(17), title: "예약 실패 건수 뽑기" };

export const MODEL = { codex: "demo-codex-1", claude: "claude-demo-1", gemini: "gemini-2.5-flash-lite", agy: "demo-agy-1" };

/** Point this process, and whatever it starts, at the demo's records instead of the person's own. */
export function useDemoHomes(): void {
  process.env.CONTEXT_FLOW_CODEX_HOME = CODEX;
  process.env.CONTEXT_FLOW_CLAUDE_HOME = CLAUDE;
  process.env.CLAUDE_CONFIG_DIR = CLAUDE;
  process.env.CONTEXT_FLOW_GEMINI_HOME = GEMINI;
  process.env.CONTEXT_FLOW_ANTIGRAVITY_HOME = ANTIGRAVITY;
  process.env.CONTEXT_FLOW_AGY_HOME = AGY;
  process.env.CONTEXT_FLOW_ORCA_HOME = ORCA;
  process.env.CONTEXT_FLOW_HOME = FLOW;
}

/** Put the demo's stand-ins (demo/agent.ts) where the tool looks for the clients it starts: it then starts them the
 *  way it starts Codex, Claude Code, Gemini CLI and the agy CLI. */
export function useStandIns(): void {
  const bin = join(HOME, "bin");
  mkdirSync(bin, { recursive: true });
  for (const client of ["claude", "codex", "gemini", "agy"]) {
    const path = join(bin, client);
    writeFileSync(path, "#!/bin/sh\nexec \"" + process.execPath + "\" --disable-warning=ExperimentalWarning \"" + join(ROOT, "demo", "agent.ts") + "\" " + client + " \"$@\"\n");
    chmodSync(path, 0o755);
    process.env["CONTEXT_FLOW_" + client.toUpperCase()] = path;
  }
}

export const line = (value: unknown) => JSON.stringify(value) + "\n";
export const iso = (at: number) => new Date(at).toISOString();
/** The file Codex keeps for a thread, and the one Claude Code keeps for a session that works in a folder. */
export const rolloutPath = (thread: string, own?: string) => join(CODEX, "sessions", "rollout-" + thread + (own ? "_" + own : "") + ".jsonl");
/** The id of its own that a later file of a thread's record has (a thread begins a new file when a request of it is said again in the app). */
export const laterFile = (n: number) => "0de0f11e-0000-4000-8000-" + String(n).padStart(12, "0");
export const transcriptPath = (cwd: string, session: string) => join(CLAUDE, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), session + ".jsonl");
/** The record of the Gemini CLI session (in the folder Gemini CLI 0.32.1 names after the project), and the steps of the
 *  Gemini app's conversation. */
export const geminiRecord = () => join(GEMINI, "tmp", PROJECTS.web.name, "chats", "session-demo.json");
export const appRecord = () => join(ANTIGRAVITY, "conversations", GEMINI_APP_SESSION.id + ".db");
/** The steps of a conversation of the agy CLI: the demo's own, or one begun since. */
export const agyRecord = (conversation = AGY_SESSION.id) => join(AGY, "conversations", conversation + ".db");

// ---------- the Gemini app's steps, as protocol buffers ----------

export const bytes = (...parts: Uint8Array[]) => Buffer.concat(parts);
function varint(value: number): Buffer {
  const out: number[] = [];
  for (; value >= 128; value = Math.floor(value / 128)) out.push((value % 128) + 128);
  out.push(value);
  return Buffer.from(out);
}
export function field(number: number, value: number | string | Uint8Array): Buffer {
  if (typeof value === "number") return bytes(varint(number * 8), varint(value));
  const body = typeof value === "string" ? Buffer.from(value) : value;
  return bytes(varint(number * 8 + 2), varint(body.length), body);
}
/** A step of type 14 (what was typed), 15 (what the agent said), 101 (a system message a hook put in) or 132 (a tool
 *  call), with its id and time; done (3) unless it failed (7), or waits to be allowed (9). */
export interface AppStep { type: number; status: number; payload: Buffer }
export function appStep(type: number, id: string, at: number, body: Uint8Array, status = 3): AppStep {
  const when = field(1, bytes(field(1, Math.floor(at / 1000)), field(2, (at % 1000) * 1e6)));
  return { type, status, payload: bytes(field(1, type), field(4, status), field(5, bytes(when, field(35, id))), body) };
}
/** The result of a tool call that made (1) or changed (3) a file, with each line of its diff: inserted (1), deleted (2)
 *  or the same (3). */
export function fileEditResult(path: string, kind: number, lines: [number, string][]): Buffer {
  const diff = field(3, field(3, bytes(...lines.map(([sign, text]) => field(3, bytes(field(1, text), field(2, sign)))))));
  return field(140, field(2, field(6, bytes(field(1, "type.googleapis.com/exa.cortex.core.tools.FileEdit"), field(2, bytes(field(1, kind), field(2, path), diff))))));
}
/** A turn's executor metadata, as far as it names the model the turn ran on. */
export const modelMetadata = (model: string) => field(10, field(1, field(28, model)));
export const STEPS = "create table if not exists steps (idx integer primary key, step_type integer, status integer, step_payload blob);"
  + " create table if not exists executor_metadata (idx integer primary key, data blob);";
export const SUMMARIES = "create table if not exists conversation_summaries (conversation_id text, title text, workspace_uris text, last_modified_time datetime, status text, not_fully_idle numeric, nesting_depth integer)";
/** A time as the conversation lists keep it. */
export const listTime = (at: number) => iso(at).replace("T", " ").replace("Z", "000+00:00");

/** Put a conversation on the list of the Gemini app or of the agy CLI (home): its title, the folder it works in, and
 *  when it was last touched. */
export function listConversation(home: string, row: { id: string; title: string; cwd: string; at: number }): void {
  mkdirSync(join(home, "conversations"), { recursive: true });
  const list = new DatabaseSync(join(home, "conversation_summaries.db"), { timeout: 5000 });
  list.exec(SUMMARIES);
  list.prepare("insert into conversation_summaries values (?, ?, ?, ?, 'CASCADE_RUN_STATUS_IDLE', 0, 0)").run(row.id, row.title, JSON.stringify([pathToFileURL(row.cwd).href]), listTime(row.at));
  list.close();
}

/** Add steps at the end of a conversation of the Gemini app or the agy CLI, with the model the turn ran on, and say in
 *  its list that it was touched then. asked: the last step there is a tool call that waited to be allowed, and the
 *  first of these is what became of it, in its place. atWork: the turn goes on after these, and the list says so, as
 *  the real clients' lists do for as long as a turn is under way. */
export function addSteps(record: string, conversation: string, steps: AppStep[], model?: string, at = Date.now(), more: { asked?: boolean; atWork?: boolean } = {}): void {
  const db = new DatabaseSync(record, { timeout: 5000 });
  db.exec(STEPS);
  const { end } = db.prepare("select coalesce(max(idx), -1) + 1 as end from steps").get() as { end: number };
  const next = more.asked ? end - 1 : end;
  const insert = db.prepare("insert or replace into steps values (?, ?, ?, ?)");
  steps.forEach((step, n) => insert.run(next + n, step.type, step.status, step.payload));
  if (model) {
    const { turn } = db.prepare("select coalesce(max(idx), -1) + 1 as turn from executor_metadata").get() as { turn: number };
    db.prepare("insert into executor_metadata values (?, ?)").run(turn, modelMetadata(model));
  }
  db.close();
  const list = new DatabaseSync(join(dirname(dirname(record)), "conversation_summaries.db"), { timeout: 5000 });
  list.prepare("update conversation_summaries set last_modified_time = ?, status = ?, not_fully_idle = ? where conversation_id = ?").run(listTime(at), more.atWork ? "CASCADE_RUN_STATUS_RUNNING" : "CASCADE_RUN_STATUS_IDLE", more.atWork ? 1 : 0, conversation);
  list.close();
}

export const THREADS = "create table if not exists threads (id text primary key, rollout_path text, cwd text, title text, name text, model text, created_at_ms integer, updated_at_ms integer, thread_source text, source text, archived integer, first_user_message text, attached_thread_parent_id text);"
  + " create table if not exists thread_spawn_edges (parent_thread_id text, child_thread_id text);";
