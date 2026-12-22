// Reads what the Gemini desktop app's Code Mode (Antigravity) keeps of its conversations. Read-only.
//   ~/.gemini/antigravity/conversation_summaries.db   one row a conversation: its title, folders, status and times
//   ~/.gemini/antigravity/conversations/<id>.db       one row a step, its contents protobuf-encoded
// The CLI that comes with the app (agy) keeps its own conversations the same way in ~/.gemini/antigravity-cli. Its list
// also has rows for the app's conversations, whose steps are not there: a conversation is read where its steps are.
// The app does not show the CLI's conversations, and the CLI cannot carry on the app's: they are two clients here.
// There is no published schema for the steps. The field numbers below were read off the records of Gemini.app
// 1.150.3 (see docs/USAGE.md); a step whose shape is not this one is passed over and counted in a note. Older
// conversations are kept as encrypted <id>.pb files, and are only counted.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { geminiHome } from "./gemini.ts";
import { PIECE_MARK, withoutPieces } from "./links.ts";
import type { Item, Project, Session, Step } from "./model.ts";
import { ms, oneLine, stepWords } from "./util.ts";
import { ofProject } from "./worktrees.ts";

export function antigravityHome(): string {
  return process.env.CONTEXT_FLOW_ANTIGRAVITY_HOME || join(geminiHome(), "antigravity");
}

export function agyHome(): string {
  return process.env.CONTEXT_FLOW_AGY_HOME || join(geminiHome(), "antigravity-cli");
}

/** The two clients whose conversations are kept in this form, and what each is called in a note. */
export type AntigravityClient = "antigravity" | "agy";
const NAME: Record<AntigravityClient, string> = { antigravity: "Gemini 앱", agy: "agy CLI" };

// ---------- protobuf, as far as the records need ----------

type Field = { number: number; value: number | Uint8Array };

function fieldsOf(bytes: Uint8Array): Field[] {
  const fields: Field[] = [];
  let at = 0;
  const varint = () => {
    let value = 0;
    let shift = 0;
    for (;;) {
      if (at >= bytes.length) throw new Error("truncated");
      const byte = bytes[at++];
      value += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) return value;
      shift += 7;
    }
  };
  while (at < bytes.length) {
    const key = varint();
    const number = Math.floor(key / 8);
    const wire = key % 8;
    if (wire === 0) fields.push({ number, value: varint() });
    else if (wire === 2) {
      const length = varint();
      if (at + length > bytes.length) throw new Error("truncated");
      fields.push({ number, value: bytes.subarray(at, at + length) });
      at += length;
    } else if (wire === 1) at += 8;
    else if (wire === 5) at += 4;
    else throw new Error("unknown wire type " + wire);
  }
  return fields;
}

/** The first field at the end of a path of field numbers, or undefined. */
function pick(bytes: Uint8Array | undefined, ...path: number[]): number | Uint8Array | undefined {
  let here: number | Uint8Array | undefined = bytes;
  for (const number of path) {
    if (!(here instanceof Uint8Array)) return undefined;
    here = fieldsOf(here).find((field) => field.number === number)?.value;
  }
  return here;
}

/** Every field of one number at the end of a path. */
function every(bytes: Uint8Array | undefined, path: number[], number: number): (number | Uint8Array)[] {
  const parent = path.length ? pick(bytes, ...path) : bytes;
  return parent instanceof Uint8Array ? fieldsOf(parent).filter((field) => field.number === number).map((field) => field.value) : [];
}

const decoder = new TextDecoder();
const text = (value: number | Uint8Array | undefined) => (value instanceof Uint8Array ? decoder.decode(value) : "");
const whole = (value: number | Uint8Array | undefined) => (typeof value === "number" ? value : undefined);

// ---------- what the steps are ----------

