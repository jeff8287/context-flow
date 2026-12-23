// Carrying on a session's talk from this tool: one turn at a time, through the session's own client, so that the
// record, the model and the permissions stay the session's own. A new session is begun the same way, and runs like
// a session of the same client that is already in the project.
//   Codex: its app server, JSON-RPC over stdio (thread/resume or thread/start, then turn/start).
//   Claude Code: headless, stream-json in both directions (--resume, or --session-id for a new one).
//   Gemini CLI, agy CLI: the Agent Client Protocol over stdio (gemini --acp, agy acp: session/load, or session/new
//   for a new one, then session/prompt). A session of theirs is carried on and begun from here; it is not forked.
// All are turned into one stream of small events for the screen. A request for approval is passed to the screen
// and waits there; nothing is approved here.
// A Codex or Claude Code session can also be asked for a summary of its talk, to be handed on to another session:
// asked apart, on a copy of it that is not kept, with nothing to change anything with (summarize).
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { claudeLoginHelp, claudeMissing, claudePlugins, findClaude } from "./claude-client.ts";
import { orcaProgram } from "./orca.ts";
import { readOrcaChatReply, readOrcaDoing } from "./orca-chat.ts";
import type { Client, Session, StartingClient, TurnEvent } from "./model.ts";
import { forks, keepsModel, talks } from "./util.ts";

/** A session to be begun: by which client, in which folder, and like which session of that client (its model and
 *  what it may do without asking); with none to go by, the client's own defaults. */
export interface Fresh { client: StartingClient; cwd: string; like: Session | null }

/** What goes with a request besides its words. images: pictures, as files on this machine. dirs: folders the agent
 *  is let read without asking (the other files that were sent along lie there). model: the model to answer with,
 *  when it is not to be the session's own; the session goes on with it afterwards. effort: how hard the model is to
 *  think about this request (Claude Code and Codex take one; the others name it in the model). title: an optional
 *  name for a new session. through: the chat Orca holds this session as (Orca's id for it): the request is said by way
 *  of Orca, so that it shows there as well. The model and how hard it thinks are then what was chosen there, and
 *  pictures go as files named in the words. */
export interface Along { images?: { path: string; type: string }[]; dirs?: string[]; model?: string; effort?: string; title?: string; through?: string }

/** How hard Claude Code can be told to think (claude --effort). */
export const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

/** Where a turn runs. id: the session's, or null for a Codex thread or a session of Gemini CLI or the agy CLI that is
 *  yet to be given one. fork: the session is to be begun as another one stood after one of its turns (from: that
 *  session; at: the last turn of it that is kept, as its client knows it). apart: the turn is asked of a copy of the
 *  session that its client does not keep, and that has nothing to change anything with and nobody to ask leave of:
 *  the session itself is not touched. */
interface Where { id: string | null; fresh: boolean; cwd: string; recordPath: string | null; model: string | null; fork?: { from: string; at: string }; apart?: boolean }

