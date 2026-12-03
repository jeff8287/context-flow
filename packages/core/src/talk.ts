// Carrying on a session's talk from this tool: one turn at a time, through the session's own client, so that the
// record, the model and the permissions stay the session's own. A new session is begun the same way, and runs like
// a session of the same client that is already in the project.
//   Codex: its app server, JSON-RPC over stdio (thread/resume or thread/start, then turn/start).
//   Claude Code: headless, stream-json in both directions (--resume, or --session-id for a new one).
//   agy CLI: the Agent Client Protocol over stdio (agy acp: session/load, then session/prompt). It carries on its own
//   conversations only; it is not begun or forked from here.
// All are turned into one stream of small events for the screen. A request for approval is passed to the screen
// and waits there; nothing is approved here.
// An agy CLI conversation can also be summarized, to be handed on to another session: on a copy of it, apart from
// everything of the person's, with every request for approval refused (summarize).
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { claudeLoginHelp, claudeMissing, findClaude } from "./claude-client.ts";
import type { Client, Session, StartingClient, TurnEvent } from "./model.ts";
import { starts, talks } from "./util.ts";

/** A session to be begun: by which client, in which folder, and like which session of that client (its model and
 *  what it may do without asking); with none to go by, the client's own defaults. */
export interface Fresh { client: StartingClient; cwd: string; like: Session | null }

/** What goes with a request besides its words. images: pictures, as files on this machine. dirs: folders the agent
 *  is let read without asking (the other files that were sent along lie there). model: the model to answer with,
 *  when it is not to be the session's own; the session goes on with it afterwards, as when it is changed in the client. */
export interface Along { images?: { path: string; type: string }[]; dirs?: string[]; model?: string }

/** Where a turn runs. id: the session's, or null for a Codex thread that is yet to be given one. fork: the session
 *  is to be begun as another one stood after one of its turns (from: that session; at: the last turn of it that is
 *  kept, as its client knows it). */
interface Where { id: string | null; fresh: boolean; cwd: string; recordPath: string | null; model: string | null; fork?: { from: string; at: string } }

export interface Turn {
  id: string;
  /** Empty while a new Codex thread has not been given its id yet. */
  sessionId: string;
  /** Everything so far, so that a screen that joins late can catch up. */
  events: TurnEvent[];
  done: boolean;
  endedAt: number;
  listen(hear: (event: TurnEvent) => void): () => void;
  /** Answer a request for approval. False when there is no such request waiting. */
  answer(id: string, allow: boolean): boolean;
  stop(): void;
}

interface Runner {
  answer(id: string, allow: boolean): boolean;
  stop(): void;
}
type Emit = (event: TurnEvent) => void;

const cut = (text: unknown, room: number) => { const flat = String(text ?? ""); return flat.length > room ? flat.slice(0, room) + "…" : flat; };
const tail = (text: string) => text.trim().split("\n").slice(-3).join(" ").slice(-300);

/** Whether a client could not be started because it is not there to start. */
const notThere = (error: Error) => (error as NodeJS.ErrnoException).code === "ENOENT";

/** The Codex the desktop app carries is the one that wrote its threads; the one on the PATH may be older. */
function codexBin(): string {
  const bundled = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex";
  return process.env.CONTEXT_FLOW_CODEX ?? (existsSync(bundled) ? bundled : "codex");
}

/** The agy CLI is carried by the Gemini desktop app. */
function agyBin(): string {
  return process.env.CONTEXT_FLOW_AGY ?? "/Applications/Gemini.app/Contents/Helpers/agy";
}

/** Whether a client can be started here: its program is where it is said to be, or in a folder on the PATH. */
export function canStart(client: Client): boolean {
  if (!talks(client)) return false;
  if (client === "claude") return Boolean(findClaude());
  const program = client === "codex" ? codexBin() : agyBin();
  if (program.includes("/")) return existsSync(program);
  return (process.env.PATH ?? "").split(delimiter).some((dir) => dir !== "" && existsSync(join(dir, program)));
}

/** What the thread's last turn ran with, read from its record, so that the next turn runs the same way. */
function lastTurnContext(recordPath: string | null): Record<string, any> {
  if (!recordPath || !existsSync(recordPath)) return {};
  const text = readFileSync(recordPath, "utf8");
  for (let at = text.lastIndexOf('"type":"turn_context"'); at !== -1; at = text.lastIndexOf('"type":"turn_context"', at - 1)) {
    const from = text.lastIndexOf("\n", at) + 1;
    const to = text.indexOf("\n", at);
    try {
      const row = JSON.parse(text.slice(from, to === -1 ? undefined : to));
      if (row?.type === "turn_context" && row.payload) return row.payload;
    } catch { /* the string was inside some other line: look further back */ }
    if (at === 0) break;
  }
  return {};
}

