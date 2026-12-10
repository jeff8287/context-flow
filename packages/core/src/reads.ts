// Files a session read, as its records tell it: by a tool for reading files (Claude Code's Read, Gemini CLI's
// read_file), by a command its client itself took for a reading of one (Codex says so of each command it ran), or by
// a command that prints a file (cat, head, tail, sed -n, nl, less) where the client does not say. And the lines drawn
// from them (grade "read"): a session that read a file after another had changed it took in what that one had written
// there. The record says the file was read; whether what was in it was used, it does not say.
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Item, Link, Read, Session } from "./model.ts";
import { scratch } from "./util.ts";

/** A file read by this many sessions or more, each after another had changed it, is one every session reads (a
 *  README, the text of a paper, a tool every task runs): reading it is no sign of taking in what one session wrote
 *  there. Its reads are counted, not drawn. As many as make a stretch of text common (paste.ts). On one computer's
 *  records (#125), 22 of 272 files were read so, and they made 200 of 571 lines. */
export const COMMON_READ = 5;

/** The commands that print a file as it stands. sed only with -n: otherwise it is run to change the text. */
const PRINTS = new Set(["cat", "head", "tail", "sed", "nl", "less", "more", "bat"]);

/** The files a shell command prints. Only what is plain: a word with a pattern or a variable in it is no file name. */
export function commandReads(command: string, cwd: string): string[] {
  const found: string[] = [];
  for (const part of command.split(/&&|\|\||;|\||\n/)) {
    const words = (part.trim().match(/'[^']*'|"[^"]*"|\S+/g) ?? []).map((word) => word.replace(/^(['"])(.*)\1$/, "$2"));
    const name = words[0]?.split("/").pop() ?? "";
    if (!PRINTS.has(name) || (name === "sed" && !words.includes("-n"))) continue;
    let script = name !== "sed"; // sed's first word that is not an option is its script, not a file
    for (let at = 1; at < words.length; at += 1) {
      const word = words[at];
      if (/^\d*[<>]/.test(word)) break; // what is put in or out is not read
      if (word === "-e" || (name !== "sed" && /^-[nc]$/.test(word))) { script = true; at += 1; continue; }
      if (word.startsWith("-")) continue;
      if (!script) { script = true; continue; }
      if (/[*?$`{}~]/.test(word)) continue;
      found.push(isAbsolute(word) ? word : resolve(cwd, word));
    }
  }
  return found;
}

/** The files a Claude Code tool call read. */
export function claudeReads(tool: string, input: any, cwd: string): string[] {
  if (tool === "Read" || tool === "NotebookRead") {
    const path = input?.file_path ?? input?.notebook_path;
    return typeof path === "string" && path ? [resolve(cwd, path)] : [];
  }
  if (tool === "Bash" && typeof input?.command === "string") return commandReads(input.command, cwd);
  return [];
}

/** The files a Gemini CLI tool call read. */
export function geminiReads(tool: string, args: any, cwd: string): string[] {
  if (tool === "read_file") {
    const path = args?.absolute_path ?? args?.file_path ?? args?.path;
    return typeof path === "string" && path ? [resolve(cwd, path)] : [];
  }
  if (tool === "read_many_files" && Array.isArray(args?.paths)) return args.paths.filter((path: unknown): path is string => typeof path === "string" && !/[*?{}]/.test(path)).map((path: string) => resolve(cwd, path));
  if (tool === "run_shell_command" && typeof args?.command === "string") return commandReads(args.command, typeof args.dir_path === "string" ? resolve(cwd, args.dir_path) : cwd);
  return [];
}

/** The files a Codex command read, as Codex took the command apart (parsed_cmd). A command that failed read nothing. */
export function codexReads(item: any): string[] {
  if (item?.type !== "CommandExecution" || item.status === "failed" || (typeof item.exit_code === "number" && item.exit_code !== 0)) return [];
  let cwd = "";
  try {
    cwd = typeof item.cwd === "string" ? (item.cwd.startsWith("file:") ? fileURLToPath(item.cwd) : item.cwd) : "";
  } catch {
    cwd = "";
  }
  const found: string[] = [];
  for (const part of Array.isArray(item.parsed_cmd) ? item.parsed_cmd : []) {
    if (part?.type !== "read" || typeof part.path !== "string" || !part.path) continue;
    if (isAbsolute(part.path)) found.push(part.path);
    else if (cwd) found.push(resolve(cwd, part.path));
  }
  return found;
}

/** For each file read after another session changed it: a line from the last change of it before the read to the
 *  request of the turn that read it. Only the first read of one change by one session is a line: reading it again
 *  takes in nothing new. A change the reading session made itself, or a subagent of it, is its own. What a fork or a
 *  copy holds of its parent's record (the same file read at the same moment in a session it comes from) is the
 *  parent's. common: the files every session reads (COMMON_READ), with how many sessions read each after a change. */
export function readLinks(items: Item[], reads: Read[], sessions: Session[]): { links: Link[]; common: { path: string; sessions: number }[] } {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const topOf = (id: string): string => {
    let session = byId.get(id);
    for (let guard = 0; session && (session.origin === "subagent" || session.origin === "side") && session.parentId && guard < 8; guard += 1) session = byId.get(session.parentId) ?? session;
    return session?.id ?? id;
  };
  /** The sessions a session's record holds the record of: those it was forked or copied from. */
  const above = (id: string): string[] => {
    const out: string[] = [];
    for (let session = byId.get(id), guard = 0; session?.parentId && (session.origin === "fork" || session.origin === "imported") && guard < 16; guard += 1) {
      out.push(session.parentId);
      session = byId.get(session.parentId);
    }
    return out;
  };
  const changes = new Map<string, Item[]>();
  for (const item of items) if (item.kind === "change" && item.path && !scratch(item.path)) changes.set(item.path, [...(changes.get(item.path) ?? []), item]);
  for (const list of changes.values()) list.sort((a, b) => a.at - b.at);
  const prompts = new Map<string, Item[]>();
  for (const item of items) if (item.kind === "prompt") prompts.set(item.sessionId, [...(prompts.get(item.sessionId) ?? []), item]);
  const readAt = new Set(reads.map((read) => read.sessionId + " " + read.path + " " + Math.round(read.at / 1000)));
  const readers = new Map<string, Set<string>>(); // by file: the sessions that read it after another changed it
  const found: { link: Link; path: string }[] = [];
  const seen = new Set<string>();
  for (const read of [...reads].sort((a, b) => a.at - b.at)) {
    const change = (changes.get(read.path) ?? []).findLast((item) => item.at < read.at);
    const reader = topOf(read.sessionId);
    if (!change || topOf(change.sessionId) === reader) continue;
    if (above(read.sessionId).some((id) => readAt.has(id + " " + read.path + " " + Math.round(read.at / 1000)))) continue;
    const key = change.id + ">" + reader;
    if (seen.has(key)) continue;
    seen.add(key);
    readers.set(read.path, (readers.get(read.path) ?? new Set()).add(reader));
    const asked = (prompts.get(read.sessionId) ?? []).findLast((item) => item.at <= read.at);
    found.push({
      path: read.path,
      link: {
        id: "read:" + change.id + ">" + (asked?.id ?? read.sessionId),
        grade: "read",
        kind: "read",
        from: { sessionId: change.sessionId, itemId: change.id, at: change.at },
        to: { sessionId: read.sessionId, ...(asked ? { itemId: asked.id } : {}), at: read.at },
        path: read.path,
      },
    });
  }
  const common = [...readers].filter(([, who]) => who.size >= COMMON_READ).map(([path, who]) => ({ path, sessions: who.size })).sort((a, b) => b.sessions - a.sessions);
  const skip = new Set(common.map((one) => one.path));
  return { links: found.filter((one) => !skip.has(one.path)).map((one) => one.link), common };
}
