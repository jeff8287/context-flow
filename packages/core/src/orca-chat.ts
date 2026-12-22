// Reads Orca desktop app structured chat sessions (agent-session-domain.db). Read-only.
//   <orcaHome>/agent-session-domain.db   agent_session_records + journal_chat_state + journal_items
// Each structured chat record may carry an `adopted_native_id` referencing an underlying Codex/Claude/Antigravity
// native thread. When that native thread was already read by its own client adapter for the project (`existingIds`),
// this reader skips it so the map does not show the same conversation twice. Conversations unique to Orca (or native
// sessions whose underlying client record does not exist locally, such as Orca Antigravity chat tabs) appear as
// `client: "orca"` and can be continued from Context Flow via `orca agent send`.
import { existsSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { withoutPieces } from "./links.ts";
import type { Item, Project, Read, Session, Step } from "./model.ts";
import { orcaHome } from "./orca.ts";
import { ms, oneLine, scratch, stepWords, typed } from "./util.ts";
import { ofProject } from "./worktrees.ts";

export interface OrcaChatTranscript {
  session: Session;
  items: Item[];
  reads: Read[];
  open: boolean;
  asks: boolean;
  asksInput: boolean;
}

const READ_TOOLS = new Set(["read_file", "read", "Read", "view_file"]);
const STALE_BUSY_MS = 30 * 60_000;

export function orcaChatDb(home = orcaHome()): string {
  return join(home, "agent-session-domain.db");
}

function openReadOnly(dbPath: string): DatabaseSync | null {
  if (!existsSync(dbPath)) return null;
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout = 500;");
    } catch { /* read-only sqlite still tolerates concurrent Orca WAL writes */ }
    return db;
  } catch {
    return null;
  }
}

/** A folder Orca opened without a worktree of its own is named "<folder>::workspace:<id>" there: the folder is where
 *  the session worked, and its project is the folder's. */
const FOLDER_WORKSPACE = /::workspace:[^/]*$/;

/** Where Orca says a chat is, as Orca names the place (a worktree's path, or a folder workspace's name). */
function placeOf(record: any): string {
  const loc = record?.location;
  if (loc?.executionHostId && loc.executionHostId !== "local") return "";
  const rawWs = typeof loc?.workspaceId === "string" ? loc.workspaceId : "";
  if (rawWs.includes("::")) {
    const path = rawWs.slice(rawWs.indexOf("::") + 2);
    if (path) return path;
  }
  const direct = loc?.cwd ?? loc?.worktreePath ?? loc?.workingDirectory ?? loc?.workspacePath;
  return typeof direct === "string" ? direct : "";
}

/** The folder a chat worked in. */
function workspacePathOf(record: any): string {
  return placeOf(record).replace(FOLDER_WORKSPACE, "");
}

/** Session -> the place Orca names for it, when that is not the folder itself: Orca's own list of its worktrees
 *  (orca.ts) knows a folder workspace by that name. */
const places = new Map<string, string>();
export const orcaChatPlace = (sessionId: string): string | undefined => places.get(sessionId);

function blocksText(blocks: unknown): string {
  if (!Array.isArray(blocks)) return "";
  return blocks
    .filter((b: any) => b && (b.type === "text" || typeof b.text === "string"))
    .map((b: any) => String(b.text ?? ""))
    .join("")
    .trim();
}

function resolvePath(raw: unknown, cwd: string): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const full = isAbsolute(raw) ? raw : resolve(cwd, raw);
  return scratch(full) ? null : full;
}