function runCodex(session: Where, prompt: string, along: Along, emit: Emit, named: (id: string) => void): Runner {
  const context = lastTurnContext(session.recordPath);
  let threadId = session.id;
  const child = spawn(codexBin(), ["app-server"], { cwd: session.cwd, stdio: ["pipe", "pipe", "pipe"] });
  const send = (message: unknown) => { if (child.stdin.writable) child.stdin.write(JSON.stringify(message) + "\n"); };
  const waiting = new Map<string, number | string>(); // our id for a request → the server's
  const labels = new Map<string, string>(); // an item's id → what it does, for the request that names only the item
  let turnId: string | null = null;
  let finished = false;
  let stopped = false;
  let stderr = "";
  let trouble = "";
  const finish = (ok: boolean, error?: string) => {
    if (finished) return;
    finished = true;
    emit({ t: "done", ok, ...(error ? { error } : {}) });
    child.kill();
  };
  child.stderr.on("data", (chunk) => { stderr = (stderr + String(chunk)).slice(-2000); });
  child.on("error", (error) => finish(false, notThere(error) ? "Codex를 찾지 못했습니다. 설치돼 있는지 봐 주세요. 실행 파일이 다른 곳에 있으면 CONTEXT_FLOW_CODEX로 알려 줍니다" : "Codex를 실행하지 못했습니다: " + error.message));
  child.on("exit", (code) => finish(false, stopped ? "멈췄습니다" : "Codex가 답을 끝내기 전에 닫혔습니다 (" + code + ") " + tail(stderr)));
  send({ id: 0, method: "initialize", params: { clientInfo: { name: "context-flow", title: "context flow", version: "0.0.1" } } });
  createInterface({ input: child.stdout }).on("line", (line) => {
    let message: any;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    const method = message.method as string | undefined;
    const params = message.params ?? {};
    if (message.id !== undefined && method) {
      // The server asks this client something. Only a request for approval is passed on; it waits for the person.
      if (!method.endsWith("requestApproval")) return send({ id: message.id, error: { code: -32601, message: "this client does not answer that" } });
      const id = randomUUID();
      waiting.set(id, message.id);
      const command = Array.isArray(params.command) ? params.command.join(" ") : params.command;
      const what = command ?? labels.get(params.itemId) ?? "";
      const title = method.includes("fileChange") ? "파일을 고쳐도 될까요?" : method.includes("commandExecution") ? "이 명령을 실행해도 될까요?" : "허용할까요?";
      emit({ t: "ask", id, title, detail: cut([what, params.reason].filter(Boolean).join("\n"), 1200) });
      return;
    }
    if (message.id !== undefined && message.error) {
      // Codex lets one process at a time write to a thread. A thread that the desktop app (or an editor) has opened is
      // held by it for as long as it keeps it loaded, and cannot be carried on from here.
      const why = String(message.error.message ?? JSON.stringify(message.error));
      if (message.id === 1 || message.id === 2) finish(false, why.includes("active writer") ? "이 스레드는 지금 Codex 데스크톱 앱(또는 편집기)이 열어 두고 있어 여기서 이어 쓸 수 없습니다. 그쪽에서 이어 쓰거나, 그쪽이 스레드를 놓은 뒤 다시 보내 주세요." : "Codex가 받아 주지 않았습니다: " + cut(why, 300));
      return;
    }
    if (message.id === 0) {
      send({ method: "initialized", params: {} });
      const sandbox = typeof context.sandbox_policy === "string" ? context.sandbox_policy : context.sandbox_policy?.type;
      const how = {
        ...(along.model ?? context.model ?? session.model ? { model: along.model ?? context.model ?? session.model } : {}),
        ...(context.approval_policy ? { approvalPolicy: context.approval_policy } : {}),
        ...(sandbox ? { sandbox } : {}),
        approvalsReviewer: "user", // requests come to the screen, whoever reviewed them before
      };
      // a new thread works in the folder it was asked for, not in the folder of the session it runs like
      if (session.fork) send({ id: 1, method: "thread/fork", params: { threadId: session.fork.from, lastTurnId: session.fork.at, cwd: context.cwd ?? session.cwd, ...how, excludeTurns: true } });
      else if (session.fresh) send({ id: 1, method: "thread/start", params: { cwd: session.cwd, ...how } });
      else send({ id: 1, method: "thread/resume", params: { threadId, cwd: context.cwd ?? session.cwd, ...how } });
    } else if (message.id === 1) {
      if (session.fresh) {
        threadId = typeof message.result?.thread?.id === "string" ? message.result.thread.id : null;
        if (!threadId) return finish(false, "Codex가 새 스레드를 만들지 못했습니다");
        named(threadId);
      }
      const pictures = (along.images ?? []).map((image) => ({ type: "localImage", path: image.path }));
      send({ id: 2, method: "turn/start", params: { threadId, input: [{ type: "text", text: prompt, text_elements: [] }, ...pictures], ...(along.model ? { model: along.model } : {}), ...(context.effort ? { effort: context.effort } : {}) } });
    } else if (message.id === 2) {
      turnId = message.result?.turn?.id ?? null;
      if (stopped) stop();
    } else if (method === "item/started") {
      const item = params.item ?? {};
      if (item.type === "agentMessage") emit({ t: "break" });
      else if (item.type === "commandExecution") {
        const label = cut(Array.isArray(item.command) ? item.command.join(" ") : item.command, 300);
        labels.set(item.id, label);
        emit({ t: "step", kind: "command", label });
      } else if (item.type === "fileChange") {
        const label = (item.changes ?? []).map((change: any) => within(change.path, session.cwd)).join(", ");
        // for the person who is asked to allow it: each file with the lines that go and the lines that come
        const whole = (item.changes ?? []).map((change: any) => within(change.path, session.cwd) + (typeof change.diff === "string" && change.diff.trim() ? "\n" + change.diff.trim() : "")).join("\n\n");
        labels.set(item.id, whole || label);
        emit({ t: "step", kind: "change", label: cut(label, 300) });
      } else if (item.type === "mcpToolCall") emit({ t: "step", kind: "tool", label: cut([item.server, item.tool].filter(Boolean).join(" · "), 200) });
      else if (item.type && !["userMessage", "reasoning", "hookPrompt"].includes(item.type)) emit({ t: "step", kind: "tool", label: String(item.type) });
    } else if (method === "item/agentMessage/delta") {
      if (typeof params.delta === "string") emit({ t: "text", d: params.delta });
    } else if (method === "error") {
      if (!params.willRetry) trouble = cut(params.error?.message ?? JSON.stringify(params), 300);
    } else if (method === "turn/completed") {
      const failed = params.turn?.error;
      if (stopped) finish(false, "멈췄습니다");
      else if (failed) finish(false, cut(failed.message ?? JSON.stringify(failed), 300));
      else if (params.turn?.status === "failed") finish(false, trouble || "턴이 실패했습니다");
      else finish(true);
    }
  });
  const stop = () => {
    stopped = true;
    if (turnId) send({ id: 9, method: "turn/interrupt", params: { threadId, turnId } });
    setTimeout(() => finish(false, "멈췄습니다"), turnId ? 2500 : 8000);
  };
  return {
    answer(id, allow) {
      const request = waiting.get(id);
      if (request === undefined) return false;
      waiting.delete(id);
      send({ id: request, result: { decision: allow ? "accept" : "decline" } });
      emit({ t: "answered", id, allow });
      return true;
    },
    stop,
  };
}

