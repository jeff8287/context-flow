// The demo's stand-in for the clients. No model runs: the "agent" answers by saying back what it was given (the
// request, and each piece that came with it), which is exactly what the demo is there to show. It speaks the same
// protocols the tool uses with the real clients, calls the same hook, and writes records in the clients' own formats,
// so the tool cannot tell it from a real client.
//   agent.ts claude <flags>       as Claude Code run headless (stream-json), started by the tool
//   agent.ts codex app-server     as the Codex app server (JSON-RPC over stdio), started by the tool
//   agent.ts agy acp              as the agy CLI's Agent Client Protocol server (JSON-RPC over stdio), started by the tool
//                                 (a conversation there is, or one it opens anew)
//   agent.ts agy models           as agy models: the models it offers, a line each
//   agent.ts gemini --acp         as Gemini CLI's Agent Client Protocol server, the same way
//   agent.ts gemini --list-models as gemini --list-models: the models it offers
//   agent.ts say <session> <text> as a person typing in the session's own window (the desktop app, a terminal); the
//                                 Gemini app's conversation is spoken to only this way
// Ask it to "고쳐" (fix, edit) something and it asks leave to add a line to NOTES.md in the session's folder.
// Say "바로 실패" (fail at once) to Claude Code or Codex and the turn fails before a word is answered, as when a plan's
// limit is reached; say "도중에 실패" (fail midway) and it fails after its first words. Say "한참 생각" (think a good while)
// to Codex and three seconds pass before its first word.
// CONTEXT_FLOW_DEMO_LOGGED_OUT=<ms>: Claude Code is not signed in, and takes that long to say so.
// The first-run tour (demo/tour.ts) names a file of answers set beforehand in CONTEXT_FLOW_DEMO_ANSWERS: a request
// that has one of its words in it is given that answer instead.
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { filesIn, withoutPieces } from "../packages/core/src/links.ts";
import type { Client } from "../packages/core/src/model.ts";
import { talks } from "../packages/core/src/util.ts";
import { AGY, AGY_SESSION, CLAUDE, CODEX, FLOW, GEMINI, GEMINI_APP_SESSION, GEMINI_SESSION, MODEL, PROJECTS, ROOT, SESSIONS, THREADS, addSteps, agyRecord, appRecord, appStep, field, fileEditResult, iso, line, listConversation, rolloutPath, transcriptPath, useDemoHomes, type AppStep } from "./world.ts";

useDemoHomes();
const NOTE = "(아래는 다른 세션에서 골라 온 맥락입니다.)";
const PIECE = /<context-piece id="([^"]+)" from="([^"]*)" kind="([^"]*)">\n([\s\S]*?)\n<\/context-piece>/g;
const short = (text: string, room: number) => { const flat = text.replace(/\s+/g, " ").trim(); return flat.length > room ? flat.slice(0, room - 1) + "…" : flat; };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const size = (bytes: number) => (bytes < 1024 ? bytes + "바이트" : (bytes / 1024).toFixed(1) + "KB");
/** The kind of a picture, by the end of its file's name. */
const KINDS: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

/** What was typed, without the pieces that came along and without the list of the files that were sent with it. */
const typedOf = (prompt: string) => withoutPieces(prompt).trim();
/** The files the request says were sent with it: the agent is told where they lie, and looks whether it can read them. */
const filesOf = (prompt: string) => filesIn(prompt).map((path) => basename(path) + " (" + (existsSync(path) ? size(statSync(path).size) + ", 읽을 수 있습니다" : "읽을 수 없습니다") + ")");
/** What came with a request besides words and pieces: pictures (each said by its kind and size) and the model asked for. */
interface Extra { pictures: string[]; model?: string; kept?: number }
const failing = (prompt: string) => (/바로 실패/.test(typedOf(prompt)) ? "once" : /도중에 실패/.test(typedOf(prompt)) ? "midway" : null);
const BROKEN = "데모 에이전트의 한도에 닿았습니다";
const wantsEdit = (prompt: string) => /고쳐|수정|적어|edit/i.test(typedOf(prompt));

/** What the stand-in says when it is asked apart for a summary: the session's first request and how many requests
 *  the copy it was given held, and what it was given to act with, said back. */
function summaryOf(first: string, asked: number, given: string[]): string {
  return [
    "1. 목표: " + short(typedOf(first), 60),
    "2. 한 일과 정한 것: 요청 " + asked + "개를 주고받았습니다.",
    "3. 관련 파일과 함수: (대역은 파일을 보지 않습니다)",
    "4. 남은 일과 주의할 점: 받는 쪽에서 이어서 정합니다.",
    "(" + given.join(" · ") + ")",
  ].join("\n");
}

/** Whether a record of a Claude Code session is a request the person made (and not a tool's result). */
const claudeAsks = (row: any) => row.type === "user" && !row.toolUseResult && (typeof row.message?.content === "string" || (Array.isArray(row.message?.content) && !row.message.content.some((block: any) => block?.type === "tool_result")));

/** What the client's hook gives for this prompt: the pieces set to wait for the session, handed over the way the
 *  real clients are handed them. The plugin's own hook is run, as each client runs it: Codex and Claude Code at
 *  UserPromptSubmit, Gemini CLI at BeforeAgent, the Gemini app and the agy CLI before the first call of the model in a turn. */
function hooked(session: string, prompt: string, cwd: string, record: string, client: Client): string {
  const asked = client === "antigravity" || client === "agy"
    ? { conversationId: session, hookEventName: "PreInvocation", invocationNum: 0, lastUserInput: prompt, cwd, transcriptPath: record }
    : { session_id: session, hook_event_name: client === "gemini" ? "BeforeAgent" : "UserPromptSubmit", prompt, cwd, transcript_path: record };
  const run = spawnSync("sh", [join(ROOT, "plugin", "context-flow", "hooks", "along.sh")], {
    input: JSON.stringify(asked),
    env: { ...process.env, CONTEXT_FLOW_HOME: FLOW, CONTEXT_FLOW_NODE: process.execPath }, encoding: "utf8",
  });
  try {
    const out = JSON.parse(run.stdout);
    return String(out?.hookSpecificOutput?.additionalContext ?? out?.injectSteps?.[0]?.systemMessage?.systemMessage ?? "");
  } catch {
    return ""; // nothing was waiting
  }
}

/** The answer set beforehand for a request, if there is a file of them (CONTEXT_FLOW_DEMO_ANSWERS) and one fits:
 *  when: words the request has in it; say: the answer. */
