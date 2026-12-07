// The worker of the Context Flow plugin for Orca, against Orca's stand-in host (orca plugin test). The Context Flow
// server and BizRouter are stood in for by a fetch that answers as they do.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, mockHost, mountWorker, test } from "orca/testing";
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