/** A path as it reads from the session's folder. */
const within = (path: unknown, cwd: string) => { const full = String(path ?? ""); return full.startsWith(cwd + "/") ? full.slice(cwd.length + 1) : full; };

/** A tool call of Claude Code, said in a line. */
function claudeStep(name: string, input: Record<string, any>, cwd: string): Extract<TurnEvent, { t: "step" }> {
  if (name === "Bash") return { t: "step", kind: "command", label: cut(input.command, 300) };
  if (["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(name)) return { t: "step", kind: "change", label: cut(within(input.file_path ?? input.notebook_path, cwd), 300) };
  const about = input.file_path ?? input.path ?? input.pattern ?? input.query ?? input.url ?? input.description ?? "";
  return { t: "step", kind: "tool", label: cut(name + (about ? " · " + within(about, cwd) : ""), 300) };
}

/** What a tool call of Claude Code would do, for the person who is asked to allow it: for a change, the lines that go and the lines that come. */
function claudeAsk(name: string, input: Record<string, any>, cwd: string): string {
  const lines = (sign: string, text: unknown) => String(text ?? "").split("\n").map((line) => sign + " " + line).join("\n");
  const path = within(input.file_path ?? input.notebook_path, cwd);
  if (name === "Edit") return path + "\n" + lines("-", input.old_string) + "\n" + lines("+", input.new_string);
  if (name === "MultiEdit") return path + "\n" + (input.edits ?? []).map((edit: any) => lines("-", edit.old_string) + "\n" + lines("+", edit.new_string)).join("\n");
  if (name === "Write") return path + "\n" + lines("+", input.content);
  return claudeStep(name, input, cwd).label;
}

function runClaude(session: Where & { id: string }, prompt: string, along: Along, emit: Emit): Runner {
  const claude = findClaude();
  if (!claude) {
    queueMicrotask(() => emit({ t: "done", ok: false, error: claudeMissing }));
    return { answer: () => false, stop() {} };
  }
  const flags = ["-p", "--output-format", "stream-json", "--input-format", "stream-json", "--verbose", "--include-partial-messages", "--permission-prompt-tool", "stdio"];
  // a fork is the other session carried on under an id of its own, from the answer it is to keep as its last
  if (session.fork) flags.push("--resume", session.fork.from, "--fork-session", "--session-id", session.id, "--resume-session-at", session.fork.at);
  else flags.push(session.fresh ? "--session-id" : "--resume", session.id);
  const model = along.model ?? (session.model && /^claude-/.test(session.model) ? session.model : undefined);
  if (model) flags.push("--model", model);
  for (const dir of along.dirs ?? []) flags.push("--add-dir", dir);
  const child = spawn(claude.bin, flags, { cwd: session.cwd, stdio: ["pipe", "pipe", "pipe"] });
  const send = (message: unknown) => { if (child.stdin.writable) child.stdin.write(JSON.stringify(message) + "\n"); };
  const waiting = new Map<string, { request: string; input: unknown }>();
  let finished = false;
  let stopped = false;
  let stderr = "";
  const finish = (ok: boolean, error?: string) => {
    if (finished) return;
    finished = true;
    const helped = error && /(?:please run \/login|not logged in|authentication failed|invalid (?:bearer|oauth) token|\b401\b.*(?:authentication|unauthorized))/i.test(error) ? claudeLoginHelp(claude) : error;
    emit({ t: "done", ok, ...(helped ? { error: helped } : {}) });
    if (child.stdin.writable) child.stdin.end();
    setTimeout(() => child.kill(), 500);
  };
  child.stderr.on("data", (chunk) => { stderr = (stderr + String(chunk)).slice(-2000); });
  child.on("error", (error) => finish(false, notThere(error) ? claudeMissing : "Claude Code를 실행하지 못했습니다: " + error.message));
  const ended = (code: number | null) => finish(false, stopped ? "멈췄습니다" : "Claude Code가 답을 끝내기 전에 닫혔습니다 (" + code + ") " + tail(stderr));
  // "close" comes once the output has been read to its end. A process Claude Code started can keep that output open
  // after Claude Code itself is gone: the turn is then ended a moment after Claude Code exited.
  let late: ReturnType<typeof setTimeout> | undefined;
  child.on("exit", (code) => { late = setTimeout(() => ended(code), 1000); });
  child.on("close", (code) => {
    clearTimeout(late);
    ended(code);
  });
  child.stdin.on("error", () => { /* child close reports failures before it could read a prompt */ });
  // a picture is handed over as it is, before the words that are about it
  const pictures: unknown[] = [];
  for (const image of along.images ?? []) {
    try {
      pictures.push({ type: "image", source: { type: "base64", media_type: image.type, data: readFileSync(image.path).toString("base64") } });
    } catch { /* it went away since it was kept: the words go without it */ }
  }
  send({ type: "user", message: { role: "user", content: [...pictures, { type: "text", text: prompt }] } });
  createInterface({ input: child.stdout }).on("line", (line) => {
    let message: any;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.type === "stream_event") {
      const event = message.event ?? {};
      if (message.parent_tool_use_id) return; // a subagent's own words are not this talk's
      if (event.type === "content_block_start" && event.content_block?.type === "text") emit({ t: "break" });
      else if (event.type === "content_block_delta" && event.delta?.type === "text_delta" && typeof event.delta.text === "string") emit({ t: "text", d: event.delta.text });
    } else if (message.type === "assistant") {
      if (message.parent_tool_use_id) return;
      for (const block of message.message?.content ?? []) if (block?.type === "tool_use") emit(claudeStep(String(block.name), block.input ?? {}, session.cwd));
    } else if (message.type === "control_request") {
      const request = message.request ?? {};
      if (request.subtype !== "can_use_tool") return send({ type: "control_response", response: { subtype: "error", request_id: message.request_id, error: "not handled" } });
      const id = randomUUID();
      waiting.set(id, { request: message.request_id, input: request.input ?? {} });
      const step = claudeStep(String(request.tool_name), request.input ?? {}, session.cwd);
      const title = step.kind === "change" ? "파일을 고쳐도 될까요?" : step.kind === "command" ? "이 명령을 실행해도 될까요?" : "이 도구를 써도 될까요?";
      emit({ t: "ask", id, title, detail: cut(claudeAsk(String(request.tool_name), request.input ?? {}, session.cwd), 1500) });
    } else if (message.type === "result") {
      finish(!message.is_error, message.is_error ? cut(typeof message.result === "string" ? message.result : message.subtype, 300) : undefined);
    }
  });
  return {
    answer(id, allow) {
      const held = waiting.get(id);
      if (!held) return false;
      waiting.delete(id);
      const response = allow ? { behavior: "allow", updatedInput: held.input } : { behavior: "deny", message: "사용자가 거절했습니다" };
      send({ type: "control_response", response: { subtype: "success", request_id: held.request, response } });
      emit({ t: "answered", id, allow });
      return true;
    },
    stop() {
      stopped = true;
      child.kill("SIGINT");
      setTimeout(() => finish(false, "멈췄습니다"), 1500);
    },
  };
}

/** A tool call of the agy CLI, said in a line: by the kind the protocol gives it, and the title the CLI gives it. */
function agyStep(call: Record<string, any>, cwd: string): Extract<TurnEvent, { t: "step" }> {
  const kind = ["edit", "delete", "move"].includes(call.kind) ? "change" : call.kind === "execute" ? "command" : "tool";
  const path = Array.isArray(call.locations) ? call.locations[0]?.path : undefined;
  return { t: "step", kind, label: cut(kind === "change" && path ? within(path, cwd) : call.title ?? call.kind ?? "", 300) };
}

/** The lines a change takes out and puts in, given the text before and after it, with one line it leaves as it was on
 *  each side. */
function changedLines(before: unknown, after: unknown): string {
  const split = (text: unknown) => (typeof text === "string" && text ? text.replace(/\n$/, "").split("\n") : []);
  const old = split(before);
  const now = split(after);
  let head = 0;
  while (head < old.length && head < now.length && old[head] === now[head]) head += 1;
  let foot = 0;
  while (foot < old.length - head && foot < now.length - head && old[old.length - 1 - foot] === now[now.length - 1 - foot]) foot += 1;
  return [
    ...old.slice(Math.max(0, head - 1), head).map((line) => "  " + line),
    ...old.slice(head, old.length - foot).map((line) => "- " + line),
    ...now.slice(head, now.length - foot).map((line) => "+ " + line),
    ...old.slice(old.length - foot, old.length - foot + 1).map((line) => "  " + line),
  ].join("\n");
}

/** What a tool call of the agy CLI would do, for the person who is asked to allow it: for a change the file with the
 *  lines that go and the lines that come, for a command the command, else what the call is called. */
function agyAsk(call: Record<string, any>, cwd: string): string {
  const parts: string[] = [];
  for (const one of Array.isArray(call.content) ? call.content : []) {
    if (one?.type === "diff") parts.push([within(one.path, cwd), changedLines(one.oldText, one.newText)].filter(Boolean).join("\n"));
    else if (one?.type === "content" && one.content?.type === "text") parts.push(String(one.content.text));
  }
  if (typeof call.rawInput?.command === "string") parts.push(call.rawInput.command);
  return (parts.length ? parts : [String(call.title ?? "")]).join("\n");
}

/** Where the agy CLI is run apart from the person's own: with a folder of Gemini files of its own (its own settings
 *  and sign-in state, no plugins, the conversation copied into it under data/), in an empty folder to work in, and in
 *  the mode it is put in once the conversation is loaded. */
interface Apart { gemini: string; cwd: string; mode: string }

function runAgy(session: Where & { id: string }, prompt: string, along: Along, emit: Emit, apart?: Apart): Runner {
  // (the folder of Gemini files must be named in full, and the folder of the CLI's data under it must not be)
  const cwd = apart?.cwd ?? session.cwd;
  const child = spawn(agyBin(), apart ? ["acp", "--gemini-dir", apart.gemini, "--app-data-dir", "data"] : ["acp"], { cwd, stdio: ["pipe", "pipe", "pipe"] });
  const send = (message: unknown) => { if (child.stdin.writable) child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...(message as object) }) + "\n"); };
  let next = 1;
  const answers = new Map<number, (message: any) => void>(); // what to do with the answer to each request of ours
  const request = (method: string, params: unknown, then: (message: any) => void) => {
    const id = next++;
    answers.set(id, then);
    send({ id, method, params });
  };
  const waiting = new Map<string, { request: number | string; allow?: string; reject?: string }>(); // our id for a request → the CLI's, and its choices
  const kinds = new Map<string, Record<string, any>>(); // a tool call's id → the call, for the request that names it
  let loaded = false; // while the conversation is loaded its past talk is said again: that is not this turn's
  let speaking = false; // the last thing heard was the agent's words: more words go on with the same answer
  let finished = false;
  let stopped = false;
  let gone = false;
  let stderr = "";
  // The CLI says in its list of conversations that this one is idle again as it closes: the turn is over once it has
  // closed, so that what is said next is not taken for a turn still at work.
  const finish = (ok: boolean, error?: string) => {
    if (finished) return;
    finished = true;
    const done = () => emit({ t: "done", ok, ...(error ? { error } : {}) });
    if (gone) return done();
    child.once("exit", done);
    child.stdin.end();
    setTimeout(() => child.kill(), 3000);
  };
  const failed = (message: any, what: string) => {
    const why = cut(message.error?.message ?? JSON.stringify(message.error), 300);
    finish(false, /auth|log ?in|sign ?in/i.test(why) ? "agy CLI에 로그인돼 있지 않습니다. 터미널에서 agy를 한 번 실행해 로그인한 뒤 다시 보내 주세요" : what + why);
  };
  child.stderr.on("data", (chunk) => { stderr = (stderr + String(chunk)).slice(-2000); });
  child.on("error", (error) => {
    gone = true;
    finish(false, notThere(error) ? "agy CLI를 찾지 못했습니다. Gemini 앱이 설치돼 있는지 봐 주세요. 실행 파일이 다른 곳에 있으면 CONTEXT_FLOW_AGY로 알려 줍니다" : "agy CLI를 실행하지 못했습니다: " + error.message);
  });
  child.on("exit", (code) => {
    gone = true;
    finish(false, stopped ? "멈췄습니다" : "agy CLI가 답을 끝내기 전에 닫혔습니다 (" + code + ") " + tail(stderr));
  });
  child.stdin.on("error", () => { /* the exit reports it */ });
  const ask = () => {
    // a picture is handed over as it is, before the words that are about it
    const pictures: unknown[] = [];
    for (const image of along.images ?? []) {
      try {
        pictures.push({ type: "image", mimeType: image.type, data: readFileSync(image.path).toString("base64") });
      } catch { /* it went away since it was kept: the words go without it */ }
    }
    request("session/prompt", { sessionId: session.id, prompt: [...pictures, { type: "text", text: prompt }] }, (message) => {
      if (message.error) return failed(message, "agy CLI가 말을 받지 않았습니다: ");
      const reason = message.result?.stopReason;
      if (stopped || reason === "cancelled") finish(false, "멈췄습니다");
      else if (reason === "end_turn") finish(true);
      else finish(false, "턴이 끝까지 가지 못했습니다 (" + reason + ")");
    });
  };
  request("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } }, (started) => {
    if (started.error) return failed(started, "agy CLI가 시작하지 못했습니다: ");
    request("session/load", { sessionId: session.id, cwd, mcpServers: [] }, (opened) => {
      if (opened.error) return failed(opened, "agy CLI가 이 대화를 불러오지 못했습니다: ");
      loaded = true;
      // run apart, it is put in its mode before it is asked anything; a mode not taken is not gone on without
      const settled = () => {
        if (!apart) return ask();
        request("session/set_mode", { sessionId: session.id, modeId: apart.mode }, (set) => (set.error ? failed(set, "agy CLI가 모드를 바꾸지 못했습니다: ") : ask()));
      };
      // a conversation is loaded with the CLI's own model, not the one it ran on: that one is asked for again
      const model = along.model ?? session.model;
      if (!model || opened.result?.models?.currentModelId === model) return settled();
      request("session/set_model", { sessionId: session.id, modelId: model }, (set) => {
        if (set.error && along.model) return failed(set, "agy CLI가 모델을 바꾸지 못했습니다: ");
        settled(); // the session's own model is no longer offered: it goes on with the CLI's own
      });
    });
  });
  createInterface({ input: child.stdout }).on("line", (line) => {
    let message: any;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.id !== undefined && !message.method) {
      const then = answers.get(message.id);
      answers.delete(message.id);
      return then?.(message);
    }
    if (message.method === "session/request_permission") {
      // the CLI asks before it does something: the person answers on the screen, with its choice to allow or refuse once
      const options: any[] = Array.isArray(message.params?.options) ? message.params.options : [];
      const call = { ...kinds.get(message.params?.toolCall?.toolCallId), ...message.params?.toolCall };
      const id = randomUUID();
      waiting.set(id, { request: message.id, allow: options.find((one) => one?.kind === "allow_once")?.optionId, reject: options.find((one) => one?.kind === "reject_once")?.optionId });
      const step = agyStep(call, session.cwd);
      const title = step.kind === "change" ? "파일을 고쳐도 될까요?" : step.kind === "command" ? "이 명령을 실행해도 될까요?" : "이 도구를 써도 될까요?";
      emit({ t: "ask", id, title, detail: cut(agyAsk(call, session.cwd), 1500) });
      return;
    }
    if (message.id !== undefined) return send({ id: message.id, error: { code: -32601, message: "this client does not answer that" } });
    if (message.method !== "session/update" || !loaded) return;
    const update = message.params?.update ?? {};
    if (update.sessionUpdate === "agent_message_chunk" && update.content?.type === "text" && update.content.text) {
      if (!speaking) emit({ t: "break" });
      speaking = true;
      emit({ t: "text", d: update.content.text });
    } else if (update.sessionUpdate === "tool_call") {
      speaking = false;
      kinds.set(update.toolCallId, update);
      emit(agyStep(update, session.cwd));
    }
  });
  const choose = (asking: number | string, optionId: string | undefined) => send({ id: asking, result: { outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } } });
  return {
    answer(id, allow) {
      const held = waiting.get(id);
      if (!held) return false;
      waiting.delete(id);
      choose(held.request, allow ? held.allow : held.reject);
      emit({ t: "answered", id, allow });
      return true;
    },
    stop() {
      stopped = true;
      for (const held of waiting.values()) choose(held.request, undefined);
      waiting.clear();
      send({ method: "session/cancel", params: { sessionId: session.id } });
      setTimeout(() => finish(false, "멈췄습니다"), 2500);
    },
  };
}