/** CortexStepType and CortexStepStatus values seen in the records. A user input says what was typed in 19.2; a planner
 *  response says its words in 20.1 and the tool calls it makes in 20.7; a system message a hook put in the conversation
 *  (PreInvocation, right after the user input it went with) says it in 114.1; a tool call's result is in 140.2.6.
 *  A tool call that waits to be allowed is asked (9) until it is answered: then it is done (3), or failed (7) when it
 *  was refused. One left asked by a client that died stays so, until its conversation is opened again (then it is 6). */
const STEP = { userInput: 14, plannerResponse: 15, systemMessage: 101, toolCall: 132 } as const;
const STATUS = { done: 3, asked: 9 } as const;
/** How a call came out: done, called off, or failed (a refusal is told so too). Any other is under way. */
const AGY_STATE: Record<number, Step["state"]> = { 3: "done", 6: "cut", 7: "failed" };
/** FileEdit: kind 1 made the file, 3 changed it; each line of its diff says 1 inserted, 2 deleted, 3 unchanged. */
const FILE_EDIT = "type.googleapis.com/exa.cortex.core.tools.FileEdit";
const LINE_SIGN: Record<number, string> = { 1: "+", 2: "-", 3: " " };

/** When a step was made: its metadata's first timestamp (seconds and nanoseconds). */
function stepTime(payload: Uint8Array): number {
  const seconds = whole(pick(payload, 5, 1, 1)) ?? 0;
  const nanos = whole(pick(payload, 5, 1, 2)) ?? 0;
  return seconds * 1000 + Math.floor(nanos / 1e6);
}

/** A file a tool call changed, from its FileEdit result: the path, a diff of the change, and whether it made the file. */
function fileEdit(payload: Uint8Array): Pick<Item, "path" | "text" | "operation"> | undefined {
  const result = every(payload, [140, 2], 6).find((one) => text(pick(one as Uint8Array, 1)) === FILE_EDIT);
  const edit = result instanceof Uint8Array ? pick(result, 2) : undefined;
  if (!(edit instanceof Uint8Array)) return undefined;
  const path = text(pick(edit, 2));
  if (!path) return undefined;
  const kind = whole(pick(edit, 1));
  const lines = every(edit, [3], 3).flatMap((hunk) => every(hunk as Uint8Array, [], 3));
  const diff = lines.map((line) => (LINE_SIGN[whole(pick(line as Uint8Array, 2)) ?? 0] ?? " ") + text(pick(line as Uint8Array, 1))).join("\n");
  return { path, text: diff, ...(kind === 1 ? { operation: "create" as const } : kind === 3 ? { operation: "edit" as const } : {}) };
}

// ---------- the conversations ----------

/** running: the conversation is at work. idle: it is said to be done with its turn; a turn whose last call of a tool
 *  was refused ends with no answer after it, and the steps alone would leave that turn open. */
interface Summary { id: string; title: string; folders: string[]; updatedAt: number; running: boolean; idle: boolean }

function summaries(home: string): Summary[] {
  const path = join(home, "conversation_summaries.db");
  if (!existsSync(path)) return [];
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const rows = db.prepare("select conversation_id, title, workspace_uris, last_modified_time, status, not_fully_idle from conversation_summaries where nesting_depth = 0").all() as Record<string, unknown>[];
    return rows.map((row) => {
      let folders: string[] = [];
      try {
        folders = (JSON.parse(String(row.workspace_uris ?? "[]")) as unknown[]).filter((one): one is string => typeof one === "string" && one.startsWith("file://")).map((one) => decodeURIComponent(new URL(one).pathname));
      } catch { /* no folders */ }
      const status = String(row.status ?? "");
      const running = status === "CASCADE_RUN_STATUS_RUNNING" || status === "CASCADE_RUN_STATUS_BUSY" || Number(row.not_fully_idle) === 1;
      return { id: String(row.conversation_id), title: String(row.title ?? ""), folders, updatedAt: ms(String(row.last_modified_time ?? "").replace(" ", "T")), running, idle: !running && status === "CASCADE_RUN_STATUS_IDLE" };
    });
  } catch {
    return [];
  } finally {
    db?.close();
  }
}

