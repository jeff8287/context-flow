// Herdr as this plugin reaches it: through its CLI (HERDR_BIN_PATH), which answers in JSON. And what ties a Herdr
// pane to a Context Flow session: the native session id Herdr's official integrations report as agent_session.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { flowHome, tell } from "./context-flow.mjs";

/** A Herdr command's answer (.result). Throws an Error whose code is Herdr's (agent_blocked, not_found, …). */
export function herdr(args) {
  const run = spawnSync(process.env.HERDR_BIN_PATH || "herdr", args, { encoding: "utf8" });
  if (run.error) throw run.error;
  if (run.status === 0) {
    try {
      return JSON.parse(run.stdout).result ?? {};
    } catch {
      return {};
    }
  }
  let failure = {};
  try {
    failure = JSON.parse(run.stderr).error ?? {};
  } catch { /* not JSON */ }
  throw Object.assign(new Error(failure.message || run.stderr.trim() || "herdr " + args[0] + " " + args[1] + " 실패"), { code: failure.code ?? "failed" });
}

/** The live agents of every workspace, each with its pane, its kind and, when an integration reported it, its session. */
export const agents = () => herdr(["agent", "list"]).agents ?? [];
/** The Context Flow session an agent runs: the id its client gives the session, which Context Flow reads too. */
export const sessionOf = (agent) => agent?.agent_session?.value ?? null;
/** The integration that makes Herdr report an agent's session, for an agent that runs none yet. */
const INTEGRATION = { claude: "claude", codex: "codex", agy: "antigravity-cli" };
export const integrationFor = (agent) => (INTEGRATION[agent?.agent] ? "herdr integration install " + INTEGRATION[agent.agent] : null);

/** How many pieces wait for a session: the files the Context Flow hook would take (pending/<session>/<piece>.json). */
export function waitingFor(session) {
  try {
    return readdirSync(join(flowHome(), "pending", session)).filter((name) => name.endsWith(".json")).length;
  } catch {
    return 0;
  }
}

/** The sidebar's $cf token of an agent's pane: the pieces waiting for its session, or nothing. It lasts ten minutes
 *  unless it is said again (a piece set or sent, an agent found or changing state, tokens.mjs), so a count that is no
 *  longer true does not stay. */
export function reportWaiting(agent) {
  const session = sessionOf(agent);
  const count = session ? waitingFor(session) : 0;
  herdr(["pane", "report-metadata", agent.pane_id, "--source", "context-flow", "--token", "cf=" + (count ? "조각 " + count : ""), "--ttl-ms", "600000"]);
  return count;
}

/** The folder of the workspace this plugin was called in: what Herdr says of the workspace, or else of the pane. */
export function workspaceFolder() {
  let context = {};
  try {
    context = JSON.parse(process.env.HERDR_PLUGIN_CONTEXT_JSON || "{}");
  } catch { /* none */ }
  const workspace = context.workspace_id ?? context.workspace?.workspace_id ?? process.env.HERDR_WORKSPACE_ID;
  const pane = context.pane_id ?? context.focused_pane_id ?? context.pane?.pane_id ?? process.env.HERDR_PANE_ID;
  const tries = [() => context.workspace?.cwd, () => workspace && herdr(["workspace", "get", workspace]).workspace?.cwd, () => pane && herdr(["pane", "get", pane]).pane?.cwd];
  for (const one of tries) {
    try {
      const folder = one();
      if (folder) return folder;
    } catch { /* the next */ }
  }
  return null;
}

/** The pane that had the focus when this plugin was called. */
export function focusedPane() {
  try {
    const context = JSON.parse(process.env.HERDR_PLUGIN_CONTEXT_JSON || "{}");
    return context.focused_pane_id ?? context.pane_id ?? context.pane?.pane_id ?? process.env.HERDR_PANE_ID ?? null;
  } catch {
    return process.env.HERDR_PANE_ID ?? null;
  }
}

/** Has Herdr type a prompt into an agent's pane now, with the pieces waiting for its session and those picked after
 *  its words. The pieces are taken from the Context Flow server first (/api/take), so that the hook in the agent's
 *  own client finds nothing to add to the same prompt, and the server is told whether the prompt went: if it did not,
 *  they wait again. How many went. */
export async function sendNow({ pane, project, session, text = "", pieces = [] }) {
  const taken = await tell("/api/take", { project, session, via: "herdr", pieces });
  if (!taken.take) return 0;
  try {
    herdr(["agent", "prompt", pane, (text ? text + "\n\n" : "") + taken.context]);
  } catch (error) {
    await tell("/api/take/end", { take: taken.take, sent: false });
    throw error.code === "agent_blocked" ? new Error("에이전트가 승인이나 질문의 답을 기다리고 있어 보내지 않았습니다") : error;
  }
  await tell("/api/take/end", { take: taken.take, sent: true });
  return taken.pieces.length;
}
