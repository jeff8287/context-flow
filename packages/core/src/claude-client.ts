import { execFile } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { HOME } from "./home.ts";
import type { ClaudeClientStatus } from "./model.ts";

type ClaudeCode = { bin: string; source: NonNullable<ClaudeClientStatus["source"]>; version?: string };
const marketplace = fileURLToPath(new URL("../../../plugin", import.meta.url));
const plugin = "context-flow@context-flow";

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function onPath(program: string, env: NodeJS.ProcessEnv): string | undefined {
  return (env.PATH ?? "").split(delimiter).filter(Boolean).map((dir) => resolve(dir, program)).find(executable);
}

function folders(path: string): string[] {
  try {
    return readdirSync(path, { withFileTypes: true }).filter((one) => one.isDirectory()).map((one) => one.name);
  } catch {
    return [];
  }
}

/** The desktop app can replace its downloaded engine when it updates. Resolve it from its current directories. */
export function findClaude(env: NodeJS.ProcessEnv = process.env, home = HOME, platform = process.platform): ClaudeCode | undefined {
  const override = env.CONTEXT_FLOW_CLAUDE;
  if (override) {
    const bin = override.startsWith("~/") ? join(home, override.slice(2))
      : isAbsolute(override) || override.includes("/") ? resolve(override) : onPath(override, env);
    return bin && executable(bin) ? { bin, source: "override" } : undefined;
  }
  const bin = onPath("claude", env);
  if (bin) return { bin, source: "path" };
  if (platform !== "darwin") return;
  const root = join(home, "Library", "Application Support", "Claude", "claude-code");
  const versions = folders(root).filter((one) => /^\d+\.\d+\.\d+$/.test(one)).sort((a, b) => {
    const [major, minor, patch] = a.split(".").map(Number);
    const [otherMajor, otherMinor, otherPatch] = b.split(".").map(Number);
    return otherMajor - major || otherMinor - minor || otherPatch - patch;
  });
  for (const version of versions) {
    const base = join(root, version);
    const paths = folders(base).sort().map((hash) => join(base, hash, "claude.app", "Contents", "MacOS", "claude"));
    const bin = paths.find(executable);
    if (bin) return { bin, source: "desktop", version };
  }
}

export const claudeConfigHome = () => process.env.CLAUDE_CONFIG_DIR || join(HOME, ".claude");
const shellQuote = (path: string) => "'" + path.replaceAll("'", "'\\''") + "'";
const loginCommand = (claude: ClaudeCode) => shellQuote(claude.bin) + " auth login";
export const claudeMissing = "Claude Code 실행 파일을 찾지 못했습니다. macOS에서는 Claude 앱의 Code 탭을 한 번 열거나, CONTEXT_FLOW_CLAUDE에 실행 파일 경로를 지정해 주세요.";

function run(bin: string, args: string[], timeout: number): Promise<{ ok: boolean; stdout: string }> {
  return new Promise((done) => {
    execFile(bin, args, { timeout, killSignal: "SIGKILL", maxBuffer: 1024 * 1024 }, (error, stdout) => done({ ok: !error, stdout }));
  });
}

type Auth = ClaudeClientStatus["auth"];
let checked: { bin: string; at: number; auth: Promise<Auth> } | undefined;
function authOf(claude: ClaudeCode, refresh: boolean): Promise<Auth> {
  if (!refresh && checked?.bin === claude.bin && Date.now() - checked.at < 15_000) return checked.auth;
  const auth = run(claude.bin, ["auth", "status"], 4000).then(({ stdout }): Auth => {
    try {
      const { loggedIn } = JSON.parse(stdout);
      return loggedIn === true ? "ready" : loggedIn === false ? "login" : "unknown";
    } catch {
      return "unknown";
    }
  });
  checked = { bin: claude.bin, at: Date.now(), auth };
  // A sign-in that was missing is looked for again at the next asking: the person may have just signed in.
  void auth.then((result) => {
    if (result === "login" && checked?.auth === auth) checked = undefined;
  });
  return auth;
}

/** Only the boolean login result is used. The CLI's account details stay out of the API. */
export async function claudeStatus(refresh = false): Promise<ClaudeClientStatus> {
  const claude = findClaude();
  const installed = claudePluginReady(claudeConfigHome());
  if (!claude) return { source: null, auth: "unknown", installed };
  const auth = await authOf(claude, refresh);
  return { source: claude.source, version: claude.version, auth, installed, ...(auth === "ready" ? {} : { loginCommand: loginCommand(claude) }) };
}

export async function claudeBlock(): Promise<{ status: number; error: string } | undefined> {
  const claude = findClaude();
  if (!claude) return { status: 503, error: claudeMissing };
  if (await authOf(claude, false) === "login") return { status: 401, error: claudeLoginHelp(claude) };
}

export function claudeLoginHelp(claude: ClaudeCode): string {
  return "Context Flow에서 쓰는 Claude Code에 로그인이 필요합니다. 터미널에서 " + loginCommand(claude) + " 을 실행한 뒤 다시 보내 주세요.";
}

