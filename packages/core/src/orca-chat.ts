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
import type { Item, Project, Read, Session } from "./model.ts";
import { orcaHome } from "./orca.ts";
import { ms, oneLine, scratch, typed } from "./util.ts";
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

function workspacePathOf(record: any): string {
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
