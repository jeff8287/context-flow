// The worker of the Context Flow plugin for Orca, against Orca's stand-in host (orca plugin test). The Context Flow
// server and BizRouter are stood in for by a fetch that answers as they do.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, assert, mockHost, mountWorker, test } from "orca/testing";
import * as main from "./main.mjs";

const KEY = "sk-br-usage-v1-" + "k".repeat(32);
const capabilities = ["workspace:read", "workspace:write", "agent:read", "secrets:own", "storage:own", "settings:own"];
const settings = { serverUrl: "http://127.0.0.1:8801", bizrouterMinutes: 5 };
const home = mkdtempSync(join(tmpdir(), "context-flow-orca-"));
writeFileSync(join(home, "api-token"), "a".repeat(64));
process.env.CONTEXT_FLOW_HOME = home;

/** fetch answered by answer(url, init), each call kept. */
function stand(answer) {
  const real = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url, init = {}) => {
    asked.push({ url: String(url), init });
    const [status, body] = answer(String(url), init);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  return { asked, done: () => (globalThis.fetch = real) };
}

const focused = {
  "workspace.readContext": { workspaceId: "w1", branch: "main", displayName: "api", terminals: [{ id: "t1" }] },
  "workspace.list": { workspaces: [{ id: "w1", kind: "folder", name: "api", path: "/repo/api", branch: "main", hostId: "local" }], truncated: false },
  "agents.list": { agents: [{ terminalId: "t1", title: "Codex", agent: "codex", state: "done", stateStartedAt: 0, sessionId: "s1" }] },
  "terminal.focus": { focused: true },
};

/** What the worker asked Orca with method, in order. */
const paramsOf = (host, method) => host.calls.filter((one) => one.method === method).map((one) => one.params);

// each worker keeps a stream from the server open: it is closed after each test, as Orca closes it when it stops one
afterEach(() => main.deactivate());

test("the panel reads the map again when the server's stream of what it tells ends, so that it says at once that the server went away", async () => {
  const net = stand(() => [200, {}]); // a stream that ends at once, as when the server goes away
  try {
    const worker = await mountWorker(main, { host: mockHost({ capabilities, settings, results: focused }) });
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.ok(net.asked.some((one) => one.url === "http://127.0.0.1:8801/api/events"));
    assert.deepEqual(worker.posts.map((one) => one.event), ["map.changed"]);
  } finally {
    net.done();
  }
});

test("the status bar shows BizRouter's balance; a failed reading keeps the last one and says why; the key never reaches Orca's calls", async () => {
  let billing = [200, { credit_balance_krw: "12345" }];
  const net = stand(() => billing);
  try {
    const host = mockHost({ capabilities, settings, secrets: { bizrouterKey: KEY } });
    const worker = await mountWorker(main, { host });
    assert.match(await worker.command("bizrouter-refresh"), /^BizRouter ₩12,345 · \d\d:\d\d$/);
    assert.equal(net.asked.at(-1).init.headers.authorization, "Bearer " + KEY);
    billing = [500, {}];
    assert.match(await worker.command("bizrouter-refresh"), /₩12,345 · \d\d:\d\d · 조회 실패 \(BizRouter가 500로 답했습니다\)$/);
    const shown = paramsOf(host, "statusBar.update").at(-1);
    assert.equal(shown.tone, "warning");
    assert.match(shown.tooltip, /조회하지 못했습니다: BizRouter가 500로 답했습니다/);
    assert.ok(!JSON.stringify(host.calls.map((one) => one.params)).includes(KEY));
  } finally {
    net.done();
  }
});

test("a prompt Orca submits to an agent takes along the pieces waiting for the agent's session, and the server is told they went", async () => {
  const net = stand((url) => {
    if (url.includes("/api/folders")) return [200, { of: { id: "p1", name: "api" } }];
    if (url.endsWith("/api/take")) return [200, { take: "tk1", context: "(아래는 다른 세션에서 골라 온 맥락입니다.)\n\n<context-piece id=\"cf1\">조각</context-piece>", pieces: ["cf1"] }];
    if (url.endsWith("/api/take/end")) return [200, { ok: true }];
    return [404, { error: "없습니다" }];
  });
  try {
    const worker = await mountWorker(main, { host: mockHost({ capabilities, settings, results: focused }) });
    const decision = await worker.hooks.fire("agent.prompt.before", { agent: "codex", terminalId: "t1", prompt: "이어서 해줘", inputKind: "orchestration" });
    assert.equal(decision.kind, "continue");
    assert.match(decision.event.prompt, /^이어서 해줘\n\n\(아래는 다른 세션에서 골라 온 맥락입니다\.\)\n\n<context-piece id="cf1">/);
    const take = net.asked.find((one) => one.url.endsWith("/api/take"));
    assert.deepEqual(JSON.parse(take.init.body), { project: "p1", session: "s1", via: "orca" });
    assert.equal(take.init.headers["x-context-flow-token"], "a".repeat(64));
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(JSON.parse(net.asked.find((one) => one.url.endsWith("/api/take/end")).init.body), { take: "tk1", sent: true });
  } finally {
    net.done();
  }
});