/** What the agent of a conversation is asked when its work is to be handed on. Whoever takes the summary has not seen
 *  the conversation. */
export const SUMMARY_PROMPT = [
  "이 작업을 다른 세션에 넘기려 합니다. 받는 쪽은 이 대화를 보지 못합니다.",
  "도구를 쓰지 말고, 지금까지의 대화만 보고 아래 네 항목으로 간결하고 정확하게 요약해 주세요.",
  "",
  "1. 목표",
  "2. 한 일과 정한 것",
  "3. 관련 파일과 함수",
  "4. 남은 일과 주의할 점",
].join("\n");

/** Have the agy CLI write a summary of one of its conversations, to be handed on to another session. It is asked on a
 *  copy of the conversation, made in room (a folder of this tool's, store.ts summaryRoom) with a folder of Gemini files
 *  of its own and an empty folder to work in. So what it is asked goes into the copy, and nothing of the person's is
 *  touched: not the conversation, not their settings and plugins (a hook of theirs takes nothing waiting), and not
 *  the folders the conversation worked in, which lie outside the folder it works in now. It answers in its default
 *  mode, which asks before a file is changed or a command is run, and before a file outside that folder is read;
 *  every such request is refused here. The room is cleared when it is done. wait: how long it may take. */
export function summarize(session: Session, room: string, wait = 180_000): Promise<string> {
  const gemini = join(room, "gemini");
  const cwd = join(room, "work");
  const clear = () => rmSync(room, { recursive: true, force: true });
  try {
    if (session.client !== "agy" || !session.recordPath) throw new Error("agy CLI 대화만 요약합니다");
    const copies = join(gemini, "data", "conversations");
    mkdirSync(copies, { recursive: true });
    mkdirSync(cwd);
    // as the conversation stands now, its write-ahead log too; the conversation itself is only read
    const record = new DatabaseSync(session.recordPath, { readOnly: true });
    try {
      record.prepare("vacuum into ?").run(join(copies, session.id + ".db"));
    } finally {
      record.close();
    }
  } catch (error) {
    clear();
    return Promise.reject(new Error("대화 기록을 복사하지 못했습니다: " + (error instanceof Error ? error.message : String(error))));
  }
  return new Promise<string>((resolve, reject) => {
    const said: string[] = [];
    let late = false;
    const where = { id: session.id, fresh: false, cwd: session.cwd, recordPath: session.recordPath, model: session.model };
    const runner = runAgy(where, SUMMARY_PROMPT, {}, (event) => {
      if (event.t === "text") said.push(event.d);
      else if (event.t === "break" && said.length) said.push("\n\n");
      else if (event.t === "ask") runner.answer(event.id, false);
      else if (event.t === "done") {
        clearTimeout(timer);
        clear(); // (the CLI has closed by now: a turn of it is done only then)
        const text = said.join("").trim();
        if (late) reject(new Error("요약이 " + Math.round(wait / 1000) + "초 안에 끝나지 않았습니다"));
        else if (!event.ok) reject(new Error(event.error ?? "요약을 받지 못했습니다"));
        // a turn in which the agent was refused something ends with no answer
        else if (!text) reject(new Error("답이 비어 있습니다. 에이전트가 무언가를 하려다 거절되면 답 없이 끝납니다. 다시 해 보세요"));
        else resolve(text);
      }
    }, { gemini, cwd, mode: "default" });
    const timer = setTimeout(() => {
      late = true;
      runner.stop();
    }, wait);
  });
}

