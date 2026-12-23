// #122's count, run from end to end on the demo's made-up records: what it finds of sessions side by side there, and
// that what it writes holds numbers and session ids only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
// Beside the demo's own records, as demo.test.ts has it: a file in the system's temporary folder is a scratch note to
// the tool, and no work two sessions share. world.ts reads the folder's name when it is loaded.
const home = mkdtempSync(join(root, "demo", "home-test-census-"));
process.env.CONTEXT_FLOW_DEMO_HOME = home;
process.env.CONTEXT_FLOW_ORCA = "off";
delete process.env.CONTEXT_FLOW_PROJECTS;
delete process.env.CONTEXT_FLOW_ORCA_HISTORY;
const { make, unfit } = await import("../demo/make.ts");
const { OUTSIDE, PROJECTS, SESSIONS, useDemoHomes } = await import("../demo/world.ts");
after(() => rmSync(home, { recursive: true, force: true }));
const skip = unfit() ? "the repository is under a temporary folder" : false;

/** The count of the records this process is pointed at, as it is said on the screen and as it is written. */
function census(...more: string[]) {
  const out = join(home, "census.json");
  const run = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", join(root, "scripts", "census.ts"), "--out", out, ...more], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const written = readFileSync(out, "utf8");
  return { said: run.stdout.trim().split("\n"), written, got: JSON.parse(written) };
}
/** Two sessions of the demo, as the count names a pair of them. */
const pair = (...names: string[]) => names.map((name) => SESSIONS[name].id).sort().join(" ");

test("the count finds the sessions at work together and what there is between them, a file read after another changed it among the lines", { skip }, async () => {
  await make();
  useDemoHomes();
  const { said, got } = census();
  assert.equal(said.length, 8, said.join("\n"));
  assert.equal(got.lines.withAnyLine + got.lines.withNoLine, got.sessions.counted);
  // the tests' session read the file the batch job's had changed: a line, and the only one of the two it ties
  assert.deepEqual(got.pairIds.read, [pair("tests", "batch")]);
  assert.deepEqual([got.reads.lines, got.reads.pairs, got.reads.pairsBothWays], [1, 1, 0]);
  assert.deepEqual([got.lines.read, got.lines.onlyRead], [2, 1]);
  // two sessions change the same file at the same time with no line between them: that is not nothing
  assert.deepEqual(got.pairIds.together, [pair("batch", "dedupe")]);
  const { pairs, noLine, onlyRead, noLineSameFile, nothing } = got.pairsTogether;
  assert.deepEqual({ pairs, noLine, onlyRead, noLineSameFile, nothing }, { pairs: 1, noLine: 1, onlyRead: 0, noLineSameFile: 1, nothing: 0 });
  // the same request given to two sessions a minute apart
  assert.ok(got.pairIds.near.includes(pair("slow", "slowToo")));
  assert.deepEqual(got.sameRequest, { groups: 1, largestGroup: 2 });
});

test("what the count writes names no project, folder or file, and says no word of a session, unless the names are asked for", { skip }, async () => {
  await make();
  useDemoHomes();
  const projects = [...Object.values(PROJECTS).map((one) => one.name), OUTSIDE.name];
  const plain = census();
  for (const word of [home, ...projects, ...Object.values(SESSIONS).map((one) => one.title), ".py", ".md", ".ts"]) {
    assert.ok(!plain.written.includes(word) && !plain.said.join("\n").replace(home, "").includes(word), "it has ‘" + word + "’ in it");
  }
  assert.deepEqual(plain.got.perProject.map((one: { project: string }) => one.project), ["p01", "p02", "p03"]);
  const named = census("--names");
  assert.deepEqual(named.got.perProject.map((one: { project: string }) => one.project).sort(), [...projects].sort());
});
