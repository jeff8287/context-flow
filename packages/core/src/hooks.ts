// Whether each client has this tool's hook, which takes the pieces set to wait: the plugin plugin/context-flow
// (Codex, Claude Code, the Gemini app and its agy CLI) or the extension plugin/ (Gemini CLI). Read from the clients' own settings,
// where each client itself looks for them; nothing is written. Codex calls a plugin's hook only after the person
// approved it, and not once it has changed since: the server asks Codex itself how it holds the hook.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { antigravityHome } from "./antigravity.ts";
import { claudeConfigHome, claudePluginReady } from "./claude-client.ts";
import { codexHome } from "./codex.ts";
import { geminiHome } from "./gemini.ts";
import { HOME } from "./home.ts";
import type { Client, HookState } from "./model.ts";
import { askCodex } from "./talk.ts";

export const PLUGIN = "context-flow";

// How Codex holds this tool's hook, as its app server lists it (hooks/list), is asked in the background and kept. It is
// asked again once Codex's settings or the plugin's versions change (an approval is written to config.toml, an update
// comes as a new version), and ten minutes on.
let codexAsks: (() => void) | null = null;
let codexAsked: { key: string; at: number } | null = null;
let codexSaid: string | null | undefined;

/** Have hookStates take, for Codex, how Codex itself holds the hook. The server does; a one-off command reads only the
 *  approval kept in config.toml, and starts no Codex. changed: called when what Codex says comes to differ. */
export function askCodexOfHooks(changed: () => void): void {
  codexAsks = changed;
}

/** How Codex last said it holds this tool's hook: "trusted", "managed", "untrusted" or "modified" (approved, and
 *  changed since), or null when it lists no such hook that is on. Undefined until it has said, and when the records
 *  read are not those of Codex's own home (a demo's, a test's). */
function codexTrust(codex: string): string | null | undefined {
  if (!codexAsks || codex !== (process.env.CODEX_HOME || join(HOME, ".codex"))) return undefined;
  const cache = join(codex, "plugins", "cache");
  let key = "";
  try {
    key += statSync(join(codex, "config.toml")).mtimeMs;
  } catch { /* no settings */ }
  try {
    for (const market of readdirSync(cache)) if (existsSync(join(cache, market, PLUGIN))) key += " " + market + ":" + readdirSync(join(cache, market, PLUGIN)).join(",");
  } catch { /* no plugins */ }
  if (!codexAsked || codexAsked.key !== key || Date.now() - codexAsked.at > 10 * 60_000) {
    codexAsked = { key, at: Date.now() };
    void askCodex("hooks/list", { cwds: [] }, 20_000).then((result) => {
      if (!Array.isArray(result?.data)) return;
      const hooks = result.data.flatMap((entry: any) => (Array.isArray(entry?.hooks) ? entry.hooks : []));
      const ours = hooks.find((hook: any) => String(hook?.pluginId ?? "").startsWith(PLUGIN + "@") && hook.eventName === "userPromptSubmit" && hook.enabled !== false);
      const said = ours ? String(ours.trustStatus) : null;
      if (said === codexSaid) return;
      codexSaid = said;
      codexAsks?.();
    });
  }
  return codexSaid;
}

/** trust: how Codex holds the hook (codexTrust). */
export function hookStates(codex = codexHome(), claude = claudeConfigHome(), gemini = geminiHome(), app = join(dirname(antigravityHome()), "config"), trust = codexTrust): Record<Client, HookState> {
  const state: Record<Client, HookState> = { codex: "absent", claude: "absent", gemini: "absent", antigravity: "absent", agy: "absent", orca: "absent" };
  try {
    const cache = join(codex, "plugins", "cache");
    if (readdirSync(cache).some((market) => existsSync(join(cache, market, PLUGIN)))) {
      // Codex calls the hook while it holds it trusted (or managed). Until Codex has said, an approval kept as
      // [hooks.state."<plugin>@<marketplace>:hooks/hooks.json:user_prompt_submit:0:0"] is taken for it.
      const said = trust(codex);
      if (said === null) state.codex = "absent";
      else if (said !== undefined) state.codex = said === "trusted" || said === "managed" ? "ready" : "untrusted";
      else {
        const config = readFileSync(join(codex, "config.toml"), "utf8");
        state.codex = new RegExp('^\\[hooks\\.state\\."' + PLUGIN + '@[^"]*:user_prompt_submit:', "m").test(config) ? "ready" : "untrusted";
      }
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