/** Start one turn in a session. The turn runs on whether or not anything listens. */
export function startTurn(session: Session, prompt: string, along: Along = {}): Turn {
  if (!talks(session.client)) throw new Error("이 세션은 세션을 연 곳에서 이어서 말해 주세요");
  const client = session.client;
  const where = { id: session.id, fresh: false, cwd: session.cwd, recordPath: session.recordPath, model: session.model };
  return begin(session.id, prompt, (emit) => {
    if (client === "codex") return runCodex(where, prompt, along, emit, () => {});
    if (client === "claude") return runClaude(where, prompt, along, emit);
    return runAgy(where, prompt, along, emit);
  });
}

/** Begin a new session with a first request. ready: the new session's id, once the client has given it one; it fails
 *  with the reason when the client would not begin. */
export function startNew(fresh: Fresh, prompt: string, along: Along = {}): { turn: Turn; ready: Promise<string> } {
  const like = fresh.like?.client === fresh.client ? fresh.like : null;
  const where = { fresh: true, cwd: fresh.cwd, recordPath: like?.recordPath ?? null, model: like?.model ?? null };
  if (fresh.client === "claude") {
    const id = randomUUID(); // Claude Code takes the id it is given
    const turn = begin(id, prompt, (emit) => runClaude({ ...where, id }, prompt, along, emit));
    return { turn, ready: Promise.resolve(id) };
  }
  let name: (id: string) => void = () => {};
  let fail: (error: Error) => void = () => {};
  const ready = new Promise<string>((resolve, reject) => { name = resolve; fail = reject; });
  ready.catch(() => {}); // whoever waits for it hears of the failure; nobody waiting is no error
  const turn: Turn = begin("", prompt, (emit) => runCodex({ ...where, id: null }, prompt, along, emit, (id) => { turn.sessionId = id; name(id); }));
  const quit = turn.listen((event) => {
    if (event.t !== "done") return;
    quit();
    if (!turn.sessionId) fail(new Error(event.error ?? "새 세션을 시작하지 못했습니다"));
  });
  return { turn, ready };
}

