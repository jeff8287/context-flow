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
/** At most this many sessions are put on a single-project panel map, the latest first. */
const MOST = 30;
/** At most this many sessions are put on a multi-project panel map, urgent and newest first. */
const MAX_MULTI = 48;
/** Context Flow clients that Orca's agent.resume supports by session id. */
const RESUME_AGENT = { claude: "claude", codex: "codex", gemini: "gemini", agy: "antigravity" };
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
  orca.panels.handle("bizrouter.key", async (input) => {
    const { key } = input ?? {};
    if (key === null) await call("secrets.delete", { key: KEY });
    else {
      if (typeof key !== "string" || !key.trim().startsWith(KEY_PREFIX)) throw Object.assign(new Error("사용량 조회 전용 키(" + KEY_PREFIX + ")를 넣어 주세요"), { code: "invalid_params" });
      await call("secrets.set", { key: KEY, value: key.trim() });
    }
    return refresh();
  });

  // Where the focused workspace is, and which of its agents run which session. The workspace's id in
  // workspace.readContext is matched to its row of workspace.list for the folder; the agents name their session.
  const workspacesOf = async () => {
    const context = await call("workspace.readContext").catch(() => null);
    const { workspaces } = await call("workspace.list");
    const place = context
      ? workspaces.find((one) => one.id === context.workspaceId) ?? workspaces.find((one) => one.name === context.displayName && one.branch === (context.branch || null)) ?? null
      : null;
    return { place: place ? { ...place, context } : null, workspaces };
  };
  const focused = async () => (await workspacesOf()).place;
  const local = (row) => row.hostId === null || row.hostId === "local";
  const underPath = (child, root) => Boolean(child && root && (child === root || child.startsWith(root.replace(/\/+$/, "") + "/")));

  const mergeActivity = (session, liveState) => {
    let activity = session.activity;
    let needs = session.needs ?? null;
    if (liveState === "blocked") return { activity: "running", needs: needs || "approval" };
    if (liveState === "waiting" && !(activity === "running" && needs)) return { activity: "waiting", needs: null };
    if (liveState === "working") return { activity: "running", needs: null };
    return { activity, needs };
  };
  const urgencyOf = (activity, needs, openInOrca) => {
    if (activity === "running" && needs) return 0;
    if (activity === "waiting") return 1;
    if (activity === "running") return 2;
    if (openInOrca) return 3;
    return 4;
  };

  // The heads of what was said in the maps read last, by the snapshot they came in: the panel asks for them in parts
  // (items.read), since a big project has more than one answer holds.
  const heads = new Map();

  orca.panels.handle("map.read", async (input) => {
    const params = input ?? {};
    const scope = params.scope === "focused" ? "focused" : "all";
    const { place, workspaces } = await workspacesOf();
    let targetRows;
    if (scope === "focused") {
      if (!place) return { note: "작업 공간을 고르면 그 폴더의 지도를 보여 줍니다" };
      if (!local(place)) return { folder: place.path, note: "다른 컴퓨터의 작업 공간입니다. Context Flow는 이 컴퓨터의 기록만 읽습니다" };
      targetRows = [place];
    } else {
      const locals = workspaces.filter(local);
      if (!locals.length) {
        if (place && !local(place)) return { folder: place.path, note: "다른 컴퓨터의 작업 공간입니다. Context Flow는 이 컴퓨터의 기록만 읽습니다" };
        return { note: "작업 공간을 고르면 그 폴더의 지도를 보여 줍니다" };
      }
      targetRows = locals;
    }

    const reach = await options();
    const byFolder = new Map();
    for (const row of targetRows) {
      if (!row.path) continue;
      const list = byFolder.get(row.path) ?? [];
      list.push(row);
      byFolder.set(row.path, list);
    }

    const folderEntries = [...byFolder.entries()];
    const looked = await Promise.allSettled(folderEntries.map(async ([folder, rows]) => ({ folder, rows, project: await projectOf(folder, reach) })));
    let unanswered = null;
    const groups = new Map(); // project.id -> { project, workspaces, focused }
    for (const entry of looked) {
      if (entry.status === "rejected") {
        if (entry.reason instanceof Unanswered) {
          if (!unanswered) unanswered = entry.reason;
          continue;
        }
        throw entry.reason;
      }
      const { rows, project } = entry.value;
      if (!project) continue;
      const prev = groups.get(project.id);
      const isFocused = Boolean(place && rows.some((one) => one.id === place.id));
      if (prev) {
        prev.workspaces.push(...rows);
        if (isFocused) prev.focused = true;
      } else {
        groups.set(project.id, { project, workspaces: [...rows], focused: isFocused });
      }
    }

    const primaryFolder = place?.path ?? targetRows[0]?.path ?? "";
    if (!groups.size) {
      if (unanswered) return { folder: primaryFolder, note: unanswered.message, away: true };
      return { folder: primaryFolder, note: "이 폴더에서 돈 세션이 Context Flow에 아직 없습니다" };
    }

    const groupList = [...groups.values()];
    const snapped = await Promise.allSettled(
      groupList.map(async (group) => {
        const snap = await ask("/api/snapshot?project=" + encodeURIComponent(group.project.id), reach);
        return { ...group, snap };
      })
    );
    const loaded = [];
    let snapUnanswered = null;
    for (const entry of snapped) {
      if (entry.status === "rejected") {
        if (entry.reason instanceof Unanswered) {
          if (!snapUnanswered) snapUnanswered = entry.reason;
          continue;
        }
        throw entry.reason;
      }
      loaded.push(entry.value);
    }
    if (!loaded.length) {
      if (snapUnanswered) return { folder: primaryFolder, note: snapUnanswered.message, away: true };
      return { folder: primaryFolder, note: "이 폴더에서 돈 세션이 Context Flow에 아직 없습니다" };
    }

    // Collect live Orca agents across all inspected local workspaces so terminals & chats in any project are linked.
    const terminalOf = new Map(); // sessionId -> { terminalId, workspaceId, state }
    const chatOf = new Map(); // sessionId -> { workspaceId, state }
    const recordAgents = (agents, workspaceId) => {
      for (const one of agents ?? []) {
        if (!one.sessionId) continue;
        if (one.terminalId) terminalOf.set(one.sessionId, { terminalId: one.terminalId, workspaceId, state: one.state ?? null });
        else if (!terminalOf.has(one.sessionId)) chatOf.set(one.sessionId, { workspaceId, state: one.state ?? null });
      }
    };
    if (place && local(place)) {
      const here = await call("agents.list").catch(() => ({ agents: [] }));
      recordAgents(here.agents, place.id);
    }
    const otherRows = targetRows.filter((row) => row.id !== place?.id);
    if (otherRows.length) {
      const others = await Promise.all(
        otherRows.map((row) => call("agents.list", { workspaceId: row.id }).then((got) => ({ id: row.id, agents: got.agents }), () => ({ id: row.id, agents: [] })))
      );
      for (const one of others) recordAgents(one.agents, one.id);
    }

    const multi = loaded.length > 1;
    const perProject = multi ? Math.max(6, Math.floor(42 / loaded.length)) : MOST;
    const workspaceFor = (session, group) => {
      const liveTerm = terminalOf.get(session.id);
      if (liveTerm?.workspaceId) return liveTerm.workspaceId;
      const liveChat = chatOf.get(session.id);
      if (liveChat?.workspaceId) return liveChat.workspaceId;
      const targetPath = session.orca?.path || session.cwd || "";
      if (targetPath) {
        const matched = [...group.workspaces]
          .filter((row) => underPath(targetPath, row.path))
          .sort((a, b) => b.path.length - a.path.length)[0];
        if (matched) return matched.id;
      }
      const focRow = place ? group.workspaces.find((row) => row.id === place.id) : null;
      return focRow?.id ?? group.workspaces[0]?.id ?? null;
    };

    const picked = [];
    const seenSession = new Set();
    for (const group of loaded) {
      const staleSet = new Set();
      for (const c of group.snap.conclusions ?? []) {
        if (!c.replacedBy && Array.isArray(c.old)) {
          for (const sid of c.old) staleSet.add(sid);
        }
      }
      const candidates = group.snap.sessions
        .filter((one) => one.activity !== "archived" && one.origin !== "subagent" && one.origin !== "side" && !seenSession.has(one.id))
        .map((one) => {
          const liveTerm = terminalOf.get(one.id) ?? null;
          const liveChat = chatOf.get(one.id) ?? null;
          const liveState = liveTerm?.state ?? liveChat?.state ?? null;
          const merged = mergeActivity(one, liveState);
          const openInOrca = Boolean(liveTerm || liveChat);
          const workspaceId = workspaceFor(one, group);
          const wsRow = group.workspaces.find((row) => row.id === workspaceId) ?? group.workspaces[0] ?? null;
          const quietRaw = merged.activity === "running" && !merged.needs
            ? Math.max(0, Math.floor(((group.snap.madeAt ?? Date.now()) - one.updatedAt) / 60_000))
            : 0;
          return {
            raw: one,
            urgency: urgencyOf(merged.activity, merged.needs, openInOrca),
            shape: {
              id: one.id,
              title: one.title,
              client: one.client,
              activity: merged.activity,
              needs: merged.needs,
              quietMinutes: quietRaw >= 2 ? quietRaw : 0,
              staleConclusion: staleSet.has(one.id),
              startedAt: one.startedAt,
              updatedAt: one.updatedAt,
              counts: one.counts,
              terminal: liveTerm?.terminalId ?? null,
              chat: Boolean(!liveTerm && liveChat),
              liveState,
              projectId: group.project.id,
              projectName: group.project.name,
              workspaceId,
              branch: wsRow?.branch ?? null,
              resumable: Boolean(!liveTerm && !liveChat && workspaceId && RESUME_AGENT[one.client]),
            },
          };
        });
      if (multi) {
        candidates.sort((a, b) => a.urgency - b.urgency || b.shape.updatedAt - a.shape.updatedAt);
      } else {
        candidates.sort((a, b) => b.shape.updatedAt - a.shape.updatedAt);
      }
      const kept = multi
        ? candidates.filter((one, idx) => idx < perProject || one.urgency <= 3)
        : candidates.slice(0, MOST);
      for (const one of kept) {
        seenSession.add(one.shape.id);
        picked.push(one);
      }
    }
    const finalPicked = multi && picked.length > MAX_MULTI
      ? [...picked].sort((a, b) => a.urgency - b.urgency || b.shape.updatedAt - a.shape.updatedAt).slice(0, MAX_MULTI)
      : picked;
    const sessions = finalPicked.map((one) => one.shape);
    const shown = new Set(sessions.map((one) => one.id));

    const everyone = [];
    const seenEveryone = new Set();
    const keepSession = (one) => !multi || shown.has(one.id) || (one.parentId && shown.has(one.parentId));
    for (const group of loaded) {
      for (const one of group.snap.sessions) {
        if (seenEveryone.has(one.id) || !keepSession(one)) continue;
        seenEveryone.add(one.id);
        everyone.push({
          id: one.id,
          title: one.title,
          client: one.client,
          activity: one.activity,
          startedAt: one.startedAt,
          updatedAt: one.updatedAt,
          origin: one.origin,
          parentId: one.parentId,
          counts: one.counts,
          projectId: group.project.id,
          projectName: group.project.name,
          ...(one.importedAt ? { importedAt: one.importedAt } : {}),
        });
      }
    }

    const buildOwnerOf = (snapSessions) => {
      const byId = new Map(snapSessions.map((one) => [one.id, one]));
      return (sid) => {
        let cur = byId.get(sid);
        const seen = new Set();
        while (cur && (cur.origin === "subagent" || cur.origin === "side") && cur.parentId && !seen.has(cur.id)) {
          seen.add(cur.id);
          cur = byId.get(cur.parentId);
        }
        return cur?.id ?? sid;
      };
    };

    const byShownId = new Map(sessions.map((s) => [s.id, s]));
    const linkMap = new Map();
    const wayMap = new Map();
    const waitMap = new Map();
    const overlapMap = new Map();
    const hooks = {};
    const allHeads = [];
    const seenHeads = new Set();
    for (const group of loaded) {
      const ownerOf = buildOwnerOf(group.snap.sessions);
      Object.assign(hooks, group.snap.hooks ?? {});
      const groupReadLinks = [];
      for (const one of group.snap.links ?? []) {
        const fromOwner = ownerOf(one.from.sessionId);
        const toOwner = ownerOf(one.to.sessionId);
        if (shown.has(fromOwner) && shown.has(toOwner) && fromOwner !== toOwner && !linkMap.has(one.id)) {
          const fromRange = one.from.start !== undefined ? { start: one.from.start, end: one.from.end } : one.parts?.[0]?.from ? { start: one.parts[0].from[0], end: one.parts[0].from[1] } : {};
          const toRange = one.to.start !== undefined ? { start: one.to.start, end: one.to.end } : one.parts?.[0]?.to ? { start: one.parts[0].to[0], end: one.parts[0].to[1] } : {};
          const shapedLink = {
            id: one.id,
            grade: one.grade,
            kind: one.kind,
            from: fromOwner,
            to: toOwner,
            excerpt: (one.excerpt ?? "").slice(0, 160),
            ...(one.path ? { path: String(one.path) } : {}),
            fromEnd: { sessionId: one.from.sessionId, at: one.from.at, ...(one.from.itemId ? { itemId: one.from.itemId } : {}), ...fromRange },
            toEnd: { sessionId: one.to.sessionId, at: one.to.at, ...(one.to.itemId ? { itemId: one.to.itemId } : {}), ...toRange },
          };
          if (one.kind === "read") groupReadLinks.push(shapedLink);
          else linkMap.set(one.id, shapedLink);
        }
        if ((!multi || seenEveryone.has(one.from.sessionId) || seenEveryone.has(one.to.sessionId)) && !wayMap.has(one.id)) {
          wayMap.set(one.id, { id: one.id, grade: one.grade, kind: one.kind, from: one.from, to: one.to, ...(one.chars !== undefined ? { chars: one.chars } : {}), ...(one.excerpt ? { excerpt: one.excerpt.slice(0, 400) } : {}), ...(one.parts ? { parts: one.parts } : {}), ...(one.summary ? { summary: true } : {}) });
        }
      }
      groupReadLinks.sort((a, b) => (b.toEnd?.at ?? 0) - (a.toEnd?.at ?? 0));
      for (const one of groupReadLinks.slice(0, 20)) linkMap.set(one.id, one);

      for (const one of group.snap.waiting ?? []) {
        const fromOwner = ownerOf(one.from.sessionId);
        const toOwner = ownerOf(one.to.sessionId);
        if (shown.has(toOwner) && !waitMap.has(one.id)) {
          waitMap.set(one.id, {
            id: one.id,
            from: fromOwner,
            to: toOwner,
            excerpt: one.excerpt.slice(0, 160),
            missed: one.missed,
            fromEnd: {
              sessionId: one.from.sessionId,
              ...(one.from.itemId ? { itemId: one.from.itemId } : {}),
              ...(one.from.start !== undefined ? { start: one.from.start, end: one.from.end } : {}),
            },
          });
        }
      }

      const groupOverlaps = new Map();
      for (const ov of group.snap.overlaps ?? []) {
        const touchesByOwner = new Map();
        for (const t of ov.touches ?? []) {
          const owner = ownerOf(t.sessionId);
          if (!shown.has(owner)) continue;
          const prev = touchesByOwner.get(owner);
          if (!prev || t.at > prev.at) touchesByOwner.set(owner, { sessionId: t.sessionId, itemId: t.itemId, at: t.at });
        }
        if (touchesByOwner.size < 2) continue;
        const nowPairs = new Set();
        for (const st of ov.close ?? []) {
          const oa = ownerOf(st.a);
          const ob = ownerOf(st.b);
          if (!shown.has(oa) || !shown.has(ob) || oa === ob) continue;
          const sA = byShownId.get(oa);
          const sB = byShownId.get(ob);
          const working = sA?.activity === "running" || sB?.activity === "running";
          if (working && (group.snap.madeAt ?? Date.now()) - st.to <= 30 * 60_000) {
            const [pA, pB] = oa < ob ? [oa, ob] : [ob, oa];
            nowPairs.add(pA + "<>" + pB);
          }
        }
        if (touchesByOwner.size > 4 && !nowPairs.size) continue;
        const owners = [...touchesByOwner.keys()].sort();
        const fileName = String(ov.path ?? "").split("/").pop() || String(ov.path ?? "");
        for (let i = 0; i < owners.length; i += 1) {
          for (let j = i + 1; j < owners.length; j += 1) {
            const a = owners[i];
            const b = owners[j];
            const pairKey = a + "<>" + b;
            const isNow = nowPairs.has(pairKey);
            if (touchesByOwner.size > 4 && !isNow) continue;
            const tA = touchesByOwner.get(a);
            const tB = touchesByOwner.get(b);
            const prev = groupOverlaps.get(pairKey) ?? { id: "ov:" + a + ":" + b, a, b, files: [], nowFiles: [], touchA: tA, touchB: tB };
            if (fileName && !prev.files.includes(fileName)) prev.files.push(fileName);
            if (isNow && fileName && !prev.nowFiles.includes(fileName)) prev.nowFiles.push(fileName);
            if (tA.at > (prev.touchA?.at ?? 0)) prev.touchA = tA;
            if (tB.at > (prev.touchB?.at ?? 0)) prev.touchB = tB;
            groupOverlaps.set(pairKey, prev);
          }
        }
      }
      const sortedOv = [...groupOverlaps.values()].sort(
        (p, q) => Number(q.nowFiles.length > 0) - Number(p.nowFiles.length > 0) || Math.max(q.touchA.at, q.touchB.at) - Math.max(p.touchA.at, p.touchB.at)
      );
      for (const one of sortedOv.slice(0, 25)) overlapMap.set(one.id, one);

      for (const one of group.snap.items) {
        if (multi && !seenEveryone.has(one.sessionId)) continue;
        if (seenHeads.has(one.id)) continue;
        seenHeads.add(one.id);
        allHeads.push({ id: one.id, sessionId: one.sessionId, turnId: one.turnId, kind: one.kind, at: one.at, label: one.label, size: one.size, ...(one.final ? { final: true } : {}), ...(one.path ? { path: one.path } : {}) });
      }
    }

    const made = loaded.map((one) => one.project.id + "@" + one.snap.madeAt).join(",");
    heads.set(made, allHeads);
    if (heads.size > 2) heads.delete(heads.keys().next().value);

    const primary = loaded.find((one) => one.focused) ?? loaded[0];
    const projectsInfo = loaded.map((one) => {
      const focRow = place ? one.workspaces.find((row) => row.id === place.id) : null;
      const ws = focRow ?? one.workspaces[0];
      return {
        id: one.project.id,
        name: one.project.name,
        folder: ws?.path ?? "",
        workspaceId: ws?.id ?? null,
        focused: one.focused,
        url: mapUrl(one.project.id, reach.base),
      };
    });

    const webIds = scope === "all" && projectsInfo.length > 1 ? projectsInfo.slice(0, 6).map((p) => p.id).join(",") : primary.project.id;
    return {
      scope,
      folder: primary.focused ? primaryFolder : (primary.workspaces[0]?.path ?? primaryFolder),
      project: { id: primary.project.id, name: primary.project.name },
      projects: projectsInfo,
      url: reach.base + "/?project=" + webIds.split(",").map(encodeURIComponent).join(","),
      sessions,
      links: [...linkMap.values()],
      waiting: [...waitMap.values()],
      overlaps: [...overlapMap.values()],
      hooks,
      // What the time flow and the way of a piece are worked out from, as the screen works them out: every session (a
      // subagent's or a side talk's line is drawn on the session it hangs off), every line with both its ends, and the
      // heads of what was said, which come in parts under made (items.read).
      everyone,
      ways: [...wayMap.values()],
      made,
    };
  });

  // The heads of a map's items from the one at from on, as many as go in a part; next: where the next part begins.
  orca.panels.handle("items.read", async (input) => {
    const { made, from = 0 } = input ?? {};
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
  orca.panels.handle("talk.read", async (input) => {
    const { session, item, at } = input ?? {};
    const talk = await ask("/api/talk?session=" + encodeURIComponent(String(session ?? "")), await options());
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
  orca.panels.handle("trace.read", async (input) => {
    const { project, item, start, end } = input ?? {};
    const query = new URLSearchParams({ project: String(project ?? ""), item: String(item ?? ""), start: String(start ?? 0), end: String(end ?? 1e9) });
    return ask("/api/trace?" + query, await options());
  });

  // The basket is the one the Context Flow screen keeps: what is picked here is there too, and the other way.
  const basket = async (reach) => (await ask("/api/basket", reach)).pieces;
  orca.panels.handle("basket.read", async () => basket(await options()));
  orca.panels.handle("basket.add", async (input) => {
    const { piece, where } = input ?? {};
    const reach = await options();
    const kept = await basket(reach);
    if (piece && !kept.some((one) => one.itemId === piece.itemId && one.start === piece.start && one.end === piece.end && !one.summary)) {
      kept.push({ id: Math.random().toString(36).slice(2, 10), at: Date.now(), sessionId: piece.sessionId, itemId: piece.itemId, start: piece.start, end: piece.end, text: piece.text, kind: piece.kind, where });
      await tell("/api/basket", { pieces: kept }, reach);
    }
    return kept;
  });
  orca.panels.handle("basket.remove", async (input) => {
    const { id } = input ?? {};
    const reach = await options();
    const kept = (await basket(reach)).filter((one) => one.id !== id);
    await tell("/api/basket", { pieces: kept }, reach);
    return kept;
  });
  // Set kept pieces to go with the next thing said to a session, wherever it is said.
  orca.panels.handle("queue", async (input) => {
    const { project, session, ids = [] } = input ?? {};
    const reach = await options();
    const picked = (await basket(reach)).filter((one) => ids.includes(one.id));
    const wire = picked.map((one) => ({ sessionId: one.sessionId, itemId: one.itemId, start: one.start, end: one.end, ...(one.summary ? { summary: one.summary } : {}), ...(one.where?.project && one.where.project !== project ? { project: one.where.project } : {}) }));
    return tell("/api/queue", { project, session, pieces: wire }, reach);
  });
  orca.panels.handle("queue.cancel", async (input) => {
    const { session, id } = input ?? {};
    return tell("/api/queue/cancel", { session, id }, await options());
  });

  // The Orca terminal that runs a session: in the focused workspace first, then in any other.
  const terminalOf = async (session) => {
    const here = await call("agents.list").then((got) => got.agents.find((one) => one.sessionId === session && one.terminalId), () => null);
    if (here) return here.terminalId;
    for (const row of (await call("workspace.list")).workspaces) {
      const there = await call("agents.list", { workspaceId: row.id }).then((got) => got.agents.find((one) => one.sessionId === session && one.terminalId), () => null);
      if (there) return there.terminalId;
    }
    return null;
  };
  orca.panels.handle("focus", async (input) => {
    const { session, workspaceId } = input ?? {};
    const terminal = await terminalOf(String(session ?? ""));
    if (terminal) return call("terminal.focus", { terminalId: terminal });
    if (workspaceId) {
      await call("workspace.open", { workspaceId: String(workspaceId) });
      return { focused: false, openedWorkspace: true, note: "해당 프로젝트 작업 공간으로 이동했습니다" };
    }
    return { focused: false, note: "이 세션을 돌리는 Orca 터미널이 없습니다" };
  });
  orca.panels.handle("workspace.open", async (input) => {
    const { workspaceId } = input ?? {};
    if (!workspaceId) throw Object.assign(new Error("작업 공간 id가 없습니다"), { code: "invalid_params" });
    return call("workspace.open", { workspaceId: String(workspaceId) });
  });
  orca.panels.handle("session.resume", async (input) => {
    const { session, workspaceId, client } = input ?? {};
    const existing = await terminalOf(String(session ?? ""));
    if (existing) {
      const done = await call("terminal.focus", { terminalId: existing });
      return { resumed: true, started: false, terminalId: existing, focused: Boolean(done.focused) };
    }
    const agent = RESUME_AGENT[String(client ?? "")];
    if (!agent) return { resumed: false, note: "이 클라이언트 세션은 Orca 터미널에서 바로 재개할 수 없습니다" };
    if (!workspaceId) return { resumed: false, note: "이 세션이 속한 Orca 작업 공간을 찾지 못했습니다" };
    await call("workspace.open", { workspaceId: String(workspaceId) });
    const started = await call("agent.resume", { workspaceId: String(workspaceId), agent, sessionId: String(session) });
    const done = started?.terminalId
      ? await call("terminal.focus", { terminalId: started.terminalId }).catch(() => ({ focused: false }))
      : { focused: false };
    changed();
    return { resumed: true, started: Boolean(started?.started), terminalId: started?.terminalId ?? null, focused: Boolean(done.focused) };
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
  orca.events.on("workspace.created", () => changed());
  orca.events.on("workspace.removed", () => changed());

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
