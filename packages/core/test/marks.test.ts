// What the person marks sessions with: kept by this tool, laid over what a screen is told, and nowhere else.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { called, calledMap, mark, marked, markedMap, namedSteps, nameOf, pins, unread } from "../src/marks.ts";
import type { Session, SessionHead, Snapshot, TraceStep } from "../src/model.ts";
import { readMarks } from "../src/store.ts";

const head = (id: string, more: Partial<SessionHead> = {}): SessionHead => ({ id, client: "claude", projectId: "p", title: "title of " + id, activity: "waiting", updatedAt: 5, ...more });

/** With a folder of this tool's own that is empty to begin with. */
function own(run: (folder: string) => void) {
  const folder = mkdtempSync(join(tmpdir(), "cf-marks-"));
  const before = process.env.CONTEXT_FLOW_HOME;
  process.env.CONTEXT_FLOW_HOME = folder;
  try {
    run(folder);
  } finally {
    if (before === undefined) delete process.env.CONTEXT_FLOW_HOME;
    else process.env.CONTEXT_FLOW_HOME = before;
    rmSync(folder, { recursive: true, force: true });
  }
}

test("a name of the person's own is laid over the client's, which is told beside it, and goes when it is emptied", () => own(() => {
  const all = [head("a"), head("b")];
  assert.equal(marked(all), all); // nothing marked: nothing is made anew
  mark([all[0]], { name: "  로그인   고치기\n" }, 10);
  assert.deepEqual(marked(all), [{ ...all[0], title: "로그인 고치기", given: "title of a" }, all[1]]);
  assert.equal(all[0].title, "title of a"); // the one given is as it was
  // the same words as the client's own, or none, are no name of one's own
  mark([all[0]], { name: "title of a" }, 11);
  assert.deepEqual([marked(all), readMarks()], [all, {}]);
  mark([all[0]], { name: "x" }, 12);
  mark([all[0]], { name: "" }, 13);
  assert.deepEqual(readMarks(), {});
  assert.equal(nameOf("가".repeat(200)).length, 80);
}));

test("a session is kept at the top or left out, not both, and one thing marked leaves the others as they are", () => own((folder) => {
  const a = head("a");
  mark([a], { name: "mine" }, 1);
  mark([a], { pin: true }, 2);
  mark([a], { pin: true }, 9); // pinned again: since when stays
  assert.deepEqual(marked([a]), [{ ...a, title: "mine", given: "title of a", pinned: 2 }]);
  mark([a], { hide: true }, 3);
  assert.deepEqual(marked([a]), [{ ...a, title: "mine", given: "title of a", hidden: true }]);
  mark([a], { pin: true }, 4); // pinned again from out of sight: it stands where it stood
  assert.deepEqual(marked([a]), [{ ...a, title: "mine", given: "title of a", pinned: 2 }]);
  mark([a], { hide: true }, 4);
  mark([a], { hide: false }, 4); // only brought back into sight: it is not pinned, and where it stood is forgotten
  mark([a], { pin: true }, 4);
  assert.deepEqual(readMarks().a, { name: "mine", pinned: 4, last: { project: "p", client: "claude", title: "title of a", at: 5 } });
  mark([a], { pin: false, name: "" }, 5);
  assert.equal(readFileSync(join(folder, "marks.json"), "utf8"), "{}\n");
}));

test("the pinned ones are told of in the order they were pinned, as they were then until their project is read", () => own(() => {
  mark([head("late", { projectId: "q" })], { pin: true }, 20);
  mark([head("early")], { pin: true }, 10);
  mark([head("other")], { hide: true }, 5);
  const session = { ...head("late", { projectId: "q", title: "now", activity: "running", needs: "approval", updatedAt: 99 }), cwd: "/w" } as Session;
  assert.deepEqual(pins((id) => (id === "late" ? session : undefined)), [
    { ...head("early", { activity: "idle" }), pinned: 10 },
    { id: "late", client: "claude", projectId: "q", title: "now", activity: "running", needs: "approval", updatedAt: 99, cwd: "/w", pinned: 20 },
  ]);
  // one whose record is gone can still be let go of
  assert.equal(unread("early")?.title, "title of early");
  assert.equal(unread("never"), undefined);
}));

