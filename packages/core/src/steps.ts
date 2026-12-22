// The steps of a turn: the tools an agent ran between a request and its answer (a command, a file read, a search), as
// the client's own record tells them. The map and the talk are made of what was said and what was changed
// (snapshot.ts); a step is neither, so it is read apart, for the one session whose talk is open: how many steps each
// turn took goes with the talk, the steps of a turn when it is unfolded, and those of the turn under way while it is
// watched. A record that only grows (Claude Code's, Codex's) is read on from where it was read to, so that a session
// of many megabytes can be asked about once a second.
import { open } from "node:fs/promises";
import { statSync } from "node:fs";
import { agyHome, agySteps, antigravityHome } from "./antigravity.ts";
import { typedIn } from "./claude.ts";
import { ownRecords } from "./codex.ts";
import { geminiSteps } from "./gemini.ts";
import type { Session, Step } from "./model.ts";
import { orcaSteps } from "./orca-chat.ts";
import { ms, oneLine, stepWords } from "./util.ts";

/** Steps by the turn they were taken in (Item.turnId). current: the turn that was begun last, whether or not a step was
 *  taken in it. */
export interface Steps { turns: Map<string, Step[]>; current: string | null }

/** One record file as far as it was read. at: the first byte that was not. */
interface Followed { ino: number; at: number; turns: Map<string, Step[]>; current: string | null; byId: Map<string, Step>; calls: Map<string, Step & { turn: string }>; busy: Promise<void> }
type Take = (kept: Followed, line: string) => void;

const CHUNK = 1 << 20;
/** The records followed, the one asked about last at the end. A screen has a few talks open at most. */
const followed = new Map<string, Followed>();
const KEEP = 12;

/** Read what was added to a record since it was last read. wanted: whether a line is worth taking apart (most of a
 *  record is what tools printed). A file that was made anew, or cut shorter, is read from its beginning. */
async function follow(path: string, wanted: (line: Buffer) => boolean, take: Take): Promise<Followed | null> {
  let stat;
  try {
    stat = statSync(path);
  } catch {
    return null;
  }
  let kept = followed.get(path);
  if (!kept || kept.ino !== stat.ino || stat.size < kept.at) kept = { ino: stat.ino, at: 0, turns: new Map(), current: null, byId: new Map(), calls: new Map(), busy: Promise.resolve() };
  followed.delete(path);
  followed.set(path, kept);
  for (const old of followed.keys()) {
    if (followed.size <= KEEP) break;
    followed.delete(old);
  }
  const mine = kept;
  // (two who ask at once: the second goes on from where the first came to)
  mine.busy = mine.busy.then(async () => {
    const file = await open(path, "r").catch(() => null);
    if (!file) return;
    try {
      let parts: Buffer[] = []; // the line being gathered, when it is longer than a chunk
      let from = mine.at;
      for (;;) {
        const room = Buffer.allocUnsafe(CHUNK);
        const { bytesRead } = await file.read(room, 0, CHUNK, from);
        if (!bytesRead) break;
        const got = room.subarray(0, bytesRead);
        let start = 0;
        for (let end = got.indexOf(10); end !== -1; end = got.indexOf(10, start)) {
          const line = parts.length ? Buffer.concat([...parts, got.subarray(start, end)]) : got.subarray(start, end);
          parts = [];
          start = end + 1;
          mine.at = from + start; // (only whole lines are read: one still being written is read when it is whole)
          if (!wanted(line)) continue;
          try {
            take(mine, line.toString("utf8"));
          } catch { /* a line of another make */ }
        }
        if (start < bytesRead) parts.push(got.subarray(start));
        from += bytesRead;
      }
    } finally {
      await file.close();
    }
  }).catch(() => {});
  await mine.busy;
  return mine;
}