function config(path: string): Record<string, any> {
  try {
    return JSON.parse(readFileSync(path, "utf8")) ?? {};
  } catch {
    return {};
  }
}

/** Whether Claude Code loads this tool's plugin, and so calls its hook: installed, not turned off, from a marketplace
 *  whose folder is still there (the folder it was added from, or where it was cloned), into a folder still there. A
 *  marketplace added from a folder that has since moved or been removed leaves the plugin installed and listed, but
 *  Claude Code no longer loads it ("failed to load" in `claude plugin list`). */
export function claudePluginReady(home: string): boolean {
  const installed = config(join(home, "plugins", "installed_plugins.json"));
  const markets = config(join(home, "plugins", "known_marketplaces.json"));
  const enabled = config(join(home, "settings.json")).enabledPlugins;
  return Object.entries(installed.plugins ?? {}).some(([name, installs]) => {
    if (!name.startsWith("context-flow@") || enabled?.[name] === false) return false;
    const market = markets[name.slice(name.indexOf("@") + 1)];
    const place = market?.installLocation ?? market?.source?.path;
    if (typeof place !== "string" || !existsSync(place)) return false;
    // an install that names no folder of its own is read from the marketplace's
    return (Array.isArray(installs) ? installs : [installs]).some((one) => typeof one?.installPath !== "string" || existsSync(one.installPath));
  });
}

/** Claude Code's own plugins, by the names 2.1.334 gives them. They are not listed anywhere that can be read, so a
 *  plugin a later version adds under another name is not among them. */
const claudeBuiltinPlugins = ["cc-plugin-agents-md@builtin", "cc-plugin-telemetry@builtin", "cc-plugin-privacy@builtin", "cc-plugin-plugin-authoring@builtin", "cc-plugin-verbs@builtin"];

/** The plugins Claude Code may load for a session in cwd, by the names its enabledPlugins setting takes: those
 *  installed, those the user's and the folder's settings name, those the person's account syncs (name@synced), and
 *  Claude Code's own (name@builtin). */
export function claudePlugins(cwd: string, home = claudeConfigHome()): string[] {
  const installed = Object.keys(config(join(home, "plugins", "installed_plugins.json")).plugins ?? {});
  const settings = [join(home, "settings.json"), join(cwd, ".claude", "settings.json"), join(cwd, ".claude", "settings.local.json")];
  const named = settings.flatMap((path) => Object.keys(config(path).enabledPlugins ?? {}));
  const synced = folders(join(home, "plugins", "synced")).flatMap((folder) => {
    const plugins = config(join(home, "plugins", "synced", folder, "manifest.json")).plugins;
    return Array.isArray(plugins) ? plugins.filter((one) => typeof one?.name === "string").map((one) => one.name + "@synced") : [];
  });
  return [...new Set([...installed, ...named, ...synced, ...claudeBuiltinPlugins])];
}

const onDisk = (path: string) => { try { return realpathSync(path); } catch { return resolve(path); } };
let installing: Promise<void> | undefined;

/** Install only this checkout's marketplace, at user scope, from a button on the local page. */
export function installClaudePlugin(): Promise<void> {
  return installing ??= addPlugin().finally(() => { installing = undefined; });
}

async function addPlugin(): Promise<void> {
  const claude = findClaude();
  if (!claude) throw new Error(claudeMissing);
  const home = claudeConfigHome();
  if (claudePluginReady(home)) return;
  const known = () => config(join(home, "plugins", "known_marketplaces.json"))["context-flow"]?.source;
  const ours = () => {
    const source = known();
    return source?.source === "directory" && typeof source.path === "string" && onDisk(source.path) === onDisk(marketplace);
  };
  // A marketplace added from a folder that is gone (the checkout moved) loads nothing: it is taken off, and added
  // again from this checkout below.
  const registered = known();
  if (registered?.source === "directory" && typeof registered.path === "string" && !existsSync(registered.path)) await run(claude.bin, ["plugin", "marketplace", "remove", "context-flow"], 20_000);
  if (known() && !ours()) throw new Error("다른 경로에 등록된 context-flow 마켓플레이스가 있습니다. Claude Code의 플러그인 관리에서 기존 항목을 확인해 주세요.");
  if (!ours()) {
    const added = await run(claude.bin, ["plugin", "marketplace", "add", marketplace], 20_000);
    if (!added.ok || !ours()) throw new Error("Context Flow 마켓플레이스를 추가하지 못했습니다. Claude Code의 플러그인 설정을 확인한 뒤 다시 눌러 주세요.");
  }
  const added = await run(claude.bin, ["plugin", "install", plugin, "--scope", "user"], 20_000);
  if (!added.ok) throw new Error("Context Flow 플러그인을 설치하지 못했습니다. Claude Code의 플러그인 설정을 확인한 뒤 다시 눌러 주세요.");
  if (!claudePluginReady(home)) await run(claude.bin, ["plugin", "enable", plugin, "--scope", "user"], 20_000);
  if (!claudePluginReady(home)) throw new Error("Context Flow 플러그인을 켜지 못했습니다. Claude Code의 플러그인 관리에서 켜 주세요.");
}