function setAnswer(prompt: string): string | null {
  const path = process.env.CONTEXT_FLOW_DEMO_ANSWERS;
  if (!path) return null;
  const set: { when: string; say: string }[] = JSON.parse(readFileSync(path, "utf8"));
  return set.find((one) => typedOf(prompt).includes(one.when))?.say ?? null;
}

/** The answer: the request and the pieces, said back (or the answer set beforehand for it). */
function answer(prompt: string, added: string, edited: "done" | "refused" | null, extra: Extra = { pictures: [] }): string {
  const set = setAnswer(prompt);
  if (set !== null) return set;
  const pieces = [...(prompt + "\n" + added).matchAll(PIECE)].map((found) => ({ from: found[2], kind: found[3], text: found[4] }));
  const typed = typedOf(prompt);
  const out = ["(데모 에이전트의 답입니다. 실제 모델은 돌지 않고, 받은 것을 그대로 되짚어 말합니다.)", ""];
  // a session forked from another knows what was said in that one up to where it was forked, and nothing after
  if (extra.kept !== undefined) out.push("갈라져 나온 세션입니다. 원래 대화에서 요청 " + extra.kept + "개와 그 답까지를 물려받았고, 그 뒤에 오간 말은 모릅니다.", "");
  out.push(typed ? "요청: “" + short(typed, 120) + "”" : "요청 글 없이 조각만 받았습니다.", "");
  if (pieces.length) {
    out.push("함께 받은 조각 " + pieces.length + "개:");
    pieces.forEach((piece, n) => out.push(n + 1 + ". " + piece.from + "의 " + piece.kind + "에서: “" + short(piece.text, 70) + "”"));
  } else out.push("함께 받은 조각은 없습니다.");
  if (extra.pictures.length) out.push("", "함께 받은 그림 " + extra.pictures.length + "개: " + extra.pictures.join(", "));
  const files = filesOf(prompt);
  if (files.length) out.push("", "함께 받은 파일 " + files.length + "개: " + files.join(", "));
  if (extra.model) out.push("", "이번 답의 모델: " + extra.model);
  if (edited === "done") out.push("", "NOTES.md에 한 줄을 적었습니다.");
  if (edited === "refused") out.push("", "허락을 받지 못해 NOTES.md는 고치지 않았습니다.");
  return out.join("\n");
}

/** The line the agent would add to the folder's notes, and the line it goes after. */
function edit(cwd: string, prompt: string): { path: string; after: string; added: string } {
  const path = join(cwd, "NOTES.md");
  const before = existsSync(path) ? readFileSync(path, "utf8") : "";
  return { path, after: before.trimEnd().split("\n").pop() ?? "", added: "- " + short(typedOf(prompt), 60) };
}
function apply(change: { path: string; added: string }): void {
  const before = existsSync(change.path) ? readFileSync(change.path, "utf8") : "";
  writeFileSync(change.path, before.trimEnd() + "\n" + change.added + "\n");
}

// ---------- records, in each client's own format ----------

function claudeRecord(session: string, cwd: string, rows: Record<string, unknown>[]): void {
  const path = transcriptPath(cwd, session);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, rows.map((row) => line({ cwd, sessionId: session, timestamp: iso(Date.now()), uuid: randomUUID(), ...row })).join(""));
}
const claudeAsked = (prompt: string, added: string, pictures: unknown[] = []) => [{ type: "user", message: { role: "user", content: pictures.length ? [...pictures, { type: "text", text: prompt }] : prompt } },
  ...(added ? [{ type: "attachment", attachment: { type: "hook_additional_context", hookEvent: "UserPromptSubmit", content: [added] } }] : [])];