function put(kept: Followed, turn: string, step: Step): void {
  if (step.id && kept.byId.has(step.id)) return;
  if (step.id) kept.byId.set(step.id, step);
  const list = kept.turns.get(turn);
  if (list) list.push(step);
  else kept.turns.set(turn, [step]);
}

// ---------- Claude Code ----------

/** A step is written when the agent asks for the tool, before the tool has run; its result follows as a record of the
 *  user's. sidechain: the record is a subagent's own, whose lines all say so. */
const claudeTake = (sidechain: boolean): Take => (kept, line) => {
  const record = JSON.parse(line);
  if (record?.isSidechain && !sidechain) return;
  const content = record?.message?.content;
  if (record?.type === "assistant" && Array.isArray(content)) {
    for (const block of content) {
      if (block?.type !== "tool_use" || !kept.current) continue;
      put(kept, kept.current, { id: String(block.id ?? ""), name: String(block.name ?? "도구").slice(0, 40), what: stepWords(block.input), state: "running", at: ms(record.timestamp) });
    }
  } else if (record?.type === "user") {
    if (typedIn(record) && typeof record.uuid === "string") kept.current = record.uuid;
    for (const block of Array.isArray(content) ? content : []) {
      const step = block?.type === "tool_result" ? kept.byId.get(String(block.tool_use_id)) : undefined;
      if (step) step.state = block.is_error ? "failed" : "done";
    }
  }
};
const claudeWanted = (line: Buffer) => line.includes('"tool_use"') || line.includes('"type":"user"');

// ---------- Codex ----------

/** What Codex calls each kind of thing it did, and what of it says what it was about. Its words, its thoughts and the
 *  requests are no steps. */
function codexStep(item: any): { name: string; what: string } | null {
  if (item?.type === "CommandExecution") {
    const command = Array.isArray(item.command) ? (item.command.length === 3 && /^-l?c$/.test(String(item.command[1])) ? item.command[2] : item.command.join(" ")) : item.command;
    return { name: "명령", what: oneLine(String(command ?? ""), 160) };
  }
  if (item?.type === "FileChange") return { name: "고치기", what: oneLine(Object.keys(item.changes ?? {}).join(", "), 160) };
  if (item?.type === "McpToolCall") return { name: String(item.tool ?? "도구").slice(0, 40), what: stepWords(item.arguments) };
  if (item?.type === "WebSearch" || (item?.type === "Extension" && String(item.kind).startsWith("web."))) return { name: "웹 검색", what: oneLine(String(item.query || item.action?.url || ""), 160) };
  if (item?.type === "Extension" || item?.type === "ImageView" || item?.type === "ImageGeneration") return { name: String(item.kind ?? item.type).slice(0, 40), what: stepWords(item) };
  return null;
}

/** What a call that has not come back is about. Codex runs its commands from a script it writes: the first command in it. */
function codexCall(payload: any): { name: string; what: string } {
  const given = typeof payload.input === "string" ? payload.input : typeof payload.arguments === "string" ? payload.arguments : "";
  const command = /\bcmd:\s*("(?:[^"\\]|\\.)*")/.exec(given);
  let what = "";
  try {
    what = command ? String(JSON.parse(command[1])) : stepWords(JSON.parse(given));
  } catch {
    what = given;
  }
  return { name: payload.name === "exec" ? "명령" : String(payload.name ?? "도구").slice(0, 40), what: oneLine(what, 160) };
}

/** Codex writes a thing it did once it is done. What it is at is known by the call that brought it about: it is
 *  written when it is made, and again when it comes back. */
