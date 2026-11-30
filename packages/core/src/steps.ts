// What a tool call was, said in a line: of what kind (reading, looking for, a command, a change, the web, a subagent)
// and on what. Both clients' calls are turned into these (claude.ts, codex.ts). Nothing of Node in here.
import type { StepKind } from "./model.ts";
import { oneLine } from "./util.ts";

const LONG = 140;
/** A path as it is shown: from the session's folder on when it lies there. */
function shortPath(path: string, cwd: string): string {
  return cwd && path.startsWith(cwd.replace(/\/+$/, "") + "/") ? path.slice(cwd.replace(/\/+$/, "").length + 1) : path;
}
const text = (value: unknown) => (typeof value === "string" ? value : "");

/** A Claude Code tool call (a tool_use block): its kind and its line. */
export function claudeStep(tool: string, input: any, cwd: string): { kind: StepKind; label: string } {
  const at = (path: unknown) => shortPath(text(path), cwd);
  const said = (kind: StepKind, label: string) => ({ kind, label: oneLine(label || tool, LONG) });
  switch (tool) {
    case "Read": case "NotebookRead": case "LS": return said("read", at(input?.file_path ?? input?.notebook_path ?? input?.path));
    case "Grep": return said("search", text(input?.pattern) + (input?.path ? " · " + at(input.path) : ""));
    case "Glob": return said("search", text(input?.pattern));
    case "Bash": case "BashOutput": case "PowerShell": return said("command", text(input?.command) || text(input?.description));
    case "Edit": case "MultiEdit": case "Write": case "NotebookEdit": return said("edit", at(input?.file_path ?? input?.notebook_path));
    case "WebFetch": return said("web", text(input?.url));
    case "WebSearch": return said("web", text(input?.query));
    case "Task": case "Agent": return said("agent", [text(input?.subagent_type), text(input?.description)].filter(Boolean).join(" · "));
  }
  // a tool of an MCP server: mcp__<server>__<tool>
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (mcp) return said("other", mcp[1] + " · " + mcp[2]);
  return said("other", tool);
}

/** A Codex item that is a step (a command, a tool of an MCP server, a search of the web, a change to files), or null
 *  for an item that is not one (what was said, the model's reasoning). The record's items are named in PascalCase,
 *  the app server's in camelCase: both are taken. */
export function codexStep(item: any, cwd: string): { kind: StepKind; tool: string; label: string; failed?: boolean } | null {
  const type = text(item?.type);
  const kind = type.toLowerCase();
  const failed = item?.status === "failed" || (typeof item?.exit_code === "number" && item.exit_code !== 0) || (typeof item?.exitCode === "number" && item.exitCode !== 0) || undefined;
  const out = (step: StepKind, label: string) => ({ kind: step, tool: type, label: oneLine(label || type, LONG), ...(failed ? { failed: true } : {}) });
  if (kind === "commandexecution") {
    // a command is run through a shell (["bash", "-lc", "…"]): the command is what was asked for
    const words = Array.isArray(item.command) ? item.command.map(String) : [];
    const asked = words.length === 3 && /(^|\/)(ba|z|fi)?sh$/.test(words[0]) && /^-l?c$/.test(words[1]) ? words[2] : words.join(" ");
    return out("command", asked || text(item.command));
  }
  if (kind === "mcptoolcall") return out("other", [text(item.server), text(item.tool)].filter(Boolean).join(" · "));
  if (kind === "websearch") return out("web", text(item.query) || text(item.action?.query));
  if (kind === "filechange") return out("edit", Object.keys(item.changes && typeof item.changes === "object" ? item.changes : {}).map((path) => shortPath(path, cwd)).join(", "));
  if (["usermessage", "agentmessage", "reasoning", "hookprompt", "contextcompaction", ""].includes(kind)) return null;
  return out(/agent|collab/.test(kind) ? "agent" : "other", text(item.prompt) || text(item.description) || type);
}
