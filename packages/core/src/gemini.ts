// Read Gemini CLI's project registry and native JSON and JSONL chat records.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, type Dirent } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { HOME } from "./home.ts";
import { PIECE_MARK, withoutPieces } from "./links.ts";
import type { Item, Project, Read, Session, Step } from "./model.ts";
import { geminiReads } from "./reads.ts";
import { ms, oneLine, stepWords } from "./util.ts";
import { ofProject, reachOf } from "./worktrees.ts";

export function geminiHome(): string {
  return process.env.CONTEXT_FLOW_GEMINI_HOME || join(process.env.GEMINI_CLI_HOME || HOME, ".gemini");
}

const projectHash = (root: string) => createHash("sha256").update(root).digest("hex");
export const geminiRecordName = (name: string) => /^session-.+\.jsonl?$/.test(name);

function entries(dir: string): Dirent[] {
  try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}

function read(path: string): string {
  try { return readFileSync(path, "utf8"); } catch { return ""; }
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function json(text: string): Record<string, unknown> | undefined {
  try { return object(JSON.parse(text)); } catch { return undefined; }
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function string(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Gemini CLI 0.72 appends message versions, metadata updates, and history edits to JSONL. */
function conversation(raw: string, path: string): Record<string, unknown> | undefined {
  if (!path.endsWith(".jsonl")) return json(raw);
  let header: Record<string, unknown> | undefined;
  const messages = new Map<string, Record<string, unknown>>();
  const put = (rows: unknown[]) => {
    for (const row of rows) {
      const message = object(row);
      if (message && typeof message.id === "string") messages.set(message.id, message);
    }
  };
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    const row = json(line);
    if (!row) continue; // a file being written can end in an incomplete line
    const patch = object(row.$patch);
    const metadata = object(row.$set);
    if (typeof row.$rewindTo === "string") {
      let remove = !messages.has(row.$rewindTo);
      for (const id of messages.keys()) {
        if (id === row.$rewindTo) remove = true;
        if (remove) messages.delete(id);
      }
    } else if (patch) {
      for (const update of [patch, ...list(patch.updates)].map(object)) {
        if (typeof update?.id !== "string" || !Object.hasOwn(update, "content")) continue;
        const before = messages.get(update.id);
        if (before) messages.set(update.id, { ...before, content: update.content });
      }
      // A tool-result patch changes the response payload; the recorded status and display diff stay the same.
      for (const id of list(patch.removeIds)) if (typeof id === "string") messages.delete(id);
      for (const id of list(patch.orderIds)) {
        if (typeof id !== "string") continue;
        const message = messages.get(id);
        if (!message) continue;
        messages.delete(id);
        messages.set(id, message);
      }
    } else if (metadata) {
      if (header) header = { ...header, ...metadata };
      if (Array.isArray(metadata.messages)) {
        messages.clear();
        put(metadata.messages);
      }
    } else if (typeof row.id === "string") {
      put([row]);
    } else if (typeof row.sessionId === "string" && typeof row.projectHash === "string") {
      header = { ...header, ...row };
      put(list(row.messages));
    }
  }
  return header && { ...header, messages: [...messages.values()] };
}

/** A slug is never guessed from a basename. The CLI's ownership marker takes precedence over its registry. */
function chatFolders(home: string, roots: string[] = []): { cwd: string; chats: string }[] {
  const registered = new Map<string, string | null>();
  for (const [root, slug] of Object.entries(object(json(read(join(home, "projects.json")))?.projects) ?? {})) {
    if (isAbsolute(root) && typeof slug === "string") registered.set(slug, registered.has(slug) ? null : root);
  }
  const hashes = new Map([...roots, ...[...registered.values()].filter((root): root is string => root !== null)].map((root) => [projectHash(root), root]));
  const folders: { cwd: string; chats: string }[] = [];
  const tmp = join(home, "tmp");
  for (const entry of entries(tmp)) {
    if (!entry.isDirectory()) continue;
    const dir = join(tmp, entry.name);
    const root = read(join(dir, ".project_root")).trim() || registered.get(entry.name) || hashes.get(entry.name);
    if (root && isAbsolute(root)) folders.push({ cwd: resolve(root), chats: join(dir, "chats") });
  }
  return folders;
}

function records(dir: string): string[] {
  return entries(dir).filter((entry) => entry.isFile() && geminiRecordName(entry.name)).map((entry) => join(dir, entry.name));
}

export function geminiFolders(home = geminiHome()): Map<string, number> {
  const roots = new Map<string, number>();
  for (const { cwd, chats } of chatFolders(home)) {
    for (const path of records(chats)) {
      const { transcript } = transcriptAt(path, cwd);
      if (transcript) roots.set(cwd, Math.max(roots.get(cwd) ?? 0, transcript.session.updatedAt));
    }
  }
  return roots;
}

function contentText(value: unknown): string {
  return (Array.isArray(value) ? value : [value]).map((part) => {
    const item = object(part);
    return typeof part === "string" ? part : item?.thought === true ? "" : string(item?.text);
  }).filter(Boolean).join("\n").trim();
}

// What a BeforeAgent hook put with a prompt is a text part of the prompt's own: <hook_context>…</hook_context>, with
// the hook's < and > written as &lt; and &gt; (Gemini CLI 0.72). The prompt as typed is in displayContent.
const HOOK_OPEN = "<hook_context>";
const HOOK_CLOSE = "</hook_context>";
const hooked = (part: unknown) => string(object(part)?.text).startsWith(HOOK_OPEN);

/** The pieces a hook put with a prompt, as the hook wrote them. */
function hookContext(parts: unknown[]): string {
  return parts.filter(hooked).map((part) => {
    const wrapped = string(object(part)?.text);
    return wrapped.slice(HOOK_OPEN.length, wrapped.endsWith(HOOK_CLOSE) ? -HOOK_CLOSE.length : undefined).replaceAll("&lt;", "<").replaceAll("&gt;", ">");
  }).filter((text) => text.includes(PIECE_MARK)).join("\n\n");
}

type Change = Pick<Item, "path" | "text" | "operation">;

function fileChange(call: Record<string, unknown>, cwd: string): Change | undefined {
  if (call.status !== "success" || (call.name !== "write_file" && call.name !== "replace")) return;
  const display = object(call.resultDisplay);
  const args = object(call.args);
  const path = string(display?.filePath) || string(args?.file_path);
  if (!path) return;
  // replace uses a short "Created …" display for creation and a structured diff for updates.
  const created = display?.isNewFile === true || (call.name === "replace" && string(call.resultDisplay).startsWith("Created "));
  const operation = created ? "create" : display?.isNewFile === false ? "edit" : undefined;
  const diff = string(display?.fileDiff);
  const body = string(display?.newContent ?? args?.content ?? args?.new_string);
  const text = diff || (created ? body.split(/\r?\n/).map((line) => "+" + line).join("\n") : body);
  return { path: resolve(cwd, path), text, ...(operation && { operation }) };
}

interface Transcript { session: Session; items: Item[]; open: boolean; reads: Read[] }

function parse(doc: Record<string, unknown>, cwd: string, path: string, mtime: number): Transcript | undefined {
  const id = string(doc.sessionId);
  if (!id || !Array.isArray(doc.messages)) return;
  const items: Item[] = [];
  const reads: Read[] = [];
  let turnId: string | null = null;
  let model: string | null = null;
  let open = false;
  const startedAt = ms(doc.startTime) || mtime;
  let updatedAt = ms(doc.lastUpdated) || startedAt;
  for (const raw of doc.messages) {
    const message = object(raw);
    const key = string(message?.id);
    if (!message || !key) continue;
    const at = ms(message.timestamp) || startedAt;
    updatedAt = Math.max(updatedAt, at);
    const push = (part: string, kind: Item["kind"], text: string, time = at, more: Partial<Item> = {}) => {
      items.push({ id: id + ":" + key + ":" + part, sessionId: id, turnId, kind, at: time, text, ...more });
    };
    if (message.type === "user") {
      const parts = Array.isArray(message.content) ? message.content : [message.content];
      const sent = contentText(parts.filter((part) => !hooked(part)));
      if (sent.startsWith("<session_context>")) continue; // what Gemini CLI 0.72 tells the model first, before anything is said
      turnId = key;
      open = true;
      const text = contentText(message.displayContent) || sent;
      const added = hookContext(parts);
      if (text) push("prompt", "prompt", text, at, added ? { added } : {});
    } else if (message.type === "gemini") {
      model = string(message.model) || model;
      const calls = list(message.toolCalls);
      const text = contentText(message.content);
      if (text) push("answer", "answer", text, at, calls.length ? {} : { final: true });
      for (const rawCall of calls) {
        const call = object(rawCall);
        const callId = string(call?.id);
        const change = call && fileChange(call, cwd);
        if (callId && change) push("change:" + callId, "change", change.text, ms(call?.timestamp) || at, change);
        for (const file of geminiReads(string(call?.name), call?.args, cwd)) reads.push({ sessionId: id, at: ms(call?.timestamp) || at, path: file });
      }
      if (calls.length) open = true;
      else if (text) open = false;
    } else if (message.type === "error") {
      open = false;
    }
  }
  if (!items.length) return;
  const prompt = items.find((item) => item.kind === "prompt")?.text ?? "";
  return {
    session: {
      id, client: "gemini", projectId: null, cwd,
      title: oneLine(string(doc.summary) || withoutPieces(prompt) || "(지시 없음)", 80),
      model, startedAt, updatedAt, origin: doc.kind === "subagent" ? "subagent" : "user", parentId: null,
      activity: "idle", nowFile: null, recordPath: path,
      counts: { prompts: items.filter((item) => item.kind === "prompt").length, answers: items.filter((item) => item.kind === "answer").length, changes: items.filter((item) => item.kind === "change").length },
    },
    items, open, reads,
  };
}

/** The steps of a conversation (the tools it called), by the turn they were taken in, as parse names the turns. */
export function geminiSteps(path: string): { turns: Map<string, Step[]>; current: string | null } {
  const turns = new Map<string, Step[]>();
  let current: string | null = null;
  try {
    const doc = conversation(read(path), path);
    for (const raw of list(doc?.messages)) {
      const message = object(raw);
      const key = string(message?.id);
      if (!message || !key) continue;
      if (message.type === "user") {
        const parts = Array.isArray(message.content) ? message.content : [message.content];
        if (!contentText(parts.filter((part) => !hooked(part))).startsWith("<session_context>")) current = key;
      } else if (message.type === "gemini" && current) {
        for (const rawCall of list(message.toolCalls)) {
          const call = object(rawCall);
          if (!call) continue;
          const state: Step["state"] = call.status === "success" ? "done" : call.status === "error" ? "failed" : call.status === "cancelled" ? "cut" : "running";
          const made: Step = { id: string(call.id), name: (string(call.displayName) || string(call.name) || "도구").slice(0, 40), what: stepWords(call.args), state, at: ms(call.timestamp) || ms(message.timestamp) };
          turns.set(current, [...(turns.get(current) ?? []), made]);
        }
      }
    }
  } catch { /* gone, or being written */ }
  return { turns, current };
}

// Gemini rewrites its JSON file, including on rewind. Item IDs come from the record, rather than positions.
const cache = new Map<string, { version: string; transcript?: Transcript }>();

function transcriptAt(path: string, cwd: string): { transcript?: Transcript; unread?: boolean } {
  try {
    const stat = statSync(path);
    const version = [cwd, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join("\n");
    const cached = cache.get(path);
    if (cached?.version === version) return cached;
    const doc = conversation(read(path), path);
    if (!doc || typeof doc.sessionId !== "string" || !Array.isArray(doc.messages)) return { unread: true };
    if (doc.projectHash && doc.projectHash !== projectHash(cwd)) return { unread: true };
    const current = { version, transcript: parse(doc, cwd, path, stat.mtimeMs) };
    if (cache.size >= 2048) cache.clear();
    cache.set(path, current);
    return current;
  } catch { return { unread: true }; }
}

export function readGeminiSessions(project: Project, home = geminiHome()): { transcripts: Transcript[]; notes: string[] } {
  const found = new Map<string, Transcript>();
  let unread = 0;
  for (const { cwd, chats } of chatFolders(home, reachOf(project))) {
    if (!ofProject(cwd, project)) continue;
    for (const path of records(chats)) {
      const { transcript, unread: failed } = transcriptAt(path, cwd);
      if (failed) unread += 1;
      if (!transcript) continue;
      const before = found.get(transcript.session.id);
      if (!before || transcript.session.updatedAt > before.session.updatedAt) found.set(transcript.session.id, transcript);
    }
  }
  return { transcripts: [...found.values()], notes: unread ? ["기록 파일을 읽지 못한 Gemini CLI 세션 " + unread + "개는 뺐습니다."] : [] };
}