const codexTake: Take = (kept, line) => {
  const record = JSON.parse(line);
  const payload = record?.payload ?? {};
  if (payload.type === "task_started") {
    kept.calls.clear();
    if (typeof payload.turn_id === "string") kept.current = payload.turn_id;
  } else if (payload.type === "task_complete" || payload.type === "turn_aborted") {
    kept.calls.clear();
  } else if (payload.type === "item_completed") {
    const turn = typeof payload.turn_id === "string" ? payload.turn_id : kept.current;
    const said = codexStep(payload.item);
    if (!turn) return;
    kept.current = turn;
    if (said) put(kept, turn, { id: String(payload.item.id ?? ""), ...said, state: payload.item.status === "failed" || payload.item.status === "declined" ? "failed" : "done", at: typeof payload.completed_at_ms === "number" ? payload.completed_at_ms : ms(record.timestamp) });
  } else if (record?.type === "response_item" && (payload.type === "custom_tool_call" || payload.type === "function_call")) {
    const turn = payload.internal_chat_message_metadata_passthrough?.turn_id ?? kept.current;
    if (typeof turn === "string") kept.calls.set(String(payload.call_id), { id: String(payload.call_id), ...codexCall(payload), state: "running", at: ms(record.timestamp), turn });
  } else if (record?.type === "response_item" && (payload.type === "custom_tool_call_output" || payload.type === "function_call_output")) {
    kept.calls.delete(String(payload.call_id));
  }
};
const codexWanted = (line: Buffer) => {
  const head = line.subarray(0, 400);
  return head.includes('"item_completed"') || head.includes("_tool_call") || head.includes('"function_call') || head.includes('"task_') || head.includes('"turn_aborted"');
};

// ---------- any session ----------

const NONE: Steps = { turns: new Map(), current: null };

/** The steps of a session, by its turns. */
export async function readSteps(session: Pick<Session, "id" | "client" | "origin" | "recordPath">): Promise<Steps> {
  const path = session.recordPath;
  if (session.client === "orca") return orcaSteps(session.id);
  if (!path) return NONE;
  if (session.client === "gemini") return geminiSteps(path);
  if (session.client === "antigravity") return agySteps(session.id, antigravityHome());
  if (session.client === "agy") return agySteps(session.id, agyHome());
  if (session.client === "claude") return (await follow(path, claudeWanted, claudeTake(session.origin === "subagent"))) ?? NONE;
  // a Codex thread's talk may lie in several files, the oldest first
  const turns = new Map<string, Step[]>();
  let current: string | null = null;
  for (const one of (await ownRecords(session.id, path)).reverse()) {
    const kept = await follow(one, codexWanted, codexTake);
    if (!kept) continue;
    current = kept.current ?? current;
    for (const [turn, list] of kept.turns) turns.set(turn, [...(turns.get(turn) ?? []), ...list]);
    for (const { turn, ...call } of kept.calls.values()) turns.set(turn, [...(turns.get(turn) ?? []), call]);
  }
  return { turns, current };
}

/** The steps of one turn. going: the turn is under way. Of a turn that is over, a step whose end was not written down
 *  was cut off with it. */
export function stepsIn(steps: Steps, turn: string, going: boolean): Step[] {
  const list = steps.turns.get(turn) ?? [];
  return going ? list : list.map((step) => (step.state === "running" ? { ...step, state: "cut" as const } : step));
}

/** How many steps each turn took, and how many of them failed: [steps, failed]. The turn under way is left out: its
 *  steps are told as they come (doingOf). */
export function countSteps(steps: Steps, running: boolean): Record<string, [number, number]> {
  const out: Record<string, [number, number]> = {};
  for (const [turn, list] of steps.turns) {
    if (!list.length || (running && turn === steps.current)) continue;
    out[turn] = [list.length, list.filter((step) => step.state === "failed").length];
  }
  return out;
}

/** What a session at work is doing, as its own record tells it: the last steps of its turn, and how many there were. */
export function doingOf(steps: Steps, most: number): { at: number; steps: Step[]; count: number; said: string } | null {
  const list = steps.current ? steps.turns.get(steps.current) ?? [] : [];
  if (!list.length) return null;
  const last = list.slice(-Math.max(1, Math.min(80, Math.floor(most))));
  return { at: last.at(-1)!.at, steps: last, count: list.length, said: "" };
}
