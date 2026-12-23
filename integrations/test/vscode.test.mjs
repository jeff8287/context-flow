import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  addBasket,
  agentCommandOf,
  cancelQueue,
  hubUrlOf,
  matchTerminals,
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
import { orderProjects } from "../vscode/panel/graph.js";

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
        to: { sessionId: "s-a-idle" },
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
      res.project = url.searchParams.get("project") ?? "";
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
    fixture,
    /** The projects the open streams follow. */
    following: () => [...sseResponses].map((r) => r.project).filter(Boolean).sort(),
    /** Tell the streams of a project that it changed, as the server does when its records change. */
    changed: (project) => {
      for (const r of sseResponses) if (r.project === project) r.write("data: " + JSON.stringify({ t: "changed" }) + "\n\n");
    },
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
  assert.equal(map.waiting.length, 1);
  assert.equal(map.waiting[0].to, "s-a-idle");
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

test("agentCommandOf reads the agent CLI a terminal command starts, and the session it resumes by id", () => {
  assert.deepEqual(agentCommandOf("claude"), { client: "claude", session: null });
  assert.deepEqual(agentCommandOf("claude --resume 'c-1'"), { client: "claude", session: "c-1" });
  assert.deepEqual(agentCommandOf("claude -r c-2 --verbose"), { client: "claude", session: "c-2" });
  assert.deepEqual(agentCommandOf("codex resume 'x-1'"), { client: "codex", session: "x-1" });
  assert.deepEqual(agentCommandOf("codex resume --last"), { client: "codex", session: null });
  assert.deepEqual(agentCommandOf("gemini --resume g-1"), { client: "gemini", session: "g-1" });
  assert.deepEqual(agentCommandOf("FOO=1 env BAR=2 /usr/local/bin/codex"), { client: "codex", session: null });
  assert.deepEqual(agentCommandOf("npx -y @openai/codex@latest"), { client: "codex", session: null });
  assert.deepEqual(agentCommandOf("agy"), { client: "agy", session: null });
  for (const other of ["", "ls -la", "git commit -m claude", "claudette", "npm test"]) assert.equal(agentCommandOf(other), null, other);
});

test("hubUrlOf opens every project at work on the web hub, on a session when one is picked", () => {
  assert.equal(hubUrlOf("http://127.0.0.1:8801/"), "http://127.0.0.1:8801/?projects=active");
  assert.equal(hubUrlOf("http://127.0.0.1:8801", "a b/c"), "http://127.0.0.1:8801/?projects=active&session=a%20b%2Fc");
});

