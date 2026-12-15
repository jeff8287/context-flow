// npm run pilot -- --p <number> [--study DIR] [--out OUT]
// The pilot of the evaluation (docs/PILOT.md), run on the participant's own computer, one step after another:
//   1. their consent to the two steps that read this computer (the evaluation's own consent is on its page)
//   2. how their sessions ran side by side, counted from their records (#122, scripts/census.ts)
//   3. a short task in a practice folder made for them, with the clipboard logged while it runs (#131,
//      scripts/clipboard-log.ts; macOS only)
//   4. how many of the pastes the clipboard log says happened the map finds (scripts/paste-eval.ts sweep), after which
//      the clipboard log is deleted unless the participant keeps it
//   5. the evaluation's questions (#132): run.html of DIR opened here with --study, or on the facilitator's computer
//   6. the interview
// The census comes before the task so that the practice sessions are not counted, and the task before the evaluation
// so that what the map is shown to find does not change how the participant carries things between sessions.
// OUT (~/.context-flow/pilot/p<number> unless given) holds what is handed over, none of it with the text of a session:
// pilot.json (the consent and when each step began and ended), census.json, paste-recall/sweep.*, and study-p<number>.json
// when the evaluation ran here. The clipboard log lies in OUT/private until it is deleted. A step already done is
// offered again when the pilot is run again with the same number.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { HOME } from "../packages/core/src/home.ts";
import { RULE } from "../packages/core/src/paste.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const args = process.argv.slice(2);
const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const number = Number(flag("--p"));
if (!Number.isInteger(number) || number < 1) {
  console.error("usage: npm run pilot -- --p <참가자 번호> [--study <평가 화면 폴더>] [--out <결과 폴더>]");
  process.exit(1);
}
const out = flag("--out") ?? join(HOME, ".context-flow", "pilot", "p" + number);
const study = flag("--study");
const practice = join(HOME, "cinema-fare-p" + number);
const privateDir = join(out, "private");
const clipboardLog = join(privateDir, "clipboard.jsonl");
mkdirSync(out, { recursive: true });

/** What pilot.json keeps: who, on what, what they agreed to, and when each step began and ended. */
interface PilotRecord {
  participant: number;
  commit: string | null;
  node: string;
  platform: string;
  consent: { census?: boolean; clipboard?: boolean };
  steps: Record<string, { began: number; ended: number }>;
}
const recordFile = join(out, "pilot.json");
const commit = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).stdout?.trim() || null;
const record: PilotRecord = existsSync(recordFile)
  ? JSON.parse(readFileSync(recordFile, "utf8"))
  : { participant: number, commit, node: process.version, platform: process.platform, consent: {}, steps: {} };
const save = () => writeFileSync(recordFile, JSON.stringify(record, null, 1) + "\n");

const prompt = createInterface({ input: process.stdin, output: process.stdout });
const ask = async (question: string) => (await prompt.question(question)).trim();
async function yes(question: string, byDefault: boolean): Promise<boolean> {
  const answer = (await ask(question + (byDefault ? " (Y/n) " : " (y/N) "))).toLowerCase();
  return answer ? answer.startsWith("y") : byDefault;
}
/** Runs one of this repository's scripts with node, its output on this terminal. */
const script = (path: string, ...rest: string[]) =>
  spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", join(root, path), ...rest], { stdio: ["ignore", "inherit", "inherit"] });

/** A step: said, skipped when it was done before and is not to be done again, and timed. */
async function step(key: string, title: string, run: () => Promise<void>) {
  console.log("\n== " + title + " ==");
  if (record.steps[key] && !(await yes("이미 한 단계입니다. 다시 할까요?", false))) return;
  const began = Date.now();
  await run();
  record.steps[key] = { began, ended: Date.now() };
  save();
}

