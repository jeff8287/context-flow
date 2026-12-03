// Whether each client has this tool's plugin, whose hook takes the pieces set to wait (plugin/context-flow).
// Read from the clients' own settings, where each client itself looks for its plugins; nothing is written. Codex calls
// a plugin's hook only after the person approved it.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { claudeConfigHome, claudePluginReady } from "./claude-client.ts";
import { codexHome } from "./codex.ts";
import type { Client, HookState } from "./model.ts";

export const PLUGIN = "context-flow";

export function hookStates(codex = codexHome(), claude = claudeConfigHome()): Record<Client, HookState> {
  const state: Record<Client, HookState> = { codex: "absent", claude: "absent", gemini: "absent", antigravity: "absent" };
  try {
    const cache = join(codex, "plugins", "cache");
    if (readdirSync(cache).some((market) => existsSync(join(cache, market, PLUGIN)))) {
      // an approval is kept as [hooks.state."<plugin>@<marketplace>:hooks/hooks.json:user_prompt_submit:0:0"]
      const config = readFileSync(join(codex, "config.toml"), "utf8");
      state.codex = new RegExp('^\\[hooks\\.state\\."' + PLUGIN + '@[^"]*:user_prompt_submit:', "m").test(config) ? "ready" : "untrusted";
    }
  } catch { /* no Codex here, or no plugins */ }
  if (claudePluginReady(claude)) state.claude = "ready";
  return state;
}
