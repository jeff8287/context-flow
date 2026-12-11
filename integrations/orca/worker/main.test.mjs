// The worker of the Context Flow plugin for Orca, against Orca's stand-in host (orca plugin test). The Context Flow
// server and BizRouter are stood in for by a fetch that answers as they do.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, assert, mockHost, mountWorker, test } from "orca/testing";
import { cleanTitle, orderProjects } from "../panel/graph.js";
import * as main from "./main.mjs";

const KEY = "sk-br-usage-v1-" + "k".repeat(32);
const capabilities = ["workspace:read", "workspace:write", "agent:read", "agent:launch", "secrets:own", "storage:own", "settings:own"];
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

test("multi-project map.read merges all local workspaces, cross-project links, live Orca blocked state, and supports focused scope", async () => {
  const end = (sessionId, at, itemId) => ({ sessionId, at, itemId });
  const snapApi = {
    madeAt: 300,
    sessions: [
      { id: "s1", title: "API 수정", client: "codex", activity: "idle", origin: "user", parentId: null, startedAt: 1, updatedAt: 10, cwd: "/repo/api", counts: { prompts: 1, answers: 1, changes: 0 } },
    ],
    items: [{ id: "s1:1", sessionId: "s1", turnId: null, kind: "answer", at: 10, size: 10, label: "API 완료", final: true }],
    links: [{ id: "cross:1", grade: "recorded", kind: "transfer", from: end("s1", 10, "s1:1"), to: end("s2", 20, "s2:1"), excerpt: "API 스키마" }],
    waiting: [],
    hooks: { codex: "ready" },
  };
  const snapWeb = {
    madeAt: 301,
    sessions: [
      { id: "s2", title: "웹 화면", client: "claude", activity: "idle", origin: "user", parentId: null, startedAt: 15, updatedAt: 25, cwd: "/repo/web", counts: { prompts: 2, answers: 1, changes: 0 } },
      { id: "s3", title: "닫힌 세션", client: "claude", activity: "idle", origin: "user", parentId: null, startedAt: 5, updatedAt: 8, cwd: "/repo/web", counts: { prompts: 1, answers: 1, changes: 0 } },
    ],
    items: [{ id: "s2:1", sessionId: "s2", turnId: null, kind: "prompt", at: 20, size: 10, label: "반영해줘" }],
    links: [],
    waiting: [],
    hooks: { claude: "ready" },
  };
  const net = stand((url) => {
    if (url.includes("/api/folders") && decodeURIComponent(url).includes("/repo/api")) return [200, { of: { id: "p1", name: "api" } }];
    if (url.includes("/api/folders") && decodeURIComponent(url).includes("/repo/web")) return [200, { of: { id: "p2", name: "web" } }];
    if (url.includes("project=p1")) return [200, snapApi];
    if (url.includes("project=p2")) return [200, snapWeb];
    return [404, { error: "없습니다" }];
  });
  try {
    const host = mockHost({
      capabilities,
      settings,
      results: {
        "workspace.readContext": { workspaceId: "w1", branch: "main", displayName: "api", terminals: [{ id: "t1" }] },
        "workspace.list": {
          workspaces: [
            { id: "w1", kind: "folder", name: "api", path: "/repo/api", branch: "main", hostId: "local" },
            { id: "w2", kind: "folder", name: "web", path: "/repo/web", branch: "feat", hostId: "local" },
          ],
          truncated: false,
        },
        "agents.list": (params) => {
          if (params?.workspaceId === "w2") return { agents: [{ terminalId: "t2", title: "Claude", agent: "claude", state: "blocked", stateStartedAt: 25, sessionId: "s2" }] };
          return { agents: [{ terminalId: null, title: "Codex Chat", agent: "codex", state: "waiting", stateStartedAt: 10, sessionId: "s1" }] };
        },
      },
    });
    const worker = await mountWorker(main, { host });
    const all = await worker.request("map.read", { scope: "all" });
    assert.deepEqual(all.projects.map((p) => p.id), ["p1", "p2"]);
    assert.deepEqual(all.links.map((l) => [l.from, l.to]), [["s1", "s2"]]);
    const s1 = all.sessions.find((s) => s.id === "s1");
    const s2 = all.sessions.find((s) => s.id === "s2");
    const s3 = all.sessions.find((s) => s.id === "s3");
    assert.equal(s1.chat, true);
    assert.equal(s1.activity, "waiting");
    assert.equal(s2.terminal, "t2");
    assert.equal(s2.activity, "running");
    assert.equal(s2.needs, "approval");
    assert.equal(s2.workspaceId, "w2");
    assert.equal(s3.resumable, true);
    assert.equal(s3.workspaceId, "w2");

    const only = await worker.request("map.read", { scope: "focused" });
    assert.deepEqual(only.projects.map((p) => p.id), ["p1"]);
    assert.deepEqual(only.sessions.map((s) => s.id), ["s1"]);
  } finally {
    net.done();
  }
});