export interface Turn {
  id: string;
  /** Empty while a new Codex thread, or a new session of Gemini CLI or the agy CLI, has not been given its id yet. */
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

/** Whether a program is in a folder on the PATH. */
const onPath = (program: string) => (process.env.PATH ?? "").split(delimiter).some((dir) => dir !== "" && existsSync(join(dir, program)));

/** Gemini CLI is installed with npm: it is on the PATH, or beside the node this server runs on (a server started as a
 *  service has a short PATH, and npm puts what it installs for everyone beside its node). */
function geminiBin(): string {
  if (process.env.CONTEXT_FLOW_GEMINI) return process.env.CONTEXT_FLOW_GEMINI;
  const beside = join(dirname(process.execPath), "gemini");
  return !onPath("gemini") && existsSync(beside) ? beside : "gemini";
}

/** Whether a client can be started here: its program is where it is said to be, or in a folder on the PATH. */
export function canStart(client: Client): boolean {
  if (!talks(client)) return false;
  if (client === "orca") return Boolean(orcaProgram());
  if (client === "claude") return Boolean(findClaude());
  const program = client === "codex" ? codexBin() : ACP[client].bin();
  return program.includes("/") ? existsSync(program) : onPath(program);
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

/** Settings for a Codex thread asked apart (Where.apart), over the person's own (config: what those come to, as the
 *  app server reads them): no hooks, no ChatGPT apps (features.apps takes away their MCP server, codex_apps), no
 *  plugins, and none of the MCP servers the settings name. What Codex still gives the thread runs in its read-only
 *  sandbox, and asks nobody. */
function nothingToActWith(config: Record<string, any>): Record<string, unknown> {
  const off: Record<string, unknown> = { "features.hooks": false, "features.apps": false };
  for (const [name, server] of Object.entries(config.mcp_servers ?? {})) if ((server as { enabled?: boolean })?.enabled !== false) off["mcp_servers." + name + ".enabled"] = false;
  const plugins = Object.keys(config.plugins ?? {});
  if (plugins.length) off.plugins = Object.fromEntries(plugins.map((id) => [id, { enabled: false }]));
  return off;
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
  const start = () => {
    const pictures = (along.images ?? []).map((image) => ({ type: "localImage", path: image.path }));
    const readOnly = session.apart ? { sandboxPolicy: { type: "readOnly", networkAccess: false }, approvalPolicy: "never" } : {};
    send({ id: 2, method: "turn/start", params: { threadId, input: [{ type: "text", text: prompt, text_elements: [] }, ...pictures], ...(along.model ? { model: along.model } : {}), ...(along.effort ?? context.effort ? { effort: along.effort ?? context.effort } : {}), ...readOnly } });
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
    // A client without thread naming can still start the turn and use its default title.
    if (message.id === 4) return start();
    if (message.id !== undefined && message.error) {
      // Codex lets one process at a time write to a thread. A thread that the desktop app (or an editor) has opened is
      // held by it for as long as it keeps it loaded, and cannot be carried on from here.
      const why = String(message.error.message ?? JSON.stringify(message.error));
      if (message.id === 1 || message.id === 2 || message.id === 3) finish(false, why.includes("active writer") ? "이 스레드는 지금 Codex 데스크톱 앱(또는 편집기)이 열어 두고 있어 여기서 이어 쓸 수 없습니다. 그쪽에서 이어 쓰거나, 그쪽이 스레드를 놓은 뒤 다시 보내 주세요." : "Codex가 받아 주지 않았습니다: " + cut(why, 300));
      return;
    }
    if (message.id === 0) {
      send({ method: "initialized", params: {} });
      // asked apart, what the person's settings give it to act with is read first, to be turned off
      if (session.apart) return send({ id: 3, method: "config/read", params: { cwd: context.cwd ?? session.cwd } });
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
    } else if (message.id === 3) {
      // a copy of the thread that is not written down anywhere, in a read-only sandbox, that asks nobody anything
      const model = context.model ?? session.model;
      send({ id: 1, method: "thread/fork", params: { threadId: session.id, ephemeral: true, cwd: context.cwd ?? session.cwd, ...(model ? { model } : {}), sandbox: "read-only", approvalPolicy: "never", config: nothingToActWith(message.result?.config ?? {}), excludeTurns: true } });
    } else if (message.id === 1) {
      if (session.fresh || session.apart) {
        threadId = typeof message.result?.thread?.id === "string" ? message.result.thread.id : null;
        if (!threadId) return finish(false, "Codex가 새 스레드를 만들지 못했습니다");
        if (session.fresh) named(threadId);
        if (along.title) return send({ id: 4, method: "thread/name/set", params: { threadId, name: along.title } });
      }
      start();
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
  const flags = ["-p", "--output-format", "stream-json", "--input-format", "stream-json", "--verbose", "--include-partial-messages"];
  // asked apart: a copy of the session that is not saved, with no tool, no MCP server, no plugin, no skill or command
  // and no hook, in plan mode, and with whatever would ask leave refused at once
  if (session.apart) {
    const pluginsOff = Object.fromEntries(claudePlugins(session.cwd).map((id) => [id, false]));
    flags.push("--resume", session.id, "--fork-session", "--no-session-persistence", "--tools", "", "--strict-mcp-config", "--disable-slash-commands", "--permission-mode", "plan", "--permission-prompts", "none", "--settings", JSON.stringify({ disableAllHooks: true, enabledPlugins: pluginsOff }));
  } else if (session.fork) {
    // a fork is the other session carried on under an id of its own, from the answer it is to keep as its last
    flags.push("--permission-prompt-tool", "stdio", "--resume", session.fork.from, "--fork-session", "--session-id", session.id, "--resume-session-at", session.fork.at);
  } else flags.push("--permission-prompt-tool", "stdio", session.fresh ? "--session-id" : "--resume", session.id);
  if (along.title) flags.push("--name", along.title);
  const model = along.model ?? (session.model && /^claude-/.test(session.model) ? session.model : undefined);
  if (model) flags.push("--model", model);
  if (along.effort && CLAUDE_EFFORTS.includes(along.effort) && !session.apart) flags.push("--effort", along.effort);
  for (const dir of along.dirs ?? []) flags.push("--add-dir", dir);
  const child = spawn(claude.bin, flags, { cwd: session.cwd, stdio: ["pipe", "pipe", "pipe"] });
  const send = (message: unknown) => { if (child.stdin.writable) child.stdin.write(JSON.stringify(message) + "\n"); };
  const waiting = new Map<string, { request: string; input: unknown }>();
  let finished = false;
  let stopped = false;
  let stderr = "";
  let termTimer: ReturnType<typeof setTimeout> | undefined;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const clearKillTimers = () => {
    clearTimeout(termTimer);
    clearTimeout(killTimer);
  };
  const finish = (ok: boolean, error?: string) => {
    if (finished) return;
    finished = true;
    const helped = error && /(?:please run \/login|not logged in|authentication failed|invalid (?:bearer|oauth) token|\b401\b.*(?:authentication|unauthorized))/i.test(error) ? claudeLoginHelp(claude) : error;
    emit({ t: "done", ok, ...(helped ? { error: helped } : {}) });
    if (child.stdin.writable) child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) {
      termTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      }, 500);
      termTimer.unref?.();
      killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }, 3500);
      killTimer.unref?.();
    }
  };
  child.stderr.on("data", (chunk) => { stderr = (stderr + String(chunk)).slice(-2000); });
  child.on("error", (error) => finish(false, notThere(error) ? claudeMissing : "Claude Code를 실행하지 못했습니다: " + error.message));
  const ended = (code: number | null) => finish(false, stopped ? "멈췄습니다" : "Claude Code가 답을 끝내기 전에 닫혔습니다 (" + code + ") " + tail(stderr));
  // "close" comes once the output has been read to its end. A process Claude Code started can keep that output open
  // after Claude Code itself is gone: the turn is then ended a moment after Claude Code exited.
  let late: ReturnType<typeof setTimeout> | undefined;
  child.on("exit", (code) => { clearKillTimers(); late = setTimeout(() => ended(code), 1000); });
  child.on("close", (code) => {
    clearKillTimers();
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

/** A tool call of a CLI spoken to over ACP, said in a line: by the kind the protocol gives it, and the title the CLI
 *  gives it. */
function acpStep(call: Record<string, any>, cwd: string): Extract<TurnEvent, { t: "step" }> {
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

/** What such a tool call would do, for the person who is asked to allow it: for a change the file with the lines that
 *  go and the lines that come, for a command the command, else what the call is called. */
function acpAsk(call: Record<string, any>, cwd: string): string {
  const parts: string[] = [];
  for (const one of Array.isArray(call.content) ? call.content : []) {
    if (one?.type === "diff") parts.push([within(one.path, cwd), changedLines(one.oldText, one.newText)].filter(Boolean).join("\n"));
    else if (one?.type === "content" && one.content?.type === "text") parts.push(String(one.content.text));
  }
  if (typeof call.rawInput?.command === "string") parts.push(call.rawInput.command);
  return (parts.length ? parts : [String(call.title ?? "")]).join("\n");
}

/** What a CLI's answer to a request says went wrong. Gemini CLI hands on what the API said as JSON within JSON, and
 *  says why a session was not found beside the word "Internal error". */
function acpError(error: any): string {
  let said: unknown = error?.message;
  for (let depth = 0; depth < 4 && typeof said === "string" && said.trim().startsWith("{"); depth += 1) {
    try {
      const inner = JSON.parse(said);
      said = inner?.error?.message ?? inner?.message ?? said;
      if (said === inner) break;
    } catch {
      break;
    }
  }
  if (said === "Internal error" && typeof error?.data?.details === "string") said = error.data.details.split("\n")[0];
  return typeof said === "string" && said ? said : JSON.stringify(error);
}

/** What is said of a request one of the two CLIs would not do: what to do about it where that is known, else what
 *  was asked (what) and what the CLI said. */
export function acpFailure(client: "gemini" | "agy", error: unknown, what: string): string {
  const why = cut(acpError(error), 300);
  return ACP[client].trouble(why) ?? ACP[client].name + what + why;
}

/** The two clients spoken to over the Agent Client Protocol, and what differs between them. name: what the person is
 *  told it is. run: how its ACP server is started. models: how it is asked which models it offers, and what a line of
 *  its answer that names one looks like (the model's id, then its name). missing: what is said when its program is
 *  not there. trouble: a failure of it said so that the person knows what to do, where that is known. */
interface AcpCli {
  name: string;
  bin(): string;
  run: { args: string[]; env?(): NodeJS.ProcessEnv };
  models: { args: string[]; line: RegExp };
  missing: string;
  trouble(why: string): string | undefined;
}
const ACP: Record<"gemini" | "agy", AcpCli> = {
  gemini: {
    name: "Gemini CLI",
    bin: geminiBin,
    // (it is a script run by node: the node this server runs on is put on its PATH, where a service has none)
    run: { args: ["--acp"], env: () => ({ ...process.env, PATH: dirname(process.execPath) + delimiter + (process.env.PATH ?? "") }) },
    models: { args: ["--list-models"], line: /^([\w.:@-]+) \((.+)\)$/ },
    missing: "Gemini CLI를 찾지 못했습니다. npm install -g @google/gemini-cli 로 설치돼 있는지 봐 주세요. 실행 파일이 다른 곳에 있으면 CONTEXT_FLOW_GEMINI로 알려 줍니다",
    trouble(why) {
      if (/no longer supported for Gemini Code Assist for individuals/i.test(why)) return "개인 Google 계정으로는 Gemini CLI를 더 쓸 수 없습니다(Google이 개인 계정을 agy CLI로 옮겼습니다). API 키(GEMINI_API_KEY)나 조직 계정으로 Gemini CLI에 로그인하거나, agy CLI로 시작해 주세요";
      if (/API key not valid|API_KEY_INVALID/i.test(why)) return "Gemini API 키가 맞지 않습니다. Gemini CLI가 쓰는 GEMINI_API_KEY를 확인해 주세요";
      if (/API key is missing|not configured|auth|log ?in|sign ?in/i.test(why)) return "Gemini CLI에 로그인돼 있지 않습니다. 터미널에서 gemini를 한 번 실행해 로그인하거나 API 키(GEMINI_API_KEY)를 설정한 뒤 다시 보내 주세요";
      return undefined;
    },
  },
  agy: {
    name: "agy CLI",
    bin: agyBin,
    run: { args: ["acp"] },
    models: { args: ["models"], line: /^([\w.:@-]+)\t(.+)$/ },
    missing: "agy CLI를 찾지 못했습니다. Gemini 앱이 설치돼 있는지 봐 주세요. 실행 파일이 다른 곳에 있으면 CONTEXT_FLOW_AGY로 알려 줍니다",
    trouble: (why) => (/auth|log ?in|sign ?in/i.test(why) ? "agy CLI에 로그인돼 있지 않습니다. 터미널에서 agy를 한 번 실행해 로그인한 뒤 다시 보내 주세요" : undefined),
  },
};

/** A turn of Gemini CLI or the agy CLI, over ACP. A session there is already is loaded (session/load); one to be begun
 *  is opened by the CLI (session/new), which gives it its id (named). */
function runAcp(client: "gemini" | "agy", session: Where, prompt: string, along: Along, emit: Emit, named: (id: string) => void): Runner {
  const cli = ACP[client];
  const child = spawn(cli.bin(), cli.run.args, { cwd: session.cwd, stdio: ["pipe", "pipe", "pipe"], ...(cli.run.env ? { env: cli.run.env() } : {}) });
  const send = (message: unknown) => { if (child.stdin.writable) child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...(message as object) }) + "\n"); };
  let conversation = session.id ?? ""; // (one to be begun has no id until the CLI has opened it)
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
  const failed = (message: any, what: string) => finish(false, acpFailure(client, message.error, what));
  child.stderr.on("data", (chunk) => { stderr = (stderr + String(chunk)).slice(-2000); });
  child.on("error", (error) => {
    gone = true;
    finish(false, notThere(error) ? cli.missing : cli.name + "를 실행하지 못했습니다: " + error.message);
  });
  child.on("exit", (code) => {
    gone = true;
    finish(false, stopped ? "멈췄습니다" : cli.name + "가 답을 끝내기 전에 닫혔습니다 (" + code + ") " + tail(stderr));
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
    request("session/prompt", { sessionId: conversation, prompt: [...pictures, { type: "text", text: prompt }] }, (message) => {
      if (message.error) return failed(message, "가 말을 받지 않았습니다: ");
      const reason = message.result?.stopReason;
      if (stopped || reason === "cancelled") finish(false, "멈췄습니다");
      else if (reason === "end_turn") finish(true);
      else finish(false, "턴이 끝까지 가지 못했습니다 (" + reason + ")");
    });
  };
  request("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } }, (started) => {
    if (started.error) return failed(started, "가 시작하지 못했습니다: ");
    const open = session.fresh ? { method: "session/new", params: { cwd: session.cwd, mcpServers: [] } } : { method: "session/load", params: { sessionId: conversation, cwd: session.cwd, mcpServers: [] } };
    request(open.method, open.params, (opened) => {
      if (opened.error) return failed(opened, session.fresh ? "가 새 대화를 열지 못했습니다: " : "가 이 대화를 불러오지 못했습니다: ");
      if (session.fresh) {
        conversation = typeof opened.result?.sessionId === "string" ? opened.result.sessionId : "";
        if (!conversation) return finish(false, cli.name + "가 새 대화의 id를 주지 않았습니다");
        named(conversation);
      }
      loaded = true;
      // A session is opened with the model the CLI is set to, not the one asked for nor the one it ran on. The one
      // asked for is asked for again; so is the one a conversation of the agy CLI ran on, while a Gemini CLI session
      // goes on with what the CLI is set to (util.ts keepsModel).
      const model = along.model ?? (keepsModel(client) ? session.model : null);
      if (!model || opened.result?.models?.currentModelId === model) return ask();
      request("session/set_model", { sessionId: conversation, modelId: model }, (set) => {
        if (set.error && along.model) return failed(set, "가 모델을 바꾸지 못했습니다: ");
        ask(); // the session's own model is no longer offered: it goes on with the CLI's own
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
      const step = acpStep(call, session.cwd);
      const title = step.kind === "change" ? "파일을 고쳐도 될까요?" : step.kind === "command" ? "이 명령을 실행해도 될까요?" : "이 도구를 써도 될까요?";
      emit({ t: "ask", id, title, detail: cut(acpAsk(call, session.cwd), 1500) });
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
      emit(acpStep(update, session.cwd));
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
      send({ method: "session/cancel", params: { sessionId: conversation } });
      setTimeout(() => finish(false, "멈췄습니다"), 2500);
    },
  };
}

/** What the agent of a session is asked when its work is to be handed on. Whoever takes the summary has not seen the
 *  session's talk. */
export const SUMMARY_PROMPT = [
  "이 작업을 다른 세션에 넘기려 합니다. 받는 쪽은 이 대화를 보지 못합니다.",
  "도구를 쓰지 말고, 지금까지의 대화만 보고 아래 네 항목으로 간결하고 정확하게 요약해 주세요.",
  "",
  "1. 목표",
  "2. 한 일과 정한 것",
  "3. 관련 파일과 함수",
  "4. 남은 일과 주의할 점",
].join("\n");

/** Have the agent of a Codex or Claude Code session write a summary of its talk so far, to be handed on to another
 *  session. It is asked apart (Where.apart): on a copy of the session that its client does not keep, so that the
 *  session's record is not touched and nothing set to wait for it is taken, and with nothing to change anything with
 *  (Codex: a read-only sandbox, no apps, plugins, MCP servers or hooks, and no asking; Claude Code: no tools, no MCP
 *  servers, plugins, skills, commands or hooks, plan mode, and whatever would ask refused). A request for approval
 *  that comes all the same is refused here. wait: how long it may take. */
export function summarize(session: Session, wait = 180_000): Promise<string> {
  if (!forks(session.client)) return Promise.reject(new Error("Codex와 Claude Code 세션만 요약합니다"));
  const where = { id: session.id, fresh: false, cwd: session.cwd, recordPath: session.recordPath, model: session.model, apart: true };
  return new Promise<string>((resolve, reject) => {
    const said: string[] = [];
    let late = false;
    const emit: Emit = (event) => {
      if (event.t === "text") said.push(event.d);
      else if (event.t === "break" && said.length) said.push("\n\n");
      else if (event.t === "ask") runner.answer(event.id, false);
      else if (event.t === "done") {
        clearTimeout(timer);
        const text = said.join("").trim();
        if (late) reject(new Error("요약이 " + Math.round(wait / 1000) + "초 안에 끝나지 않았습니다"));
        else if (!event.ok) reject(new Error(event.error ?? "요약을 받지 못했습니다"));
        else if (!text) reject(new Error("답이 비어 있습니다. 다시 해 보세요"));
        else resolve(text);
      }
    };
    const runner = session.client === "codex" ? runCodex(where, SUMMARY_PROMPT, {}, emit, () => {}) : runClaude(where, SUMMARY_PROMPT, {}, emit);
    const timer = setTimeout(() => {
      late = true;
      runner.stop();
    }, wait);
  });
}

function runOrca(where: Where, prompt: string, emit: Emit): Runner {
  const bin = orcaProgram();
  let active: ReturnType<typeof spawn> | null = null;
  let ended = false;
  let taken = false; // Orca has the words
  const finish = (ok: boolean, error?: string, maybe = false) => {
    if (ended) return;
    ended = true;
    active = null;
    emit({ t: "done", ok, ...(error ? { error } : {}), ...(maybe ? { maybe } : {}) });
  };
  if (!bin || !where.id) {
    queueMicrotask(() => finish(false, !bin ? "Orca CLI(orca)를 찾지 못했습니다" : "Orca 세션 ID가 없습니다"));
    return { answer: () => false, stop: () => {} };
  }

  const collect = (args: string[], onDone: (code: number | null, out: string, err: string) => void) => {
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    active = child;
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => { out += String(chunk); });
    child.stderr.on("data", (chunk) => { err += String(chunk); });
    child.on("error", (error) => {
      if (ended) return;
      finish(false, notThere(error) ? "Orca CLI(orca)를 찾지 못했습니다" : "Orca CLI 실행 오류: " + error.message);
    });
    child.on("close", (code) => {
      if (!ended) onDone(code, out, err);
    });
  };

  const emitReplyText = (reply: string | null) => {
    if (!reply) return;
    emit({ t: "break" });
    emit({ t: "text", d: reply });
  };

  const readCliReplyAndFinish = (sid: string) => {
    const dbReply = readOrcaChatReply(sid);
    if (dbReply) {
      emitReplyText(dbReply);
      return finish(true);
    }
    collect(["agent", "read", sid, "--limit", "4", "--json"], (code, out) => {
      if (code === 0) {
        try {
          const parsed = JSON.parse(out);
          const entries = parsed?.result?.entries ?? parsed?.entries ?? [];
          const last = [...entries].reverse().find((entry: any) => entry && (entry.role === "assistant" || entry.kind === "assistant") && typeof entry.text === "string" && entry.text.trim());
          if (last?.text) emitReplyText(last.text.trim());
        } catch { /* ignore fallback parse */ }
      }
      finish(true);
    });
  };

  collect(["agent", "send", where.id, "--text=" + prompt, "--json"], (sendCode, sendOut, sendErr) => {
    let sendJson: any = null;
    try { sendJson = JSON.parse(sendOut); } catch { /* plain text error */ }
    if (sendCode !== 0 || sendJson?.ok === false) {
      const msg = sendJson?.error?.message ?? (sendErr.trim() || sendOut.trim() || "Orca 채팅에 보내지 못했습니다 (종료 " + String(sendCode ?? "?") + ")");
      const surely = sendJson?.error?.data?.effectsApplied === false;
      return finish(false, msg + (surely ? "" : " · 이미 들어갔을 수도 있으니 다시 보내기 전에 Orca에서 이 채팅을 확인해 주세요"), !surely);
    }
    const reqId = sendJson?.result?.requestId ?? sendJson?.requestId;
    if (!reqId) return readCliReplyAndFinish(where.id!);

    taken = true;
    emit({ t: "step", kind: "orca", label: "채팅에 보냈습니다. 응답을 기다리는 중…" });
    collect(["agent", "wait", String(reqId), "--timeout", "600", "--json"], (waitCode, waitOut, waitErr) => {
      let waitJson: any = null;
      try { waitJson = JSON.parse(waitOut); } catch { /* ignore */ }
      const status = waitJson?.result?.status ?? waitJson?.status;
      if (waitCode === 0 || status === "done" || status === "shared") {
        return readCliReplyAndFinish(where.id!);
      }
      if (waitCode === 2 || status === "timed_out") {
        // Orca is still at it: the turn goes on there, and the records tell the rest.
        emit({ t: "step", kind: "tool", label: "10분이 지나 기다리기를 마쳤습니다. 나머지는 Orca에서 이어집니다" });
        return finish(true);
      }
      const msg = waitJson?.error?.message ?? (waitErr.trim() || waitOut.trim() || "Orca 채팅 응답을 받지 못했습니다");
      finish(false, msg);
    });
  });

  return {
    answer: () => false,
    stop: () => {
      if (ended) return;
      try { active?.kill("SIGTERM"); } catch { /* already gone */ }
      finish(false, taken ? "응답 기다리기만 멈췄습니다. Orca에서는 이어서 일하고 있을 수 있습니다" : "보내기를 멈췄습니다. 이미 Orca에 들어갔을 수 있으니 Orca에서 확인해 주세요", !taken);
    },
  };
}

/** Say something to a session by way of the chat Orca holds it as. Two processes that carry on one session each keep
 *  their own thread of it, and neither shows what was said to the other; said through Orca it is one talk, there and
 *  here. The turn is Orca's: what is followed here is only that Orca took the request. What comes of it is read from
 *  the records, as for any session at work somewhere else.
 *  itself: how the session is carried on without Orca. It is taken when Orca has no such chat open (it is not running,
 *  or the chat was closed), which is asked before anything is sent: a request is never said twice. */
function runThroughOrca(chat: string, prompt: string, emit: Emit, itself: (emit: Emit) => Runner): Runner {
  const bin = orcaProgram();
  if (!bin) return itself(emit);
  let runner: Runner | null = null; // once the session is carried on without Orca
  let ended = false;
  const finish = (ok: boolean, error?: string, maybe = false) => {
    if (ended) return;
    ended = true;
    emit({ t: "done", ok, ...(error ? { error } : {}), ...(maybe ? { maybe } : {}) });
  };
  const ask = (args: string[], wait: number) => new Promise<{ code: number | null; answer: any; words: string }>((resolve) => {
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"], timeout: wait });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => { out += String(chunk); });
    child.stderr.on("data", (chunk) => { err = (err + String(chunk)).slice(-2000); });
    child.on("error", (error) => resolve({ code: -1, answer: null, words: error.message }));
    child.on("close", (code) => {
      let answer: any = null;
      try { answer = JSON.parse(out); } catch { /* not in the form asked for */ }
      resolve({ code, answer, words: String(answer?.error?.message ?? (err.trim() || out.trim())).slice(0, 400) });
    });
  });
  void (async () => {
    const found = await ask(["agent", "show", chat, "--json"], 8000);
    if (ended) return;
    const places = found.answer?.result?.places;
    if (found.code !== 0 || !Array.isArray(places) || !places.some((one: any) => one?.kind === "chat")) {
      runner = itself(emit);
      return;
    }
    // (--text=: words that begin with two dashes are else read as an option)
    const sent = await ask(["agent", "send", chat, "--text=" + prompt, "--json"], 30_000);
    if (sent.code !== 0 || sent.answer?.ok === false) {
      // (Orca may have taken it all the same when it does not say that it did not: that is for the person to see there)
      const surely = sent.answer?.error?.data?.effectsApplied === false;
      return finish(false, "Orca 채팅에 보내지 못했습니다." + (surely ? "" : " 이미 들어갔을 수도 있으니 다시 보내기 전에 Orca에서 이 채팅을 확인해 주세요.") + (sent.words ? " " + sent.words : ""), !surely);
    }
    emit({ t: "step", kind: "orca", label: "채팅에 보냈습니다" });
    // over once Orca is at it: from then on the records tell the rest
    for (let tries = 0; tries < 12 && !ended && !readOrcaDoing(chat, 1); tries += 1) await new Promise((resolve) => setTimeout(resolve, 250));
    finish(true);
  })();
  return {
    answer: (id, allow) => runner?.answer(id, allow) ?? false,
    stop: () => {
      if (runner) return runner.stop();
      finish(false, "보내기를 멈췄습니다. 이미 Orca에 들어갔을 수 있으니 Orca에서 확인해 주세요", true);
    },
  };
}

/** Start one turn in a session. The turn runs on whether or not anything listens. */
export function startTurn(session: Session, prompt: string, along: Along = {}): Turn {
  if (!talks(session.client)) throw new Error("이 세션은 세션을 연 곳에서 이어서 말해 주세요");
  const client = session.client;
  const where = { id: session.id, fresh: false, cwd: session.cwd, recordPath: session.recordPath, model: session.model };
  const itself = (emit: Emit) => {
    if (client === "orca") return runOrca(where, prompt, emit);
    if (client === "codex") return runCodex(where, prompt, along, emit, () => {});
    if (client === "claude") return runClaude(where, prompt, along, emit);
    return runAcp(client, where, prompt, along, emit, () => {});
  };
  return begin(session.id, prompt, along.through && client !== "orca" ? (emit) => runThroughOrca(along.through!, prompt, emit, itself) : itself);
}

/** Begin a new session with a first request. ready: the new session's id, once the client has given it one; it fails
 *  with the reason when the client would not begin. Claude Code takes the id it is given; Codex, Gemini CLI and the
 *  agy CLI give a new session its id once they have opened it. */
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
  const client = fresh.client;
  const turn: Turn = begin("", prompt, (emit) => {
    const named = (id: string) => { turn.sessionId = id; name(id); };
    return client === "codex" ? runCodex({ ...where, id: null }, prompt, along, emit, named) : runAcp(client, { ...where, id: null }, prompt, along, emit, named);
  });
  const quit = turn.listen((event) => {
    if (event.t !== "done") return;
    quit();
    if (!turn.sessionId) fail(new Error(event.error ?? "새 세션을 시작하지 못했습니다"));
  });
  return { turn, ready };
}

/** Begin a session that keeps a prefix of another one and begins a turn of its own. point: the original session
 *  and the last turn of it that is kept (Codex: the turn's id; Claude Code: the id of the record of the last answer). For a
 *  Codex thread that is itself a fork it may name the thread that one came from. Null when nothing is kept: the new
 *  session is then simply one that runs like the other. */
export function startFork(session: Session, point: { from: string; at: string } | null, prompt: string, along: Along = {}): { turn: Turn; ready: Promise<string> } {
  if (!forks(session.client)) throw new Error("이 세션은 아직 이 화면에서 갈라 낼 수 없습니다");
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
  emit({ t: "prompt", text: prompt, at: Date.now() });
  runner = run(emit);
  return turn;
}

/** A model that can be chosen for a client. */
/** efforts: how hard it can be told to think, when its client takes that; effort: how hard it thinks when not told. */
export interface ModelChoice { id: string; name: string; efforts?: string[]; effort?: string }

let codexModels: { at: number; list: ModelChoice[] } | null = null;
const cliModelLists = new Map<"gemini" | "agy", { at: number; list: ModelChoice[] }>();

/** One request to a Codex app server started for it: the result it answers with, or undefined when Codex is not
 *  there, answers with an error, or has not answered within wait. */
export function askCodex(method: string, params: unknown, wait: number): Promise<any> {
  return new Promise((resolve) => {
    const child = spawn(codexBin(), ["app-server"], { stdio: ["pipe", "pipe", "ignore"] });
    let ended = false;
    const done = (result: unknown) => {
      if (ended) return;
      ended = true;
      clearTimeout(gone);
      child.kill();
      resolve(result);
    };
    const gone = setTimeout(() => done(undefined), wait);
    const send = (message: unknown) => { if (child.stdin.writable) child.stdin.write(JSON.stringify(message) + "\n"); };
    child.on("error", () => done(undefined));
    child.on("exit", () => done(undefined));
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
        send({ id: 1, method, params });
      } else if (message.id === 1) done(message.result);
    });
  });
}

