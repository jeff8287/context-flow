// VS Code / Cursor extension host controller for Context Flow (#158).
// The Activity Bar view lists each project of the open folders with how many of its sessions wait for an answer and how
// many are at work, the latest sessions across them, and puts the count that wait on the view's badge. A command (and
// Cmd/Ctrl+Shift+G) opens the 2D graph in the center editor area (WebviewPanel). A session is gone to in its terminal,
// resumed in a new one, or opened on the web hub; the basket and the pieces set to wait are the server's own.
// The map is read again when the server says one of its projects changed (/api/events, a stream for each project), and
// every half minute while the window has focus, for what changes with time alone (a session that has gone quiet).
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BalanceError, balanceLine, KEY_PREFIX, readBalance } from "./bizrouter.mjs";
import { flowUrl } from "./context-flow.mjs";
import {
  addBasket,
  agentCommandOf,
  cancelQueue,
  hubUrlOf,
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
/** How many sessions the view's "최근 세션" holds. */
const RECENT = 6;
/** How often the map is read again without a word from the server. */
const AGAIN = 30_000;
/** A map read this recently is the map still: the tree and the panel asking together share one reading. */
const FRESH = 1_500;
/** At most this many sessions are told of one by one when they come to wait for an answer at once. */
const TOLD = 3;

const clock = (at) => new Date(at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });
const pathOf = (uri) => (typeof uri === "string" ? uri : uri?.fsPath ?? "");

/** Everything activation started, stopped together when the extension is deactivated (or activated again). */
let stopping = null;
let bizTimer = null;
let againTimer = null;
let soonTimer = null;

export function deactivateExtension() {
  stopping?.abort();
  stopping = null;
  if (soonTimer) clearTimeout(soonTimer);
  soonTimer = null;
  if (bizTimer) clearInterval(bizTimer);
  bizTimer = null;
  if (againTimer) clearInterval(againTimer);
  againTimer = null;
}

/** A session waits for the person: asked for leave or for input in the middle of a turn, or done and waiting. */
export const waitsForAnswer = (s) => Boolean((s.activity === "running" && s.needs) || s.activity === "waiting");
const urgencyRank = (s) => ((s.activity === "running" && s.needs) ? 0 : s.activity === "waiting" ? 1 : s.activity === "running" ? 2 : 3);
const statusLabel = (s) => {
  if (s.activity === "running" && s.needs) return s.needs === "approval" ? "허용 기다림" : "입력 기다림";
  if (s.activity === "waiting") return "답 기다림";
  if (s.activity === "running") return s.quietMinutes >= 2 ? s.quietMinutes + "분 조용" : "작업 중";
  return "쉬는 중";
};
const placeLabel = (s) => (s.terminalName ? "터미널" : s.resumable ? "재개 가능" : "웹");
const iconName = (s) => ((s.activity === "running" && s.needs) ? "bell-dot" : s.activity === "waiting" ? "comment-unresolved" : s.activity === "running" ? "sync~spin" : "circle-outline");
const titleOf = (s) => String(s.title || "(제목 없음)").replace(/\s+/g, " ").trim();