test("focus opens workspace when no terminal runs a session, and session.resume opens workspace, resumes, and focuses its terminal", async () => {
  const host = mockHost({
    capabilities,
    settings,
    results: {
      ...focused,
      "workspace.open": { opened: true },
      "agent.resume": { terminalId: "t9", started: true },
    },
  });
  const worker = await mountWorker(main, { host });
  const chatMove = await worker.request("focus", { session: "chat-only", workspaceId: "w1" });
  assert.equal(chatMove.focused, false);
  assert.equal(chatMove.openedWorkspace, true);
  assert.deepEqual(paramsOf(host, "workspace.open").at(-1), { workspaceId: "w1" });

  const resumed = await worker.request("session.resume", { session: "closed-1", workspaceId: "w1", client: "claude" });
  assert.deepEqual(resumed, { resumed: true, started: true, terminalId: "t9", focused: true });
  assert.deepEqual(paramsOf(host, "agent.resume")[0], { workspaceId: "w1", agent: "claude", sessionId: "closed-1" });
  assert.equal(paramsOf(host, "terminal.focus").at(-1).terminalId, "t9");
});

test("handlers tolerate null inputs and multi-project map.read preserves stable project order when focused workspace switches", async () => {
  const snapA = {
    madeAt: 400,
    sessions: [{ id: "sa", title: "Alpha", client: "codex", activity: "idle", origin: "user", parentId: null, startedAt: 1, updatedAt: 10, cwd: "/repo/a", counts: { prompts: 1, answers: 1, changes: 0 } }],
    items: [],
    links: [],
    waiting: [],
    hooks: {},
  };
  const snapB = {
    madeAt: 401,
    sessions: [{ id: "sb", title: "Beta", client: "claude", activity: "waiting", origin: "user", parentId: null, startedAt: 2, updatedAt: 20, cwd: "/repo/b", counts: { prompts: 1, answers: 1, changes: 0 } }],
    items: [],
    links: [],
    waiting: [],
    hooks: {},
  };
  const net = stand((url) => {
    if (url.includes("/api/folders") && decodeURIComponent(url).includes("/repo/a")) return [200, { of: { id: "pa", name: "alpha" } }];
    if (url.includes("/api/folders") && decodeURIComponent(url).includes("/repo/b")) return [200, { of: { id: "pb", name: "beta" } }];
    if (url.includes("project=pa")) return [200, snapA];
    if (url.includes("project=pb")) return [200, snapB];
    return [404, { error: "없습니다" }];
  });
  try {
    let activeWs = "w1";
    const host = mockHost({
      capabilities,
      settings,
      results: {
        "workspace.readContext": () => ({ workspaceId: activeWs, branch: "main", displayName: activeWs === "w1" ? "alpha" : "beta", terminals: [] }),
        "workspace.list": {
          workspaces: [
            { id: "w1", kind: "folder", name: "alpha", path: "/repo/a", branch: "main", hostId: "local" },
            { id: "w2", kind: "folder", name: "beta", path: "/repo/b", branch: "main", hostId: "local" },
          ],
          truncated: false,
        },
        "agents.list": { agents: [] },
      },
    });
    const worker = await mountWorker(main, { host });
    const first = await worker.request("map.read", null);
    assert.deepEqual(first.projects.map((p) => [p.id, p.focused]), [["pa", true], ["pb", false]]);

    activeWs = "w2";
    const second = await worker.request("map.read", null);
    assert.deepEqual(second.projects.map((p) => [p.id, p.focused]), [["pa", false], ["pb", true]]);

    const focusNull = await worker.request("focus", null);
    assert.equal(focusNull.focused, false);
  } finally {
    net.done();
  }
});

