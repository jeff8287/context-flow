// Whether each client has this tool's hook, which takes the pieces set to wait: the plugin plugin/context-flow
// (Codex, Claude Code, the Gemini app and its agy CLI) or the extension plugin/ (Gemini CLI). Read from the clients' own settings,
// where each client itself looks for them; nothing is written. Codex calls a plugin's hook only after the person
// approved it.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { antigravityHome } from "./antigravity.ts";
import { claudeConfigHome, claudePluginReady } from "./claude-client.ts";
import { codexHome } from "./codex.ts";
import { geminiHome } from "./gemini.ts";
import type { Client, HookState } from "./model.ts";

export const PLUGIN = "context-flow";

export function hookStates(codex = codexHome(), claude = claudeConfigHome(), gemini = geminiHome(), app = join(dirname(antigravityHome()), "config")): Record<Client, HookState> {
  const state: Record<Client, HookState> = { codex: "absent", claude: "absent", gemini: "absent", antigravity: "absent", agy: "absent" };
  try {
    const cache = join(codex, "plugins", "cache");
    if (readdirSync(cache).some((market) => existsSync(join(cache, market, PLUGIN)))) {
      // an approval is kept as [hooks.state."<plugin>@<marketplace>:hooks/hooks.json:user_prompt_submit:0:0"]
      const config = readFileSync(join(codex, "config.toml"), "utf8");
      state.codex = new RegExp('^\\[hooks\\.state\\."' + PLUGIN + '@[^"]*:user_prompt_submit:', "m").test(config) ? "ready" : "untrusted";
    }
  } catch { /* no Codex here, or no plugins */ }
  if (claudePluginReady(claude)) state.claude = "ready";
  // Gemini CLI keeps an installed extension (gemini-extension.json) or a linked one (.gemini-extension-install.json) in
  // extensions/<name>. Turning it off adds a rule that begins with "!": the last rule is taken to be the one that holds.
  const extension = join(gemini, "extensions", PLUGIN);
  if (existsSync(join(extension, "gemini-extension.json")) || existsSync(join(extension, ".gemini-extension-install.json"))) {
    let rules: unknown;
    try {
      rules = JSON.parse(readFileSync(join(gemini, "extensions", "extension-enablement.json"), "utf8"))?.[PLUGIN]?.overrides;
    } catch { /* no rules: it is on */ }
    if (!(Array.isArray(rules) && String(rules.at(-1)).startsWith("!"))) state.gemini = "ready";
  }
  // The Gemini app keeps a plugin installed with `agy plugin install` in config/plugins/<name>, and whether it is on in
  // config/config.json. The agy CLI runs the same plugins.
  if (existsSync(join(app, "plugins", PLUGIN, "hooks.json"))) {
    let enabled: unknown;
    try {
      enabled = JSON.parse(readFileSync(join(app, "config.json"), "utf8"))?.plugins?.[PLUGIN]?.enabled;
    } catch { /* no settings: it is on */ }
    if (enabled !== false) state.antigravity = state.agy = "ready";
  }
  return state;
}