const TASK = [
  "폴더 " + practice + " 에 영화표 값을 계산하는 작은 코드가 있습니다. npm test의 테스트 둘이 실패합니다.",
  "",
  "1. 이 폴더에서 세션 A를 새로 열고, 테스트가 왜 실패하는지 원인을 찾아 설명하게 하세요. 아직 고치지는 않게 합니다.",
  "2. 세션 B를 새로 열고(A와 다른 client가 있으면 그것으로), A가 찾은 원인대로 고치고 테스트가 통과하는지 확인하게 하세요.",
  "3. 세션 C를 새로 열고, 무엇을 왜 고쳤는지 CHANGELOG.md에 두세 줄로 적게 하세요.",
  "",
  "세션 사이에 무엇을 어떻게 전할지는 평소 하던 대로 하세요. 15분이 지나면 하던 데서 마칩니다.",
  "client가 이 폴더를 믿을지 물으면 신뢰를 고르세요. Claude Code는 기본 선택이 'No, exit'라 Enter만 누르면 꺼집니다.",
].join("\n");

console.log("Context Flow 사전 연구 · 참가자 " + number + "\n결과 폴더: " + out);

await step("consent", "1. 동의", async () => {
  console.log([
    "이 컴퓨터에서 하는 두 가지에 따로 동의를 받습니다. 하지 않겠다고 하면 그 단계는 건너뜁니다.",
    "",
    "가. 세션 집계(#122): Codex·Claude Code·Gemini·agy·Orca 채팅의 기록을 읽어 세션을 나란히 띄운 정도를 셉니다.",
    "   결과 파일에는 수와 세션 id만 들어가고 대화의 글, 프로젝트 이름, 폴더 경로는 들어가지 않습니다.",
    "나. 실습과 클립보드 기록(#131): 15분 실습 동안 클립보드에 들어온 글을 이 컴퓨터에 적습니다.",
    "   실습이 끝나면 그 기록으로 세션 사이에 옮긴 글을 지도가 몇 개 찾는지 세고, 수만 넘깁니다.",
    "   클립보드 기록은 센 뒤 지웁니다. 실습 동안 비밀번호처럼 남기면 안 되는 것은 복사하지 마세요.",
  ].join("\n"));
  record.consent.census = await yes("가에 동의합니까?", false);
  record.consent.clipboard = process.platform === "darwin" && (await yes("나에 동의합니까?", false));
  if (process.platform !== "darwin") console.log("클립보드 기록은 macOS에서만 돕니다. 나는 건너뜁니다.");
});

if (record.consent.census) {
  await step("census", "2. 세션 집계 (#122)", async () => {
    console.log("기록을 읽고 있습니다. 세션 수백 개면 20초 안팎 걸립니다.");
    const run = script("scripts/census.ts", "--out", join(out, "census.json"));
    if (run.status !== 0) console.log("집계가 끝나지 않았습니다(종료 코드 " + run.status + "). 위의 오류를 진행자에게 보여 주세요.");
  });
}