test("matchTerminals gives each terminal to one session: by id, by title, by the CLI shell integration saw start in the folder, by the CLI's name", () => {
  const now = 1_000_000_000;
  const sessions = [
    { id: "aaaaaaaa-1", title: "Fix the parser", client: "claude", activity: "running", cwd: "/w", startedAt: now - 60_000, updatedAt: now - 1_000 },
    { id: "bbbbbbbb-2", title: "Old claude talk", client: "claude", activity: "idle", cwd: "/w", startedAt: now - 9e6, updatedAt: now - 5e6 },
    { id: "cccccccc-3", title: "Codex in w", client: "codex", activity: "waiting", cwd: "/w", startedAt: now - 3e6, updatedAt: now - 2e6 },
    { id: "dddddddd-4", title: "Codex begun now", client: "codex", activity: "running", cwd: "/w", startedAt: now + 2_000, updatedAt: now + 9_000 },
    { id: "eeeeeeee-5", title: "Gemini elsewhere", client: "gemini", activity: "running", cwd: "/v", startedAt: now - 1e6, updatedAt: now - 1e5 },
    { id: "ffffffff-6", title: "Archived claude", client: "claude", activity: "archived", cwd: "/w", startedAt: now, updatedAt: now },
  ];
  // shell integration saw "codex" start in /w at now: the codex session begun after that is the one it runs
  const terminals = [
    { index: 0, name: "zsh", cwd: "/w", client: "codex", since: now },
    { index: 1, name: "zsh", cwd: "/w", client: "claude", since: now - 9e6, session: "bbbbbbbb-2" },
    { index: 2, name: "Fix the parser — claude", cwd: "/w" },
    { index: 3, name: "gemini", cwd: "/v" },
    { index: 4, name: "zsh", cwd: "/w" },
  ];
  const found = matchTerminals(sessions, terminals);
  assert.deepEqual(Object.fromEntries([...found].map(([id, t]) => [id, t.index])), {
    "bbbbbbbb-2": 1,
    "aaaaaaaa-1": 2,
    "dddddddd-4": 0,
    "eeeeeeee-5": 3,
  });
  // a CLI resumed from its own list (no id, begun long ago): the session of that CLI there that wrote last
  const resumed = matchTerminals(sessions.slice(2, 3), [{ index: 0, name: "zsh", cwd: "/w/", client: "codex", since: now }]);
  assert.equal(resumed.get("cccccccc-3")?.index, 0);
  // a terminal goes to one session only, and one that runs another CLI is not given by its folder alone
  const once = matchTerminals(sessions.slice(0, 2), [{ index: 0, name: "claude", cwd: "/w" }]);
  assert.deepEqual([...once.keys()], ["aaaaaaaa-1"]);
  assert.equal(matchTerminals(sessions.slice(0, 1), [{ index: 0, name: "claude", cwd: "/w", client: "codex", since: now }]).size, 0);
});

test("matchTerminals finds the terminal of a session the person renamed by what its client calls it, and only then by the new name", () => {
  const one = { id: "aaaaaaaa-1", title: "My tests", given: "Fix the parser", client: "claude", activity: "idle", cwd: "/w", updatedAt: 2 };
  const two = { id: "bbbbbbbb-2", title: "My tests", client: "claude", activity: "idle", cwd: "/w", updatedAt: 1 };
  const terminals = [{ index: 0, name: "✳ My tests", cwd: "/w" }, { index: 1, name: "✳ Fix the parser", cwd: "/w" }];
  const of = (sessions, terms) => Object.fromEntries([...matchTerminals(sessions, terms)].map(([id, term]) => [id, term.index]));
  assert.deepEqual(of([one, two], terminals), { "aaaaaaaa-1": 1, "bbbbbbbb-2": 0 });
  assert.deepEqual(of([one], [{ index: 0, name: "CF: My tests", cwd: "/w" }]), { "aaaaaaaa-1": 0 });
});