test("panel graph helpers strip pasted XML wrappers and keep stable zone ordering regardless of focused project", () => {
  assert.equal(cleanTitle('" <pasted_content id="9793"> 아래 초안에는 규칙'), "아래 초안에는 규칙");
  assert.equal(cleanTitle('   <context-piece id="c1">  '), "(제목 없음)");

  const sessions = [
    { id: "s1", projectId: "pa", activity: "idle", updatedAt: 200, terminal: "t1", chat: false },
    { id: "s2", projectId: "pb", activity: "waiting", updatedAt: 100, terminal: null, chat: false },
  ];
  const order1 = orderProjects([{ id: "pa", name: "alpha", focused: true }, { id: "pb", name: "beta", focused: false }], sessions).map((z) => z.pid);
  const order2 = orderProjects([{ id: "pa", name: "alpha", focused: false }, { id: "pb", name: "beta", focused: true }], sessions).map((z) => z.pid);
  assert.deepEqual(order1, ["pb", "pa"]);
  assert.deepEqual(order2, order1);
});

test("map.read retains read links with endpoints, active vs stale file overlaps, quietMinutes, and staleConclusion", async () => {
  const madeAt = 2_000_000;
  const snap = {
    madeAt,
    sessions: [
      { id: "s1", title: "조용히 도는 세션", client: "codex", activity: "running", needs: null, origin: "user", parentId: null, startedAt: 100, updatedAt: madeAt - 7 * 60_000, cwd: "/repo/api", counts: { prompts: 1, answers: 1, changes: 1 } },
      { id: "s2", title: "받는 세션", client: "claude", activity: "idle", origin: "user", parentId: null, startedAt: 200, updatedAt: 1_950_000, cwd: "/repo/api", counts: { prompts: 1, answers: 1, changes: 1 } },
      { id: "s2_sub", title: "하위 작업", client: "claude", activity: "idle", origin: "subagent", parentId: "s2", startedAt: 300, updatedAt: 1_960_000, cwd: "/repo/api", counts: { prompts: 1, answers: 1, changes: 1 } },
    ],
    items: [],
    links: [
      { id: "read:1", grade: "read", kind: "read", path: "/repo/api/PLAN.md", from: { sessionId: "s1", at: 100, itemId: "s1:1" }, to: { sessionId: "s2_sub", at: 200, itemId: "s2_sub:1" }, excerpt: "계획 초안" },
    ],
    overlaps: [
      { path: "/repo/api/src/graph.js", touches: [{ sessionId: "s1", itemId: "s1:2", at: 1_500_000 }, { sessionId: "s2_sub", itemId: "s2_sub:2", at: 1_800_000 }], close: [{ a: "s1", b: "s2_sub", from: 1_500_000, to: 1_800_000 }] },
      { path: "/repo/api/src/old.js", touches: [{ sessionId: "s1", itemId: "s1:0", at: 1_000 }, { sessionId: "s2", itemId: "s2:0", at: 2_000 }], close: [{ a: "s1", b: "s2", from: 1_000, to: 2_000 }] },
    ],
    conclusions: [{ replacedBy: null, old: ["s1"] }],
    waiting: [],
    hooks: { codex: "ready" },
  };
  const net = stand((url) => {
    if (url.includes("/api/folders")) return [200, { of: { id: "p1", name: "api" } }];
    if (url.includes("project=p1")) return [200, snap];
    return [404, { error: "없습니다" }];
  });
  try {
    const host = mockHost({
      capabilities,
      settings,
      results: {
        ...focused,
        "agents.list": { agents: [{ terminalId: "t1", title: "Codex", agent: "codex", state: "working", stateStartedAt: 0, sessionId: "s1" }] },
      },
    });
    const worker = await mountWorker(main, { host });
    const res = await worker.request("map.read", { scope: "focused" });
    const r1 = res.sessions.find((s) => s.id === "s1");
    const r2 = res.sessions.find((s) => s.id === "s2");
    assert.equal(r1.quietMinutes, 7);
    assert.equal(r1.staleConclusion, true);
    assert.equal(r2.quietMinutes, 0);
    assert.equal(r2.staleConclusion, false);

    assert.deepEqual(res.links, [
      {
        id: "read:1",
        grade: "read",
        kind: "read",
        from: "s1",
        to: "s2",
        path: "/repo/api/PLAN.md",
        excerpt: "계획 초안",
        fromEnd: { sessionId: "s1", at: 100, itemId: "s1:1" },
        toEnd: { sessionId: "s2_sub", at: 200, itemId: "s2_sub:1" },
      },
    ]);

    assert.deepEqual(res.overlaps, [
      {
        id: "ov:s1:s2",
        a: "s1",
        b: "s2",
        files: ["graph.js", "old.js"],
        nowFiles: ["graph.js"],
        touchA: { sessionId: "s1", itemId: "s1:2", at: 1_500_000 },
        touchB: { sessionId: "s2_sub", itemId: "s2_sub:2", at: 1_800_000 },
      },
    ]);
  } finally {
    net.done();
  }
});