/** Begin a session that is another one as it stood before one of its requests, with a request of its own in that
 *  one's place. The other stays as it is: nothing is taken out of its record. point: the session to fork and the
 *  last turn of it that is kept (Codex: the turn's id; Claude Code: the id of the record of the last answer). For a
 *  Codex thread that is itself a fork it may name the thread that one came from. Null when nothing is kept: the new
 *  session is then simply one that runs like the other. */
export function startFork(session: Session, point: { from: string; at: string } | null, prompt: string, along: Along = {}): { turn: Turn; ready: Promise<string> } {
  if (!starts(session.client)) throw new Error("이 세션은 아직 이 화면에서 갈라 낼 수 없습니다");
  if (point === null) return startNew({ client: session.client, cwd: session.cwd, like: session }, prompt, along);
  const where = { fresh: true, cwd: session.cwd, recordPath: session.recordPath, model: session.model, fork: point };
  if (session.client === "claude") {
    const id = randomUUID();
    const turn = begin(id, prompt, (emit) => runClaude({ ...where, id }, prompt, along, emit));
    return { turn, ready: Promise.resolve(id) };
  }
  let name: (id: string) => void = () => {};
  let fail: (error: Error) => void = () => {};
  const ready = new Promise<string>((resolve, reject) => { name = resolve; fail = reject; });
  ready.catch(() => {});
  const turn: Turn = begin("", prompt, (emit) => runCodex({ ...where, id: null }, prompt, along, emit, (id) => { turn.sessionId = id; name(id); }));
  const quit = turn.listen((event) => {
    if (event.t !== "done") return;
    quit();
    if (!turn.sessionId) fail(new Error(event.error ?? "세션을 갈라 내지 못했습니다"));
  });
  return { turn, ready };
}

