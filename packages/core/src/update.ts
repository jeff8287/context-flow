// Bringing the server and the screen up to the code they come from, from the screen: what a person otherwise does by
// hand after the code changed (docs/CHANGES.md, '갱신하는 법'). The commits that came to the branch's upstream are
// taken when the branch can simply move forward to them, what they need is installed, the screen is built again, and
// the server is started again when its own code changed. Only the server started by `cli.ts serve` offers this.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { isService } from "./service.ts";

/** When this server started: code changed after it is not the code that runs. */
const STARTED = Date.now() - Math.round(process.uptime() * 1000);
/** git is never to wait for a password that nobody can type in. */
const ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
const ASK_EVERY = 600_000; // the upstream is asked what came to it at most every ten minutes

export interface UpdateState {
  /** the branch's upstream (origin/main, say), and how many of its commits are not here yet as of the last asking */
  upstream: string | null;
  behind: number;
  /** code newer than the built screen; code of the server newer than the server that runs */
  screen: boolean;
  server: boolean;
  /** whether launchd keeps this server, so that it can be started again from here */
  service: boolean;
  /** when the screen was built and when this server started (ms): a page loaded before either can tell */
  built: number;
  started: number;
}

/** What was done, and whether the server must start again for its code: by launchd now, or by the person. started:
 *  when the server that did it started, so that a page can tell when another has taken its place. */
export interface UpdateDone { did: string[]; restart: "now" | "by-hand" | "no"; started: number }

const git = (root: string, ...args: string[]) => spawnSync("git", args, { cwd: root, encoding: "utf8", env: ENV, timeout: 15_000 });

/** When anything under a folder (or a file) last changed, in ms; 0 when there is nothing there. */
function newest(path: string): number {
  if (!existsSync(path)) return 0;
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.mtimeMs;
  return Math.max(stat.mtimeMs, ...readdirSync(path).map((name) => newest(join(path, name))));
}

/** A command run in the checkout. It fails with the last lines the command said (git's hints left out). */
function run(root: string, command: string, args: string[], timeout = 600_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, env: ENV, timeout, stdio: ["ignore", "pipe", "pipe"] });
    let said = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { said += chunk; });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(said.trim().split("\n").filter((line) => !line.startsWith("hint:")).slice(-4).join("\n") || command + " " + args.join(" ") + ": " + (signal ?? "exit " + code)));
    });
  });
}

let asked = 0;
let asking: Promise<void> | null = null;
/** Ask the upstream what came to the branch, unless that was done lately. Not reaching it leaves what was known. */
function askUpstream(root: string): Promise<void> {
  if (asking) return asking;
  if (Date.now() - asked < ASK_EVERY) return Promise.resolve();
  asked = Date.now();
  asking = run(root, "git", ["fetch", "--quiet"], 30_000).catch(() => {}).finally(() => { asking = null; });
  return asking;
}

export async function updateState(root: string): Promise<UpdateState> {
  await askUpstream(root);
  const web = join(root, "packages", "web");
  const server = newest(join(root, "packages", "core", "src"));
  // the screen is built from its own code and from the parts of the core it takes in (model.ts, bundle.ts, ...)
  const screen = Math.max(server, newest(join(web, "src")), newest(join(web, "public")), newest(join(web, "index.html")));
  const built = newest(join(web, "dist", "index.html"));
  const upstream = git(root, "rev-parse", "--abbrev-ref", "@{upstream}");
  const behind = git(root, "rev-list", "--count", "HEAD..@{upstream}");
  return {
    upstream: upstream.status === 0 ? upstream.stdout.trim() : null,
    behind: behind.status === 0 ? Number(behind.stdout.trim()) : 0,
    screen: screen > built,
    server: server > STARTED,
    service: isService(),
    built,
    started: STARTED,
  };
}

/** Take what came to the branch, install what it needs, build the screen: as much of it as is needed. Throws with
 *  what went wrong, in the words of the command that failed; what was done before it stays done. */
export async function update(root: string): Promise<UpdateDone> {
  const before = await updateState(root);
  const did: string[] = [];
  const step = (why: string, command: string, ...args: string[]) => run(root, command, args).catch((error: Error) => { throw new Error(why + "\n" + error.message); });
  if (before.behind) {
    const head = git(root, "rev-parse", "HEAD").stdout.trim();
    await step("새 커밋을 받지 못했습니다", "git", "pull", "--ff-only", "--no-rebase");
    did.push((before.upstream ?? "upstream") + "의 새 커밋 " + before.behind + "개를 받았습니다");
    const needs = git(root, "diff", "--name-only", head, "HEAD", "--", "package.json", "package-lock.json", "packages/core/package.json", "packages/web/package.json");
    if (needs.stdout.trim()) {
      await step("npm install이 실패했습니다", "npm", "install");
      did.push("npm install을 돌렸습니다");
    }
  }
  const now = await updateState(root);
  if (now.screen) {
    await step("화면을 빌드하지 못했습니다", "npm", "run", "build");
    did.push("화면을 다시 빌드했습니다");
  }
  return { did, restart: !now.server ? "no" : now.service ? "now" : "by-hand", started: STARTED };
}