function mockVscodeFor(mock, { notify = "needs" } = {}) {
  const seen = {
    commands: new Map(),
    createdTerminals: [],
    externalUrls: [],
    postedMessages: [],
    told: [],
    answers: [],
    picks: [],
    webviewMessageHandler: null,
    treeProvider: null,
    selectionHandler: null,
    shellStart: [],
    shellEnd: [],
  };
  const emitter = (list) => (fn) => { list.push(fn); return { dispose() {} }; };
  const treeView = { badge: undefined, dispose() {}, onDidChangeSelection: (fn) => { seen.selectionHandler = fn; return { dispose() {} }; } };
  const vscode = {
    ViewColumn: { One: 1 },
    StatusBarAlignment: { Right: 2 },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    ThemeIcon: class { constructor(id, color) { this.id = id; this.color = color; } },
    ThemeColor: class { constructor(id) { this.id = id; } },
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
        get: (k) => (k === "serverUrl" ? mock.base : k === "bizrouterMinutes" ? 0 : k === "notify" ? notify : undefined),
      }),
      getWorkspaceFolder: () => ({ uri: { fsPath: "/work/alpha" } }),
    },
    window: {
      activeTextEditor: null,
      activeTerminal: null,
      state: { focused: true },
      terminals: [],
      treeView,
      createStatusBarItem: () => ({ text: "", tooltip: "", command: "", show() {} }),
      createTreeView: (_id, { treeDataProvider }) => { seen.treeProvider = treeDataProvider; return treeView; },
      createTerminal: ({ name, cwd }) => {
        const term = {
          name,
          creationOptions: { cwd },
          exitStatus: undefined,
          sentTexts: [],
          shown: 0,
          show(preserveFocus) { this.shown += 1; this.lastPreserveFocus = preserveFocus; },
          sendText(cmd, addNewline) { this.sentTexts.push({ cmd, addNewline }); },
        };
        seen.createdTerminals.push(term);
        vscode.window.terminals.push(term);
        return term;
      },
      showInformationMessage: async (words, ...choices) => { seen.told.push({ words, choices }); return seen.answers.shift(); },
      showQuickPick: async (items) => { seen.picks.push(items); return items[0]; },
      onDidStartTerminalShellExecution: emitter(seen.shellStart),
      onDidEndTerminalShellExecution: emitter(seen.shellEnd),
      createWebviewPanel: (_type, title) => ({
        title,
        revealCalls: 0,
        reveal() { this.revealCalls += 1; },
        onDidDispose() { return { dispose() {} }; },
        webview: {
          cspSource: "vscode-webview://mock",
          html: "",
          asWebviewUri: (uri) => uri,
          postMessage: async (msg) => { seen.postedMessages.push(msg); return true; },
          onDidReceiveMessage: (fn) => { seen.webviewMessageHandler = fn; return { dispose() {} }; },
        },
      }),
    },
    commands: {
      registerCommand: (id, fn) => { seen.commands.set(id, fn); return { dispose() {} }; },
    },
    env: {
      openExternal: async (uri) => { seen.externalUrls.push(uri.toString()); return true; },
    },
  };
  const store = new Map();
  const context = {
    subscriptions: [],
    secrets: { get: async (k) => store.get(k), store: async (k, v) => { store.set(k, v); }, delete: async (k) => { store.delete(k); } },
    globalState: { get: (k) => store.get("g:" + k), update: async (k, v) => { store.set("g:" + k, v); } },
  };
  return { vscode, context, seen };
}

const until = async (what, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await what()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return false;
};