function begin(sessionId: string, prompt: string, run: (emit: Emit) => Runner): Turn {
  const hearers = new Set<(event: TurnEvent) => void>();
  let runner: Runner | null = null;
  const turn: Turn = {
    id: randomUUID(),
    sessionId,
    events: [],
    done: false,
    endedAt: 0,
    listen(hear) {
      hearers.add(hear);
      return () => { hearers.delete(hear); };
    },
    answer: (id, allow) => runner?.answer(id, allow) ?? false,
    stop: () => runner?.stop(),
  };
  const emit: Emit = (event) => {
    if (turn.done) return;
    turn.events.push(event);
    if (event.t === "done") {
      turn.done = true;
      turn.endedAt = Date.now();
    }
    for (const hear of hearers) hear(event);
  };
  emit({ t: "prompt", text: prompt });
  runner = run(emit);
  return turn;
}

/** A model that can be chosen for a client. */
export interface ModelChoice { id: string; name: string }

let codexModels: { at: number; list: ModelChoice[] } | null = null;
let agyModels: { at: number; list: ModelChoice[] } | null = null;

/** The models a client offers, as far as it will say. Codex is asked (its app server lists them); Claude Code takes
 *  the short names of its newest models; the agy CLI is asked (agy models). What the sessions themselves were seen to
 *  run on is added by the screen. Never fails: a client that does not answer offers nothing. wait: how long the asker
 *  is kept waiting. Codex and the agy CLI are let answer for longer than that (they are slow the first time they are
 *  started), and what they say then is kept for the next asking. */
