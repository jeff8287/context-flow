// The evaluation (#132): the numbers of its analysis, the questions and answers read from a record, its pages, and the
// analysis run on results.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeBundle } from "../packages/core/src/bundle.ts";
import { forgetProjects, readProjects } from "../packages/core/src/projects.ts";
import { mainSession } from "../packages/core/src/session-colours.ts";
import { buildSnapshot } from "../packages/core/src/snapshot.ts";
import { listPage, runPage } from "./pages.ts";
import { writeParallel } from "./parallel.ts";
import { cohenDz, peopleFor, wilcoxon } from "./stats.ts";
import { tasksOf } from "./tasks.ts";

const here = dirname(fileURLToPath(import.meta.url));

test("Wilcoxon's signed-rank test, exact: a difference of 0 is left out, tied sizes share their ranks", () => {
  // five differences all one way: the most extreme of 32 ways, on either side
  assert.deepEqual(wilcoxon([1, 2, 3, 4, 5]), { n: 5, w: 15, p: 0.0625 });
  // ranks 1.5, 1.5, 3: the positive ones sum to 4.5, which 3 of the 8 ways reach or pass
  assert.deepEqual(wilcoxon([0, 1, -1, 2]), { n: 3, w: 4.5, p: 0.75 });
  assert.deepEqual(wilcoxon([0, 0]), { n: 0, w: 0, p: 1 });
  assert.equal(cohenDz([1, 2, 3, 4, 5]).toFixed(3), "1.897");
  assert.equal(peopleFor(0.5), 33);
});

test("the record of sessions run side by side answers the five questions, and its answers are read from it", async () => {
  // (by its real path: a file under /var/folders, where the scratch folder lies, is taken for a scratch note)
  const base = realpathSync(mkdtempSync(join(tmpdir(), "study-")));
  const now = Date.now();
  const made = writeParallel(base, now);
  for (const one of ["codex", "gemini", "antigravity", "agy", "orca", "flow"]) mkdirSync(join(base, one), { recursive: true });
  Object.assign(process.env, { CONTEXT_FLOW_CLAUDE_HOME: made.claude, CONTEXT_FLOW_CODEX_HOME: join(base, "codex"), CONTEXT_FLOW_GEMINI_HOME: join(base, "gemini"), CONTEXT_FLOW_ANTIGRAVITY_HOME: join(base, "antigravity"), CONTEXT_FLOW_AGY_HOME: join(base, "agy"), CONTEXT_FLOW_ORCA_HOME: join(base, "orca"), CONTEXT_FLOW_HOME: join(base, "flow"), CONTEXT_FLOW_PROJECTS: "folders", CONTEXT_FLOW_ORCA: "off" });
  forgetProjects();
  const project = readProjects(now).projects.find((one) => one.name === "seat-app")!;
  const { snapshot, bodies } = await buildSnapshot(project, new Map(), now, [], [], made.live, [], []);
  const bundle = makeBundle(snapshot, bodies, { name: "나란히", on: snapshot.sessions.filter(mainSession).map((one) => one.id) });
  const titleOf = (id: string) => bundle.snapshot.sessions.find((one) => one.id === id)!.title;
  // the worktrees are of the repository: every session is on the one map
  assert.equal(bundle.snapshot.sessions.length, 7);
  const tasks = tasksOf(bundle);
  assert.deepEqual(tasks.map((task) => [task.kind, task.many, task.answer.map(titleOf).sort()]), [
    ["waiting", true, ["알림 문구 쓰기", "취소 화면 만들기", "환불 처리"].sort()],
    ["origin", false, ["취소 정책 정하기"]],
    ["missed", true, ["취소 화면 만들기", "환불 처리"].sort()],
    ["sameFile", true, ["취소 API 만들기", "환불 처리"].sort()],
    ["readFrom", false, ["취소 정책 정하기"]],
  ]);
  // the conclusion is shown as the screen shows it
  assert.match(tasks[1].question, /‘정리하면 이렇습니다\. 취소는 이용 시작 24시간 전까지/);
  // the list page has the sessions, the one at work last first, and their talks; the run page has the questions
  const list = listPage(bundle, "나란히");
  assert.ok(list.indexOf("취소 API 만들기") < list.indexOf("로그 형식 바꾸기") && list.includes("PLAN.md") && !list.includes("</script><b>"));
  const run = runPage([{ key: "parallel", name: "나란히", map: "parallel-map.html", list: "parallel-list.html", sessions: [], tasks }]);
  assert.ok(run.includes("parallel-map.html") && run.includes("NASA") === false && run.includes("정신적 요구"));
});

test("the analysis pairs each person's conditions and says the difference, its test and its effect size", () => {
  const base = mkdtempSync(join(tmpdir(), "study-results-"));
  const answer = (condition: string, correct: boolean, seconds: number) => ({ condition, kind: "origin", correct, overlap: correct ? 1 : 0, ms: seconds * 1000, confidence: correct ? 6 : 3 });
  const files = [1, 2, 3].map((participant) => {
    const path = join(base, "study-p" + participant + ".json");
    writeFileSync(path, JSON.stringify({ participant, answers: [answer("map", true, 20 + participant), answer("list", participant !== 2, 60 + participant * 5)], tlx: { map: { mental: 30 }, list: { mental: 60 } } }));
    return path;
  });
  const done = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", join(here, "analyze.ts"), ...files], { encoding: "utf8" });
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stdout, /^참가자 3명/);
  // every one of the three took longer with the list (44, 48 and 52 seconds more): the most extreme of 8 ways, on either side
  assert.match(done.stdout, /\| 걸린 시간\(초\) \| 3 \| 22\.00 \| 70\.00 \| 48\.00 \| 6\.0 \| 0\.250 \|/);
});

test("the pilot's practice folder fails two of its tests, both on a morning showing written with a one-digit hour", () => {
  // (its own run, not a part of this one: a test run passes NODE_TEST_CONTEXT on to the processes it starts)
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "NODE_TEST_CONTEXT"));
  const done = spawnSync(process.execPath, ["--test", "--test-reporter=tap"], { cwd: join(here, "practice"), encoding: "utf8", env });
  assert.equal(done.status, 1, done.stderr);
  assert.match(done.stdout, /^# fail 2$/m);
  assert.deepEqual(done.stdout.match(/^not ok \d+ - .+$/gm), ["not ok 3 - 한 자리로 적은 오전 상영도 30% 할인", "not ok 4 - 청소년의 조조는 조조 할인 뒤에 2,000원을 뺀다"]);
});
