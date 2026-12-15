// #131's measurement: its arithmetic, the rules the paste lines can be found by, and the commands run end to end on
// made-up records.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Item, Session } from "../packages/core/src/model.ts";
import { forgetPastes, pasteLinks, RULE } from "../packages/core/src/paste.ts";
import { compare, copiedPastes, kappa, shuffled, type Judged } from "./paste-score.ts";

const here = dirname(fileURLToPath(import.meta.url));
const session = (id: string): Session => ({ id, client: "claude", projectId: "p", cwd: "/work/app", title: id, model: null, startedAt: 0, updatedAt: 0, origin: "user", parentId: null, activity: "idle", nowFile: null, recordPath: null, counts: { prompts: 1, answers: 1, changes: 0 } });
const item = (sessionId: string, n: number, kind: Item["kind"], at: number, text: string): Item => ({ id: sessionId + ":" + n, sessionId, turnId: null, kind, at, text });

test("Cohen's kappa, and two people's verdicts set side by side", () => {
  // agree on three of four; by chance they would on 0.3125 of them
  assert.equal(kappa(["copied", "copied", "quoted", "chance"], ["copied", "quoted", "quoted", "chance"], ["copied", "quoted", "chance"]).toFixed(4), ((0.75 - 0.3125) / 0.6875).toFixed(4));
  assert.equal(kappa(["copied", "copied"], ["copied", "copied"], ["copied", "quoted", "chance"]), 1);
  assert.ok(Number.isNaN(kappa([], [], ["copied"])));
  const one: Judged = { annotator: "가", sample: "s", verdicts: { c1: "copied", c2: "copied", c3: "quoted", c4: "chance", c5: "copied" } };
  const other: Judged = { annotator: "나", sample: "s", verdicts: { c1: "copied", c2: "quoted", c3: "quoted", c4: "chance" } };
  const result = compare(one, other);
  assert.deepEqual([result.cases, result.each.map((each) => each.precision), result.bothCopied, result.eitherCopied, result.disagreed], [4, [0.5, 0.25], 0.25, 0.5, ["c2"]]);
});

test("a log of the clipboard says which pastes happened: copied after one session said it, found in another's request after", () => {
  const said = "좌석 행을 잠그는 대신 (seat_id, slot)에 유일 제약을 거는 쪽이 중복 예약을 더 확실히 막습니다";
  const items = [item("a", 1, "answer", 10, "결론은 **" + said + "**."), item("b", 0, "prompt", 30, "이걸로 해줘\n" + said), item("a", 2, "prompt", 40, said + " 다시"), item("c", 0, "prompt", 5, said)];
  const top = (id: string) => id;
  // copied at 20: b's request after it holds it; a's own later request is no paste; c's came before the copy
  assert.deepEqual([...copiedPastes([{ at: 20, text: said }], items, top)], ["b:0 a"]);
  // text no session said is from elsewhere; a short copy is left out
  assert.deepEqual([...copiedPastes([{ at: 20, text: "어디서도 나오지 않은 글이 여기 꽤 길게 적혀 있어서 사십 글자는 넘습니다" }, { at: 20, text: "유일 제약" }], items, top)], []);
  const order = shuffled([1, 2, 3, 4, 5, 6], 7);
  assert.deepEqual([order, shuffled([1, 2, 3, 4, 5, 6], 7), [...order].sort()], [order, order, [1, 2, 3, 4, 5, 6]]);
});

test("a copy off a screen that shows a code block without its fences and their language is counted as moved", () => {
  // what a client answered, and the same as its screen shows it and a person copies it off there (#132's rehearsal)
  const answer = "isMorning을 고쳐 시각을 분으로 바꿔 견주게 했습니다.\n\n```js\nexport function isMorning(startsAt) {\n  const [hours, minutes] = startsAt.split(\":\").map(Number);\n  return hours * 60 + minutes < 10 * 60;\n}\n```\n\n테스트 다섯 개가 모두 통과합니다.";
  const shown = "isMorning을 고쳐 시각을 분으로 바꿔 견주게 했습니다.\n\n    export function isMorning(startsAt) {\n      const [hours, minutes] = startsAt.split(\":\").map(Number);\n      return hours * 60 + minutes < 10 * 60;\n    }\n\n  테스트 다섯 개가 모두 통과합니다.";
  const items = [item("a", 1, "answer", 10, answer), item("b", 0, "prompt", 30, "CHANGELOG에 적어 줘: " + shown)];
  assert.deepEqual([...copiedPastes([{ at: 20, text: shown }], items, (id) => id)], ["b:0 a"]);
});

test("the paste lines are found by a rule: fewer letters find a shorter paste, and text marked up is found only when flattened", () => {
  forgetPastes();
  const sessions = [session("a"), session("b")];
  // 62 letters shared, with Markdown in the middle of them in the answer
  const items = [item("a", 1, "answer", 10, "결론: 좌석 행을 **잠그는 대신** (seat_id, slot)에 `유일 제약`을 거는 쪽이 중복 예약을 더 확실히 막습니다."), item("b", 0, "prompt", 20, "좌석 행을 잠그는 대신 (seat_id, slot)에 유일 제약을 거는 쪽이 중복 예약을 더 확실히 막습니다. 이걸로 해줘")];
  const found = (rule = RULE) => pasteLinks(items, sessions, "t", new Map(), rule).map((link) => link.id);
  assert.deepEqual(found(), []); // under the map's 80 letters
  assert.deepEqual(found({ min: 40, long: 32, flatten: true }), ["paste:a:1>b:0"]);
  assert.deepEqual(found({ min: 40, long: 32, flatten: false }), []); // as it was, the marks break it into short stretches
});