/** The models a client offers, as far as it will say. Codex is asked (its app server lists them); Claude Code takes
 *  the short names of its newest models; Gemini CLI and the agy CLI are asked (gemini --list-models, agy models). What
 *  the sessions themselves were seen to run on is added by the screen. Never fails: a client that does not answer
 *  offers nothing. wait: how long the asker is kept waiting. Codex and the two CLIs are let answer for longer than
 *  that (they are slow the first time they are started), and what they say then is kept for the next asking. */
export async function listModels(client: Client, wait = 8000): Promise<ModelChoice[]> {
  if (!talks(client) || client === "orca") return [];
  if (client === "claude") return ["opus", "sonnet", "haiku"].map((id) => ({ id, name: id, efforts: CLAUDE_EFFORTS }));
  if (client !== "codex") return cliModels(client, wait);
  if (codexModels && Date.now() - codexModels.at < 10 * 60_000) return codexModels.list;
  const asked = askCodex("model/list", {}, Math.max(wait, 40_000)).then((result) => {
    const data = Array.isArray(result?.data) ? result.data : [];
    const found: ModelChoice[] = data.filter((one: any) => one && typeof one.model === "string" && !one.hidden).map((one: any) => ({
      id: one.model, name: typeof one.displayName === "string" && one.displayName ? one.displayName : one.model,
      ...effortsOf(one),
    }));
    if (found.length) codexModels = { at: Date.now(), list: found };
    return found;
  });
  return new Promise<ModelChoice[]>((resolve) => {
    const late = setTimeout(() => resolve([]), wait);
    void asked.then((found) => {
      clearTimeout(late);
      resolve(found); // (a promise answered already stays as it was answered)
    });
  });
}