test("activateExtension wires the Activity Bar view, the WebviewPanel's requests, and VS Code terminal focus/resume", async (t) => {
  const mock = await startMockServer(Date.now());
  const { vscode, context, seen } = mockVscodeFor(mock);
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
  vscode.window.terminals.push(existingTerm);
  t.after(async () => {
    deactivateExtension();
    await mock.close();
  });

  await activateExtension(vscode, context);
  const { commands, treeProvider } = { commands: seen.commands, treeProvider: seen.treeProvider };
  assert.ok(treeProvider, "Activity Bar tree view created");
  for (const id of [
    "contextFlow.openGraph",
    "contextFlow.openHub",
    "contextFlow.openSessionInHub",
    "contextFlow.jumpToSession",
    "contextFlow.refresh",
    "contextFlow.focusOrResumeSession",
    "contextFlow.refreshBizRouter",
    "contextFlow.setBizRouterKey",
  ]) {
    assert.ok(commands.has(id), `registered command ${id}`);
  }
  // every command the extension registers is declared in its package.json, and every one declared is registered
  const declared = JSON.parse(readFileSync(new URL("../vscode/package.json", import.meta.url), "utf8")).contributes.commands.map((one) => one.command);
  assert.deepEqual([...commands.keys()].sort(), [...declared].sort());

  // the view: the latest sessions across the projects, then each project with what waits for an answer and what is at work
  const roots = await treeProvider.getChildren();
  assert.deepEqual(roots.map((one) => one.kind), ["recent", "project", "project"]);
  const recentItem = treeProvider.getTreeItem(roots[0]);
  assert.equal(recentItem.label, "최근 세션");
  const recentNodes = await treeProvider.getChildren(roots[0]);
  assert.equal(recentNodes.length, 4);
  assert.equal(recentNodes[0].session.id, "s-a-term");
  assert.match(treeProvider.getTreeItem(recentNodes[0]).description, /^alpha · 허용 기다림 · 터미널$/);

  const alphaItem = treeProvider.getTreeItem(roots[1]);
  assert.equal(alphaItem.label, "alpha");
  assert.match(alphaItem.description, /응답 필요 1 · 작업 중 1/);
  const betaItem = treeProvider.getTreeItem(roots[2]);
  assert.match(betaItem.description, /응답 필요 1/);
  // the badge counts every session waiting for an answer: alpha's asking for leave, beta's done and waiting
  assert.deepEqual(vscode.window.treeView.badge, { value: 2, tooltip: "응답 필요 2" });

  const sessionNodes = await treeProvider.getChildren(roots[1]);
  assert.deepEqual(sessionNodes.map((one) => one.session.id), ["s-a-term", "s-a-quiet", "s-a-idle"]);
  const items = sessionNodes.map((one) => treeProvider.getTreeItem(one));
  assert.deepEqual(items.map((one) => one.contextValue), ["session.terminal", "session.web", "session.resume"]);
  assert.equal(new Set([recentItem.id, ...items.map((one) => one.id), treeProvider.getTreeItem(recentNodes[0]).id]).size, 5, "every item has an id of its own");
  assert.equal(items[0].command.command, "contextFlow.openGraph");
  assert.equal(items[0].iconPath.id, "bell-dot");

  const webPanel = await commands.get("contextFlow.openGraph")("s-a-idle");
  assert.match(webPanel.webview.html, /window\.__CF_INITIAL_SESSION__ = "s-a-idle"/);
  assert.match(webPanel.webview.html, /Content-Security-Policy/);

  // Re-opening singleton reveals panel & posts selectSession event
  await commands.get("contextFlow.openGraph")("s-b-wait");
  assert.equal(webPanel.revealCalls, 1);
  assert.deepEqual(seen.postedMessages.at(-1), { type: "event", name: "selectSession", payload: { id: "s-b-wait" } });

  // Simulated Webview messages: map.read, focus existing terminal, resume idle CLI session, the web hub
  const ask = async (id, name, input) => {
    await seen.webviewMessageHandler({ type: "request", id, name, input });
    return seen.postedMessages.find((m) => m.id === id);
  };
  const mapResp = await ask("r1", "map.read", { scope: "all" });
  assert.equal(mapResp.ok, true);
  assert.equal(mapResp.result.sessions.length, 4);
  assert.equal(mapResp.result.sessions.find((s) => s.id === "s-a-quiet").web, true);

  assert.equal((await ask("r2", "focus", { session: "s-a-term" })).result.focused, true);
  assert.equal(existingTerm.shownCalls, 1);
  assert.equal(existingTerm.lastPreserveFocus, false, "the terminal takes the focus, to be typed in");

  assert.equal((await ask("r3", "session.resume", { session: "s-a-idle" })).result.resumed, true);
  assert.equal(seen.createdTerminals.length, 1);
  assert.deepEqual(seen.createdTerminals[0].sentTexts[0], { cmd: "codex resume 's-a-idle'", addNewline: true });

  // a session at work elsewhere is not resumed a second time here: it opens on the web hub
  const quiet = (await ask("r4", "focus", { session: "s-a-quiet" })).result;
  assert.deepEqual([quiet.opened, quiet.resumed], [true, false]);
  assert.equal(seen.externalUrls.at(-1), `${mock.base}/?projects=active&session=s-a-quiet`);
  assert.equal(seen.createdTerminals.length, 1);

  // the hub button: on the session picked last (in the panel here), or on none
  await ask("r5", "select", { session: "s-b-wait" });
  await commands.get("contextFlow.openHub")();
  assert.equal(seen.externalUrls.at(-1), `${mock.base}/?projects=active&session=s-b-wait`);
  seen.selectionHandler({ selection: [recentNodes[0]] });
  await commands.get("contextFlow.openSessionInHub")();
  assert.equal(seen.externalUrls.at(-1), `${mock.base}/?projects=active&session=s-a-term`);
  assert.equal((await ask("r6", "hub.open", {})).result.url, `${mock.base}/?projects=active`);

  // jumping: the sessions waiting for an answer come first, and the one picked is gone to
  const jumped = await commands.get("contextFlow.jumpToSession")();
  assert.deepEqual(seen.picks[0].map((one) => one.session.id), ["s-a-term", "s-b-wait", "s-a-quiet", "s-a-idle"]);
  assert.equal(jumped.focused, true);
  assert.equal(existingTerm.shownCalls, 2);
});