export async function listModels(client: Client, wait = 8000): Promise<ModelChoice[]> {
  if (!talks(client)) return [];
  if (client === "claude") return ["opus", "sonnet", "haiku"].map((id) => ({ id, name: id }));
  if (client === "agy") return agyModelList(wait);
  if (codexModels && Date.now() - codexModels.at < 10 * 60_000) return codexModels.list;
  return new Promise<ModelChoice[]>((resolve) => {
    const child = spawn(codexBin(), ["app-server"], { stdio: ["pipe", "pipe", "ignore"] });
    let ended = false;
    const done = (found: ModelChoice[]) => {
      if (ended) return;
      ended = true;
      clearTimeout(late);
      clearTimeout(gone);
      child.kill();
      if (found.length) codexModels = { at: Date.now(), list: found };
      resolve(found); // (a promise answered already stays as it was answered)
    };
    const late = setTimeout(() => resolve([]), wait);
    const gone = setTimeout(() => done([]), Math.max(wait, 40_000));
    const send = (message: unknown) => { if (child.stdin.writable) child.stdin.write(JSON.stringify(message) + "\n"); };
    child.on("error", () => done([]));
    child.on("exit", () => done([]));
    send({ id: 0, method: "initialize", params: { clientInfo: { name: "context-flow", title: "context flow", version: "0.0.1" } } });
    createInterface({ input: child.stdout }).on("line", (line) => {
      let message: any;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (message.id === 0) {
        send({ method: "initialized", params: {} });
        send({ id: 1, method: "model/list", params: {} });
      } else if (message.id === 1) {
        const data = Array.isArray(message.result?.data) ? message.result.data : [];
        done(data.filter((one: any) => one && typeof one.model === "string" && !one.hidden).map((one: any) => ({ id: one.model, name: typeof one.displayName === "string" && one.displayName ? one.displayName : one.model })));
      }
    });
  });
}

/** The models agy models lists, a line each: the model's id, a tab, and its name. */
function agyModelList(wait: number): Promise<ModelChoice[]> {
  if (agyModels && Date.now() - agyModels.at < 10 * 60_000) return Promise.resolve(agyModels.list);
  return new Promise<ModelChoice[]>((resolve) => {
    const child = spawn(agyBin(), ["models"], { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    const late = setTimeout(() => resolve([]), wait);
    const gone = setTimeout(() => child.kill(), Math.max(wait, 40_000));
    child.stdout.on("data", (chunk) => { out += String(chunk); });
    child.on("error", () => resolve([]));
    child.on("close", () => {
      clearTimeout(late);
      clearTimeout(gone);
      const list = out.split("\n").flatMap((line) => {
        const found = /^([\w.:@-]+)\t(.+)$/.exec(line.trim());
        return found ? [{ id: found[1], name: found[2].trim() }] : [];
      });
      if (list.length) agyModels = { at: Date.now(), list };
      resolve(list); // (a promise answered already stays as it was answered)
    });
  });
}