/** The folders a conversation worked in, as its client's list of conversations says. */
export function conversationFolders(id: string, home: string): string[] {
  return summaries(home).find((one) => one.id === id)?.folders ?? [];
}

/** open: its last turn was begun and not ended. listed: its client's own list says it is at work. asks: a tool call of
 *  its last turn waits to be allowed. Both are as the client left them: one that died while at work, or while it
 *  waited, left them standing (live.ts tells the two apart). */
export interface AntigravityTranscript { session: Session; items: Item[]; open: boolean; listed: boolean; asks: boolean }

/** The model the conversation's last turn ran on: each turn's executor metadata names it (in 10.1.28). */
function lastModel(db: DatabaseSync): string | null {
  try {
    const row = db.prepare("select data from executor_metadata order by idx desc limit 1").get() as { data: Uint8Array | null } | undefined;
    return text(pick(row?.data ?? undefined, 10, 1, 28)) || null;
  } catch {
    return null; // no such table, or another shape
  }
}

/** One conversation's steps. Its item ids are the steps' own ids: a step undone in the app is taken out of the record and
 *  its place is used again, so a place does not name a step for good. */
function readConversation(home: string, summary: Summary, cwd: string, client: AntigravityClient): { transcript?: AntigravityTranscript; skipped: number } {
  const path = join(home, "conversations", summary.id + ".db");
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const rows = db.prepare("select idx, step_type, status, step_payload from steps order by idx").all() as { idx: number; step_type: number; status: number; step_payload: Uint8Array | null }[];
    const items: Item[] = [];
    let turnId: string | null = null;
    let open = false;
    let asks = false;
    let skipped = 0;
    let first = 0;
    for (const row of rows) {
      if (row.step_type === STEP.toolCall && row.status === STATUS.asked) asks = true;
      if (!row.step_payload) continue;
      try {
        const payload = row.step_payload;
        const stepId = text(pick(payload, 5, 35)) || summary.id + "-" + row.idx;
        const at = stepTime(payload) || summary.updatedAt;
        first ||= at;
        const push = (kind: Item["kind"], body: string, more: Partial<Item> = {}) => items.push({ id: summary.id + ":" + stepId, sessionId: summary.id, turnId, kind, at, text: body, ...more });
        if (row.step_type === STEP.userInput) {
          turnId = stepId;
          open = true;
          asks = false;
          const said = text(pick(payload, 19, 2)) || text(pick(payload, 19, 3, 1));
          if (said) push("prompt", said);
        } else if (row.step_type === STEP.plannerResponse) {
          // a response that calls no tool ends its turn
          const said = text(pick(payload, 20, 1)).trim();
          const calls = every(payload, [20], 7).length;
          if (said) push("answer", said, calls ? {} : { final: true });
          if (!calls) open = false;
        } else if (row.step_type === STEP.systemMessage) {
          const said = text(pick(payload, 114, 1));
          const prompt = items.findLast((item) => item.kind === "prompt");
          if (prompt?.turnId === turnId && said.includes(PIECE_MARK)) prompt.added = prompt.added ? prompt.added + "\n\n" + said : said;
        } else if (row.step_type === STEP.toolCall && row.status === STATUS.done) {
          const change = fileEdit(payload);
          if (change) push("change", change.text, change);
        }
      } catch {
        skipped += 1;
      }
    }
    if (!items.length) return { skipped };
    const prompt = items.find((item) => item.kind === "prompt")?.text ?? "";
    const count = (kind: Item["kind"]) => items.filter((item) => item.kind === kind).length;
    const session: Session = {
      id: summary.id, client, projectId: null, cwd,
      title: oneLine(summary.title || withoutPieces(prompt) || "(지시 없음)", 80),
      model: lastModel(db), startedAt: first || summary.updatedAt, updatedAt: Math.max(summary.updatedAt, items.at(-1)!.at),
      origin: "user", parentId: null, activity: "idle", nowFile: null, recordPath: path,
      counts: { prompts: count("prompt"), answers: count("answer"), changes: count("change") },
    };
    return { transcript: { session, items, open: summary.running || (open && !summary.idle), listed: summary.running, asks }, skipped };
  } catch {
    return { skipped: 0 };
  } finally {
    db?.close();
  }
}

