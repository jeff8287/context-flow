// One line for Herdr's tab bar: BizRouter's balance and when it was read ("BizRouter ₩12,345 · 14:32"). It is the
// command of a [ui] tab_bar_right entry, run every five minutes. Herdr drops an entry whose command fails or prints
// nothing, so a reading that fails prints the last good one marked as failed, from the file it was kept in. The key is
// read from the login keychain, where bin/key.sh puts it; it is never printed. CONTEXT_FLOW_BIZROUTER_URL points it at
// another address answering as /billing does, such as a stand-in to try it with.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BalanceError, balanceLine, readBalance } from "../lib/bizrouter.mjs";

/** Where the last reading is kept: the plugin's state folder (the tab bar's command is given it in config.toml). */
export const stateFile = () => join(process.env.HERDR_PLUGIN_STATE_DIR || join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "context-flow-herdr"), "bizrouter.json");

export function readLast() {
  try {
    return JSON.parse(readFileSync(stateFile(), "utf8"));
  } catch {
    return { balance: null, failure: null };
  }
}

function keep(last) {
  const file = stateFile();
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file + ".part", JSON.stringify(last));
  renameSync(file + ".part", file);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let key = "";
  try {
    key = execFileSync("security", ["find-generic-password", "-s", "context-flow-bizrouter", "-a", "usage", "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch { /* none kept */ }
  let last = readLast();
  if (!key) console.log("BizRouter 키 없음");
  else {
    try {
      last = { balance: await readBalance(key, { url: process.env.CONTEXT_FLOW_BIZROUTER_URL || undefined }), failure: null };
    } catch (error) {
      last = { balance: last.balance ?? null, failure: { at: Date.now(), reason: error instanceof BalanceError ? error.message : "조회하지 못했습니다" } };
    }
    keep(last);
    console.log(balanceLine(last.balance, Boolean(last.failure)));
  }
}