const claudeChanged = (change: { path: string; after: string; added: string }) => [
  { type: "assistant", message: { role: "assistant", model: MODEL.claude, stop_reason: "tool_use", content: [{ type: "tool_use", id: "tool-edit", name: "Edit", input: { file_path: change.path } }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tool-edit", content: "ok" }] }, toolUseResult: { filePath: change.path, structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: [" " + change.after, "+" + change.added] }] } }];
const claudeAnswered = (text: string, model = MODEL.claude) => [{ type: "assistant", message: { role: "assistant", model, stop_reason: "end_turn", content: [{ type: "text", text }] } }];

function threads(): DatabaseSync {
  // the screen's server reads this list at any moment: a write waits for that reading to end instead of failing
  const db = new DatabaseSync(join(CODEX, "state_5.sqlite"), { timeout: 5000 });
  db.exec(THREADS);
  return db;
}
/** The file a thread's record is kept in now, as the list of threads has it: a thread whose request was said again
 *  in the app keeps a newer file than its first. */
function recordOf(thread: string): string {
  const db = threads();
  const row = db.prepare("select rollout_path from threads where id = ?").get(thread) as { rollout_path: string | null } | undefined;
  db.close();
  return row?.rollout_path || rolloutPath(thread);
}
/** The record file with that id of its own (a thread's first file has the thread's id), and the id a file has. */
function fileOf(own: string): string | null {
  const dir = dirname(rolloutPath(own));
  const name = existsSync(dir) ? readdirSync(dir).find((one) => one === basename(rolloutPath(own)) || one.endsWith("_" + own + ".jsonl")) : undefined;
  return name ? join(dir, name) : null;
}
const ownId = (path: string) => /([0-9a-f-]{36})\.jsonl$/.exec(path)?.[1] ?? "";

function codexRecord(thread: string, turn: string, rows: Record<string, unknown>[]): void {
  const now = Date.now();
  appendFileSync(recordOf(thread), rows.map((row) => line("payload" in row ? { timestamp: iso(now), ...row } : { timestamp: iso(now), type: "event_msg", payload: { type: "item_completed", turn_id: turn, completed_at_ms: now, item: row } })).join(""));
  const db = threads();
  db.prepare("update threads set updated_at_ms = ? where id = ?").run(now, thread);
  db.close();
}
const codexAsked = (turn: string, prompt: string, added: string, pictures: { type: string; path: string }[] = []) => [
  { type: "event_msg", payload: { type: "task_started", turn_id: turn } },
  { type: "UserMessage", content: [{ type: "text", text: prompt }, ...pictures] },
  // The request's own item names a picture by where its file lies. What went to the model holds the picture itself,
  // and is written beside it, as the real client writes it: that is where a picture is read from later.
  ...(pictures.length ? [{ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: prompt },
    ...pictures.filter((one) => existsSync(one.path)).map((one) => ({ type: "input_image", image_url: "data:" + (KINDS[one.path.split(".").pop()?.toLowerCase() ?? ""] ?? "image/png") + ";base64," + readFileSync(one.path).toString("base64") }))],
    internal_chat_message_metadata_passthrough: { turn_id: turn, content_item_kinds: ["user.text", ...pictures.map(() => "user.image")] } } }] : []),
  // what a hook put with the prompt is a message of its own, beside it
  ...(added ? [{ type: "response_item", payload: { type: "message", id: "hook-" + turn, role: "developer", content: [{ type: "input_text", text: added }], internal_chat_message_metadata_passthrough: { turn_id: turn, content_item_kinds: ["hooks.additional_context"] } } }] : [])];
const codexChanged = (change: { path: string; after: string; added: string }) => [{ type: "FileChange", status: "completed", changes: { [change.path]: { type: "update", unified_diff: "@@ -1,1 +1,2 @@\n " + change.after + "\n+" + change.added } } }];
const codexAnswered = (turn: string, text: string) => [{ type: "AgentMessage", phase: "final_answer", content: [{ type: "Text", text }] }, { type: "event_msg", payload: { type: "task_complete", turn_id: turn } }];

/** The folder Gemini CLI keeps the sessions of a project folder in: the one that says it is that folder's, or a new
 *  one named after the folder. */
function geminiChats(cwd: string): string {
  const tmp = join(GEMINI, "tmp");
  for (const name of existsSync(tmp) ? readdirSync(tmp) : []) {
    const mark = join(tmp, name, ".project_root");
    if (existsSync(mark) && readFileSync(mark, "utf8").trim() === cwd) return join(tmp, name, "chats");
  }
  let name = basename(cwd);
  for (let n = 2; existsSync(join(tmp, name)); n += 1) name = basename(cwd) + "-" + n;
  mkdirSync(join(tmp, name, "chats"), { recursive: true });
  writeFileSync(join(tmp, name, ".project_root"), cwd);
  return join(tmp, name, "chats");
}

/** The record of a Gemini CLI session, by its id or the beginning of it, with the folder it works in; null when it
 *  has none. */
function geminiKept(session: string): { id: string; cwd: string; title: string; record: string } | null {
  const tmp = join(GEMINI, "tmp");
  if (!session) return null;
  for (const name of existsSync(tmp) ? readdirSync(tmp) : []) {
    const chats = join(tmp, name, "chats");
    for (const file of existsSync(chats) ? readdirSync(chats).filter((one) => one.endsWith(".json")) : []) {
      const doc = JSON.parse(readFileSync(join(chats, file), "utf8"));
      if (!String(doc.sessionId).startsWith(session)) continue;
      const first = doc.messages.find((one: any) => one.type === "user");
      return { id: doc.sessionId, cwd: readFileSync(join(tmp, name, ".project_root"), "utf8").trim(), title: doc.summary ?? short(typedOf(String(first?.content?.[0]?.text ?? "")), 60), record: join(chats, file) };
    }
  }
  return null;
}

/** Where the record of a Gemini CLI session is, or is to be: beside the others of the folder it works in. */
const geminiPath = (session: string, cwd: string) => geminiKept(session)?.record ?? join(geminiChats(cwd), "session-" + session.slice(0, 8) + ".json");

/** As Gemini CLI writes a prompt. What the hook gave is a text part of its own after what was typed, its < and >
 *  escaped; what was typed is kept again as displayContent. A session's record begins with its first prompt. */
function geminiAsked(record: string, session: string, cwd: string, prompt: string, added: string): void {
  const now = Date.now();
  const doc = existsSync(record) ? JSON.parse(readFileSync(record, "utf8"))
    : { sessionId: session, projectHash: createHash("sha256").update(cwd).digest("hex"), kind: "main", startTime: iso(now), messages: [] };
  const hook = added ? [{ text: "<hook_context>" + added.replaceAll("<", "&lt;").replaceAll(">", "&gt;") + "</hook_context>" }] : [];
  doc.messages.push({ id: "user-" + now, type: "user", timestamp: iso(now), content: [{ text: prompt }, ...hook], displayContent: [{ text: prompt }] });
  writeFileSync(record, JSON.stringify({ ...doc, lastUpdated: iso(now) }));
}

/** As Gemini CLI writes what the agent did and said: a call of its tool that changes a file (done, or cancelled when
 *  it was not allowed), and its answer, each with the model it ran on. */
function geminiAnswered(record: string, text: string, model: string, change?: { path: string; after: string; added: string }, done = true): void {
  const doc = JSON.parse(readFileSync(record, "utf8"));
  const now = Date.now();
  if (change) {
    doc.messages.push({ id: "gemini-" + now + "-tool", type: "gemini", timestamp: iso(now), model, content: "",
      toolCalls: [{ id: "replace-" + now, name: "replace", status: done ? "success" : "cancelled", timestamp: iso(now), args: { file_path: change.path },
        resultDisplay: done ? { filePath: change.path, isNewFile: false, fileDiff: "@@ -1,1 +1,2 @@\n " + change.after + "\n+" + change.added } : "cancelled" }] });
  }
  doc.messages.push({ id: "gemini-" + now, type: "gemini", timestamp: iso(now + 1), model, content: [{ text }] });
  writeFileSync(record, JSON.stringify({ ...doc, lastUpdated: iso(now + 1) }));
}

/** As the Gemini app and the agy CLI write the beginning of a turn: what was typed, and the system message the hook put
 *  in after it, each a step. */
function appAsked(prompt: string, added: string): AppStep[] {
  const now = Date.now();
  return [
    appStep(14, "u" + now, now, field(19, field(2, prompt))),
    ...(added ? [appStep(101, "h" + now, now, field(114, field(1, "The following system message was injected by a PreInvocation hook:\n" + added)))] : []),
  ];
}
const appAnswered = (text: string) => appStep(15, "r" + Date.now(), Date.now(), field(20, field(1, text)));
/** A change to NOTES.md as a step: done (3), or refused (7). Before either, it waits to be allowed (9), with no result yet. */
const appChanged = (change: { path: string; after: string; added: string }, done: boolean) =>
  appStep(132, "e" + Date.now(), Date.now(), fileEditResult(change.path, 3, [[3, change.after], [1, change.added]]), done ? 3 : 7);
const appAsks = () => appStep(132, "e" + Date.now(), Date.now(), Buffer.alloc(0), 9);

// ---------- as the ACP server of Gemini CLI or of the agy CLI, run by the tool ----------

/** What differs between the two CLIs as they are stood in for. own: the model a session is opened with, whatever it
 *  ran on before, as the real CLIs do. ranOn: the model the record says an answer ran on. named: whether the answer
 *  says its model (it does when that is not the one the demo's session of this CLI runs on). kept: whether there is a
 *  session to load. record: where a session's record is, or is to be. asked, answered: the record written, the
 *  request at once as the real CLIs do, and the rest of the turn as it ends. asks (the agy CLI): what the record
 *  says while a change waits to be allowed, which the rest of the turn then settles. */
interface AcpStandIn {
  client: "gemini" | "agy";
  own: string;
  offered: string[];
  ranOn(model: string): string;
  named(model: string): boolean;
  kept(session: string): boolean;
  record(session: string, cwd: string): string;
  asked(record: string, session: string, cwd: string, prompt: string, added: string): void;
  asks?(record: string, session: string): void;
  answered(record: string, session: string, text: string, model: string, change: { path: string; after: string; added: string } | null, done: boolean): void;
}

const AGY_CLI: AcpStandIn = {
  client: "agy",
  own: "demo-agy-default",
  offered: ["demo-agy-default", MODEL.agy, "demo-agy-mini"],
  ranOn: (model) => model,
  named: (model) => model !== MODEL.agy,
  kept: (session) => Boolean(agyListed(session)) && existsSync(agyRecord(session)),
  record: (session) => agyRecord(session),
  asked(record, session, cwd, prompt, added) {
    // as the real CLI does: a conversation opened anew is on the CLI's list from its first request
    if (!agyListed(session)) listConversation(AGY, { id: session, title: short(typedOf(prompt), 60), cwd, at: Date.now() });
    addSteps(record, session, appAsked(prompt, added));
  },
  // as the real CLI does: the call of the tool is a step that waits (9), and its list says the conversation is at work
  asks: (record, session) => addSteps(record, session, [appAsks()], undefined, Date.now(), { atWork: true }),
  answered: (record, session, text, model, change, done) => addSteps(record, session, [...(change ? [appChanged(change, done)] : []), appAnswered(text)], model, Date.now(), { asked: Boolean(change) }),
};

const GEMINI_CLI: AcpStandIn = {
  client: "gemini",
  own: "auto", // the CLI's own setting chooses a model for each request: the record names the one chosen
  offered: ["auto", MODEL.gemini, "gemini-2.5-pro"],
  ranOn: (model) => (model === "auto" ? MODEL.gemini : model),
  named: (model) => model !== "auto",
  kept: (session) => Boolean(geminiKept(session)),
  record: geminiPath,
  asked: geminiAsked,
  answered: (record, _session, text, model, change, done) => geminiAnswered(record, text, model, change ?? undefined, done),
};

function asAcp(cli: AcpStandIn): void {
  const cwd = process.cwd();
  const out = (message: unknown) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...(message as object) }) + "\n");
  const update = (sessionId: string, value: unknown) => out({ method: "session/update", params: { sessionId, update: value } });
  const waiting = new Map<number, (allow: boolean) => void>();
  let asking = 1000;
  let model = cli.own;
  const models = () => ({ currentModelId: model, availableModels: cli.offered.map((modelId) => ({ modelId, name: modelId })) });
  createInterface({ input: process.stdin }).on("line", async (raw) => {
    let message: any;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    const { id, method, params } = message;
    if (id !== undefined && !method) {
      // the answer to a request for permission: the choice to allow once, or anything else
      waiting.get(id)?.(message.result?.outcome?.optionId === "allow");
      waiting.delete(id);
      return;
    }
    if (method === "initialize") return out({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } } } });
    // As the real CLIs do: a session opened anew has its id at once
    if (method === "session/new") return out({ id, result: { sessionId: randomUUID(), models: models() } });
    if (method === "session/load") {
      const session = String(params?.sessionId ?? "");
      if (!cli.kept(session)) {
        return out({ id, error: cli.client === "agy" ? { code: -32603, message: "trajectory not found: " + session }
          : { code: -32603, message: "Internal error", data: { details: "Invalid session identifier \"" + session + "\".\n  Searched for sessions in " + cwd + "." } } });
      }
      update(session, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "(지난 대화를 다시 들려줍니다)" } });
      return out({ id, result: { ...(cli.client === "agy" ? { sessionId: session } : {}), models: models() } });
    }
    if (method === "session/set_model") {
      model = String(params?.modelId ?? model);
      return out({ id, result: {} });
    }
    if (method !== "session/prompt") return out({ id, error: { code: -32601, message: "Method not found" } });
    const session = String(params?.sessionId ?? "");
    const blocks: any[] = Array.isArray(params?.prompt) ? params.prompt : [];
    const prompt = String(blocks.find((block) => block?.type === "text")?.text ?? "");
    const pictures = blocks.filter((block) => block?.type === "image");
    const extra: Extra = { pictures: pictures.map((block) => String(block.mimeType) + " " + size(Buffer.from(String(block.data ?? ""), "base64").length)), ...(cli.named(model) ? { model } : {}) };
    const record = cli.record(session, cwd);
    const added = hooked(session, prompt, cwd, record, cli.client);
    // what was typed is written at once, as the real CLIs do; the rest of the turn as it ends
    cli.asked(record, session, cwd, prompt, added);
    let change: { path: string; after: string; added: string } | null = null;
    let allowed = false;
    if (wantsEdit(prompt)) {
      change = edit(cwd, prompt);
      const call = { toolCallId: "edit-" + Date.now(), title: "NOTES.md", kind: "edit", locations: [{ path: change.path }] };
      update(session, { sessionUpdate: "tool_call", status: "pending", ...call });
      const asked = change;
      cli.asks?.(record, session);
      allowed = await new Promise<boolean>((resolve) => {
        const ask = asking++;
        waiting.set(ask, resolve);
        out({ id: ask, method: "session/request_permission", params: { sessionId: session, toolCall: { ...call, content: [{ type: "diff", path: asked.path, oldText: asked.after, newText: asked.after + "\n" + asked.added }] },
          options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] } });
      });
      if (allowed) apply(change);
    }
    const text = answer(prompt, added, change ? (allowed ? "done" : "refused") : null, extra);
    for (let at = 0; at < text.length; at += 14) {
      update(session, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: text.slice(at, at + 14) } });
      await pause(12);
    }
    cli.answered(record, session, text, cli.ranOn(model), change, allowed);
    out({ id, result: { stopReason: "end_turn" } });
  });
}

