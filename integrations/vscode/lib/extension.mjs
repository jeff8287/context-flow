// VS Code / Cursor extension host controller for Context Flow (#158).
// Provides an Activity Bar project/session tree, a center-editor 2D Graph WebviewPanel,
// terminal focus/resume, web hub jump, and BizRouter balance status bar item.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BalanceError, balanceLine, KEY_PREFIX, readBalance } from "./bizrouter.mjs";
import { flowUrl } from "./context-flow.mjs";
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
} from "./core.mjs";

const SECRET_KEY = "contextFlow.bizrouterKey";
const LAST_STATE = "contextFlow.bizrouterLast";

const clock = (at) => new Date(at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });

let stopEvents = null;
let bizTimer = null;

export function deactivateExtension() {
  stopEvents?.abort();
  stopEvents = null;
  if (bizTimer) clearInterval(bizTimer);
  bizTimer = null;
}

/** @param {any} vscode @param {any} context */
export async function activateExtension(vscode, context) {
  const here = dirname(fileURLToPath(import.meta.url));
  const extRoot = join(here, "..");
  const panelDir = join(extRoot, "panel");
  const headsCache = new Map();
  const sessionTerminals = new Map(); // sessionId -> vscode.Terminal
  let panel = null;
  let lastMap = null;

  const getBaseUrl = () => flowUrl(vscode.workspace.getConfiguration("contextFlow")?.get("serverUrl"));
  const getBizMinutes = () => Number(vscode.workspace.getConfiguration("contextFlow")?.get("bizrouterMinutes") ?? 5);

  const openFolders = () => (vscode.workspace.workspaceFolders ?? []).map((w) => w.uri?.fsPath).filter(Boolean);
  const focusedFolder = () => {
    const docUri = vscode.window.activeTextEditor?.document?.uri;
    const ws = docUri ? vscode.workspace.getWorkspaceFolder?.(docUri) : null;
    return ws?.uri?.fsPath ?? openFolders()[0] ?? "";
  };
  const currentTerminals = () =>
    (vscode.window.terminals ?? []).map((t, index) => ({
      index,
      name: t.name ?? "",
      cwd: t.creationOptions?.cwd?.fsPath ?? (typeof t.creationOptions?.cwd === "string" ? t.creationOptions.cwd : ""),
      ref: t,
    }));

  // ---- BizRouter status bar ----
  const statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
  statusItem.command = "contextFlow.refreshBizRouter";
  context.subscriptions.push(statusItem);

  let lastBiz = context.globalState.get(LAST_STATE) ?? { balance: null, failure: null, keyless: false };
  const updateStatusBar = () => {
    const { balance, failure, keyless } = lastBiz;
    statusItem.text = "$(gauge) " + (keyless ? "BizRouter 키 없음" : balanceLine(balance, Boolean(failure)));
    const said = balance ? (balance.kind === "unbilled" ? "후불 미청구" : "선불 크레딧") + " · " + clock(balance.at) : "";
    statusItem.tooltip = keyless
      ? `BizRouter 사용량 키(${KEY_PREFIX}…)를 설정하세요`
      : [said, failure ? clock(failure.at) + " 실패: " + failure.reason : "", "누르면 다시 조회합니다"].filter(Boolean).join("\n");
    statusItem.show();
  };

  const refreshBizRouter = async () => {
    const key = await context.secrets.get(SECRET_KEY);
    if (!key) {
      lastBiz = { balance: lastBiz.balance, failure: null, keyless: true };
    } else {
      try {
        lastBiz = { balance: await readBalance(key), failure: null, keyless: false };
      } catch (error) {
        lastBiz = {
          balance: lastBiz.balance,
          failure: { at: Date.now(), reason: error instanceof BalanceError ? error.message : "조회하지 못했습니다" },
          keyless: false,
        };
      }
    }
    await context.globalState.update(LAST_STATE, lastBiz);
    updateStatusBar();
    return lastBiz;
  };

  // ---- TreeView in Activity Bar ----
  const treeChanged = new vscode.EventEmitter();
  context.subscriptions.push(treeChanged);

  const urgencyRank = (s) => ((s.activity === "running" && s.needs) ? 0 : s.activity === "waiting" ? 1 : s.activity === "running" ? 2 : 3);
  const statusLabel = (s) => {
    if (s.activity === "running" && s.needs) return s.needs === "approval" ? "허용 기다림" : "입력 기다림";
    if (s.activity === "waiting") return "답 기다림";
    if (s.activity === "running") return s.quietMinutes >= 2 ? `${s.quietMinutes}분 조용` : "작업 중";
    return "쉬는 중";
  };

  const treeProvider = {
    onDidChangeTreeData: treeChanged.event,
    async getChildren(element) {
      if (!element) {
        lastMap = await readMultiMap({
          folders: openFolders(),
          focusedPath: focusedFolder(),
          scope: "all",
          base: getBaseUrl(),
          terminals: currentTerminals(),
          headsCache,
        }).catch((error) => ({ note: error.message, away: true, sessions: [], projects: [] }));

        if (!lastMap.projects?.length) {
          return [{ kind: "note", label: lastMap.note || "표시할 프로젝트가 없습니다" }];
        }
        return lastMap.projects.map((p) => ({
          kind: "project",
          project: p,
          sessions: (lastMap.sessions ?? [])
            .filter((s) => s.projectId === p.id)
            .sort((a, b) => urgencyRank(a) - urgencyRank(b) || b.updatedAt - a.updatedAt),
        }));
      }
      if (element.kind === "project") {
        return element.sessions.map((s) => ({ kind: "session", session: s }));
      }
      return [];
    },
    getTreeItem(element) {
      if (element.kind === "note") {
        const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.None);
        item.contextValue = "note";
        return item;
      }
      if (element.kind === "project") {
        const { project, sessions } = element;
        const expanded = project.urgentCount > 0 || project.focused;
        const item = new vscode.TreeItem(
          project.name,
          expanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed
        );
        const parts = [];
        if (project.urgentCount) parts.push(`응답 필요 ${project.urgentCount}`);
        if (project.runningCount) parts.push(`작업 중 ${project.runningCount}`);
        if (!parts.length) parts.push(`${sessions.length}개`);
        item.description = parts.join(" · ");
        item.contextValue = "project";
        return item;
      }
      const s = element.session;
      const item = new vscode.TreeItem(s.title || "(제목 없음)", vscode.TreeItemCollapsibleState.None);
      item.description = `${statusLabel(s)} · ${s.terminalName ? "터미널" : s.resumable ? "재개 가능" : s.client}`;
      item.tooltip = `${s.projectName} · ${s.client}\n${s.folder || ""}`;
      item.contextValue = "session";
      item.command = {
        command: "contextFlow.openGraph",
        title: "2D 그래프에서 보기",
        arguments: [s.id],
      };
      return item;
    },
  };
  context.subscriptions.push(vscode.window.registerTreeDataProvider("contextFlow.sessions", treeProvider));

  // ---- Focus or resume session in VS Code / Cursor Terminal ----
  async function focusOrResumeSession(sessionInput) {
    const s = sessionInput?.id
      ? sessionInput
      : (lastMap?.sessions ?? []).find((one) => one.id === sessionInput);
    if (!s) return { focused: false, resumed: false, note: "세션 정보를 찾지 못했습니다" };

    const terms = currentTerminals();
    const mapped = sessionTerminals.get(s.id);
    if (mapped && !mapped.exitStatus && terms.some((t) => t.ref === mapped)) {
      mapped.show(true);
      return { focused: true, resumed: false, terminalName: mapped.name };
    }
    if (typeof s.terminalIndex === "number" && terms[s.terminalIndex]?.ref) {
      const target = terms[s.terminalIndex].ref;
      sessionTerminals.set(s.id, target);
      target.show(true);
      return { focused: true, resumed: false, terminalName: target.name };
    }

    const cli = resumeCliOf(s);
    if (!cli.resumable || !cli.command) {
      return { focused: false, resumed: false, note: "이 클라이언트 세션은 터미널 재개를 지원하지 않습니다" };
    }
    const label = "CF: " + String(s.title || s.client).replace(/\s+/g, " ").trim().slice(0, 26);
    const term = vscode.window.createTerminal({ name: label, cwd: cli.cwd || s.folder || focusedFolder() });
    sessionTerminals.set(s.id, term);
    term.show(false);
    term.sendText(cli.command, true);
    treeChanged.fire(undefined);
    return { resumed: true, started: true, terminalName: label, command: cli.command };
  }

  // ---- Handle panel -> extension requests ----
  async function handleRequest(name, input = {}) {
    const base = getBaseUrl();
    if (name === "map.read") {
      lastMap = await readMultiMap({
        folders: openFolders(),
        focusedPath: focusedFolder(),
        scope: input.scope === "focused" ? "focused" : "all",
        base,
        terminals: currentTerminals(),
        headsCache,
      });
      treeChanged.fire(undefined);
      return lastMap;
    }
    if (name === "items.read") return readItems({ headsCache, made: input.made, from: input.from });
    if (name === "talk.read") return readTalk({ session: input.session, item: input.item, at: input.at, base });
    if (name === "trace.read") return readTrace({ project: input.project, item: input.item, start: input.start, end: input.end, base });
    if (name === "basket.read") return readBasket(base);
    if (name === "basket.add") return addBasket({ piece: input.piece, where: input.where, base });
    if (name === "basket.remove") return removeBasket({ id: input.id, base });
    if (name === "queue") return queueToSession({ project: input.project, session: input.session, ids: input.ids, base });
    if (name === "queue.cancel") return cancelQueue({ session: input.session, id: input.id, base });
    if (name === "focus" || name === "session.resume") return focusOrResumeSession(input.sessionObj ?? input.session ?? input);
    if (name === "openExternal") {
      if (input.url) await vscode.env.openExternal(vscode.Uri.parse(String(input.url)));
      return { opened: Boolean(input.url) };
    }
    if (name === "bizrouter.state") {
      const key = await context.secrets.get(SECRET_KEY);
      return {
        line: lastBiz.keyless ? "키 없음" : balanceLine(lastBiz.balance, Boolean(lastBiz.failure)),
        failure: lastBiz.failure?.reason ?? null,
        keyed: Boolean(key),
      };
    }
    if (name === "bizrouter.key") {
      if (!input.key) await context.secrets.delete(SECRET_KEY);
      else await context.secrets.store(SECRET_KEY, String(input.key).trim());
      return refreshBizRouter();
    }
    throw new Error("알 수 없는 요청입니다: " + name);
  }

  function buildHtml(webview, initialSessionId = "") {
    const raw = readFileSync(join(panelDir, "index.html"), "utf8");
    const nonce = randomBytes(16).toString("hex");
    const toUri = (rel) => webview.asWebviewUri(vscode.Uri.file(join(panelDir, rel))).toString();
    const cssUri = toUri("panel.css");
    const jsUri = toUri("panel.js");
    const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src ${webview.cspSource} data:;">`;
    const boot = `<script nonce="${nonce}">window.__CF_INITIAL_SESSION__ = ${JSON.stringify(initialSessionId)};</script>`;
    return raw
      .replace("</head>", `${csp}\n${boot}\n</head>`)
      .replace('href="panel.css"', `href="${cssUri}"`)
      .replace('<script type="module" src="panel.js">', `<script type="module" nonce="${nonce}" src="${jsUri}">`);
  }

  async function openGraph(arg) {
    const initialSid = typeof arg === "string" ? arg : arg?.session?.id ?? "";
    if (panel) {
      panel.reveal(vscode.ViewColumn.One);
      if (initialSid) panel.webview.postMessage({ type: "event", name: "selectSession", payload: { id: initialSid } });
      return panel;
    }
    panel = vscode.window.createWebviewPanel(
      "contextFlow.map",
      "Context Flow · 2D 지도",
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.file(panelDir)],
      }
    );
    panel.webview.html = buildHtml(panel.webview, initialSid);
    panel.webview.onDidReceiveMessage(async (msg) => {
      if (!msg || msg.type !== "request" || !msg.id) return;
      try {
        const result = await handleRequest(msg.name, msg.input);
        panel?.webview.postMessage({ type: "response", id: msg.id, ok: true, result });
      } catch (error) {
        panel?.webview.postMessage({ type: "response", id: msg.id, ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    });
    panel.onDidDispose(() => {
      panel = null;
    });
    return panel;
  }

  const notifyMapChanged = () => {
    treeChanged.fire(undefined);
    panel?.webview.postMessage({ type: "event", name: "map.changed", payload: {} });
  };

  context.subscriptions.push(
    vscode.commands.registerCommand("contextFlow.openGraph", (arg) => openGraph(arg)),
    vscode.commands.registerCommand("contextFlow.openHub", async () => {
      const target = lastMap?.url ?? (getBaseUrl() + "/?projects=active");
      await vscode.env.openExternal(vscode.Uri.parse(target));
    }),
    vscode.commands.registerCommand("contextFlow.refresh", () => {
      notifyMapChanged();
    }),
    vscode.commands.registerCommand("contextFlow.focusOrResumeSession", (item) => focusOrResumeSession(item?.session ?? item)),
    vscode.commands.registerCommand("contextFlow.refreshBizRouter", () => refreshBizRouter()),
    vscode.commands.registerCommand("contextFlow.setBizRouterKey", async () => {
      const val = await vscode.window.showInputBox({
        prompt: `BizRouter 사용량 조회 키 (${KEY_PREFIX}…)를 입력하세요. 비우면 삭제됩니다.`,
        password: true,
        placeHolder: `${KEY_PREFIX}...`,
      });
      if (val === undefined) return;
      if (!val.trim()) await context.secrets.delete(SECRET_KEY);
      else await context.secrets.store(SECRET_KEY, val.trim());
      await refreshBizRouter();
    })
  );

  if (vscode.workspace.onDidChangeWorkspaceFolders) {
    context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(notifyMapChanged));
  }
  if (vscode.window.onDidOpenTerminal) {
    context.subscriptions.push(vscode.window.onDidOpenTerminal(notifyMapChanged));
  }
  if (vscode.window.onDidCloseTerminal) {
    context.subscriptions.push(
      vscode.window.onDidCloseTerminal((closed) => {
        for (const [sid, term] of sessionTerminals) {
          if (term === closed) sessionTerminals.delete(sid);
        }
        notifyMapChanged();
      })
    );
  }

  // Watch server SSE stream if available
  deactivateExtension();
  stopEvents = new AbortController();
  const signal = stopEvents.signal;
  void (async () => {
    let up = false;
    while (!signal.aborted) {
      try {
        const resp = await fetch(getBaseUrl() + "/api/events", { signal });
        if (!resp.ok) throw new Error("server unavailable");
        if (!up) notifyMapChanged();
        up = true;
        const reader = resp.body.getReader();
        while (!(await reader.read()).done) { /* keep alive */ }
      } catch { /* retry quietly */ }
      if (signal.aborted) return;
      if (up) notifyMapChanged();
      up = false;
      await new Promise((resolve) => setTimeout(resolve, 5000).unref?.());
    }
  })();

  await refreshBizRouter();
  const mins = getBizMinutes();
  if (mins > 0) {
    bizTimer = setInterval(() => void refreshBizRouter(), mins * 60_000);
    bizTimer.unref?.();
  }

  return { treeProvider, openGraph, handleRequest, focusOrResumeSession, refreshBizRouter };
}