/** Every workspace folder holding at least one visible non-empty Orca structured chat session. */
export function orcaChatFolders(home = orcaHome()): Map<string, number> {
  const found = new Map<string, number>();
  const db = openReadOnly(orcaChatDb(home));
  if (!db) return found;
  try {
    const rows = db.prepare(`
      SELECT r.record_json
      FROM agent_session_records r
      WHERE EXISTS (
        SELECT 1 FROM journal_items i
        WHERE i.session_id = r.session_id AND i.hidden = 0 AND (i.prompt = 1 OR i.assistant_prose = 1)
      )
    `).all() as { record_json: string }[];
    for (const row of rows) {
      try {
        const record = JSON.parse(row.record_json);
        const folder = workspacePathOf(record);
        if (!folder || scratch(folder)) continue;
        const updated = Math.max(ms(record.updatedAt), ms(record.lastTurn?.at), ms(record.createdAt));
        found.set(folder, Math.max(found.get(folder) ?? 0, updated));
      } catch { /* ignore malformed record row */ }
    }
  } catch { /* ignore busy or schema differences */ } finally {
    db.close();
  }
  return found;
}

/** Look up the workspace folder of a specific Orca chat session (by Orca session ID or adopted native ID). */
export function orcaChatFoldersOf(wanted: string, home = orcaHome()): string[] {
  const db = openReadOnly(orcaChatDb(home));
  if (!db) return [];
  try {
    const rows = db.prepare(
      "SELECT record_json FROM agent_session_records WHERE session_id = ? OR adopted_native_id = ? LIMIT 1"
    ).all(wanted, wanted) as { record_json: string }[];
    for (const row of rows) {
      try {
        const folder = workspacePathOf(JSON.parse(row.record_json));
        if (folder) return [folder];
      } catch { /* malformed record */ }
    }
  } catch { /* ignore read error */ } finally {
    db.close();
  }
  return [];
}