/** A conversation on the agy CLI's list, by its id or the beginning of it: its id, its title, and the folder it works in. */
function agyListed(conversation: string): { id: string; title: string; cwd: string } | null {
  const list = join(AGY, "conversation_summaries.db");
  if (!conversation || !existsSync(list)) return null;
  const db = new DatabaseSync(list, { readOnly: true, timeout: 5000 });
  const row = db.prepare("select conversation_id, title, workspace_uris from conversation_summaries where conversation_id like ?").get(conversation + "%") as { conversation_id: string; title: string; workspace_uris: string } | undefined;
  db.close();
  return row ? { id: row.conversation_id, title: row.title, cwd: fileURLToPath(JSON.parse(row.workspace_uris)[0]) } : null;
}

// ---------- as Claude Code, run headless by the tool ----------

function asClaude(args: string[]): void {
  const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const fresh = flag("--session-id");
  const session = fresh ?? flag("--resume") ?? "";
  // --resume <other> --fork-session --session-id <new> --resume-session-at <record>: the other session, carried on
  // under an id of its own from the answer that record holds
  const forked = args.includes("--fork-session") ? { from: flag("--resume") ?? "", at: flag("--resume-session-at") ?? "" } : null;
  const cwd = process.cwd();
  const out = (value: unknown) => process.stdout.write(JSON.stringify(value) + "\n");
  const waiting = new Map<string, (allow: boolean) => void>();
  let begun = false;
  createInterface({ input: process.stdin }).on("line", async (raw) => {
    let message: any;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (message.type === "control_response") {
      const id = message.response?.request_id;
      waiting.get(id)?.(message.response?.response?.behavior === "allow");
      waiting.delete(id);
      return;
    }
    if (message.type !== "user" || begun) return;
    begun = true;
    const blocks: any[] = Array.isArray(message.message?.content) ? message.message.content : [];
    const prompt = String(blocks.find((block) => block?.type === "text")?.text ?? "");
    const pictures = blocks.filter((block) => block?.type === "image");
    const model = flag("--model");
    const extra: Extra = { pictures: pictures.map((block) => String(block.source?.media_type) + " " + size(Buffer.from(String(block.source?.data ?? ""), "base64").length)), ...(model && model !== MODEL.claude ? { model } : {}) };
    const record = transcriptPath(cwd, session);
    if (!fresh && !existsSync(record)) return out({ type: "result", is_error: true, result: "No conversation found with session ID: " + session });
    if (args.includes("--no-session-persistence")) {
      // Asked apart for a summary: of a copy that is not saved, so nothing is written and no hook is run; what it
      // was given to act with is said back
      const rows = readFileSync(record, "utf8").split("\n").filter(Boolean).map((row) => JSON.parse(row)).filter(claudeAsks);
      const first = rows[0]?.message?.content;
      const settings = JSON.parse(flag("--settings") ?? "{}");
      const given = ["기록 남기지 않음", "도구 " + (flag("--tools") === "" ? "없음" : flag("--tools") ?? "기본"), "모드 " + flag("--permission-mode"), "물음 " + flag("--permission-prompts"), args.includes("--strict-mcp-config") ? "MCP 없음" : "MCP 있음",
        "플러그인 " + Object.values(settings.enabledPlugins ?? {}).filter((enabled) => enabled === false).length + "개 꺼짐", args.includes("--disable-slash-commands") ? "명령 없음" : "명령 있음", settings.disableAllHooks ? "훅 꺼짐" : "훅 켜짐"];
      const text = summaryOf(typeof first === "string" ? first : String(first?.find?.((block: any) => block?.type === "text")?.text ?? ""), rows.length, given);
      out({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "text" } } });
      out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
      return out({ type: "result", is_error: false });
    }
    if (forked) {
      // As Claude Code does: the fork's record says which session it comes from, and begins with that session's
      // records up to the one named, each a copy under the fork's id.
      const other = transcriptPath(cwd, forked.from);
      if (!existsSync(other)) return out({ type: "result", is_error: true, result: "No conversation found with session ID: " + forked.from });
      const rows = readFileSync(other, "utf8").split("\n").filter(Boolean).map((row) => JSON.parse(row));
      const upTo = rows.findIndex((row) => row.uuid === forked.at);
      if (upTo === -1) return out({ type: "result", is_error: true, result: "No message found with message.uuid of: " + forked.at });
      // Only what the talk stands on at that record is carried over: a talk that was taken back leaves the rest
      // behind. Each record names the one before it; one that names none follows the one written before it.
      const stands = new Set<number>();
      for (let at = upTo; at >= 0 && !stands.has(at);) {
        stands.add(at);
        const named = typeof rows[at].parentUuid === "string" ? rows.findIndex((row) => row.uuid === rows[at].parentUuid) : -1;
        at = named !== -1 ? named : rows[at].parentUuid === null && claudeAsks(rows[at]) ? -1 : at - 1;
      }
      const copied = rows.filter((row, at) => stands.has(at) && typeof row.uuid === "string").map((row) => ({ ...row, sessionId: session }));
      // a fork of a fork names the whole way it came, the session it was forked from last
      const way = [...(rows.find((row) => row.type === "derived-from")?.sessions ?? []), { type: "claude_code_session", id: forked.from, via: "fork" }];
      mkdirSync(dirname(record), { recursive: true });
      writeFileSync(record, line({ type: "derived-from", v: 1, sessionId: session, sessions: way }) + copied.map(line).join(""));
      extra.kept = copied.filter(claudeAsks).length;
    }
    const title = flag("--name");
    if (title) {
      mkdirSync(dirname(record), { recursive: true });
      appendFileSync(record, line({ type: "custom-title", sessionId: session, customTitle: title }));
    }
    const added = hooked(session, prompt, cwd, record, "claude");
    claudeRecord(session, cwd, claudeAsked(prompt, added, pictures));
    let edited: "done" | "refused" | null = null;
    if (wantsEdit(prompt)) {
      const change = edit(cwd, prompt);
      const input = { file_path: change.path, old_string: change.after, new_string: change.after + "\n" + change.added };
      out({ type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input }] } });
      const allow = await new Promise<boolean>((resolve) => {
        const id = randomUUID();
        waiting.set(id, resolve);
        out({ type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name: "Edit", input } });
      });
      if (allow) {
        apply(change);
        claudeRecord(session, cwd, claudeChanged(change));
      }
      edited = allow ? "done" : "refused";
    }
    const fails = failing(prompt);
    const text = fails ? "하던 답이 여기서 끊깁니다" : answer(prompt, added, edited, extra);
    if (fails !== "once") out({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "text" } } });
    for (let at = 0; fails !== "once" && at < text.length; at += 14) {
      out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: text.slice(at, at + 14) } } });
      await pause(12);
    }
    if (fails) {
      // As Claude Code does: what went wrong is written as an answer, so that the record reads as if the turn had ended
      claudeRecord(session, cwd, claudeAnswered("API Error: " + BROKEN).map((row) => ({ ...row, isApiErrorMessage: true })));
      return out({ type: "result", is_error: true, result: "API Error: " + BROKEN });
    }
    claudeRecord(session, cwd, claudeAnswered(text, model ?? MODEL.claude));
    out({ type: "result", is_error: false });
  });
}