test("a file for others has a session by the name the person calls it, and nothing of how the list is kept", () => own(() => {
  const a = { ...head("a"), cwd: "/w" } as Session;
  mark([a], { name: "mine", pin: true }, 1);
  assert.deepEqual(called([a]), [{ ...a, title: "mine" }]);
}));

test("one that was pinned and is put away keeps what was said of it: its record may be gone", () => own(() => {
  mark([head("a", { title: "gone" })], { pin: true }, 3);
  mark([unread("a")!], { hide: true }, 4);
  assert.deepEqual([pins(() => undefined), unread("a")?.title, unread("a")?.projectId], [[], "gone", "p"]);
  mark([unread("a")!], { pin: true }, 9);
  assert.deepEqual(pins(() => undefined), [{ ...head("a", { title: "gone", activity: "idle" }), pinned: 3 }]);
}));

test("everywhere on a map that says what a session is called says the name the person gave it", () => own(() => {
  const place = (id: string) => ({ project: "q", projectName: "Q", title: "title of " + id, client: "claude" as const });
  const link = { id: "l", grade: "recorded", kind: "transfer", from: { sessionId: "far", at: 1, where: place("far") }, to: { sessionId: "a", at: 2 } };
  const snapshot = {
    sessions: [{ ...head("a"), cwd: "/w" }, { ...head("b"), cwd: "/w" }],
    links: [link],
    waiting: [{ id: "w", from: { sessionId: "far", itemId: "far:1", start: 0, end: 2, where: place("far") }, to: { sessionId: "other", where: place("other") } }],
    far: [{ id: "f", dir: "out", sessionId: "a", other: { ...place("far"), sessionId: "far" } }, { id: "g", dir: "out", sessionId: "a", other: { ...place("other"), sessionId: "other" } }],
  } as unknown as Snapshot;
  const before = structuredClone(snapshot);
  assert.deepEqual(markedMap(snapshot), snapshot);
  mark([head("far"), head("a")], { name: "mine" }, 1);
  mark([head("a")], { pin: true }, 2);
  const said = markedMap(snapshot);
  const titles = (map: Snapshot) => [map.sessions.map((one) => one.title), map.links.map((one) => (one.from as { where?: { title: string } }).where?.title), map.waiting.map((one) => [one.from.where?.title, one.to.where?.title]), map.far?.map((one) => one.other.title)];
  assert.deepEqual(titles(said), [["mine", "title of b"], ["mine"], [["mine", "title of other"]], ["mine", "title of other"]]);
  assert.deepEqual([said.sessions[0].pinned, said.sessions[0].given], [2, "title of a"]);
  assert.deepEqual(titles(calledMap(snapshot)), titles(said));
  assert.deepEqual([calledMap(snapshot).sessions[0].pinned, calledMap(snapshot).sessions[0].given], [undefined, undefined]);
  const [step] = namedSteps([{ dir: "back", depth: 1, link, far: { ...place("far"), sessionId: "far" } } as unknown as TraceStep]);
  assert.deepEqual([step.far?.title, (step.link.from as { where?: { title: string } }).where?.title], ["mine", "mine"]);
  assert.deepEqual(snapshot, before); // the one given is as it was
}));

test("a file of marks that cannot be read is put aside before another is written in its place", () => own((folder) => {
  const broken = "{\"a\":{\"name\":\"mine\"},}\n";
  writeFileSync(join(folder, "marks.json"), broken);
  mark([head("b")], { pin: true }, 7);
  assert.deepEqual(Object.keys(readMarks()), ["b"]);
  const aside = readdirSync(folder).filter((name) => name.startsWith("marks.json.bad-"));
  assert.deepEqual(aside.map((name) => readFileSync(join(folder, name), "utf8")), [broken]);
  mark([head("c")], { pin: true }, 8); // and one that can be read is not
  assert.deepEqual([Object.keys(readMarks()), readdirSync(folder).length], [["b", "c"], 2]);
}));

test("a file of marks that is not one is read as none", () => own((folder) => {
  for (const words of ["", "[]", "null", "{\"a\":1}", "not json"]) {
    writeFileSync(join(folder, "marks.json"), words);
    assert.deepEqual(readMarks(), {});
  }
}));