/** The steps of a conversation (the tools it called), by the turn they were taken in: the turn is known by its user
 *  input, as in readConversation. A call says what was called in 5.4: its name in 5.4.2, what it was given in 5.4.3. */
export function agySteps(id: string, home: string): { turns: Map<string, Step[]>; current: string | null } {
  const turns = new Map<string, Step[]>();
  let current: string | null = null;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(join(home, "conversations", id + ".db"), { readOnly: true });
    for (const row of db.prepare("select idx, step_type, status, step_payload from steps where step_type in (?, ?) order by idx").iterate(STEP.userInput, STEP.toolCall) as Iterable<{ idx: number; step_type: number; status: number; step_payload: Uint8Array | null }>) {
      if (!row.step_payload) continue;
      try {
        const own = text(pick(row.step_payload, 5, 35)) || id + "-" + row.idx;
        if (row.step_type === STEP.userInput) {
          current = own;
          continue;
        }
        if (!current) continue;
        let given: unknown = text(pick(row.step_payload, 5, 4, 3));
        try {
          given = JSON.parse(given as string);
        } catch { /* it was given words */ }
        const step: Step = { id: own, name: text(pick(row.step_payload, 5, 4, 2)).slice(0, 40) || "도구", what: stepWords(given), state: AGY_STATE[row.status] ?? "running", at: stepTime(row.step_payload) };
        const list = turns.get(current);
        if (list) list.push(step);
        else turns.set(current, [step]);
      } catch { /* a step of another make */ }
    }
  } catch { /* gone, or busy */ } finally {
    db?.close();
  }
  return { turns, current };
}

/** Whether a conversation of the list is kept here, as steps or in the old encrypted form. */
const kept = (home: string, summary: Summary, form: ".db" | ".pb") => existsSync(join(home, "conversations", summary.id + form));

/** The conversations whose folder lies in the project, with what was said in them and what they changed. */
export function readAntigravitySessions(project: Project, home = antigravityHome(), client: AntigravityClient = "antigravity"): { transcripts: AntigravityTranscript[]; notes: string[] } {
  const transcripts: AntigravityTranscript[] = [];
  let unread = 0;
  let skipped = 0;
  for (const summary of summaries(home)) {
    const cwd = summary.folders.find((folder) => ofProject(folder, project));
    if (!cwd) continue;
    if (!kept(home, summary, ".db")) {
      if (kept(home, summary, ".pb")) unread += 1;
      continue;
    }
    const read = readConversation(home, summary, cwd, client);
    skipped += read.skipped;
    if (read.transcript) transcripts.push(read.transcript);
  }
  const notes: string[] = [];
  if (unread) notes.push(NAME[client] + " 대화 " + unread + "개는 기록이 암호화된 예전 형식이라 읽지 못했습니다.");
  if (skipped) notes.push(NAME[client] + " 기록에서 모양을 알아보지 못한 단계 " + skipped + "개는 뺐습니다.");
  return { transcripts, notes };
}

/** Every folder a conversation kept here worked in, and when it was worked in last: for projects found from folders. */
export function antigravityFolders(home = antigravityHome()): Map<string, number> {
  const found = new Map<string, number>();
  for (const summary of summaries(home)) {
    if (!kept(home, summary, ".db") && !kept(home, summary, ".pb")) continue;
    for (const folder of summary.folders) found.set(folder, Math.max(found.get(folder) ?? 0, summary.updatedAt));
  }
  return found;
}