if (record.consent.clipboard) {
  await step("practice", "3. 실습 과제와 클립보드 기록 (#131)", async () => {
    if (existsSync(practice) && (await yes("실습 폴더가 이미 있습니다. 처음 상태로 다시 만들까요?", true))) rmSync(practice, { recursive: true, force: true });
    if (!existsSync(practice)) {
      cpSync(join(here, "practice"), practice, { recursive: true });
      // a repository with one commit, as a project usually is: the agents see what they changed
      spawnSync("git", ["init", "-q"], { cwd: practice });
      spawnSync("git", ["add", "-A"], { cwd: practice });
      spawnSync("git", ["-c", "user.name=pilot", "-c", "user.email=pilot@localhost", "commit", "-qm", "처음 상태"], { cwd: practice });
    }
    mkdirSync(privateDir, { recursive: true, mode: 0o700 });
    // the logger's own words (stop it with Ctrl+C) are not shown: it is stopped from here when the task is done
    const logger = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", join(root, "scripts", "clipboard-log.ts"), "--out", clipboardLog], { stdio: ["ignore", "ignore", "inherit"] });
    console.log("클립보드를 적기 시작했습니다.\n\n" + TASK + "\n");
    await ask("과제를 마치면 Enter를 누르세요. ");
    logger.kill("SIGINT");
    await once(logger, "exit");
    const lines = existsSync(clipboardLog) ? readFileSync(clipboardLog, "utf8").split("\n").filter(Boolean).length : 0;
    console.log("클립보드 기록을 멈췄습니다. 바뀐 것 " + lines + "번.");
  });

  await step("recall", "4. 옮긴 글을 지도가 찾는지 세기 (#131)", async () => {
    if (!existsSync(clipboardLog)) {
      console.log("클립보드 기록이 없습니다. 3단계를 다시 하거나 이 단계를 건너뜁니다.");
      return;
    }
    console.log("모든 기록을 54가지 기준으로 다시 읽습니다. 1~2분 걸립니다.");
    const recallDir = join(out, "paste-recall");
    const run = script("scripts/paste-eval.ts", "sweep", "--clipboard", clipboardLog, "--out", recallDir);
    if (run.status !== 0) {
      console.log("세기가 끝나지 않았습니다(종료 코드 " + run.status + "). 클립보드 기록은 지우지 않고 둡니다.");
      return;
    }
    const rows: { min: number; long: number; flatten: boolean; copied: number | null; recall: number | null }[] = JSON.parse(readFileSync(join(recallDir, "sweep.json"), "utf8")).rows;
    const map = rows.find((row) => row.min === RULE.min && row.long === RULE.long && row.flatten === RULE.flatten)!;
    console.log(map.copied
      ? "클립보드로 옮긴 것으로 잡힌 붙여넣기 " + map.copied + "개 가운데 지도가 찾은 것 " + Math.round((map.recall ?? 0) * map.copied) + "개"
      : "클립보드 기록에서 세션 사이에 옮긴 글을 찾지 못했습니다.");
    if (await yes("클립보드 기록을 지울까요?", true)) rmSync(privateDir, { recursive: true, force: true });
  });
}

await step("study", "5. 평가 과제 (#132)", async () => {
  const file = "study-p" + number + ".json";
  if (!study) {
    console.log("진행자 컴퓨터에서 run.html?p=" + number + " 로 진행합니다. 결과 파일 " + file + "은 진행자 컴퓨터에 남습니다.");
    await ask("평가 과제를 마치면 Enter를 누르세요. ");
    return;
  }
  const page = join(study, "run.html");
  if (!existsSync(page)) {
    console.log(page + " 이 없습니다. 진행자가 npm run study로 만든 폴더를 --study로 주세요.");
    return;
  }
  const url = pathToFileURL(page).href + "?p=" + number;
  if (process.platform === "darwin") spawnSync("open", [url]);
  console.log("브라우저에서 이 주소를 엽니다: " + url + "\n참가자 번호를 물으면 넣을 번호는 " + number + "입니다. 끝에서 '결과 내보내기'를 누릅니다.");
  await ask("평가 과제를 마치면 Enter를 누르세요. ");
  const downloaded = join(HOME, "Downloads", file);
  if (existsSync(downloaded)) {
    copyFileSync(downloaded, join(out, file));
    console.log(file + "을 결과 폴더로 옮겼습니다.");
  } else console.log("내려받기 폴더에서 " + file + "을 찾지 못했습니다. 받은 파일을 " + out + " 에 옮겨 주세요.");
});

await step("interview", "6. 인터뷰", async () => {
  await ask("진행자와 인터뷰를 마치면 Enter를 누르세요. ");
});

console.log("\n== 끝 ==\n진행자에게 넘길 파일 (" + out + "):");
const handed = readdirSync(out, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => relative(out, join(entry.parentPath, entry.name)));
for (const name of handed.filter((name) => !name.startsWith("private")).sort()) console.log("  " + name);
if (existsSync(privateDir)) console.log("private 폴더에는 클립보드 기록이 있습니다. 넘기지 마세요.");
if (existsSync(practice) && (await yes("실습 폴더 " + practice + " 를 지울까요? 실습 세션은 client의 기록에 남습니다.", false))) rmSync(practice, { recursive: true, force: true });
prompt.close();