// ---------- as the Codex app server, run by the tool ----------

/** How far into a thread's record a fork of it goes that keeps its turns up to one of them: in which file (by that
 *  file's own id), and to the end of the last line there that tells of that turn (to the end of the newest file
 *  when no turn is named). The turn is looked for back through the files the thread's talk lies in. Null when it is
 *  not there. */
function endOf(thread: string, lastTurn: string | null): { file: string; end: number } | null {
  let path: string | null = recordOf(thread);
  let within = Infinity; // how much of the file is of the thread's talk
  for (let guard = 0; path && guard < 24; guard += 1) {
    const whole = readFileSync(path);
    const upTo = Math.min(within, whole.length);
    if (!lastTurn) return { file: ownId(path), end: upTo };
    let end: number | null = null;
    let at = 0;
    const rows = whole.subarray(0, upTo).toString("utf8").split("\n");
    for (const row of rows) {
      at += Buffer.byteLength(row) + 1;
      if (row.includes('"turn_id":' + JSON.stringify(lastTurn))) end = Math.min(at, upTo);
    }
    if (end !== null) return { file: ownId(path), end };
    let base: any = null;
    try {
      base = JSON.parse(rows[0])?.payload?.history_base;
    } catch { /* no first line */ }
    const before: string | null = base ? fileOf(String(base.thread_id)) : null;
    if (!before || !basename(before).startsWith("rollout-" + thread)) return null; // another thread's file: the turn is not this thread's
    path = before;
    within = Number(base.end_byte_offset);
  }
  return null;
}
/** How many requests a record file holds in its first so many bytes, with those of the files its history lies in. */
function keptIn(own: string, end: number): number {
  const path = fileOf(own);
  if (!path) return 0;
  const rows = readFileSync(path).subarray(0, end).toString("utf8").split("\n").filter(Boolean).map((row) => { try { return JSON.parse(row); } catch { return null; } });
  const base = rows[0]?.payload?.history_base;
  return rows.filter((row) => row?.payload?.type === "item_completed" && row.payload.item?.type === "UserMessage").length + (base ? keptIn(base.thread_id, base.end_byte_offset) : 0);
}

