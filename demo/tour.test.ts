// The first-run tour is the first thing a new person sees, so it is tried like the demo: the server starts the tour's
// own process, a screen with the tour's cookie is answered from the tour's records and one without it from the
// person's own, and ending the tour stops the process and is kept. The tour's process checks for itself that its
// records are read as the tour's steps have them (tour-story.ts), and does not start otherwise.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const home = mkdtempSync(join(here, "home-test-"));
process.env.CONTEXT_FLOW_DEMO_HOME = home; // the demo's records stand for the person's own
const { make, unfit } = await import("./make.ts");
const { FLOW, ROOT, useDemoHomes } = await import("./world.ts");
const { serve } = await import("../packages/core/src/server.ts");

after(() => rmSync(home, { recursive: true, force: true }));
const skip = unfit() ? "the repository is under a temporary folder" : false;

test("the tour is answered from its own records, for the screen on it only", { skip, timeout: 90_000 }, async () => {
  await make();
  useDemoHomes();
  const served = serve(0, join(ROOT, "packages", "web", "dist"), ROOT);
  try {
    const at = "http://127.0.0.1:" + (await served.ready);
    const asked = (path: string, cookie = "") => fetch(at + path, { headers: cookie ? { cookie } : {} }).then((answer) => answer.json());
    const sent = (path: string, cookie = "") => fetch(at + path, { method: "POST", headers: { "content-type": "application/json", origin: at, ...(cookie ? { cookie } : {}) }, body: "{}" });
    const names = (got: { projects: { name: string }[] }) => got.projects.map((one) => one.name);

    assert.deepEqual(await asked("/api/tour"), { offered: true, seen: null, on: false });
    const started = await sent("/api/tour/start");
    assert.equal(started.status, 200, await started.clone().text());
    const cookie = (started.headers.get("set-cookie") ?? "").split(";")[0];
    assert.match(cookie, /^cf-tour-\d+=.+/);

    const told = await asked("/api/tour", cookie);
    assert.equal(told.on, true);
    assert.equal(told.story.project, "dataviz-final");
    assert.equal(told.story.claude.length, 7, "the Claude-like screen is given the seven Claude Code sessions");
    assert.ok(names(await asked("/api/projects", cookie)).includes("dataviz-final"));
    assert.ok(!names(await asked("/api/projects")).includes("dataviz-final"), "a screen not on the tour reads the person's own records");
    const map = await asked("/api/snapshot?project=tour-dataviz-final", cookie);
    assert.equal(map.sessions.length, 8);

    // ended: the cookie is taken off, the screen is on the person's records, and it is not offered first again
    const ended = await sent("/api/tour/end", cookie);
    assert.match(ended.headers.get("set-cookie") ?? "", /Max-Age=0/);
    assert.ok(!names(await asked("/api/projects", cookie)).includes("dataviz-final"));
    assert.equal(JSON.parse(readFileSync(join(FLOW, "tour.json"), "utf8")).seen, "skipped");
    assert.equal((await asked("/api/tour")).seen, "skipped");
  } finally {
    await served.close();
  }
});