test("the panel goes to the Orca terminal that runs a session", async () => {
  const host = mockHost({ capabilities, settings, results: focused });
  const worker = await mountWorker(main, { host });
  assert.deepEqual(await worker.request("focus", { session: "s1" }), { focused: true });
  assert.equal(paramsOf(host, "terminal.focus")[0].terminalId, "t1");
  assert.equal((await worker.request("focus", { session: "nobody" })).focused, false);
});

test("with the server away, the map read says so with the folder, so that the panel keeps the map of that folder", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => { throw new TypeError("fetch failed"); }; // nothing listens where the server was
  try {
    const worker = await mountWorker(main, { host: mockHost({ capabilities, settings, results: focused }) });
    assert.deepEqual(await worker.request("map.read"), { folder: "/repo/api", note: "Context Flow 서버(http://127.0.0.1:8801)에 닿지 못했습니다. 서버가 떠 있는지 봐 주세요", away: true });
  } finally {
    globalThis.fetch = real;
  }
});

test("the panel gets what the time flow and the way of a piece are worked out from, a talk around an item or a moment, and the way of a piece from the server", async () => {
  const end = (sessionId, at, itemId, more = {}) => ({ sessionId, at, itemId, ...more });
  const snapshot = {
    madeAt: 100,
    sessions: [
      { id: "s1", title: "원인 찾기", client: "codex", activity: "idle", origin: "user", parentId: null, startedAt: 1, updatedAt: 9, counts: { prompts: 1, answers: 1, changes: 0 } },
      { id: "s2", title: "고치기", client: "claude", activity: "running", origin: "user", parentId: null, startedAt: 5, updatedAt: 8, counts: { prompts: 1, answers: 0, changes: 1 } },
      { id: "a1", title: "서브에이전트", client: "claude", activity: "idle", origin: "subagent", parentId: "s2", startedAt: 6, updatedAt: 7, counts: { prompts: 0, answers: 1, changes: 0 } },
    ],
    items: [
      { id: "s1:1", sessionId: "s1", turnId: null, kind: "prompt", at: 2, size: 10, label: "원인을 찾아줘" },
      { id: "s1:2", sessionId: "s1", turnId: null, kind: "answer", at: 3, size: 40, label: "합계가 두 번 더해집니다", final: true },
      { id: "s2:1", sessionId: "s2", turnId: null, kind: "change", at: 7, size: 5, label: "tally.py", path: "/repo/api/tally.py" },
    ],
    links: [{ id: "transfer:cf1", grade: "recorded", kind: "transfer", from: end("s1", 3, "s1:2", { start: 0, end: 5 }), to: end("s2", 6, "s2:0"), chars: 5, excerpt: "합계가 두" }],
    waiting: [],
    hooks: { codex: "ready", claude: "ready" },
  };
  const talk = Array.from({ length: 200 }, (_, n) => ({ id: "s1:" + n, sessionId: "s1", kind: n % 2 ? "answer" : "prompt", at: 1000 + n * 10, text: "말 " + n }));
  const net = stand((url) => {
    if (url.includes("/api/folders")) return [200, { of: { id: "p1", name: "api" } }];
    if (url.includes("/api/snapshot")) return [200, snapshot];
    if (url.includes("/api/talk")) return [200, { items: talk }];
    if (url.includes("/api/trace")) return [200, { steps: [{ dir: "onward", depth: 1, link: snapshot.links[0] }], left: {} }];
    return [404, { error: "없습니다" }];
  });
  try {
    const worker = await mountWorker(main, { host: mockHost({ capabilities, settings, results: focused }) });
    const map = await worker.request("map.read");
    // every session, a subagent too (its line is drawn on the session it hangs off), both ends of each line, and the heads of what was said
    assert.deepEqual(map.everyone.map((one) => [one.id, one.origin, one.parentId]), [["s1", "user", null], ["s2", "user", null], ["a1", "subagent", "s2"]]);
    const heads = await worker.request("items.read", { made: map.made, from: 0 });
    assert.deepEqual(heads.items.map((one) => [one.id, one.kind, one.at, one.final ?? false, one.path ?? ""]), [["s1:1", "prompt", 2, false, ""], ["s1:2", "answer", 3, true, ""], ["s2:1", "change", 7, false, "/repo/api/tally.py"]]);
    assert.equal(heads.next, null);
    assert.deepEqual(map.ways[0].from, { sessionId: "s1", at: 3, itemId: "s1:2", start: 0, end: 5 });
    assert.deepEqual(map.sessions.map((one) => one.id), ["s1", "s2"]); // the map keeps only the sessions of their own
    // a talk is read at its end, around an item, or around what was said by a moment
    const last = await worker.request("talk.read", { session: "s1" });
    assert.deepEqual([last.items[0].id, last.items.length, last.before, last.after], ["s1:120", 80, 120, 0]);
    const around = await worker.request("talk.read", { session: "s1", item: "s1:50" });
    assert.deepEqual([around.items[0].id, around.before, around.after], ["s1:20", 20, 100]);
    const by = await worker.request("talk.read", { session: "s1", at: 1505 });
    assert.equal(by.items[30].id, "s1:50");
    // the way of a piece is the server's
    const way = await worker.request("trace.read", { project: "p1", item: "s1:2", start: 0, end: 5 });
    assert.equal(way.steps[0].link.id, "transfer:cf1");
    const asked = new URL(net.asked.find((one) => one.url.includes("/api/trace")).url);
    assert.deepEqual(Object.fromEntries(asked.searchParams), { project: "p1", item: "s1:2", start: "0", end: "5" });
  } finally {
    net.done();
  }
});

