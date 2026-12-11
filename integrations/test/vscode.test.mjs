import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  addBasket,
  cancelQueue,
  queueToSession,
  readBasket,
  readItems,
  readMultiMap,
  readTalk,
  readTrace,
  removeBasket,
  resumeCliOf,
  shellQuote,
} from "../vscode/lib/core.mjs";
import { activateExtension, deactivateExtension } from "../vscode/lib/extension.mjs";

function makeFixture(now) {
  const projA = { id: "proj-a", name: "alpha", folder: "/work/alpha" };
  const projB = { id: "proj-b", name: "beta", folder: "/work/beta" };

  const snapA = {
    madeAt: now,
    hooks: { claude: "ok", codex: "untrusted" },
    conclusions: [{ old: ["s-a-idle"], replacedBy: null }],
    sessions: [
      {
        id: "s-a-term",
        title: "Alpha Server Fix",
        client: "claude",
        activity: "running",
        needs: "approval",
        startedAt: now - 3_600_000,
        updatedAt: now - 30_000,
        counts: { prompts: 3, answers: 4 },
        cwd: "/work/alpha",
      },
      {
        id: "s-a-idle",
        title: "Codex Test'Runner",
        client: "codex",
        activity: "idle",
        needs: null,
        startedAt: now - 7_200_000,
        updatedAt: now - 600_000,
        counts: { prompts: 2, answers: 2 },
        cwd: "/work/alpha",
      },
      {
        id: "s-a-quiet",
        title: "Silent Worker",
        client: "gemini",
        activity: "running",
        needs: null,
        startedAt: now - 1_800_000,
        updatedAt: now - 4 * 60_000,
        counts: { prompts: 1, answers: 1 },
        cwd: "/work/alpha",
      },
    ],
    links: [
      {
        id: "lnk-transfer",
        grade: "confirmed",
        kind: "transfer",
        from: { sessionId: "s-a-term", itemId: "it-1", at: now - 120_000, start: 0, end: 18 },
        to: { sessionId: "s-a-idle", itemId: "it-2", at: now - 100_000, start: 0, end: 18 },
        excerpt: "API route updated",
      },
      {
        id: "lnk-read",
        grade: "likely",
        kind: "read",
        path: "src/server.ts",
        from: { sessionId: "s-a-quiet", itemId: "it-q1", at: now - 180_000 },
        to: { sessionId: "s-a-term", itemId: "it-1b", at: now - 90_000 },
        excerpt: "read src/server.ts",
      },
    ],
    waiting: [
      {
        id: "w-1",
        from: { sessionId: "s-a-term", itemId: "it-1", start: 0, end: 10 },
        to: "s-a-idle",
        excerpt: "Run full suite",
        missed: false,
      },
    ],
    overlaps: [
      {
        path: "/work/alpha/src/routes.ts",
        touches: [
          { sessionId: "s-a-term", itemId: "it-1", at: now - 40_000 },
          { sessionId: "s-a-idle", itemId: "it-2", at: now - 300_000 },
        ],
        close: [{ a: "s-a-term", b: "s-a-idle", to: now - 40_000 }],
      },
    ],
    items: [
      { id: "it-1", sessionId: "s-a-term", turnId: "t1", kind: "answer", at: now - 120_000, label: "Updated route", size: 24 },
      { id: "it-2", sessionId: "s-a-idle", turnId: "t2", kind: "prompt", at: now - 100_000, label: "Verify fix", size: 18 },
    ],
  };

  const snapB = {
    madeAt: now,
    hooks: { claude: "ok" },
    conclusions: [],
    sessions: [
      {
        id: "s-b-wait",
        title: "Beta WebSocket UI",
        client: "claude",
        activity: "waiting",
        needs: null,
        startedAt: now - 2_400_000,
        updatedAt: now - 120_000,
        counts: { prompts: 2, answers: 3 },
        cwd: "/work/beta",
      },
    ],
    links: [],
    waiting: [],
    overlaps: [],
    items: [
      { id: "it-b1", sessionId: "s-b-wait", turnId: "tb1", kind: "answer", at: now - 120_000, label: "Ready for review", size: 16 },
    ],
  };

  return { projA, projB, snapA, snapB };
}

