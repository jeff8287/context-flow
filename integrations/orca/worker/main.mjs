// Context Flow for Orca. The worker keeps BizRouter's balance in the status bar, answers the Context Flow panel with
// the map of the focused workspace's folder (read from the Context Flow server, which the panel's frame cannot reach),
// and puts the pieces set to wait for an agent's session in a prompt Orca submits to that agent.
// Pieces picked in the panel are set to wait through the server (/api/queue). Whatever submits the session's next
// prompt takes them: this worker's agent.prompt.before hook for a prompt Orca submits, or else the Context Flow hook in
// the agent's own client (plugin/ of the Context Flow repository). Both take them the same way, so they go once.
import { BalanceError, balanceLine, KEY_PREFIX, readBalance } from "./bizrouter.mjs";
import { ask, flowUrl, mapUrl, projectOf, tell, Unanswered } from "./context-flow.mjs";

/** The usage key, in the plugin's secrets (the OS key store). */
const KEY = "bizrouterKey";
/** The last reading and the last failure, in the plugin's storage, so that a restart shows them at once. */
const LAST = "bizrouter";
/** At most this many sessions are put on the panel's map, the latest first. */
const MOST = 30;
/** Orca answers a plugin.request with at most 1 MiB. What may be more is sent in parts of at most this many bytes. */
const PART = 600_000;
const bytesOf = (value) => Buffer.byteLength(JSON.stringify(value));

const clock = (at) => new Date(at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });

/** The worker's following of whether the Context Flow server is there (in activate), stopped when Orca stops it. */
let following = null;
export function deactivate() {
  following?.abort();
}

