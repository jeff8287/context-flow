// Keeping the screen's server up apart from whatever started it. A server started from inside the Codex app ends
// when the app is quit; one that launchd keeps for the user does not, and is there again after a login. (macOS only.)
// What is installed is one file, ~/Library/LaunchAgents/<LABEL>.plist; removing the service removes it.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { findClaude } from "./claude-client.ts";

export const LABEL = "local.context-flow.server";
export const plistPath = () => join(homedir(), "Library", "LaunchAgents", LABEL + ".plist");
const target = () => "gui/" + userInfo().uid + "/" + LABEL;
const xml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Keep the chosen PATH installation available to launchd. A Desktop engine is resolved at runtime after updates. */
export function servicePath(env: NodeJS.ProcessEnv = process.env, node = process.execPath): string {
  const claude = findClaude(env);
  const dirs = [claude?.source === "path" ? dirname(claude.bin) : undefined, dirname(node), join(homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  return [...new Set(dirs.filter((dir): dir is string => Boolean(dir)))].join(delimiter);
}

export function servicePlist(options: { node: string; cli: string; port: number; cwd: string; path: string; log: string; lang?: string; claude?: string; claudeConfig?: string }): string {
  const args = [options.node, "--disable-warning=ExperimentalWarning", options.cli, "serve", "--port", String(options.port)];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key><string>" + LABEL + "</string>",
    "  <key>ProgramArguments</key>",
    "  <array>",
    ...args.map((arg) => "    <string>" + xml(arg) + "</string>"),
    "  </array>",
    "  <key>WorkingDirectory</key><string>" + xml(options.cwd) + "</string>",
    "  <key>EnvironmentVariables</key>",
    "  <dict>",
    "    <key>PATH</key><string>" + xml(options.path) + "</string>",
    "    <key>LANG</key><string>" + xml(options.lang ?? "en_US.UTF-8") + "</string>",
    ...(options.claude ? ["    <key>CONTEXT_FLOW_CLAUDE</key><string>" + xml(options.claude) + "</string>"] : []),
    ...(options.claudeConfig ? ["    <key>CLAUDE_CONFIG_DIR</key><string>" + xml(options.claudeConfig) + "</string>"] : []),
    "  </dict>",
    "  <key>RunAtLoad</key><true/>",
    // brought up again if it falls over, left alone when it was stopped on purpose
    "  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>",
    // an ordinary process's share of the CPU and the disk, since the screens and the plugins wait for what it reads. As
    // a Background one macOS slowed its first map of a big project about threefold (16 seconds where it takes 5).
    "  <key>ProcessType</key><string>Standard</string>",
    "  <key>StandardOutPath</key><string>" + xml(options.log) + "</string>",
    "  <key>StandardErrorPath</key><string>" + xml(options.log) + "</string>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

const launchctl = (...args: string[]) => spawnSync("/bin/launchctl", args, { encoding: "utf8", timeout: 15_000 });

export function serviceStatus(): { installed: boolean; loaded: boolean; running: boolean; pid: number | null } {
  const printed = launchctl("print", target());
  const loaded = printed.status === 0;
  const text = String(printed.stdout ?? "");
  const pid = /^\s*pid = (\d+)/m.exec(text);
  return { installed: existsSync(plistPath()), loaded, running: loaded && /^\s*state = running/m.test(text), pid: pid ? Number(pid[1]) : null };
}

/** Write the agent's file and hand it to launchd. An agent of the same name that is already there is replaced. */
export function installService(cli: string, port: number): { ok: boolean; message: string } {
  if (process.platform !== "darwin") return { ok: false, message: "지금은 macOS(launchd)에서만 됩니다. 다른 곳에서는 npm run serve 를 직접 띄워 두세요." };
  const home = process.env.CONTEXT_FLOW_HOME ?? join(homedir(), ".context-flow");
  mkdirSync(home, { recursive: true });
  mkdirSync(dirname(plistPath()), { recursive: true });
  const cwd = join(dirname(cli), "..", "..", "..");
  const claude = findClaude();
  writeFileSync(plistPath(), servicePlist({ node: process.execPath, cli, port, cwd, path: servicePath(), log: join(home, "server.log"),
    lang: process.env.LANG, claude: process.env.CONTEXT_FLOW_CLAUDE ? claude?.bin ?? process.env.CONTEXT_FLOW_CLAUDE : undefined,
    claudeConfig: process.env.CLAUDE_CONFIG_DIR }));
  launchctl("bootout", target()); // the one that was there, if any
  // launchd takes a moment to let go of an agent that was running, and takes no new one of the same name before it
  // has: wait until the old one is gone, and ask again a few times if the new one is still turned away
  const nap = () => spawnSync("/bin/sleep", ["0.25"]);
  for (let tries = 0; tries < 20 && launchctl("print", target()).status === 0; tries += 1) nap();
  let made = launchctl("bootstrap", "gui/" + userInfo().uid, plistPath());
  for (let tries = 0; tries < 8 && made.status !== 0; tries += 1) {
    nap();
    made = launchctl("bootstrap", "gui/" + userInfo().uid, plistPath());
  }
  if (made.status !== 0) return { ok: false, message: "launchd가 받아 주지 않았습니다: " + String(made.stderr || made.stdout).trim() };
  return { ok: true, message: plistPath() };
}

export function uninstallService(): { ok: boolean; message: string } {
  if (process.platform !== "darwin") return { ok: false, message: "지금은 macOS(launchd)에서만 됩니다." };
  const was = serviceStatus();
  launchctl("bootout", target());
  rmSync(plistPath(), { force: true });
  return { ok: true, message: was.installed || was.loaded ? "내렸고 " + plistPath() + " 를 지웠습니다" : "올려 둔 것이 없었습니다" };
}

/** Stop it and let launchd start it again: after the code was changed. */
export function restartService(): { ok: boolean; message: string } {
  const done = launchctl("kickstart", "-k", target());
  return done.status === 0 ? { ok: true, message: "다시 띄웠습니다" } : { ok: false, message: "올려 둔 서비스가 없습니다. 먼저 install 하세요. " + String(done.stderr).trim() };
}

/** Whether this process is the server launchd keeps: only that one can be started again from inside. */
export const isService = () => serviceStatus().pid === process.pid;

/** How the service ends when it is to start again by itself: as one that did not end well, which launchd starts again
 *  (KeepAlive above), at once, or ten seconds after it last started it when that was sooner. launchctl kickstart -k
 *  asked from inside does not do: launchd stops it together with the service, before it has started the service again. */
export const START_AGAIN = 75;