function asCodex(): void {
  const out = (value: unknown) => process.stdout.write(JSON.stringify(value) + "\n");
  const waiting = new Map<number, (allow: boolean) => void>();
  let serial = 100;
  // apart: a fork that is not written down (ephemeral), asked for a summary; what it was given to act with
  let thread: { id: string; cwd: string; kept?: number; apart?: { from: string; first: string; sandbox: string; approval: string; config: Record<string, any> } } | null = null;
  const turn = async (id: number, prompt: string, pictures: { type: string; path: string }[], model: string | undefined) => {
    if (!thread) return out({ id, error: { message: "no thread" } });
    if (thread.apart) {
      // nothing is written and no hook is run; what it was given to act with is said back
      const { from, first, sandbox, approval, config } = thread.apart;
      out({ id, result: { turn: { id: "turn-" + Date.now().toString(36) } } });
      const off = (prefix: string) => Object.keys(config).filter((key) => key.startsWith(prefix) && key.endsWith(".enabled") && config[key] === false).length;
      const given = ["기록 남기지 않음", "샌드박스 " + sandbox + "/" + (turnSandbox ?? "?"), "승인 " + approval + "/" + (turnApproval ?? "?"), config["features.hooks"] === false ? "훅 꺼짐" : "훅 켜짐",
        config["features.apps"] === false ? "앱 꺼짐" : "앱 켜짐", "MCP 서버 " + off("mcp_servers.") + "개 꺼짐", "플러그인 " + Object.values(config.plugins ?? {}).filter((one: any) => one?.enabled === false).length + "개 꺼짐"];
      const text = summaryOf(first, keptIn(from, Infinity), given);
      out({ method: "item/started", params: { item: { type: "agentMessage" } } });
      out({ method: "item/agentMessage/delta", params: { delta: text } });
      return out({ method: "turn/completed", params: { turn: { status: "completed" } } });
    }
    const extra: Extra = { pictures: pictures.map((one) => (KINDS[one.path.split(".").pop()?.toLowerCase() ?? ""] ?? "image") + " " + (existsSync(one.path) ? size(statSync(one.path).size) : "(읽을 수 없음)")), ...(model ? { model } : {}) };
    if (thread.kept !== undefined) extra.kept = thread.kept; // said once, in the fork's first answer
    delete thread.kept;
    const turnId = "turn-" + Date.now().toString(36);
    out({ id, result: { turn: { id: turnId } } });
    const db = threads();
    db.prepare("update threads set first_user_message = ?, title = ? where id = ? and first_user_message = ''").run(typedOf(prompt), short(typedOf(prompt) || "(조각만 보냄)", 80), thread.id);
    // a model asked for with a turn is the thread's from then on, as with the real client
    if (model) db.prepare("update threads set model = ? where id = ?").run(model, thread.id);
    db.close();
    if (model) appendFileSync(recordOf(thread.id), line({ timestamp: iso(Date.now()), type: "turn_context", payload: { cwd: thread.cwd, model, approval_policy: "on-request", sandbox_policy: { type: "workspace-write" } } }));
    const added = hooked(thread.id, prompt, thread.cwd, recordOf(thread.id), "codex");
    // the record names a picture the way the real client's record does
    codexRecord(thread.id, turnId, codexAsked(turnId, prompt, added, pictures.map((one) => ({ type: "local_image", path: one.path }))));
    if (/한참 생각/.test(typedOf(prompt))) await pause(3000);
    let edited: "done" | "refused" | null = null;
    if (wantsEdit(prompt)) {
      const change = edit(thread.cwd, prompt);
      const itemId = "item-" + turnId;
      out({ method: "item/started", params: { item: { type: "fileChange", id: itemId, changes: [{ path: change.path, diff: " " + change.after + "\n+" + change.added }] } } });
      const allow = await new Promise<boolean>((resolve) => {
        serial += 1;
        waiting.set(serial, resolve);
        out({ id: serial, method: "item/fileChange/requestApproval", params: { itemId, reason: "데모 에이전트가 NOTES.md에 한 줄을 적으려 합니다" } });
      });
      if (allow) {
        apply(change);
        codexRecord(thread.id, turnId, codexChanged(change));
      }
      edited = allow ? "done" : "refused";
    }
    const fails = failing(prompt);
    const text = fails ? "하던 답이 여기서 끊깁니다" : answer(prompt, added, edited, extra);
    if (fails !== "once") out({ method: "item/started", params: { item: { type: "agentMessage" } } });
    for (let at = 0; fails !== "once" && at < text.length; at += 14) {
      out({ method: "item/agentMessage/delta", params: { delta: text.slice(at, at + 14) } });
      await pause(12);
    }
    if (fails) {
      codexRecord(thread.id, turnId, [{ type: "event_msg", payload: { type: "task_complete", turn_id: turnId } }]);
      return out({ method: "turn/completed", params: { turn: { status: "failed", error: { message: BROKEN } } } });
    }
    codexRecord(thread.id, turnId, codexAnswered(turnId, text));
    out({ method: "turn/completed", params: { turn: { status: "completed" } } });
  };
  let turnSandbox: string | undefined; // what the last turn was started with, for a thread asked apart
  let turnApproval: string | undefined;
  createInterface({ input: process.stdin }).on("line", (raw) => {
    let message: any;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    const params = message.params ?? {};
    if (message.method === undefined && waiting.has(message.id)) {
      waiting.get(message.id)!(message.result?.decision === "accept");
      waiting.delete(message.id);
    } else if (message.method === "initialize") out({ id: message.id, result: {} });
    // what the person's settings give a thread to act with: one MCP server on and one off, and the tool's own plugin
    else if (message.method === "config/read") out({ id: message.id, result: { config: { mcp_servers: { demo_notes: { enabled: true, command: "demo-notes" }, demo_off: { enabled: false, command: "demo-off" } }, plugins: { "context-flow@context-flow": { enabled: true } } } } });
    else if (message.method === "model/list") out({ id: message.id, result: { data: [{ model: MODEL.codex, displayName: "Demo Codex 1", hidden: false }, { model: "demo-codex-mini", displayName: "Demo Codex mini", hidden: false }, { model: "demo-codex-old", displayName: "Demo Codex (hidden)", hidden: true }], nextCursor: null } });
    else if (message.method === "thread/start") {
      const id = "0de0" + randomUUID().slice(4);
      const cwd = String(params.cwd ?? process.cwd());
      const now = Date.now();
      mkdirSync(dirname(rolloutPath(id)), { recursive: true });
      writeFileSync(rolloutPath(id), line({ timestamp: iso(now), type: "session_meta", payload: { id, cwd } })
        + line({ timestamp: iso(now), type: "turn_context", payload: { cwd, model: params.model ?? MODEL.codex, approval_policy: params.approvalPolicy ?? "on-request", sandbox_policy: { type: params.sandbox ?? "workspace-write" } } }));
      const db = threads();
      db.prepare("insert into threads (id, rollout_path, cwd, title, name, model, created_at_ms, updated_at_ms, thread_source, source, archived, first_user_message, attached_thread_parent_id) values (?, ?, ?, '', null, ?, ?, ?, null, 'cli', 0, '', null)")
        .run(id, rolloutPath(id), cwd, String(params.model ?? MODEL.codex), now, now);
      db.close();
      thread = { id, cwd };
      out({ id: message.id, result: { thread: { id } } });
    } else if (message.method === "thread/fork" && params.ephemeral === true) {
      // As the real server does with an ephemeral fork: a thread that lives in this process only, its record not written
      const db = threads();
      const row = db.prepare("select id, cwd, first_user_message from threads where id = ?").get(String(params.threadId ?? "")) as { id: string; cwd: string; first_user_message: string } | undefined;
      db.close();
      if (!row) return out({ id: message.id, error: { message: "no rollout found for thread id " + params.threadId } });
      const id = "0de0" + randomUUID().slice(4);
      thread = { id, cwd: String(params.cwd ?? row.cwd), apart: { from: row.id, first: row.first_user_message, sandbox: String(params.sandbox), approval: String(params.approvalPolicy), config: params.config ?? {} } };
      out({ id: message.id, result: { thread: { id } } });
    } else if (message.method === "thread/fork") {
      // As the real server does: the fork is a thread of its own whose record says which thread it comes from and how
      // far into that thread's record its history goes. Nothing of the other thread is copied.
      const db = threads();
      const row = db.prepare("select id, cwd, model from threads where id = ?").get(String(params.threadId ?? "")) as { id: string; cwd: string; model: string } | undefined;
      if (!row) {
        db.close();
        return out({ id: message.id, error: { message: "no rollout found for thread id " + params.threadId } });
      }
      const kept = endOf(row.id, typeof params.lastTurnId === "string" ? params.lastTurnId : null);
      if (kept === null) {
        db.close();
        return out({ id: message.id, error: { message: "turn not found in thread: " + params.lastTurnId } });
      }
      const id = "0de0" + randomUUID().slice(4);
      const cwd = String(params.cwd ?? row.cwd);
      const model = String(params.model ?? row.model ?? MODEL.codex);
      const now = Date.now();
      writeFileSync(rolloutPath(id), line({ timestamp: iso(now), type: "session_meta", payload: { id, cwd, forked_from_id: row.id, history_mode: "paginated", history_base: { thread_id: kept.file, end_byte_offset: kept.end } } })
        + line({ timestamp: iso(now), type: "turn_context", payload: { cwd, model, approval_policy: params.approvalPolicy ?? "on-request", sandbox_policy: { type: params.sandbox ?? "workspace-write" } } }));
      db.prepare("insert into threads (id, rollout_path, cwd, title, name, model, created_at_ms, updated_at_ms, thread_source, source, archived, first_user_message, attached_thread_parent_id) values (?, ?, ?, '', null, ?, ?, ?, null, 'cli', 0, '', null)")
        .run(id, rolloutPath(id), cwd, model, now, now);
      db.close();
      thread = { id, cwd, kept: keptIn(kept.file, kept.end) };
      out({ id: message.id, result: { thread: { id } } });
    } else if (message.method === "thread/name/set") {
      const db = threads();
      db.prepare("update threads set name = ? where id = ?").run(String(params.name ?? ""), String(params.threadId ?? ""));
      db.close();
      out({ id: message.id, result: {} });
    } else if (message.method === "thread/resume") {
      const db = threads();
      const row = db.prepare("select id, cwd from threads where id = ?").get(String(params.threadId ?? "")) as { id: string; cwd: string } | undefined;
      db.close();
      if (!row) return out({ id: message.id, error: { message: "no rollout found for thread id " + params.threadId } });
      thread = { id: row.id, cwd: row.cwd };
      out({ id: message.id, result: { thread: { id: row.id } } });
    } else if (message.method === "turn/start") {
      const input: any[] = Array.isArray(params.input) ? params.input : [];
      turnSandbox = params.sandboxPolicy?.type;
      turnApproval = params.approvalPolicy;
      void turn(message.id, String(input.find((one) => one?.type === "text")?.text ?? ""), input.filter((one) => one?.type === "localImage" && typeof one.path === "string"), typeof params.model === "string" ? params.model : undefined);
    }
    else if (message.method === "turn/interrupt") out({ method: "turn/completed", params: { turn: { status: "interrupted" } } });
  });
}