test("sample, score and sweep run on records: the cases hold no text, the verdicts give the precision, and a clipboard log the recall", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "paste-eval-")));
  const claude = join(base, "claude");
  const repo = join(base, "app");
  mkdirSync(join(repo, ".git"), { recursive: true });
  for (const one of ["codex", "gemini", "antigravity", "agy", "orca", "flow"]) mkdirSync(join(base, one), { recursive: true });
  const said = "중복 예약은 reserve()가 좌석 상태를 읽은 뒤 쓰기까지 잠금 없이 두 단계로 나뉘어 있어서 생깁니다. 두 요청이 거의 동시에 들어오면 둘 다 free를 읽고 둘 다 예약 행을 넣습니다.";
  const line = (value: unknown) => JSON.stringify(value) + "\n";
  const record = (id: string, ask: string, answer: string, at: string) => {
    const dir = join(claude, "projects", repo.replace(/[^a-zA-Z0-9]/g, "-"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, id + ".jsonl"), line({ type: "user", uuid: id + "-u", cwd: repo, timestamp: at, message: { role: "user", content: ask } }) + line({ type: "assistant", uuid: id + "-a", cwd: repo, timestamp: at.replace(":00Z", ":30Z"), message: { role: "assistant", model: "m", stop_reason: "end_turn", content: [{ type: "text", text: answer }] } }));
  };
  record("first", "원인을 찾아줘", said, "2026-01-01T00:00:00Z");
  record("second", "아래 원인대로 고쳐줘\n\n" + said, "고쳤습니다", "2026-01-01T01:00:00Z");
  const env = { ...process.env, CONTEXT_FLOW_CLAUDE_HOME: claude, CONTEXT_FLOW_CODEX_HOME: join(base, "codex"), CONTEXT_FLOW_GEMINI_HOME: join(base, "gemini"), CONTEXT_FLOW_ANTIGRAVITY_HOME: join(base, "antigravity"), CONTEXT_FLOW_AGY_HOME: join(base, "agy"), CONTEXT_FLOW_ORCA_HOME: join(base, "orca"), CONTEXT_FLOW_HOME: join(base, "flow"), CONTEXT_FLOW_PROJECTS: "folders", CONTEXT_FLOW_ORCA: "off" };
  const run = (...args: string[]) => {
    const done = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", join(here, "paste-eval.ts"), ...args], { env, encoding: "utf8" });
    assert.equal(done.status, 0, done.stderr);
    return JSON.parse(done.stdout);
  };
  const out = join(base, "sample");
  const drawn = run("sample", "--n", "10", "--seed", "3", "--out", out);
  assert.deepEqual([drawn.found, drawn.drawn], [1, 1]);
  const cases = readFileSync(join(out, "cases.json"), "utf8");
  assert.ok(!cases.includes("reserve()") && !cases.includes("고쳐줘"), "the cases hold no text");
  assert.ok(readFileSync(join(out, "sheet.html"), "utf8").includes("reserve()"), "the sheet does");
  const sample = JSON.parse(cases).sample;
  writeFileSync(join(base, "a.json"), JSON.stringify({ annotator: "가", sample, verdicts: { c001: "copied" } }));
  writeFileSync(join(base, "b.json"), JSON.stringify({ annotator: "나", sample, verdicts: { c001: "copied" } }));
  assert.equal(run("score", join(base, "a.json"), join(base, "b.json")).bothCopied, 1);
  writeFileSync(join(base, "clipboard.jsonl"), JSON.stringify({ at: Date.parse("2026-01-01T00:10:00Z"), text: said }) + "\n");
  const swept = run("sweep", "--cases", join(out, "cases.json"), "--verdicts", join(base, "a.json") + "," + join(base, "b.json"), "--clipboard", join(base, "clipboard.jsonl"), "--out", join(base, "sweep"));
  assert.deepEqual([swept.judged, swept.copied], [1, 1]);
  const rows = JSON.parse(readFileSync(join(base, "sweep", "sweep.json"), "utf8")).rows as { min: number; long: number; flatten: boolean; found: number; precision: number | null; recall: number | null }[];
  assert.deepEqual(rows.find((row) => row.min === 80 && row.long === 64 && row.flatten), { min: 80, long: 64, flatten: true, found: 1, judged: 1, precision: 1, copied: 1, recall: 1 });
  // a rule asking for more letters than were shared finds nothing, and so catches nothing of what was copied
  assert.deepEqual(rows.filter((row) => row.min === 200).map((row) => [row.found, row.recall]), rows.filter((row) => row.min === 200).map(() => [0, 0]));
  assert.ok(readFileSync(join(base, "sweep", "sweep.svg"), "utf8").startsWith("<svg"));
});