test("the extension follows each project's stream, redraws on what changed, and tells of a session newly waiting for an answer", async (t) => {
  const mock = await startMockServer(Date.now());
  const { vscode, context, seen } = mockVscodeFor(mock);
  t.after(async () => {
    deactivateExtension();
    await mock.close();
  });
  const api = await activateExtension(vscode, context);
  await seen.treeProvider.getChildren();
  assert.ok(await until(() => mock.following().join() === "proj-a,proj-b"), "a stream for each project on the map");
  assert.equal(seen.told.length, 0, "what waits at the first reading is not told of");
  let redrawn = 0;
  api.treeProvider.onDidChangeTreeData(() => { redrawn += 1; });

  // beta's session comes to ask for leave in the middle of a turn: its project's stream says so
  Object.assign(mock.fixture.snapB.sessions[0], { activity: "running", needs: "approval", updatedAt: Date.now() });
  seen.answers.push("웹 허브에서 열기");
  mock.changed("proj-b");
  assert.ok(await until(() => seen.told.length === 1), "told once");
  assert.match(seen.told[0].words, /\[beta\] Beta WebSocket UI — 허용 기다림/);
  assert.deepEqual(seen.told[0].choices, ["웹 허브에서 열기", "지도에서 보기"]);
  assert.ok(redrawn >= 1, "the view was redrawn");
  assert.deepEqual(vscode.window.treeView.badge, { value: 2, tooltip: "응답 필요 2" });
  // the answer chosen goes there: beta's session is at work with no terminal here, so the web hub
  assert.ok(await until(() => seen.externalUrls.at(-1) === `${mock.base}/?projects=active&session=s-b-wait`));

  // told once, not again while it still waits
  mock.changed("proj-b");
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(seen.told.length, 1);

  // a codex the person starts in a terminal of alpha: shell integration says so, and the session is found running there
  const term = { name: "zsh", creationOptions: {}, shellIntegration: { cwd: { fsPath: "/work/alpha" } }, exitStatus: undefined, shown: 0, show() { this.shown += 1; } };
  vscode.window.terminals.push(term);
  for (const fn of seen.shellStart) fn({ terminal: term, execution: { commandLine: { value: "codex" }, cwd: { fsPath: "/work/alpha" } } });
  await api.refresh();
  const roots = await seen.treeProvider.getChildren();
  const alpha = await seen.treeProvider.getChildren(roots.find((one) => one.project?.id === "proj-a"));
  const codex = alpha.find((one) => one.session.id === "s-a-idle").session;
  assert.equal(codex.terminalName, "zsh");
  assert.equal((await api.focusOrResumeSession("s-a-idle")).focused, true);
  assert.equal(term.shown, 1);
  // the codex ends there: the terminal is no longer its
  for (const fn of seen.shellEnd) fn({ terminal: term, execution: { commandLine: { value: "codex" } } });
  await api.refresh();
  const again = (await api.handleRequest("map.read", { scope: "all" })).sessions.find((s) => s.id === "s-a-idle");
  assert.deepEqual([again.terminalName, again.resumable], [null, true]);
});