/** Latest visible assistant prose reply recorded in Orca's DB for `sessionId`. */
export function readOrcaChatReply(sessionId: string, home = orcaHome()): string | null {
  const db = openReadOnly(orcaChatDb(home));
  if (!db) return null;
  try {
    const state = db.prepare("SELECT epoch FROM journal_chat_state WHERE session_id = ?").get(sessionId) as { epoch?: string } | undefined;
    const row = state?.epoch
      ? db.prepare("SELECT payload_json FROM journal_items WHERE session_id = ? AND epoch = ? AND hidden = 0 AND assistant_prose = 1 ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 1").get(sessionId, state.epoch) as { payload_json?: string } | undefined
      : db.prepare("SELECT payload_json FROM journal_items WHERE session_id = ? AND hidden = 0 AND assistant_prose = 1 ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 1").get(sessionId) as { payload_json?: string } | undefined;
    if (!row?.payload_json) return null;
    const text = blocksText(JSON.parse(row.payload_json)?.body?.blocks);
    return text || null;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

/** The chats Orca holds that are sessions of a client's own: the client's id of the session -> Orca's id of the chat.
 *  Only chats of this computer: one on another host is no session of the records here. */
export function orcaHeld(home = orcaHome()): Map<string, string> {
  const found = new Map<string, string>();
  const db = openReadOnly(orcaChatDb(home));
  if (!db) return found;
  try {
    const rows = db.prepare("SELECT session_id, adopted_native_id, json_extract(record_json, '$.location.executionHostId') AS host FROM agent_session_records WHERE adopted_native_id IS NOT NULL").all() as { session_id: string; adopted_native_id: string; host: string | null }[];
    for (const row of rows) if (!row.host || row.host === "local") found.set(row.adopted_native_id, row.session_id);
  } catch { /* busy, or a database of another make */ } finally {
    db.close();
  }
  return found;
}

const STEP_STATE: Record<string, Step["state"]> = { running: "running", pending: "running", failed: "failed" };

/** The steps of a chat that only Orca keeps (client "orca"), by the turn they were taken in, as readOrcaChatSessions
 *  names the turns. current: the turn of its last request. */
export function orcaSteps(sessionId: string, home = orcaHome()): { turns: Map<string, Step[]>; current: string | null } {
  const turns = new Map<string, Step[]>();
  let current: string | null = null;
  const db = openReadOnly(orcaChatDb(home));
  if (!db) return { turns, current };
  try {
    const state = db.prepare("SELECT epoch FROM journal_chat_state WHERE session_id = ?").get(sessionId) as { epoch?: string } | undefined;
    const rows = db.prepare(
      "SELECT item_id, turn_id, kind, message_role, prompt, lifecycle_state, CASE WHEN kind = 'tool-call' THEN payload_json ELSE json_object('turnScope', json_extract(payload_json, '$.turnScope')) END AS payload_json FROM journal_items WHERE session_id = ? AND hidden = 0 AND kind IN ('turn', 'message', 'tool-call')" + (state?.epoch ? " AND epoch = ?" : "") + " ORDER BY sequence ASC, sequence_index ASC, ordinal ASC"
    ).all(...(state?.epoch ? [sessionId, state.epoch] : [sessionId])) as { item_id: string; turn_id: string | null; kind: string; message_role: string | null; prompt: number; lifecycle_state: string | null; payload_json: string }[];
    let at: string | null = null; // the turn as the reader of the talk counts it
    for (const row of rows) {
      let payload: any;
      try {
        payload = JSON.parse(row.payload_json);
      } catch {
        continue;
      }
      if (row.kind === "turn") {
        at = row.turn_id ?? row.item_id;
        continue;
      }
      const turn: string | null = row.turn_id ?? (typeof payload?.turnScope?.turnItemId === "string" ? payload.turnScope.turnItemId : null) ?? at;
      if (row.kind === "message") {
        if (row.prompt === 1 || row.message_role === "user") current = at = turn ?? row.item_id;
        continue;
      }
      if (!turn) continue;
      const body = payload?.body;
      const step: Step = { id: row.item_id, name: String(body?.name ?? "도구").slice(0, 40), what: stepWords(body?.input), state: STEP_STATE[String(row.lifecycle_state ?? body?.state)] ?? "done", at: ms(payload?.observedAt) };
      const list = turns.get(turn);
      if (list) list.push(step);
      else turns.set(turn, [step]);
    }
  } catch { /* busy, or a database of another make */ } finally {
    db.close();
  }
  return { turns, current };
}

/** What a chat that Orca runs is doing now, from Orca's own record of its turn: the steps it took (the tools it ran)
 *  and the last thing it said. The client's own record holds only what was said and what was changed, so a turn that
 *  runs commands for a minute adds nothing to it; Orca notes each step as it begins and ends. */
export interface OrcaDoing {
  /** When Orca noted the latest of what is told here (0: it does not say). */
  at: number;
  /** The last steps of the turn, the latest last. what: what the step is about (a command, a file), cut short. */
  steps: { id: string; name: string; what: string; state: "running" | "done" | "failed" }[];
  /** How many steps the turn has taken, with those not listed. */
  count: number;
  /** The last words of the turn so far (what the agent said between steps, or thought), cut short. */
  said: string;
  /** What the turn waits to be allowed, or to be answered, when it waits: Orca's own words for it. */
  asks?: string;
}

/** What the chat `sessionId` (Orca's id for it, or the id of the client's session Orca runs) is doing now. null: Orca
 *  does not know the chat, or its last turn is not under way. most: how many of the turn's last steps are told.
 *  Read-only, and a few rows found by their place in the turn: asked once a second by a screen that has the chat
 *  open. The turn is found by its own mark, the newest one: a request said while it runs (to steer it, or to wait
 *  behind it) is no end of it, and a turn of many hundred steps is still found. */
export function readOrcaDoing(sessionId: string, most = 5, home = orcaHome()): OrcaDoing | null {
  const db = openReadOnly(orcaChatDb(home));
  if (!db) return null;
  try {
    const found = db.prepare("SELECT session_id FROM agent_session_records WHERE session_id = ? OR adopted_native_id = ? LIMIT 1").get(sessionId, sessionId) as { session_id?: string } | undefined;
    if (!found?.session_id) return null;
    const state = db.prepare("SELECT epoch FROM journal_chat_state WHERE session_id = ?").get(found.session_id) as { epoch?: string } | undefined;
    if (!state?.epoch) return null;
    const turn = db.prepare(
      "SELECT sequence, sequence_index, ordinal, lifecycle_state FROM journal_items WHERE session_id = ? AND epoch = ? AND hidden = 0 AND kind = 'turn' ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 1"
    ).get(found.session_id, state.epoch) as { sequence: number; sequence_index: number; ordinal: number; lifecycle_state: string | null } | undefined;
    if (!turn || (turn.lifecycle_state !== "running" && turn.lifecycle_state !== "pending")) return null;
    const after = "session_id = ? AND epoch = ? AND hidden = 0 AND (sequence, sequence_index, ordinal) > (?, ?, ?)";
    const from = [found.session_id, state.epoch, turn.sequence, turn.sequence_index, turn.ordinal];
    const latest = "ORDER BY sequence DESC, sequence_index DESC, ordinal DESC";
    const counted = db.prepare("SELECT COUNT(*) AS n FROM journal_items WHERE " + after + " AND kind = 'tool-call'").get(...from) as { n: number };
    const rows = db.prepare("SELECT item_id, lifecycle_state, payload_json FROM journal_items WHERE " + after + " AND kind = 'tool-call' " + latest + " LIMIT ?")
      .all(...from, Math.max(1, Math.min(80, Math.floor(most)))) as { item_id: string; lifecycle_state: string | null; payload_json: string }[];
    let at = 0;
    const steps: OrcaDoing["steps"] = [];
    for (const row of rows) {
      let payload: any;
      try {
        payload = JSON.parse(row.payload_json);
      } catch {
        continue;
      }
      const body = payload?.body;
      at = Math.max(at, ms(payload?.observedAt));
      const how = row.lifecycle_state ?? body?.state;
      steps.unshift({ id: row.item_id, name: String(body?.name ?? "도구").slice(0, 40), what: stepWords(body?.input), state: how === "running" || how === "pending" ? "running" : how === "failed" ? "failed" : "done" });
    }
    let said = "";
    const spoken = db.prepare("SELECT payload_json FROM journal_items WHERE " + after + " AND kind = 'message' AND message_role IN ('reasoning', 'assistant') " + latest + " LIMIT 1").get(...from) as { payload_json?: string } | undefined;
    if (spoken?.payload_json) {
      try {
        const payload = JSON.parse(spoken.payload_json);
        said = blocksText(payload?.body?.blocks).slice(0, 700);
        at = Math.max(at, ms(payload?.observedAt));
      } catch { /* a row that cannot be read says nothing */ }
    }
    // what it waits to be allowed or answered: the newest such row that is not settled (one that was settled after
    // it does not hide it)
    let asks = "";
    const waits = db.prepare("SELECT lifecycle_state, payload_json FROM journal_items WHERE " + after + " AND kind IN ('approval', 'question') " + latest + " LIMIT 8").all(...from) as { lifecycle_state: string | null; payload_json: string }[];
    for (const wait of waits) {
      if (wait.lifecycle_state === "resolved" || wait.lifecycle_state === "cancelled") continue;
      try {
        const body = JSON.parse(wait.payload_json)?.body;
        if (body?.resolution) continue;
        asks = oneLine(String(body?.title ?? body?.question ?? body?.text ?? body?.prompt ?? ""), 200);
        if (asks) break;
      } catch { /* nothing to say of it */ }
    }
    return { at, steps, count: counted.n, said, ...(asks ? { asks } : {}) };
  } catch {
    return null; // busy, or a database of another make
  } finally {
    db.close();
  }
}

/** Read Orca structured chat sessions working under `project`, deduplicating any native sessions in `existingIds`. */
export function readOrcaChatSessions(
  project: Project,
  home = orcaHome(),
  existingIds: ReadonlySet<string> = new Set(),
  now = Date.now(),
): { transcripts: OrcaChatTranscript[]; notes: string[] } {
  const dbPath = orcaChatDb(home);
  const db = openReadOnly(dbPath);
  if (!db) return { transcripts: [], notes: [] };

  const transcripts: OrcaChatTranscript[] = [];
  let skipped = 0;
  try {
    const records = db.prepare("SELECT session_id, adopted_native_id, record_json FROM agent_session_records").all() as {
      session_id: string;
      adopted_native_id: string | null;
      record_json: string;
    }[];

    const epochStmt = db.prepare("SELECT epoch FROM journal_chat_state WHERE session_id = ?");
    const itemsWithEpochStmt = db.prepare(
      "SELECT item_id, turn_id, kind, message_role, prompt, assistant_prose, lifecycle_state, turn_completed_at, payload_json FROM journal_items WHERE session_id = ? AND epoch = ? AND hidden = 0 ORDER BY sequence ASC, sequence_index ASC, ordinal ASC"
    );
    const itemsAllStmt = db.prepare(
      "SELECT item_id, turn_id, kind, message_role, prompt, assistant_prose, lifecycle_state, turn_completed_at, payload_json FROM journal_items WHERE session_id = ? AND hidden = 0 ORDER BY sequence ASC, sequence_index ASC, ordinal ASC"
    );

    for (const rec of records) {
      let parsed: any;
      try {
        parsed = JSON.parse(rec.record_json);
      } catch {
        skipped += 1;
        continue;
      }
      if (rec.adopted_native_id && existingIds.has(rec.adopted_native_id)) continue;
      if (existingIds.has(rec.session_id)) continue;

      const cwd = workspacePathOf(parsed);
      if (!cwd || !ofProject(cwd, project)) continue;
      const place = placeOf(parsed);
      if (place !== cwd) places.set(rec.session_id, place);
      else places.delete(rec.session_id);

      const chatState = epochStmt.get(rec.session_id) as { epoch?: string } | undefined;
      const rows = (chatState?.epoch ? itemsWithEpochStmt.all(rec.session_id, chatState.epoch) : itemsAllStmt.all(rec.session_id)) as {
        item_id: string;
        turn_id: string | null;
        kind: string | null;
        message_role: string | null;
        prompt: number;
        assistant_prose: number;
        lifecycle_state: string | null;
        turn_completed_at: number | null;
        payload_json: string;
      }[];

      const items: Item[] = [];
      const reads: Read[] = [];
      let currentTurnId: string | null = null;
      let latestTurnState: string | null = null;
      let open = false;
      let asks = false;
      let asksInput = false;
      let lastAt = ms(parsed.createdAt);

      const closeLastAnswer = () => {
        for (let i = items.length - 1; i >= 0; i -= 1) {
          if (items[i].kind === "answer") {
            items[i].final = true;
            break;
          }
          if (items[i].kind === "prompt") break;
        }
      };

      for (const row of rows) {
        let payload: any;
        try {
          payload = JSON.parse(row.payload_json);
        } catch {
          continue;
        }
        const body = payload?.body ?? {};
        const observedAt = ms(payload?.observedAt) || ms(row.turn_completed_at) || lastAt || ms(parsed.updatedAt) || now;
        if (observedAt > lastAt) lastAt = observedAt;

        if (row.kind === "turn") {
          currentTurnId = row.turn_id ?? row.item_id;
          latestTurnState = row.lifecycle_state ?? body.state ?? null;
          if (latestTurnState && latestTurnState !== "running" && latestTurnState !== "pending") {
            closeLastAnswer();
            open = false;
            asks = false;
            asksInput = false;
          } else if (latestTurnState === "running") {
            open = true;
          }
          continue;
        }

        const scopedTurn: string | null = typeof payload?.turnScope?.turnItemId === "string" ? String(payload.turnScope.turnItemId) : currentTurnId;
        const turnId: string | null = row.turn_id ?? scopedTurn ?? currentTurnId;

        if (row.prompt === 1 || (row.kind === "message" && (row.message_role === "user" || body.role === "user"))) {
          closeLastAnswer();
          const text = blocksText(body.blocks) || (typeof body.text === "string" ? body.text.trim() : "");
          if (!text) continue;
          const nextTurn: string = turnId ?? row.item_id;
          currentTurnId = nextTurn;
          items.push({
            id: rec.session_id + ":" + row.item_id,
            sessionId: rec.session_id,
            turnId: nextTurn,
            kind: "prompt",
            at: observedAt,
            text,
          });
          continue;
        }

        if (row.assistant_prose === 1 || (row.kind === "message" && (row.message_role === "assistant" || body.role === "assistant"))) {
          const text = blocksText(body.blocks) || (typeof body.text === "string" ? body.text.trim() : "");
          if (!text) continue;
          items.push({
            id: rec.session_id + ":" + row.item_id,
            sessionId: rec.session_id,
            turnId,
            kind: "answer",
            at: observedAt,
            text,
          });
          continue;
        }

        if (row.kind === "diff") {
          const filePath = resolvePath(body.path, cwd);
          if (!filePath) continue;
          const patch = typeof body.patch?.head === "string" && body.patch.head.trim() ? body.patch.head.trim() : basename(filePath);
          items.push({
            id: rec.session_id + ":" + row.item_id,
            sessionId: rec.session_id,
            turnId,
            kind: "change",
            at: observedAt,
            text: patch,
            path: filePath,
            operation: "edit",
          });
          continue;
        }

        if (row.kind === "tool-call" && (body.state ?? row.lifecycle_state) !== "failed" && READ_TOOLS.has(String(body.name ?? ""))) {
          const readPath = resolvePath(body.input?.file_path ?? body.input?.path ?? body.input?.Path, cwd);
          if (readPath) reads.push({ sessionId: rec.session_id, at: observedAt, path: readPath });
          continue;
        }

        if (row.kind === "approval") {
          const pending = row.lifecycle_state === "pending" || (!body.resolution && row.lifecycle_state !== "resolved" && row.lifecycle_state !== "cancelled");
          if (pending) asks = true;
          continue;
        }

        if (row.kind === "question") {
          const pending = row.lifecycle_state === "pending" || (!body.resolution && row.lifecycle_state !== "resolved" && row.lifecycle_state !== "cancelled");
          if (pending) asksInput = true;
          continue;
        }
      }

      const count = (kind: Item["kind"]) => items.filter((one) => one.kind === kind).length;
      const prompts = count("prompt");
      const answers = count("answer");
      if (prompts === 0 && answers === 0) continue;

      const updatedAt = Math.max(ms(parsed.updatedAt), ms(parsed.lastTurn?.at), lastAt, items[items.length - 1]?.at ?? 0);
      const startedAt = ms(parsed.createdAt) || items[0]?.at || updatedAt;
      const turnOpen = open || (parsed.lastTurn?.state === "open" && now - updatedAt < STALE_BUSY_MS);
      if (!turnOpen) closeLastAnswer();

      const firstPrompt = items.find((item) => item.kind === "prompt")?.text ?? "";
      const rawTitle = (typeof parsed.conversationName === "string" && parsed.conversationName.trim())
        || withoutPieces(typed(firstPrompt))
        || typed(firstPrompt)
        || "(제목 없음)";

      const session: Session = {
        id: rec.session_id,
        client: "orca",
        projectId: null,
        cwd,
        title: oneLine(rawTitle, 72),
        model: parsed.options?.model ?? parsed.provider ?? null,
        startedAt,
        updatedAt,
        origin: "user",
        parentId: null,
        activity: "idle",
        nowFile: null,
        recordPath: dbPath,
        counts: { prompts, answers, changes: count("change") },
      };

      transcripts.push({
        session,
        items,
        reads,
        open: turnOpen,
        asks: turnOpen && asks,
        asksInput: turnOpen && asksInput,
      });
    }
  } catch {
    return { transcripts: [], notes: skipped ? [`Orca 채팅 기록 ${skipped}건은 형식을 읽지 못했습니다.`] : [] };
  } finally {
    db.close();
  }

  return {
    transcripts,
    notes: skipped ? [`Orca 채팅 기록에서 모양을 알아보지 못한 세션 ${skipped}개는 뺐습니다.`] : [],
  };
}