/** How hard a model of Codex can be told to think, as its app server lists it, and how hard it thinks when not told. */
function effortsOf(one: any): { efforts?: string[]; effort?: string } {
  const named = (Array.isArray(one.supportedReasoningEfforts) ? one.supportedReasoningEfforts : [])
    .map((each: any) => (typeof each === "string" ? each : each?.reasoningEffort)).filter((each: unknown): each is string => typeof each === "string" && /^[a-z]{1,16}$/.test(each));
  if (!named.length) return {};
  return { efforts: named, ...(typeof one.defaultReasoningEffort === "string" ? { effort: one.defaultReasoningEffort } : {}) };
}

/** The models Gemini CLI or the agy CLI lists when asked, a line each. */
function cliModels(client: "gemini" | "agy", wait: number): Promise<ModelChoice[]> {
  const kept = cliModelLists.get(client);
  if (kept && Date.now() - kept.at < 10 * 60_000) return Promise.resolve(kept.list);
  const cli = ACP[client];
  return new Promise<ModelChoice[]>((resolve) => {
    const child = spawn(cli.bin(), cli.models.args, { stdio: ["ignore", "pipe", "ignore"], ...(cli.run.env ? { env: cli.run.env() } : {}) });
    let out = "";
    const late = setTimeout(() => resolve([]), wait);
    const gone = setTimeout(() => child.kill(), Math.max(wait, 40_000));
    child.stdout.on("data", (chunk) => { out += String(chunk); });
    child.on("error", () => resolve([]));
    child.on("close", () => {
      clearTimeout(late);
      clearTimeout(gone);
      const list = out.split("\n").flatMap((line) => {
        const found = cli.models.line.exec(line.trim());
        return found ? [{ id: found[1], name: found[2].trim() }] : [];
      });
      if (list.length) cliModelLists.set(client, { at: Date.now(), list });
      resolve(list); // (a promise answered already stays as it was answered)
    });
  });
}