test("the extension tells of nothing when asked not to, but still counts what waits on the badge", async (t) => {
  const mock = await startMockServer(Date.now());
  const { vscode, context, seen } = mockVscodeFor(mock, { notify: "off" });
  t.after(async () => {
    deactivateExtension();
    await mock.close();
  });
  const api = await activateExtension(vscode, context);
  await seen.treeProvider.getChildren();
  Object.assign(mock.fixture.snapB.sessions[0], { activity: "running", needs: "input" });
  await api.refresh();
  assert.equal(seen.told.length, 0);
  assert.deepEqual(vscode.window.treeView.badge, { value: 2, tooltip: "응답 필요 2" });
});

test("closed-terminal fallback resumes in a new terminal, webview security checks hold, and shared graph counts terminalName", async (t) => {
  const mock = await startMockServer(Date.now());
  const { vscode, context, seen } = mockVscodeFor(mock);
  t.after(async () => {
    deactivateExtension();
    await mock.close();
  });
  const api = await activateExtension(vscode, context);
  vscode.window.terminals.push({ name: "claude — Alpha Server Fix", creationOptions: { cwd: "/work/alpha" }, exitStatus: undefined, show() {} });
  const map = await api.handleRequest("map.read", { scope: "all" });
  const zones = orderProjects(map.projects, map.sessions);
  const alphaZone = zones.find((z) => z.pid === "proj-a");
  assert.equal(alphaZone.openCount, 1, "shared graph counts VS Code terminalName as an open terminal");

  // Simulate the matched terminal closing before the next map refresh: focusOrResumeSession should resume, not open hub
  vscode.window.terminals[0].exitStatus = { code: 0 };
  const resumed = await api.focusOrResumeSession("s-a-term");
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.command, "claude --resume 's-a-term'");

  // Webview cannot spoof sessionObj or open arbitrary external schemes/origins
  const spoofed = await api.handleRequest("focus", { sessionObj: { id: "evil;rm -rf /", client: "codex", cwd: "/tmp", resumable: true } });
  assert.equal(spoofed.focused, false);
  assert.equal(spoofed.resumed, false);
  await assert.rejects(() => api.handleRequest("openExternal", { url: "file:///etc/passwd" }));
  await assert.rejects(() => api.handleRequest("openExternal", { url: "https://example.invalid/" }));
  assert.deepEqual(await api.handleRequest("openExternal", { url: mock.base + "/?project=proj-a" }), { opened: true });

  // buildHtml escapes </script> and $ sequences safely
  const panel = await api.openGraph("</script><style>$&</style>");
  assert.equal(panel.webview.html.includes("</script><style>"), false);
  assert.equal(panel.webview.html.includes("\\u003c/script>"), true);

  // agentCommandOf unquotes POSIX '\'' and --resume=<id>, resumeCliOf rejects empty id and strips control chars
  assert.deepEqual(agentCommandOf("codex resume 'x'\\''1'"), { client: "codex", session: "x'1" });
  assert.deepEqual(agentCommandOf("claude --resume=abc-123"), { client: "claude", session: "abc-123" });
  assert.equal(resumeCliOf({ id: "", client: "claude", cwd: "/repo" }).resumable, false);
  assert.equal(resumeCliOf({ id: "s1\nrm -rf /", client: "codex", cwd: "/repo" }).command, "codex resume 's1rm -rf /'");

  // matchTerminals lets shell integration beat unrelated title matches and avoids a brand-new terminal stealing an older one's session
  const matches = matchTerminals(
    [
      { id: "older-sess", client: "codex", cwd: "/work/alpha", title: "zsh helper", activity: "running", startedAt: 1_000, updatedAt: 5_000 },
      { id: "newer-sess", client: "codex", cwd: "/work/alpha", title: "other task", activity: "running", startedAt: 9_000, updatedAt: 9_500 },
    ],
    [
      { index: 0, name: "zsh", cwd: "/work/alpha", client: "codex", since: 9_000 },
      { index: 1, name: "zsh", cwd: "/work/alpha", client: "codex", since: 15_000 },
    ],
  );
  assert.equal(matches.get("newer-sess")?.index, 0);
  assert.equal(matches.get("older-sess")?.index, 1);
});