test("a big project's heads come in parts, and a talk of long items is cut short far from the item asked for, so that no answer goes over Orca's 1 MiB", async () => {
  const MIB = 1024 * 1024;
  const size = (value) => Buffer.byteLength(JSON.stringify(value));
  const long = "가".repeat(5000);
  const snapshot = {
    madeAt: 200,
    sessions: [{ id: "s1", title: "긴 세션", client: "codex", activity: "idle", origin: "user", parentId: null, startedAt: 1, updatedAt: 9, counts: { prompts: 1, answers: 1, changes: 0 } }],
    items: Array.from({ length: 3000 }, (_, n) => ({ id: "s1:" + n, sessionId: "s1", turnId: null, kind: n % 2 ? "answer" : "prompt", at: 10 + n, size: 400, label: long.slice(0, 400) })),
    links: [],
    waiting: [],
    hooks: {},
  };
  const talk = Array.from({ length: 200 }, (_, n) => ({ id: "s1:" + n, sessionId: "s1", kind: "answer", at: 1000 + n, text: long }));
  const net = stand((url) => {
    if (url.includes("/api/folders")) return [200, { of: { id: "p1", name: "api" } }];
    if (url.includes("/api/snapshot")) return [200, snapshot];
    if (url.includes("/api/talk")) return [200, { items: talk }];
    return [404, { error: "없습니다" }];
  });
  try {
    const worker = await mountWorker(main, { host: mockHost({ capabilities, settings, results: focused }) });
    const map = await worker.request("map.read");
    assert.ok(size(map) < MIB);
    const got = [];
    let parts = 0;
    for (let from = 0; from !== null; parts += 1) {
      const part = await worker.request("items.read", { made: map.made, from });
      assert.ok(size(part) < MIB);
      got.push(...part.items.map((one) => one.id));
      from = part.next;
    }
    assert.ok(parts > 1);
    assert.deepEqual(got, snapshot.items.map((one) => one.id));
    await assert.rejects(worker.request("items.read", { made: "p1@1", from: 0 }));
    // 80 items of 5,000 letters are more than an answer holds: the stretch is cut short and keeps the item asked for
    const around = await worker.request("talk.read", { session: "s1", item: "s1:100" });
    assert.ok(size(around) < MIB);
    assert.ok(around.items.length < 80);
    assert.ok(around.items.some((one) => one.id === "s1:100"));
    assert.equal(around.before + around.items.length + around.after, 200);
  } finally {
    net.done();
  }
});