// ---------- as a person typing in the session's own window ----------

/** A session of the demo by its short name, by its id, or by the beginning of its id. */
function find(name: string): { id: string; client: Client; cwd: string; title: string } | null {
  const known = SESSIONS[name];
  if (known) return { id: known.id, client: known.client, cwd: PROJECTS[known.project].root, title: known.title };
  if (name === "gemini") return { id: GEMINI_SESSION.id, client: "gemini", cwd: PROJECTS.web.root, title: GEMINI_SESSION.title };
  if (name === "gemini-app") return { id: GEMINI_APP_SESSION.id, client: "antigravity", cwd: PROJECTS.web.root, title: GEMINI_APP_SESSION.title };
  if (name === "agy") return { id: AGY_SESSION.id, client: "agy", cwd: PROJECTS.web.root, title: AGY_SESSION.title };
  const db = threads();
  const row = db.prepare("select id, cwd, title from threads where id like ?").get(name + "%") as { id: string; cwd: string; title: string } | undefined;
  db.close();
  if (row) return { id: row.id, client: "codex", cwd: row.cwd, title: row.title };
  const top = join(CLAUDE, "projects");
  for (const folder of existsSync(top) ? readdirSync(top) : []) {
    const file = readdirSync(join(top, folder)).find((one) => one.endsWith(".jsonl") && one.startsWith(name));
    if (!file) continue;
    const first = readFileSync(join(top, folder, file), "utf8").split("\n").map((one) => { try { return JSON.parse(one); } catch { return null; } }).find((one) => one?.cwd);
    if (first) return { id: file.slice(0, -6), client: "claude", cwd: first.cwd, title: short(String(first.message?.content ?? file), 60) };
  }
  // (the Gemini app's conversation is on the agy CLI's list too, and is not the CLI's: its steps are not there)
  const agy = agyListed(name);
  if (agy && existsSync(agyRecord(agy.id))) return { ...agy, client: "agy" };
  const gemini = geminiKept(name);
  return gemini ? { id: gemini.id, client: "gemini", cwd: gemini.cwd, title: gemini.title } : null;
}