/** @param {any} vscode @param {any} context */
export async function activateExtension(vscode, context) {
  const here = dirname(fileURLToPath(import.meta.url));
  const panelDir = join(here, "..", "panel");
  const headsCache = new Map();
  const sessionTerminals = new Map(); // session id -> the terminal this extension resumed it in
  const matchedTerminals = new Map(); // session id -> the terminal the last map found it running in
  const terminalFacts = new Map(); // terminal -> { client, session, since, cwd }: an agent CLI its shell integration saw start
  let panel = null;
  let treeView = null;
  let allMap = null; // the map of every open project, as the view shows it
  let allAt = 0;
  let allReading = null;
  let lastMap = null; // the map read last, of either scope
  let selectedSid = ""; // the session picked last, in the view or in the panel
  let waiting = null; // the sessions that waited for an answer at the last reading (null before the first)

  deactivateExtension();
  stopping = new AbortController();
  const stopped = stopping.signal;

  const config = () => vscode.workspace.getConfiguration("contextFlow");
  const getBaseUrl = () => flowUrl(config()?.get("serverUrl"));
  const getBizMinutes = () => Number(config()?.get("bizrouterMinutes") ?? 5);
  const notifyMode = () => String(config()?.get("notify") ?? "needs");

  const openFolders = () => (vscode.workspace.workspaceFolders ?? []).map((w) => w.uri?.fsPath).filter(Boolean);
  const focusedFolder = () => {
    const docUri = vscode.window.activeTextEditor?.document?.uri;
    const ws = docUri ? vscode.workspace.getWorkspaceFolder?.(docUri) : null;
    return ws?.uri?.fsPath ?? openFolders()[0] ?? "";
  };
  const openTerminals = () => vscode.window.terminals ?? [];
  const currentTerminals = () =>
    openTerminals().map((t, index) => {
      const facts = terminalFacts.get(t);
      const resumed = [...sessionTerminals].find(([, term]) => term === t)?.[0];
      const session = facts?.session ?? resumed ?? null;
      return {
        index,
        name: t.name ?? "",
        cwd: facts?.cwd || pathOf(t.shellIntegration?.cwd) || pathOf(t.creationOptions?.cwd),
        ...(facts?.client ? { client: facts.client, since: facts.since } : {}),
        ...(session ? { session } : {}),
        ref: t,
      };
    });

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
      ? "BizRouter 사용량 키(" + KEY_PREFIX + "…)를 설정하세요"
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

  // ---- the map, read once for the view and the panel ----
  async function readMap(scope) {
    const terminals = currentTerminals();
    const map = await readMultiMap({ folders: openFolders(), focusedPath: focusedFolder(), scope, base: getBaseUrl(), terminals, headsCache });
    // the map of every project says where each session runs; the map of one project says it again for that one
    if (scope === "all") matchedTerminals.clear();
    for (const s of map.sessions ?? []) {
      const term = typeof s.terminalIndex === "number" ? terminals[s.terminalIndex]?.ref : null;
      if (term) matchedTerminals.set(s.id, term);
      else matchedTerminals.delete(s.id);
    }
    lastMap = map;
    if (scope === "all") {
      // kept before anything is told of it, so that a notification's button acts on this map
      allMap = map;
      allAt = Date.now();
      afterAllMap(map);
    }
    return map;
  }

  /** The map of every open project: the one read within FRESH, the one being read, or a new reading. */
  function mapOfAll({ fresh = false } = {}) {
    if (allReading) return allReading;
    if (!fresh && allMap && Date.now() - allAt < FRESH) return Promise.resolve(allMap);
    allReading = readMap("all")
      .catch((error) => ({ note: error instanceof Error ? error.message : String(error), away: true, sessions: [], projects: [] }))
      .then((map) => {
        allMap = map;
        allAt = Date.now();
        return map;
      })
      .finally(() => {
        allReading = null;
      });
    return allReading;
  }

  /** Read the map again in a moment (what the server tells comes in bursts), then redraw the view and the panel. */
  function scheduleRefresh(delay = 400) {
    if (soonTimer || stopped.aborted) return;
    soonTimer = setTimeout(() => {
      soonTimer = null;
      if (stopped.aborted) return;
      void refresh();
    }, delay);
    soonTimer.unref?.();
  }
  async function refresh() {
    if (stopped.aborted) return;
    if (allReading) await allReading;
    if (stopped.aborted) return;
    await mapOfAll({ fresh: true });
    if (stopped.aborted) return;
    treeChanged.fire(undefined);
    panel?.webview.postMessage({ type: "event", name: "map.changed", payload: {} });
  }

  function afterAllMap(map) {
    const sessions = map.sessions ?? [];
    const count = sessions.filter(waitsForAnswer).length;
    if (treeView) treeView.badge = count ? { value: count, tooltip: "응답 필요 " + count } : undefined;
    if (map.away || !map.projects?.length) return; // the server away: keep existing streams and waiting set intact
    follow((map.projects ?? []).map((p) => p.id));
    const mode = notifyMode();
    const tellable = (s) => (mode === "all" ? waitsForAnswer(s) : Boolean(s.activity === "running" && s.needs));
    const now = new Set(sessions.filter(tellable).map((s) => s.id));
    const before = waiting;
    waiting = now;
    if (!before || mode === "off") return;
    const fresh = sessions.filter((s) => now.has(s.id) && !before.has(s.id) && !watched(s));
    for (const s of fresh.slice(0, TOLD)) tellOf(s);
    if (fresh.length > TOLD) {
      const more = fresh.length - TOLD;
      void Promise.resolve(vscode.window.showInformationMessage("Context Flow · 응답을 기다리는 세션이 " + more + "개 더 있습니다", "세션 고르기"))
        .then((choice) => { if (choice) void jumpToSession(); });
    }
  }

  /** The person is looking at the session already: its terminal is the active one in a focused window. */
  const watched = (s) => {
    const term = sessionTerminals.get(s.id) ?? matchedTerminals.get(s.id);
    return Boolean(term && vscode.window.activeTerminal === term && vscode.window.state?.focused !== false);
  };

  function tellOf(s) {
    const go = s.terminalName ? "터미널로 이동" : s.resumable ? "터미널에서 재개" : "웹 허브에서 열기";
    const words = "Context Flow · [" + (s.projectName || "프로젝트") + "] " + titleOf(s).slice(0, 60) + " — " + statusLabel(s);
    void Promise.resolve(vscode.window.showInformationMessage(words, go, "지도에서 보기")).then((choice) => {
      if (choice === go) void focusOrResumeSession(s.id);
      else if (choice === "지도에서 보기") void openGraph(s.id);
    });
  }

  // ---- what the server tells: one stream for each project on the map, and one for whether it is there at all ----
  const streams = new Map(); // project id -> AbortController
  function follow(projects) {
    for (const [id, stop] of streams) {
      if (!projects.includes(id)) {
        stop.abort();
        streams.delete(id);
      }
    }
    for (const id of projects) {
      if (streams.has(id) || stopped.aborted) continue;
      const stop = new AbortController();
      stopped.addEventListener("abort", () => stop.abort(), { once: true, signal: stop.signal });
      streams.set(id, stop);
      void listen("/api/events?project=" + encodeURIComponent(id), stop.signal, { changed: () => scheduleRefresh() });
    }
  }

  /** Follow a stream of the server until signal stops it, coming back 5 s after it ends or cannot be had. */
  async function listen(path, signal, { changed, up, down } = {}) {
    let there = false;
    while (!signal.aborted) {
      try {
        const response = await fetch(getBaseUrl() + path, { signal });
        if (!response.ok || !response.body) throw new Error("the server tells nothing at " + path);
        if (!there) up?.();
        there = true;
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let rest = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          rest += decoder.decode(value, { stream: true });
          let cut;
          while ((cut = rest.indexOf("\n\n")) !== -1) {
            const block = rest.slice(0, cut);
            rest = rest.slice(cut + 2);
            for (const line of block.split("\n")) {
              if (!line.startsWith("data:")) continue;
              try {
                if (JSON.parse(line.slice(5)).t === "changed") changed?.();
              } catch { /* a line that is not JSON says nothing */ }
            }
          }
        }
      } catch { /* the server is away, or the stream was stopped */ }
      if (signal.aborted) return;
      if (there) down?.();
      there = false;
      await new Promise((resolve) => setTimeout(resolve, 5000).unref?.());
    }
  }

  // ---- the Activity Bar view ----
  const treeChanged = new vscode.EventEmitter();
  context.subscriptions.push(treeChanged);
  const icon = (name, colour) => (vscode.ThemeIcon ? new vscode.ThemeIcon(name, colour && vscode.ThemeColor ? new vscode.ThemeColor(colour) : undefined) : undefined);

  const treeProvider = {
    onDidChangeTreeData: treeChanged.event,
    async getChildren(element) {
      if (!element) {
        const map = await mapOfAll();
        if (!map.projects?.length) return [{ kind: "note", label: map.note || "표시할 프로젝트가 없습니다" }];
        const sessions = map.sessions ?? [];
        const recent = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, RECENT);
        return [
          ...(recent.length ? [{ kind: "recent", sessions: recent }] : []),
          ...map.projects.map((p) => ({
            kind: "project",
            project: p,
            sessions: sessions
              .filter((s) => s.projectId === p.id)
              .sort((a, b) => urgencyRank(a) - urgencyRank(b) || b.updatedAt - a.updatedAt),
          })),
        ];
      }
      if (element.kind === "project") return element.sessions.map((s) => ({ kind: "session", session: s, under: "p:" + element.project.id }));
      if (element.kind === "recent") return element.sessions.map((s) => ({ kind: "session", session: s, under: "recent", recent: true }));
      return [];
    },
    getTreeItem(element) {
      const { TreeItem, TreeItemCollapsibleState: Fold } = vscode;
      if (element.kind === "note") {
        const item = new TreeItem(element.label, Fold.None);
        item.contextValue = "note";
        return item;
      }
      if (element.kind === "recent") {
        const item = new TreeItem("최근 세션", Fold.Expanded);
        item.id = "recent";
        item.description = "프로젝트를 가로질러 최근에 쓴 " + element.sessions.length + "개";
        item.iconPath = icon("history");
        item.contextValue = "recent";
        return item;
      }
      if (element.kind === "project") {
        const { project, sessions } = element;
        const item = new TreeItem(project.name, project.urgentCount > 0 || project.focused ? Fold.Expanded : Fold.Collapsed);
        item.id = "p:" + project.id;
        const parts = [];
        if (project.urgentCount) parts.push("응답 필요 " + project.urgentCount);
        if (project.runningCount) parts.push("작업 중 " + project.runningCount);
        if (!parts.length) parts.push(sessions.length + "개");
        item.description = parts.join(" · ");
        item.tooltip = project.folder || project.name;
        item.iconPath = icon(project.urgentCount ? "bell-dot" : "folder", project.urgentCount ? "charts.yellow" : undefined);
        item.contextValue = "project";
        return item;
      }
      const s = element.session;
      const item = new TreeItem(titleOf(s), Fold.None);
      item.id = element.under + ":" + s.id;
      item.description = (element.recent ? s.projectName + " · " : "") + statusLabel(s) + " · " + placeLabel(s);
      item.tooltip = [
        titleOf(s),
        s.projectName + " · " + s.client + " · " + statusLabel(s),
        s.terminalName ? "터미널: " + s.terminalName : s.resumable ? "재개: " + (resumeCliOf(s).command ?? "") : "웹 관제 허브에서 엽니다",
        s.folder || "",
      ].filter(Boolean).join("\n");
      item.iconPath = icon(iconName(s), waitsForAnswer(s) ? "charts.yellow" : undefined);
      item.contextValue = s.terminalName ? "session.terminal" : s.resumable ? "session.resume" : "session.web";
      item.command = { command: "contextFlow.openGraph", title: "2D 그래프에서 보기", arguments: [s.id] };
      return item;
    },
  };
  treeView = vscode.window.createTreeView("contextFlow.sessions", { treeDataProvider: treeProvider, showCollapseAll: true });
  context.subscriptions.push(treeView);
  if (treeView.onDidChangeSelection) {
    context.subscriptions.push(treeView.onDidChangeSelection((event) => {
      const picked = event.selection?.[0];
      if (picked?.session) selectedSid = picked.session.id;
    }));
  }

  // ---- going to a session: its terminal, a new terminal resuming it, or the web hub ----
  const sessionOf = (input) => {
    const id = typeof input === "string" ? input : input?.session?.id ?? input?.id ?? "";
    // the map read last first: it may be of one project only, and the map of every project has the rest
    const known = [lastMap, allMap].flatMap((map) => map?.sessions ?? []).find((one) => one.id === id);
    return known ?? (input?.session?.id ? input.session : input?.id ? input : null);
  };

  async function openHubFor(sessionId = "") {
    const url = hubUrlOf(getBaseUrl(), sessionId);
    await vscode.env.openExternal(vscode.Uri.parse(url));
    return url;
  }

  async function focusOrResumeSession(input) {
    const s = sessionOf(input);
    if (!s) return { focused: false, resumed: false, note: "세션 정보를 찾지 못했습니다" };
    selectedSid = s.id;
    const open = new Set(openTerminals());
    const term = [sessionTerminals.get(s.id), matchedTerminals.get(s.id)].find((one) => one && !one.exitStatus && open.has(one));
    if (term) {
      term.show(false);
      return { focused: true, resumed: false, terminalName: term.name };
    }
    const cli = resumeCliOf(s);
    if (cli.command && (s.resumable || Boolean(s.terminalName))) {
      const label = "CF: " + titleOf({ title: s.title || s.client }).slice(0, 26);
      const cwd = cli.cwd || s.folder || focusedFolder() || undefined;
      const made = vscode.window.createTerminal({ name: label, ...(cwd ? { cwd } : {}) });
      sessionTerminals.set(s.id, made);
      made.show(false);
      made.sendText(cli.command, true);
      scheduleRefresh();
      return { resumed: true, started: true, terminalName: label, command: cli.command };
    }
    // at work elsewhere, or of a client with no CLI to resume (Antigravity, Orca's chat): the web hub has it
    const url = await openHubFor(s.id);
    return { focused: false, resumed: false, opened: true, url, note: "웹 관제 허브에서 열었습니다" };
  }

  async function jumpToSession() {
    const map = await mapOfAll();
    const sessions = [...(map.sessions ?? [])].sort((a, b) => urgencyRank(a) - urgencyRank(b) || b.updatedAt - a.updatedAt);
    if (!sessions.length) {
      void vscode.window.showInformationMessage(map.note || "Context Flow에 표시할 세션이 없습니다");
      return null;
    }
    const picked = await vscode.window.showQuickPick(
      sessions.map((s) => ({
        label: "$(" + iconName(s).replace("~spin", "") + ") " + titleOf(s),
        description: s.projectName + " · " + statusLabel(s),
        detail: s.terminalName ? "터미널 ‘" + s.terminalName + "’로 이동" : s.resumable ? "새 터미널에서 재개 · " + resumeCliOf(s).command : "웹 관제 허브에서 열기",
        session: s,
      })),
      { placeHolder: "갈 세션을 고르세요 (응답을 기다리는 세션이 위에 있습니다)", matchOnDescription: true, matchOnDetail: true }
    );
    if (!picked) return null;
    return focusOrResumeSession(picked.session);
  }

  // ---- Handle panel -> extension requests ----
  async function handleRequest(name, input = {}) {
    const base = getBaseUrl();
    if (name === "map.read") {
      if (input.scope === "focused") return readMap("focused");
      const map = await mapOfAll();
      lastMap = map;
      return map;
    }
    if (name === "items.read") return readItems({ headsCache, made: input.made, from: input.from });
    if (name === "talk.read") return readTalk({ session: input.session, item: input.item, at: input.at, base });
    if (name === "trace.read") return readTrace({ project: input.project, item: input.item, start: input.start, end: input.end, base });
    if (name === "basket.read") return readBasket(base);
    if (name === "basket.add") return addBasket({ piece: input.piece, where: input.where, base });
    if (name === "basket.remove") return removeBasket({ id: input.id, base });
    if (name === "queue") return queueToSession({ project: input.project, session: input.session, ids: input.ids, base });
    if (name === "queue.cancel") return cancelQueue({ session: input.session, id: input.id, base });
    if (name === "focus" || name === "session.resume") {
      const sid = typeof input === "string" ? input : input?.session ?? input?.id ?? input?.sessionObj?.id ?? "";
      return focusOrResumeSession(String(sid));
    }
    if (name === "select") {
      selectedSid = String(input.session ?? "");
      return { selected: selectedSid };
    }
    if (name === "hub.open") return { opened: true, url: await openHubFor(input.session ? String(input.session) : "") };
    if (name === "openExternal") {
      const raw = input.url ? String(input.url) : "";
      if (!raw) return { opened: false };
      let parsed;
      try { parsed = new URL(raw); } catch { throw new Error("열 수 없는 주소입니다"); }
      const allowedOrigin = new URL(getBaseUrl()).origin;
      if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.origin !== allowedOrigin) {
        throw new Error("Context Flow 서버 주소만 열 수 있습니다");
      }
      await vscode.env.openExternal(vscode.Uri.parse(parsed.href));
      return { opened: true };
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
    const csp = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src ' + webview.cspSource + " 'unsafe-inline'; script-src 'nonce-" + nonce + "'; img-src " + webview.cspSource + ' data:;">';
    const safeInitial = JSON.stringify(initialSessionId)
      .replace(/</g, "\\u003c")
      .replace(/\u2028/g, "\\u2028")
      .replace(/\u2029/g, "\\u2029");
    const boot = '<script nonce="' + nonce + '">window.__CF_INITIAL_SESSION__ = ' + safeInitial + ";</script>";
    return raw
      .replace("</head>", () => csp + "\n" + boot + "\n</head>")
      .replace('href="panel.css"', () => 'href="' + cssUri + '"')
      .replace('<script type="module" src="panel.js">', () => '<script type="module" nonce="' + nonce + '" src="' + jsUri + '">');
  }

  async function openGraph(arg) {
    const initialSid = typeof arg === "string" ? arg : arg?.session?.id ?? "";
    if (initialSid) selectedSid = initialSid;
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
    // shown again after a while hidden: the basket may have changed on another screen meanwhile
    let wasVisible = true;
    panel.onDidChangeViewState?.((event) => {
      const visible = Boolean(event?.webviewPanel?.visible);
      if (visible && !wasVisible) panel?.webview.postMessage({ type: "event", name: "map.changed", payload: {} });
      wasVisible = visible;
    });
    panel.onDidDispose(() => {
      panel = null;
    });
    return panel;
  }

  context.subscriptions.push(
    vscode.commands.registerCommand("contextFlow.openGraph", (arg) => openGraph(arg)),
    vscode.commands.registerCommand("contextFlow.openHub", (arg) => openHubFor(arg ? sessionOf(arg)?.id ?? "" : selectedSid)),
    vscode.commands.registerCommand("contextFlow.openSessionInHub", (arg) => openHubFor((arg ? sessionOf(arg)?.id : "") || selectedSid)),
    vscode.commands.registerCommand("contextFlow.jumpToSession", () => jumpToSession()),
    vscode.commands.registerCommand("contextFlow.refresh", () => refresh()),
    vscode.commands.registerCommand("contextFlow.focusOrResumeSession", (item) => focusOrResumeSession(item?.session ?? item ?? selectedSid)),
    vscode.commands.registerCommand("contextFlow.refreshBizRouter", () => refreshBizRouter()),
    vscode.commands.registerCommand("contextFlow.setBizRouterKey", async () => {
      const val = await vscode.window.showInputBox({
        prompt: "BizRouter 사용량 조회 키 (" + KEY_PREFIX + "…)를 입력하세요. 비우면 삭제됩니다.",
        password: true,
        placeHolder: KEY_PREFIX + "...",
      });
      if (val === undefined) return;
      if (!val.trim()) await context.secrets.delete(SECRET_KEY);
      else await context.secrets.store(SECRET_KEY, val.trim());
      await refreshBizRouter();
    })
  );

  let rootStream = null;
  const startRootStream = () => {
    rootStream?.abort();
    if (stopped.aborted) return;
    const stop = new AbortController();
    stopped.addEventListener("abort", () => stop.abort(), { once: true, signal: stop.signal });
    rootStream = stop;
    void listen("/api/events", stop.signal, { up: () => scheduleRefresh(0), down: () => scheduleRefresh(0) });
  };
  const resetBizTimer = () => {
    if (bizTimer) clearInterval(bizTimer);
    bizTimer = null;
    const mins = getBizMinutes();
    if (mins > 0 && !stopped.aborted) {
      bizTimer = setInterval(() => void refreshBizRouter(), mins * 60_000);
      bizTimer.unref?.();
    }
  };

  // ---- what VS Code tells: folders, terminals, the agent CLIs started and ended in them, the window's focus ----
  const on = (event, handler) => {
    if (typeof event === "function") context.subscriptions.push(event(handler));
  };
  on(vscode.workspace.onDidChangeWorkspaceFolders, () => scheduleRefresh());
  on(vscode.workspace.onDidChangeConfiguration, (event) => {
    if (!event?.affectsConfiguration || event.affectsConfiguration("contextFlow.serverUrl")) {
      for (const stop of streams.values()) stop.abort();
      streams.clear();
      startRootStream();
      scheduleRefresh();
    }
    if (event?.affectsConfiguration?.("contextFlow.bizrouterMinutes")) resetBizTimer();
    if (event?.affectsConfiguration?.("contextFlow.notify")) waiting = null;
  });
  on(vscode.window.onDidOpenTerminal, () => scheduleRefresh());
  on(vscode.window.onDidCloseTerminal, (closed) => {
    for (const [sid, term] of sessionTerminals) if (term === closed) sessionTerminals.delete(sid);
    terminalFacts.delete(closed);
    scheduleRefresh();
  });
  on(vscode.window.onDidStartTerminalShellExecution, (event) => {
    const said = agentCommandOf(event?.execution?.commandLine?.value);
    if (!said || !event.terminal) return;
    terminalFacts.set(event.terminal, { ...said, since: Date.now(), cwd: pathOf(event.execution?.cwd) || pathOf(event.terminal.shellIntegration?.cwd) });
    scheduleRefresh(1500); // the CLI writes its record a moment after it starts
  });
  on(vscode.window.onDidEndTerminalShellExecution, (event) => {
    if (!event?.terminal || !agentCommandOf(event.execution?.commandLine?.value)) return;
    const hadFact = terminalFacts.delete(event.terminal);
    let hadResumed = false;
    for (const [sid, term] of sessionTerminals) {
      if (term === event.terminal) {
        sessionTerminals.delete(sid);
        hadResumed = true;
      }
    }
    if (hadFact || hadResumed) scheduleRefresh();
  });
  on(vscode.window.onDidChangeWindowState, (state) => {
    if (state?.focused) scheduleRefresh();
  });

  // whether the server is there at all: it coming back, or going away, redraws the view and the panel
  startRootStream();
  againTimer = setInterval(() => {
    if (vscode.window.state?.focused !== false) scheduleRefresh(0);
  }, AGAIN);
  againTimer.unref?.();

  await refreshBizRouter();
  resetBizTimer();

  return { treeProvider, treeView, openGraph, handleRequest, focusOrResumeSession, jumpToSession, refresh, refreshBizRouter };
}