async function startMockServer(now) {
  const fixture = makeFixture(now);
  let basket = [];
  const calls = [];
  const sseResponses = new Set();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.write(": ok\n\n");
      sseResponses.add(res);
      req.on("close", () => sseResponses.delete(res));
      return;
    }

    const send = (code, body) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };

    if (req.method === "GET" && url.pathname === "/api/folders") {
      const p = url.searchParams.get("path");
      if (p === "/work/alpha") return send(200, { of: fixture.projA });
      if (p === "/work/beta") return send(200, { of: fixture.projB });
      return send(200, { of: null });
    }
    if (req.method === "GET" && url.pathname === "/api/snapshot") {
      const id = url.searchParams.get("project");
      if (id === "proj-a") return send(200, fixture.snapA);
      if (id === "proj-b") return send(200, fixture.snapB);
      return send(404, { error: "unknown project" });
    }
    if (req.method === "GET" && url.pathname === "/api/talk") {
      const sid = url.searchParams.get("session");
      return send(200, {
        items: [
          { id: "it-1", sessionId: sid, kind: "prompt", at: now - 120_000, text: "Check server" },
          { id: "it-2", sessionId: sid, kind: "answer", at: now - 60_000, text: "Fixed routes and tests" },
        ],
      });
    }
    if (req.method === "GET" && url.pathname === "/api/trace") {
      calls.push({ path: url.pathname, project: url.searchParams.get("project"), item: url.searchParams.get("item") });
      return send(200, {
        steps: [{ dir: "forward", from: { sessionId: "s-a-term" }, to: { sessionId: "s-a-idle" } }],
        left: [],
      });
    }
    if (req.method === "GET" && url.pathname === "/api/basket") {
      return send(200, { pieces: basket });
    }

    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    calls.push({ method: req.method, path: url.pathname, token: req.headers["x-context-flow-token"], body });

    if (req.method === "POST" && url.pathname === "/api/basket") {
      basket = Array.isArray(body.pieces) ? body.pieces : [];
      return send(200, { pieces: basket });
    }
    if (req.method === "POST" && url.pathname === "/api/queue") {
      return send(200, { queued: body.pieces ?? [], hook: "ok" });
    }
    if (req.method === "POST" && url.pathname === "/api/queue/cancel") {
      return send(200, { cancelled: body.id });
    }
    return send(404, { error: "not found" });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    calls,
    close: () => {
      for (const r of sseResponses) r.end();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

test("resumeCliOf quotes session IDs cleanly and flags unsupported clients", () => {
  assert.deepEqual(resumeCliOf({ id: "c-1", client: "claude", cwd: "/repo" }), {
    command: "claude --resume 'c-1'",
    cwd: "/repo",
    resumable: true,
  });
  assert.equal(shellQuote("a'b"), "'a'\\''b'");
  assert.deepEqual(resumeCliOf({ id: "x'1", client: "codex", cwd: "/repo" }), {
    command: "codex resume 'x'\\''1'",
    cwd: "/repo",
    resumable: true,
  });
  assert.equal(resumeCliOf({ id: "g-1", client: "gemini", cwd: "/repo" }).command, "gemini --resume 'g-1'");
  assert.equal(resumeCliOf({ id: "a-1", client: "agy", cwd: "/repo" }).command, "agy");
  assert.deepEqual(resumeCliOf({ id: "u-1", client: "unknown", cwd: "/repo" }), {
    command: null,
    cwd: "/repo",
    resumable: false,
  });
});

test("readMultiMap and VS Code core helpers aggregate multi-project maps, links, overlaps, basket, and queue", async (t) => {
  const prevHome = process.env.CONTEXT_FLOW_HOME;
  const fakeHome = mkdtempSync(join(tmpdir(), "cf-vscode-home-"));
  writeFileSync(join(fakeHome, "api-token"), "test-secret-token\n");
  process.env.CONTEXT_FLOW_HOME = fakeHome;

  const mock = await startMockServer(Date.now());
  t.after(async () => {
    await mock.close();
    if (prevHome === undefined) delete process.env.CONTEXT_FLOW_HOME;
    else process.env.CONTEXT_FLOW_HOME = prevHome;
    rmSync(fakeHome, { recursive: true, force: true });
  });

  const headsCache = new Map();
  const terminals = [{ index: 0, name: "claude — Alpha Server Fix", cwd: "/work/alpha" }];

  const map = await readMultiMap({
    folders: ["/work/alpha", "/work/beta"],
    focusedPath: "/work/beta",
    scope: "all",
    base: mock.base,
    terminals,
    headsCache,
  });

  assert.equal(map.projects.length, 2);
  assert.equal(map.project.id, "proj-b");
  assert.equal(map.hubUrl, `${mock.base}/?projects=active`);
  assert.equal(map.url, `${mock.base}/?project=proj-a,proj-b`);

  const termSess = map.sessions.find((s) => s.id === "s-a-term");
  const idleSess = map.sessions.find((s) => s.id === "s-a-idle");
  const quietSess = map.sessions.find((s) => s.id === "s-a-quiet");
  assert.equal(termSess.terminalIndex, 0);
  assert.equal(termSess.resumable, false);
  assert.equal(idleSess.terminalIndex, null);
  assert.equal(idleSess.resumable, true);
  assert.equal(idleSess.staleConclusion, true);
  assert.ok(quietSess.quietMinutes >= 4);

  assert.ok(map.links.some((l) => l.kind === "transfer" && l.from === "s-a-term" && l.to === "s-a-idle"));
  assert.ok(map.links.some((l) => l.kind === "read" && l.path === "src/server.ts"));
  assert.equal(map.overlaps.length, 1);
  assert.deepEqual(map.overlaps[0].nowFiles, ["routes.ts"]);

  const focusedOnly = await readMultiMap({
    folders: ["/work/alpha", "/work/beta"],
    focusedPath: "/work/beta",
    scope: "focused",
    base: mock.base,
    terminals,
    headsCache,
  });
  assert.equal(focusedOnly.projects.length, 1);
  assert.equal(focusedOnly.sessions.every((s) => s.projectId === "proj-b"), true);

  const itemsRes = readItems({ headsCache, made: map.made, from: 0 });
  assert.equal(itemsRes.next, null);
  assert.equal(itemsRes.items.length, 3);

  const talk = await readTalk({ session: "s-a-term", item: "it-2", base: mock.base });
  assert.equal(talk.items.length, 2);

  await addBasket({
    piece: { sessionId: "s-a-term", itemId: "it-1", start: 0, end: 12, text: "Check server", kind: "prompt" },
    where: { project: "proj-a", title: "Alpha Server Fix", client: "claude" },
    base: mock.base,
  });
  const afterAdd = await readBasket(mock.base);
  assert.equal(afterAdd.length, 1);

  const queued = await queueToSession({ project: "proj-b", session: "s-b-wait", ids: [afterAdd[0].id], base: mock.base });
  assert.equal(queued.queued.length, 1);
  assert.equal(queued.queued[0].project, "proj-a");

  await cancelQueue({ session: "s-b-wait", id: "w-1", base: mock.base });
  await removeBasket({ id: afterAdd[0].id, base: mock.base });
  assert.equal((await readBasket(mock.base)).length, 0);

  const trace = await readTrace({ project: "proj-a", item: "it-1", base: mock.base });
  assert.equal(trace.steps.length, 1);
});

test("activateExtension wires Activity Bar tree, WebviewPanel messages, and VS Code terminal focus/resume", async (t) => {
  const mock = await startMockServer(Date.now());
  const commands = new Map();
  const secretsStore = new Map();
  const globalStore = new Map();
  const createdTerminals = [];
  const externalUrls = [];
  const postedMessages = [];
  let webviewMessageHandler = null;
  let treeProvider = null;

  const existingTerm = {
    name: "claude — Alpha Server Fix",
    creationOptions: { cwd: "/work/alpha" },
    exitStatus: undefined,
    shownCalls: 0,
    show(preserveFocus) {
      this.shownCalls += 1;
      this.lastPreserveFocus = preserveFocus;
    },
  };

  const mockVscode = {
    ViewColumn: { One: 1 },
    StatusBarAlignment: { Right: 2 },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    Uri: {
      file: (p) => ({ scheme: "file", fsPath: p, toString: () => `file://${p}` }),
      parse: (s) => ({ toString: () => s }),
    },
    EventEmitter: class {
      listeners = [];
      event = (fn) => { this.listeners.push(fn); return { dispose() {} }; };
      fire(v) { for (const fn of this.listeners) fn(v); }
      dispose() {}
    },
    TreeItem: class {
      constructor(label, collapsibleState) {
        this.label = label;
        this.collapsibleState = collapsibleState;
      }
    },
    workspace: {
      workspaceFolders: [{ uri: { fsPath: "/work/alpha" } }, { uri: { fsPath: "/work/beta" } }],
      getConfiguration: () => ({
        get: (k) => (k === "serverUrl" ? mock.base : k === "bizrouterMinutes" ? 0 : undefined),
      }),
      getWorkspaceFolder: () => ({ uri: { fsPath: "/work/alpha" } }),
    },
    window: {
      activeTextEditor: null,
      terminals: [existingTerm],
      createStatusBarItem: () => ({ text: "", tooltip: "", command: "", show() {} }),
      registerTreeDataProvider: (_id, prov) => { treeProvider = prov; return { dispose() {} }; },
      createTerminal: ({ name, cwd }) => {
        const term = {
          name,
          creationOptions: { cwd },
          exitStatus: undefined,
          sentTexts: [],
          shown: 0,
          show() { this.shown += 1; },
          sendText(cmd, addNewline) { this.sentTexts.push({ cmd, addNewline }); },
        };
        createdTerminals.push(term);
        mockVscode.window.terminals.push(term);
        return term;
      },
      createWebviewPanel: (_type, title) => ({
        title,
        revealCalls: 0,
        reveal() { this.revealCalls += 1; },
        onDidDispose() { return { dispose() {} }; },
        webview: {
          cspSource: "vscode-webview://mock",
          html: "",
          asWebviewUri: (uri) => uri,
          postMessage: async (msg) => { postedMessages.push(msg); return true; },
          onDidReceiveMessage: (fn) => { webviewMessageHandler = fn; return { dispose() {} }; },
        },
      }),
    },
    commands: {
      registerCommand: (id, fn) => { commands.set(id, fn); return { dispose() {} }; },
    },
    env: {
      openExternal: async (uri) => { externalUrls.push(uri.toString()); return true; },
    },
  };

  const mockContext = {
    subscriptions: [],
    secrets: {
      get: async (k) => secretsStore.get(k),
      store: async (k, v) => { secretsStore.set(k, v); },
      delete: async (k) => { secretsStore.delete(k); },
    },
    globalState: {
      get: (k) => globalStore.get(k),
      update: async (k, v) => { globalStore.set(k, v); },
    },
  };

  t.after(async () => {
    deactivateExtension();
    await mock.close();
  });

  await activateExtension(mockVscode, mockContext);
  assert.ok(treeProvider, "Activity Bar TreeDataProvider registered");
  for (const id of [
    "contextFlow.openGraph",
    "contextFlow.openHub",
    "contextFlow.refresh",
    "contextFlow.focusOrResumeSession",
    "contextFlow.refreshBizRouter",
    "contextFlow.setBizRouterKey",
  ]) {
    assert.ok(commands.has(id), `registered command ${id}`);
  }

  const projectNodes = await treeProvider.getChildren();
  assert.equal(projectNodes.length, 2);
  const alphaItem = treeProvider.getTreeItem(projectNodes[0]);
  assert.equal(alphaItem.label, "alpha");
  assert.match(alphaItem.description, /응답 필요 1/);

  const sessionNodes = await treeProvider.getChildren(projectNodes[0]);
  assert.equal(sessionNodes.length, 3);
  assert.equal(sessionNodes[0].session.id, "s-a-term");
  const firstSessionItem = treeProvider.getTreeItem(sessionNodes[0]);
  assert.equal(firstSessionItem.command.command, "contextFlow.openGraph");

  const webPanel = await commands.get("contextFlow.openGraph")("s-a-idle");
  assert.match(webPanel.webview.html, /window\.__CF_INITIAL_SESSION__ = "s-a-idle"/);
  assert.match(webPanel.webview.html, /Content-Security-Policy/);

  // Re-opening singleton reveals panel & posts selectSession event
  await commands.get("contextFlow.openGraph")("s-b-wait");
  assert.equal(webPanel.revealCalls, 1);
  assert.deepEqual(postedMessages.at(-1), { type: "event", name: "selectSession", payload: { id: "s-b-wait" } });

  // Simulated Webview messages: map.read, focus existing terminal, resume idle CLI session, openExternal
  await webviewMessageHandler({ type: "request", id: "r1", name: "map.read", input: { scope: "all" } });
  const mapResp = postedMessages.find((m) => m.id === "r1");
  assert.equal(mapResp.ok, true);
  assert.equal(mapResp.result.sessions.length, 4);

  await webviewMessageHandler({ type: "request", id: "r2", name: "focus", input: { session: "s-a-term" } });
  assert.equal(existingTerm.shownCalls, 1);
  assert.equal(postedMessages.find((m) => m.id === "r2").result.focused, true);

  await webviewMessageHandler({ type: "request", id: "r3", name: "session.resume", input: { session: "s-a-idle" } });
  assert.equal(createdTerminals.length, 1);
  assert.deepEqual(createdTerminals[0].sentTexts[0], { cmd: "codex resume 's-a-idle'", addNewline: true });
  assert.equal(postedMessages.find((m) => m.id === "r3").result.resumed, true);

  await webviewMessageHandler({ type: "request", id: "r4", name: "openExternal", input: { url: `${mock.base}/?projects=active` } });
  assert.equal(externalUrls[0], `${mock.base}/?projects=active`);
});