function say(name: string, prompt: string): void {
  const who = name ? find(name) : null;
  if (!who || !prompt) {
    console.error("쓰는 법: npm run demo:say -- <세션> \"<할 말>\"\n세션 이름: " + Object.entries(SESSIONS).map(([short, one]) => short + " (" + one.title + ")").join(", ")
      + ", gemini (" + GEMINI_SESSION.title + ", Gemini CLI), gemini-app (" + GEMINI_APP_SESSION.title + ", Gemini 앱), agy (" + AGY_SESSION.title + ", agy CLI)\n데모 중에 새로 만든 세션은 id의 앞머리로 부릅니다.");
    process.exit(1);
  }
  const record = { codex: () => recordOf(who.id), claude: () => transcriptPath(who.cwd, who.id), gemini: () => geminiPath(who.id, who.cwd), antigravity: appRecord, agy: () => agyRecord(who.id), orca: () => "" }[who.client]();
  const added = hooked(who.id, prompt, who.cwd, record, who.client);
  const change = wantsEdit(prompt) && (who.client === "codex" || who.client === "claude") ? edit(who.cwd, prompt) : null; // the others' stand-in only answers
  if (change) apply(change); // in its own window the person is there to allow it
  const text = answer(prompt, added, change ? "done" : null);
  if (who.client === "codex") {
    const turn = "turn-" + Date.now().toString(36);
    codexRecord(who.id, turn, [...codexAsked(turn, prompt, added), ...(change ? codexChanged(change) : []), ...codexAnswered(turn, text)]);
  } else if (who.client === "claude") claudeRecord(who.id, who.cwd, [...claudeAsked(prompt, added), ...(change ? claudeChanged(change) : []), ...claudeAnswered(text)]);
  else if (who.client === "gemini") {
    geminiAsked(record, who.id, who.cwd, prompt, added);
    geminiAnswered(record, text, MODEL.gemini);
  }
  else addSteps(record, who.id, [...appAsked(prompt, added), appAnswered(text)], who.client === "agy" ? MODEL.agy : undefined);
  // the person has answered in that window: the session no longer waits for them there
  const live = join(CLAUDE, "sessions");
  for (const file of existsSync(live) ? readdirSync(live) : []) {
    try {
      const row = JSON.parse(readFileSync(join(live, file), "utf8"));
      if (row.sessionId === who.id) writeFileSync(join(live, file), JSON.stringify({ ...row, status: "idle", waitingFor: undefined, statusUpdatedAt: Date.now() }));
    } catch { /* not a session file */ }
  }
  const carried = [...added.matchAll(PIECE)].length;
  console.log("‘" + who.title + "’ 세션의 창에서 말을 쳤습니다: “" + short(prompt, 60) + "”\n" + (carried ? "훅이 걸려 있던 조각 " + carried + "개를 이 말과 함께 실었습니다. 화면이 몇 초 안에 다시 읽으면 대기 선이 실선으로 바뀝니다." : "이 세션에 걸려 있던 조각은 없었습니다."));
}

const [mode, ...rest] = process.argv.slice(2);
if (mode === "claude" && rest[0] === "auth" && rest[1] === "status") {
  const out = process.env.CONTEXT_FLOW_DEMO_LOGGED_OUT;
  if (out) await pause(Number(out));
  console.log(JSON.stringify({ loggedIn: !out }));
}
else if (mode === "claude") asClaude(rest);
else if (mode === "codex") asCodex();
else if (mode === "agy" && rest[0] === "acp") asAcp(AGY_CLI);
else if (mode === "gemini" && rest[0] === "--acp") asAcp(GEMINI_CLI);
else if (mode === "gemini" && rest[0] === "--list-models") console.log("Available Gemini Models:\n\n" + GEMINI_CLI.offered.map((id) => id + " (" + (id === "auto" ? "Auto" : id) + ")\n  Context limit: 1,048,576 input tokens / 65,536 output tokens").join("\n\n"));
else if (mode === "agy" && rest[0] === "models") console.log("Fetching available models...\n" + ["demo-agy-default", MODEL.agy, "demo-agy-mini"].map((id) => id + "\t" + id).join("\n"));
else if (mode === "say") say(rest[0] ?? "", rest.slice(1).join(" "));
else {
  console.error("usage: agent.ts claude <flags> | codex app-server | agy acp | agy models | gemini --acp | gemini --list-models | say <session> <text>");
  process.exit(1);
}
