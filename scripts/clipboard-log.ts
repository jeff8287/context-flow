// #131: what the clipboard held during a task, for the recall of the paste lines (scripts/paste-eval.ts sweep
// --clipboard). Run only by a participant who agreed to it, for the length of the task, and stopped with Ctrl+C. macOS.
//   node --disable-warning=ExperimentalWarning scripts/clipboard-log.ts [--out FILE]
// Every half second the clipboard is read (pbpaste). When it holds other text than before, a line is added to FILE:
// {"at": <ms>, "text": "<what it holds>"}. FILE is ~/.context-flow/eval/clipboard-<when>.jsonl unless given, readable
// by this user only. Nothing else is kept, and nothing leaves this computer.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { HOME } from "../packages/core/src/home.ts";

const args = process.argv.slice(2);
const out = args.includes("--out") ? args[args.indexOf("--out") + 1] : join(HOME, ".context-flow", "eval", "clipboard-" + new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16).replace(/[-:T]/g, "") + ".jsonl");
mkdirSync(dirname(out), { recursive: true });
let last = "";
let kept = 0;
const look = () => {
  let held = "";
  try {
    held = execFileSync("pbpaste", { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  } catch {
    return; // nothing to read just now
  }
  if (!held || held === last) return;
  last = held;
  appendFileSync(out, JSON.stringify({ at: Date.now(), text: held }) + "\n", { mode: 0o600 });
  kept += 1;
};
look();
setInterval(look, 500);
console.log("클립보드를 적고 있습니다: " + out + "\n과제를 마치면 Ctrl+C로 멈춥니다.");
process.on("SIGINT", () => {
  console.log("\n" + kept + "번 바뀐 것을 적었습니다: " + out);
  process.exit(0);
});
