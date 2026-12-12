// npm run study -- [--out DIR]
// The evaluation's pages (#132, docs/EVALUATION.md), made from two made-up records: the demo's (docs/DEMO.md), where
// sessions branch from one another, and one of sessions run side by side (parallel.ts). For each record: the map
// (<key>-map.html, an exported screen file), the list (<key>-list.html), the questions and their answers. And the
// page that runs a person through both (run.html, opened as run.html?p=<number>). DIR is study/out unless given; it is
// made anew each time, and is not kept in the repository. The screen must have been built (npm run build).
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeBundle } from "../packages/core/src/bundle.ts";
import { noLive, type Live } from "../packages/core/src/live.ts";
import type { Project } from "../packages/core/src/model.ts";
import { forgetPastes } from "../packages/core/src/paste.ts";
import { forgetProjects, readProjects } from "../packages/core/src/projects.ts";
import { mainSession } from "../packages/core/src/session-colours.ts";
import { buildSnapshot } from "../packages/core/src/snapshot.ts";
import { standalonePage } from "../packages/core/src/standalone.ts";
import { readTransfers } from "../packages/core/src/store.ts";
import { listPage, runPage, type Stimulus } from "./pages.ts";
import { writeParallel } from "./parallel.ts";
import { KINDS, tasksOf } from "./tasks.ts";

process.removeAllListeners("warning"); // node:sqlite still announces itself as experimental

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const out = args.includes("--out") ? args[args.indexOf("--out") + 1] : join(here, "out");
const web = join(here, "..", "packages", "web", "dist");
if (!existsSync(join(web, "index.html"))) {
  console.error("화면이 빌드되어 있지 않습니다. npm run build를 먼저 돌려 주세요.");
  process.exit(1);
}
const now = Date.now();
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

/** One record as a stimulus: its project read as the screen reads it, exported with every session on the map, its
 *  pages written, its questions answered from it. Every question must be answerable from it. */
async function stimulus(key: string, name: string, project: Project, assigned: Map<string, string>, live: Live): Promise<Stimulus> {
  const { snapshot, bodies } = await buildSnapshot(project, assigned, now, readTransfers(), [], live, [], []);
  const bundle = makeBundle(snapshot, bodies, { name, on: snapshot.sessions.filter(mainSession).map((session) => session.id) });
  const tasks = tasksOf(bundle);
  const missing = KINDS.filter((kind) => !tasks.some((task) => task.kind === kind));
  if (missing.length) throw new Error(name + "에서 답할 수 없는 질문이 있습니다: " + missing.join(", "));
  writeFileSync(join(out, key + "-map.html"), standalonePage(web, bundle));
  writeFileSync(join(out, key + "-list.html"), listPage(bundle, name));
  writeFileSync(join(out, key + ".json"), JSON.stringify(bundle));
  const sessions = bundle.snapshot.sessions.filter(mainSession).map((session) => ({ id: session.id, title: session.title }));
  return { key, name, map: key + "-map.html", list: key + "-list.html", sessions, tasks };
}

// the demo's record, where sessions branch: its seat-api project (the demo's world is read from where it is made)
process.env.CONTEXT_FLOW_DEMO_HOME = join(out, "branching-records");
const { make } = await import("../demo/make.ts");
const { PROJECTS } = await import("../demo/world.ts");
await make(now);
forgetProjects();
forgetPastes();
const demo = readProjects(now);
const branching = await stimulus("branching", "갈라진 세션이 많은 기록", demo.projects.find((one) => one.id === PROJECTS.api.id)!, demo.assigned, noLive);

// the record of sessions run side by side: one repository, found from the folders its sessions worked in
const base = join(out, "parallel-records");
const made = writeParallel(base, now);
for (const one of ["codex", "gemini", "antigravity", "agy", "orca", "flow"]) mkdirSync(join(base, one), { recursive: true });
Object.assign(process.env, { CONTEXT_FLOW_CLAUDE_HOME: made.claude, CLAUDE_CONFIG_DIR: made.claude, CONTEXT_FLOW_CODEX_HOME: join(base, "codex"), CONTEXT_FLOW_GEMINI_HOME: join(base, "gemini"), CONTEXT_FLOW_ANTIGRAVITY_HOME: join(base, "antigravity"), CONTEXT_FLOW_AGY_HOME: join(base, "agy"), CONTEXT_FLOW_ORCA_HOME: join(base, "orca"), CONTEXT_FLOW_HOME: join(base, "flow"), CONTEXT_FLOW_PROJECTS: "folders", CONTEXT_FLOW_ORCA: "off" });
forgetProjects();
forgetPastes();
const side = readProjects(now);
const parallel = await stimulus("parallel", "나란히 띄운 세션의 기록", side.projects.find((one) => one.name === "seat-app")!, side.assigned, made.live);

const stimuli = [branching, parallel];
writeFileSync(join(out, "run.html"), runPage(stimuli));
// for the person running the study: each question, and the sessions that answer it
const titleOf = (one: Stimulus, id: string) => one.sessions.find((session) => session.id === id)?.title ?? id;
const answers = stimuli.map((one) => ({ record: one.name, sessions: one.sessions.length, tasks: one.tasks.map((task) => ({ kind: task.kind, question: task.question, answer: task.answer.map((id) => titleOf(one, id)) })) }));
writeFileSync(join(out, "answers.json"), JSON.stringify(answers, null, 1) + "\n");
console.log(JSON.stringify({ out, run: join(out, "run.html") + "?p=1", records: answers }, null, 1));