/** @param {import('orca/worker').OrcaWorkerApi} orca */
export default async function activate(orca) {
  const call = (method, params = {}) => orca.host.call(method, params);
  const options = async () => ({ base: flowUrl((await call("settings.get")).settings.serverUrl) });

  // BizRouter's balance. A failed reading keeps the last good one on show, and says why in the item's tooltip.
  let last = (await call("storage.get", { key: LAST })).value ?? { balance: null, failure: null };
  const show = async () => {
    const { balance, failure, keyless } = last;
    const said = balance ? (balance.kind === "unbilled" ? "후불 조직의 미청구 사용액" : "선불 조직의 보유 크레딧") + ", " + clock(balance.at) + "에 확인" : "";
    await call("statusBar.update", {
      id: "bizrouter",
      text: keyless ? "BizRouter 키 없음" : balanceLine(balance, Boolean(failure)),
      tone: keyless || failure ? "warning" : "neutral",
      tooltip: keyless
        ? "Context Flow 패널 아래의 BizRouter 칸에 사용량 조회 키(" + KEY_PREFIX + ")를 넣어 주세요"
        : [said, failure ? clock(failure.at) + "에 조회하지 못했습니다: " + failure.reason : "", "누르면 바로 다시 조회합니다"].filter(Boolean).join("\n"),
    });
  };
  const refresh = async () => {
    const key = (await call("secrets.get", { key: KEY })).value;
    if (!key) last = { balance: last.balance, failure: null, keyless: true };
    else {
      try {
        last = { balance: await readBalance(key), failure: null };
      } catch (error) {
        last = { balance: last.balance, failure: { at: Date.now(), reason: error instanceof BalanceError ? error.message : "조회하지 못했습니다" } };
      }
    }
    await call("storage.set", { key: LAST, value: last });
    await show();
    return last.keyless ? "BizRouter 키가 없습니다" : balanceLine(last.balance, Boolean(last.failure)) + (last.failure ? " (" + last.failure.reason + ")" : "");
  };
  orca.commands.register("bizrouter-refresh", () => refresh());
  const minutes = Number((await call("settings.get")).settings.bizrouterMinutes) || 5;
  setInterval(() => void refresh().catch((error) => orca.log("BizRouter: " + error.message)), minutes * 60_000).unref();
  await show();
  void refresh().catch((error) => orca.log("BizRouter: " + error.message));

  orca.panels.handle("bizrouter.state", async () => ({ line: last.keyless ? "키 없음" : balanceLine(last.balance, Boolean(last.failure)), failure: last.failure?.reason ?? null, keyed: Boolean((await call("secrets.get", { key: KEY })).value), protection: (await call("secrets.protection")).status }));
  orca.panels.handle("bizrouter.key", async ({ key }) => {
    if (key === null) await call("secrets.delete", { key: KEY });
    else {
      if (typeof key !== "string" || !key.trim().startsWith(KEY_PREFIX)) throw Object.assign(new Error("사용량 조회 전용 키(" + KEY_PREFIX + ")를 넣어 주세요"), { code: "invalid_params" });
      await call("secrets.set", { key: KEY, value: key.trim() });
    }
    return refresh();
  });

  // Where the focused workspace is, and which of its agents run which session. The workspace's id in
  // workspace.readContext is matched to its row of workspace.list for the folder; the agents name their session.
  const focused = async () => {
    const context = await call("workspace.readContext");
    if (!context) return null;
    const { workspaces } = await call("workspace.list");
    const row = workspaces.find((one) => one.id === context.workspaceId) ?? workspaces.find((one) => one.name === context.displayName && one.branch === (context.branch || null));
    return row ? { ...row, context } : null;
  };
  const local = (row) => row.hostId === null || row.hostId === "local";

  // The heads of what was said in the maps read last, by the snapshot they came in: the panel asks for them in parts
  // (items.read), since a big project has more than one answer holds.
  const heads = new Map();

  orca.panels.handle("map.read", async () => {
    const place = await focused();
    if (!place) return { note: "작업 공간을 고르면 그 폴더의 지도를 보여 줍니다" };
    if (!local(place)) return { folder: place.path, note: "다른 컴퓨터의 작업 공간입니다. Context Flow는 이 컴퓨터의 기록만 읽습니다" };
    const reach = await options();
    let project;
    let snap;
    try {
      project = await projectOf(place.path, reach);
      snap = project && (await ask("/api/snapshot?project=" + encodeURIComponent(project.id), reach));
    } catch (error) {
      // The server did not answer: said with the folder, so that the panel keeps the map of that folder it shows, with
      // this above it, until the server is back.
      if (error instanceof Unanswered) return { folder: place.path, note: error.message, away: true };
      throw error;
    }
    if (!project) return { folder: place.path, note: "이 폴더에서 돈 세션이 Context Flow에 아직 없습니다" };
    // a file one session read after another changed it is not drawn here yet: the panel draws pieces, pastes and what the records say was made
    snap.links = snap.links.filter((one) => one.kind !== "read");
    const { agents } = await call("agents.list");
    const terminalOf = new Map(agents.filter((one) => one.sessionId && one.terminalId).map((one) => [one.sessionId, one.terminalId]));
    // An agent Orca runs as a chat has no terminal. What is said in a chat goes through neither Orca's prompt hook
    // nor the hooks of the agent's own client, so pieces set to wait for its session do not go. Carrying the chat on
    // in a terminal ("터미널에서 계속") starts a forked session, and pieces left for the chat stay behind with it.
    const chats = new Set(agents.filter((one) => one.sessionId && !one.terminalId).map((one) => one.sessionId));
    const sessions = snap.sessions
      .filter((one) => one.activity !== "archived" && one.origin !== "subagent" && one.origin !== "side")
      .sort((one, other) => other.updatedAt - one.updatedAt)
      .slice(0, MOST);
    const shown = new Set(sessions.map((one) => one.id));
    const made = project.id + "@" + snap.madeAt;
    heads.set(made, snap.items.map((one) => ({ id: one.id, sessionId: one.sessionId, turnId: one.turnId, kind: one.kind, at: one.at, label: one.label, size: one.size, ...(one.final ? { final: true } : {}), ...(one.path ? { path: one.path } : {}) })));
    if (heads.size > 2) heads.delete(heads.keys().next().value);
    return {
      folder: place.path,
      project: { id: project.id, name: project.name },
      url: mapUrl(project.id, reach.base),
      sessions: sessions.map((one) => ({ id: one.id, title: one.title, client: one.client, activity: one.activity, needs: one.needs ?? null, startedAt: one.startedAt, updatedAt: one.updatedAt, counts: one.counts, terminal: terminalOf.get(one.id) ?? null, chat: chats.has(one.id) })),
      links: snap.links.filter((one) => shown.has(one.from.sessionId) && shown.has(one.to.sessionId) && one.from.sessionId !== one.to.sessionId)
        .map((one) => ({ id: one.id, grade: one.grade, kind: one.kind, from: one.from.sessionId, to: one.to.sessionId, excerpt: (one.excerpt ?? "").slice(0, 160) })),
      waiting: snap.waiting.filter((one) => shown.has(one.to.sessionId)).map((one) => ({ id: one.id, from: one.from.sessionId, to: one.to.sessionId, excerpt: one.excerpt.slice(0, 160), missed: one.missed })),
      hooks: snap.hooks,
      // What the time flow and the way of a piece are worked out from, as the screen works them out: every session (a
      // subagent's or a side talk's line is drawn on the session it hangs off), every line with both its ends, and the
      // heads of what was said, which come in parts under made (items.read).
      everyone: snap.sessions.map((one) => ({ id: one.id, title: one.title, client: one.client, activity: one.activity, startedAt: one.startedAt, updatedAt: one.updatedAt, origin: one.origin, parentId: one.parentId, counts: one.counts, ...(one.importedAt ? { importedAt: one.importedAt } : {}) })),
      ways: snap.links.map((one) => ({ id: one.id, grade: one.grade, kind: one.kind, from: one.from, to: one.to, ...(one.chars !== undefined ? { chars: one.chars } : {}), ...(one.excerpt ? { excerpt: one.excerpt.slice(0, 400) } : {}), ...(one.parts ? { parts: one.parts } : {}), ...(one.summary ? { summary: true } : {}) })),
      made,
    };
  });

  // The heads of a map's items from the one at from on, as many as go in a part; next: where the next part begins.
  orca.panels.handle("items.read", async ({ made, from = 0 }) => {
    const all = heads.get(made);
    if (!all) throw Object.assign(new Error("지도를 다시 읽어 주세요"), { code: "stale" });
    const items = [];
    let bytes = 0;
    for (let at = from; at < all.length; at += 1) {
      bytes += bytesOf(all[at]);
      if (bytes > PART && items.length) return { items, next: at };
      items.push(all[at]);
    }
    return { items, next: null };
  });

  // A session's talk: its end, or the stretch around an item (a stop of a way) or around what was said by a moment (the
  // time flow's white line). The panel finds the item to open at among what it gets (playhead.js rowAt). Long items
  // make the stretch shorter, from the end further from the item asked for, so that it goes in one answer.
  orca.panels.handle("talk.read", async ({ session, item, at }) => {
    const talk = await ask("/api/talk?session=" + encodeURIComponent(String(session)), await options());
    const all = talk.items;
    let near = item ? all.findIndex((one) => one.id === item) : -1;
    if (near === -1 && typeof at === "number") near = Math.max(0, all.findLastIndex((one) => one.at <= at));
    const shape = (one) => ({ id: one.id, sessionId: one.sessionId, kind: one.kind, at: one.at, text: one.text, more: one.more ?? 0 });
    let from = near === -1 ? Math.max(0, all.length - 80) : Math.max(0, near - 30);
    let to = Math.min(all.length, from + 80);
    const anchor = near === -1 ? to - 1 : near;
    let bytes = 0;
    for (let one = from; one < to; one += 1) bytes += bytesOf(shape(all[one]));
    while (bytes > PART && to - from > 1) {
      const dropped = to - 1 - anchor >= anchor - from ? (to -= 1) : from++;
      bytes -= bytesOf(shape(all[dropped]));
    }
    return { items: all.slice(from, to).map(shape), before: from, after: all.length - to };
  });

  // Where a piece came from and where it went (the server's /api/trace): its way, and what of it lies in what a
  // session said and then left behind.
  orca.panels.handle("trace.read", async ({ project, item, start, end }) => {
    const query = new URLSearchParams({ project: String(project), item: String(item), start: String(start ?? 0), end: String(end ?? 1e9) });
    return ask("/api/trace?" + query, await options());
  });

  // The basket is the one the Context Flow screen keeps: what is picked here is there too, and the other way.
  const basket = async (reach) => (await ask("/api/basket", reach)).pieces;
  orca.panels.handle("basket.read", async () => basket(await options()));
  orca.panels.handle("basket.add", async ({ piece, where }) => {
    const reach = await options();
    const kept = await basket(reach);
    if (!kept.some((one) => one.itemId === piece.itemId && one.start === piece.start && one.end === piece.end && !one.summary)) {
      kept.push({ id: Math.random().toString(36).slice(2, 10), at: Date.now(), sessionId: piece.sessionId, itemId: piece.itemId, start: piece.start, end: piece.end, text: piece.text, kind: piece.kind, where });
      await tell("/api/basket", { pieces: kept }, reach);
    }
    return kept;
  });
  orca.panels.handle("basket.remove", async ({ id }) => {
    const reach = await options();
    const kept = (await basket(reach)).filter((one) => one.id !== id);
    await tell("/api/basket", { pieces: kept }, reach);
    return kept;
  });
  // Set kept pieces to go with the next thing said to a session, wherever it is said.
  orca.panels.handle("queue", async ({ project, session, ids }) => {
    const reach = await options();
    const picked = (await basket(reach)).filter((one) => ids.includes(one.id));
    const wire = picked.map((one) => ({ sessionId: one.sessionId, itemId: one.itemId, start: one.start, end: one.end, ...(one.summary ? { summary: one.summary } : {}), ...(one.where?.project && one.where.project !== project ? { project: one.where.project } : {}) }));
    return tell("/api/queue", { project, session, pieces: wire }, reach);
  });
  orca.panels.handle("queue.cancel", async ({ session, id }) => tell("/api/queue/cancel", { session, id }, await options()));

  // The Orca terminal that runs a session: in the focused workspace first, then in any other.
  const terminalOf = async (session) => {
    const here = (await call("agents.list")).agents.find((one) => one.sessionId === session && one.terminalId);
    if (here) return here.terminalId;
    for (const row of (await call("workspace.list")).workspaces) {
      const there = await call("agents.list", { workspaceId: row.id }).then((got) => got.agents.find((one) => one.sessionId === session && one.terminalId), () => null);
      if (there) return there.terminalId;
    }
    return null;
  };
  orca.panels.handle("focus", async ({ session }) => {
    const terminal = await terminalOf(String(session));
    if (!terminal) return { focused: false, note: "이 세션을 돌리는 Orca 터미널이 없습니다" };
    return call("terminal.focus", { terminalId: terminal });
  });

  // The panel reads the map again when an agent's state or the focused workspace changes. Workspaces are kept by
  // their list id with their folder, and terminals with the session and workspace they run, for the hook below.
  const runs = new Map(); // terminal id -> { sessionId, workspace: list id }
  let posting = null;
  const changed = () => {
    if (posting) return;
    posting = setTimeout(() => { posting = null; orca.panels.post("map.changed", {}); }, 400);
  };
  orca.events.on("agent.status.changed", (event) => {
    if (event.terminalId && event.sessionId && event.workspaceListId) runs.set(event.terminalId, { sessionId: event.sessionId, workspace: event.workspaceListId });
    changed();
  });
  orca.events.on("workspace.changed", () => changed());

  // Whether the server is there, from the stream of what it tells (/api/events, asked of no project: that it is there
  // is all that matters here). The stream ending says the server went away, and one had again says it is back: either
  // way the panel reads the map again, so that it says at once that the server is away, and shows the map again once
  // the server answers. While it is away it is asked for again every few seconds.
  following = new AbortController();
  const signal = following.signal;
  void (async () => {
    let there = true;
    while (!signal.aborted) {
      try {
        const response = await fetch((await options()).base + "/api/events", { signal });
        if (!response.ok) throw new Error("the server tells nothing at /api/events");
        if (!there) changed();
        there = true;
        const reader = response.body.getReader();
        while (!(await reader.read()).done) { /* only that it goes on matters */ }
      } catch { /* the server is away, or the worker stops */ }
      if (signal.aborted) return;
      if (there) changed();
      there = false;
      await new Promise((resolve) => setTimeout(resolve, 5000).unref());
    }
  })();

  // A prompt Orca is about to submit to an agent (a launch prompt, an orchestration dispatch, `orca terminal send`):
  // the pieces waiting for the agent's session go after it. Orca waits 2 s for a hook, so the session and project are
  // found from what is kept above when they can be, and the server is given one second.
  const projects = new Map(); // folder -> project id
  orca.hooks.on("agent.prompt.before", async (event, next) => {
    const started = Date.now();
    orca.log("agent.prompt.before: " + event.inputKind + " prompt to " + (event.agent ?? "an agent") + " in " + event.terminalId); // the words are not logged
    let run = runs.get(event.terminalId);
    if (!run) {
      const place = await focused();
      const agent = place && (await call("agents.list")).agents.find((one) => one.terminalId === event.terminalId && one.sessionId);
      if (!agent) return;
      run = { sessionId: agent.sessionId, workspace: place.id };
      runs.set(event.terminalId, run);
    }
    const row = (await call("workspace.list")).workspaces.find((one) => one.id === run.workspace);
    if (!row || !local(row)) return;
    const reach = { ...(await options()), timeoutMs: 1000 };
    if (!projects.has(row.path)) projects.set(row.path, (await projectOf(row.path, reach).catch(() => null))?.id ?? null);
    const project = projects.get(row.path);
    if (!project) return;
    const taken = await tell("/api/take", { project, session: run.sessionId, via: "orca" }, reach).catch(() => null);
    if (!taken?.take) return;
    const late = Date.now() - started > 1600; // Orca may have gone on without this hook: the pieces wait again
    void tell("/api/take/end", { take: taken.take, sent: !late }, reach).catch((error) => orca.log("take/end: " + error.message));
    if (late) return;
    return next({ ...event, prompt: event.prompt + "\n\n" + taken.context });
  });
}
