// Small helpers with nothing of Node in them: the screen uses them too.
import type { Client, ForkingClient, ItemHead, StartingClient, TalkingClient } from "./model.ts";

/** Whether this tool can carry on a session of the client: send it what is said next, in a turn of its own.
 *  Not one of the Gemini app: its conversations are held by the app's own process, and the command that says
 *  something to one as the person (agentapi send-message --as-user) is taken only from a sidecar the app started,
 *  which Gemini.app 1.150.3 does not start (docs/WHY.md 3.6). A piece is set to wait for one instead. */
export function talks(client: Client): client is TalkingClient {
  return client === "codex" || client === "claude" || client === "gemini" || client === "agy" || client === "orca";
}

/** The clients this tool begins sessions of, in the order they are offered for a new session. */
export const STARTING: readonly StartingClient[] = ["codex", "claude", "gemini", "agy"];

/** Whether this tool can also begin a session of the client. */
export function starts(client: Client): client is StartingClient {
  return STARTING.some((one) => one === client);
}

/** Whether this tool can fork a session of the client: to say a request of it again, to go on from one of its answers,
 *  or to have it summed up on a copy its client does not keep. */
export function forks(client: Client): client is ForkingClient {
  return client === "codex" || client === "claude";
}

/** Whether a new session of the client may run like another one of it: with that session's model and what it may do
 *  without asking. The records of Gemini CLI and the agy CLI do not say what a session was let do, so a new session
 *  of theirs runs like none. */
export const runsLike = (client: Client) => client === "codex" || client === "claude";

/** Whether a session of the client that is carried on answers with the model its last turn ran on, unless another is
 *  chosen. A Gemini CLI session answers with the model the CLI is set to instead, as it does when it is carried on in
 *  its terminal: that is often "auto", which chooses a model for each request, and the record names the one chosen. */
export const keepsModel = (client: Client) => client !== "gemini";

/** One line of at most `room` characters. */
export function oneLine(text: string, room: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= room ? flat : flat.slice(0, room - 1) + "…";
}

// (what a step says of itself in words comes before the command it runs: it is what a person reads. In small letters:
// the clients spell these each their own way, as command, CommandLine or TargetFile)
const STEP_KEYS = ["description", "toolsummary", "command", "commandline", "cmd", "file_path", "path", "absolutepath", "targetfile", "pattern", "query", "url", "prompt", "skill", "subject"];

/** What a step is about, in a line: what it says of itself or the file it is at, else the first words given to it. */
export function stepWords(input: unknown): string {
  if (typeof input === "string") return oneLine(input, 160);
  if (!input || typeof input !== "object") return "";
  const given = new Map(Object.entries(input as Record<string, unknown>).filter((one): one is [string, string] => typeof one[1] === "string" && one[1].trim() !== "").map(([key, value]) => [key.toLowerCase(), value]));
  for (const key of STEP_KEYS) if (given.has(key)) return oneLine(given.get(key)!, 160);
  return oneLine(given.values().next().value ?? "", 160);
}

/** Whether `path` is `root` or lies under it. */
export function under(path: string, root: string): boolean {
  if (!path || !root) return false;
  const base = root.endsWith("/") ? root.slice(0, -1) : root;
  return path === base || path.startsWith(base + "/");
}

/** Whether a folder is of a project: under one of the project's folders, and not in one that is another project's. */
export function within(path: string, project: { roots: string[]; not?: string[] }): boolean {
  return project.roots.some((root) => under(path, root)) && !(project.not ?? []).some((root) => under(path, root));
}

/** What the clients wrap around what the user typed: blocks like <environment_context>…</environment_context>. */
const WRAPPED = /^\s*<([a-zA-Z_][\w-]*)[^>]*>[\s\S]*?<\/\1>\s*/;

export function typed(text: string): string {
  let rest = text;
  for (let guard = 0; guard < 12; guard += 1) {
    const found = WRAPPED.exec(rest);
    if (!found) break;
    rest = rest.slice(found[0].length);
  }
  return rest.trim();
}

/** Not a work tree: a file there is a scratch note, not something two sessions share. */
export function scratch(path: string): boolean {
  return /^(\/private)?\/tmp\/|^\/var\/folders\/|^\/dev\//.test(path);
}

export function ms(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const at = Date.parse(value);
    return Number.isNaN(at) ? 0 : at;
  }
  return 0;
}

/** make, done one at a time for each key. Whoever asks while one is being made waits for the next, which starts when
 *  that one is done and is shared by all who asked meanwhile. So each gets one made after it asked, and many asking at
 *  once (the screens of a project, after the server starts or its records change) cost two makes at most. */
export function oneAtATime<T>(make: (key: string) => Promise<T>): (key: string) => Promise<T> {
  const lines = new Map<string, { now: Promise<T>; next?: Promise<T> }>();
  const start = (key: string): Promise<T> => {
    const now = make(key).finally(() => {
      if (lines.get(key)?.now === now) lines.delete(key);
    });
    lines.set(key, { now });
    return now;
  };
  return (key) => {
    const line = lines.get(key);
    if (!line) return start(key);
    line.next ??= line.now.then(() => start(key), () => start(key));
    return line.next;
  };
}

/** How long after a turn came to nothing its client may still be writing down what it had of it. */
const LEFTOVERS = 10_000;
/** Of the turns that came to nothing (at: when), those whose session has gone on since, in whichever program: something
 *  was typed in it after that, or it has said or changed something a while after. (A command, or a wake-up by a task of
 *  its own, is no request in the record: only what came of it tells.) */
export function goneOn<One extends { session: string; at: number }>(ended: One[], items: Pick<ItemHead, "kind" | "sessionId" | "at">[]): Set<One> {
  const of = new Map<string, One[]>();
  for (const one of ended) of.set(one.session, [...(of.get(one.session) ?? []), one]);
  const out = new Set<One>();
  if (of.size) for (const item of items) {
    for (const one of of.get(item.sessionId) ?? []) if (item.at > one.at + (item.kind === "prompt" ? 0 : LEFTOVERS)) out.add(one);
  }
  return out;
}
