// Pure workspace, multi-project snapshot shaping, CLI resume command builder, and API helpers
// for the Context Flow VS Code / Cursor extension.
import { ask, flowUrl, mapUrl, projectOf, tell, Unanswered } from "./context-flow.mjs";

const MOST = 30;
const MAX_MULTI = 48;
const PART = 600_000;
const RESUME_CLI = {
  claude: "claude",
  codex: "codex",
  gemini: "gemini",
  agy: "agy",
};

const bytesOf = (value) => Buffer.byteLength(JSON.stringify(value));

export const shellQuote = (value) => "'" + String(value ?? "").replace(/'/g, "'\\''") + "'";

/** Safe POSIX command to resume (or start) a CLI session inside its working folder. */
export function resumeCliOf(session) {
  const cwd = String(session?.cwd ?? "").replace(/[\r\n\x00-\x1f\x7f]/g, "");
  const id = String(session?.id ?? "").replace(/[\r\n\x00-\x1f\x7f]/g, "");
  const client = String(session?.client ?? "");
  let command = null;
  if (client === "claude" && id) command = "claude --resume " + shellQuote(id);
  else if (client === "codex" && id) command = "codex resume " + shellQuote(id);
  else if (client === "gemini" && id) command = "gemini --resume " + shellQuote(id);
  else if (client === "agy") command = "agy";
  return { command, cwd, resumable: Boolean(command) };
}

/** The web hub of the server (every project at work on one screen), opened on a session when one is given. */
export const hubUrlOf = (base = flowUrl(), session = "") =>
  flowUrl(base) + "/?projects=active" + (session ? "&session=" + encodeURIComponent(String(session)) : "");

const AGENT_PROGRAMS = {
  claude: "claude",
  "@anthropic-ai/claude-code": "claude",
  codex: "codex",
  "@openai/codex": "codex",
  gemini: "gemini",
  "@google/gemini-cli": "gemini",
  agy: "agy",
};
const unquote = (word) => {
  const raw = String(word ?? "");
  if (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2) return raw.slice(1, -1).replace(/'\\''/g, "'");
  if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) return raw.slice(1, -1).replace(/\\(["\\])/g, "$1");
  return raw;
};

/** The coding-agent CLI a terminal's command line starts, and the session it names when it resumes one by id:
 *  { client, session } or null. Read from what VS Code's shell integration saw typed (or sent) in a terminal.
 *  Leading variable assignments, env and npx/bunx/pnpx are passed over; a path to the program is read by its name. */
export function agentCommandOf(commandLine) {
  const words = String(commandLine ?? "").trim().split(/\s+/).filter(Boolean);
  let at = 0;
  const assignment = (word) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(word ?? "");
  while (assignment(words[at])) at += 1;
  if (words[at] === "env") {
    at += 1;
    while (assignment(words[at]) || /^-/.test(words[at] ?? "")) at += 1;
  }
  if (["npx", "bunx", "pnpx"].includes(words[at])) {
    at += 1;
    while (/^-/.test(words[at] ?? "")) at += 1;
  }
  const program = unquote(words[at]).replace(/@latest$/, "");
  const client = AGENT_PROGRAMS[program] ?? AGENT_PROGRAMS[program.split("/").pop()];
  if (!client) return null;
  const rest = words.slice(at + 1).map(unquote);
  const after = (...flags) => {
    for (let i = 0; i < rest.length; i += 1) {
      const word = rest[i];
      if (flags.includes(word)) {
        const next = rest[i + 1] ?? "";
        return next && !next.startsWith("-") ? next : null;
      }
      for (const flag of flags) {
        if (word.startsWith(flag + "=")) {
          const value = unquote(word.slice(flag.length + 1));
          return value && !value.startsWith("-") ? value : null;
        }
      }
    }
    return null;
  };
  let session = null;
  if (client === "claude") session = after("--resume", "-r", "--session-id");
  else if (client === "codex") session = rest[0] === "resume" && rest[1] && !rest[1].startsWith("-") ? rest[1] : null;
  else if (client === "gemini") session = after("--resume", "-r");
  return { client, session };
}

const underPath = (child, parent) => {
  if (!child || !parent) return false;
  const a = String(child).replace(/\/+$/, "");
  const b = String(parent).replace(/\/+$/, "");
  return a === b || a.startsWith(b + "/");
};
const samePath = (one, other) => Boolean(one && other) && String(one).replace(/\/+$/, "") === String(other).replace(/\/+$/, "");

const urgencyOf = (activity, needs, openInEditor) => {
  if (activity === "running" && needs) return 0;
  if (activity === "waiting") return 1;
  if (activity === "running") return 2;
  if (openInEditor) return 3;
  return 4;
};

function buildOwnerOf(snapSessions) {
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
}

/** Which open terminal each session runs in: session id -> { index, name }. A terminal goes to one session at most.
 *  terminals: { index, name, cwd, client?, since?, session? }, where client and since come from the command VS Code's
 *  shell integration saw start in it (and not end yet), and session from the id that command resumed, or from this
 *  extension having resumed the session there. Tried in turn, each with what is left:
 *   1. the terminal names the session: it resumed it by id, or its name holds the id's first 8 characters;
 *   2. the terminal's name holds the start of the session's title;
 *   3. the terminal runs the session's CLI in the session's folder: of that CLI's sessions there, the first begun once
 *      the command started, or else the one that wrote last (a CLI resumed from its own list);
 *   4. (no shell integration) a terminal in the folder named for the CLI ("claude"), or one this extension opened
 *      ("CF: …") while the session is the only one at work there. The latest sessions are given theirs first. */
export function matchTerminals(sessions = [], terminals = []) {
  const found = new Map();
  const taken = new Set();
  const live = sessions.filter((one) => one.activity !== "archived");
  const latestFirst = [...live].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  const give = (session, term) => {
    found.set(session.id, { index: term.index, name: term.name });
    taken.add(term.index);
  };
  const free = (test) => terminals.find((term) => !taken.has(term.index) && test(term));
  const nameOf = (term) => String(term?.name ?? "").toLowerCase();

  for (const session of latestFirst) {
    const id = String(session.id).toLowerCase();
    const term = free((one) => one.session === session.id) ?? (id.length >= 8 ? free((one) => nameOf(one).includes(id.slice(0, 8))) : undefined);
    if (term) give(session, term);
  }
  // Shell integration saw the CLI start in the session's folder: match sessions begun after the command first, then fall back.
  const running = terminals.filter((term) => term.client && !taken.has(term.index)).sort((a, b) => (a.since ?? 0) - (b.since ?? 0));
  const runningFallback = [];
  for (const term of running) {
    const theirs = live.filter((one) => !found.has(one.id) && one.client === term.client && samePath(one.cwd, term.cwd));
    if (!theirs.length) continue;
    const begun = term.since
      ? theirs.filter((one) => (one.startedAt ?? 0) >= term.since - 10_000).sort((a, b) => Math.abs((a.startedAt ?? 0) - term.since) - Math.abs((b.startedAt ?? 0) - term.since))
      : [];
    if (begun[0]) give(begun[0], term);
    else runningFallback.push(term);
  }
  for (const term of runningFallback) {
    if (taken.has(term.index)) continue;
    const theirs = live.filter((one) => !found.has(one.id) && one.client === term.client && samePath(one.cwd, term.cwd));
    if (theirs.length) give(theirs.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0], term);
  }
  // By what the client calls the session (given: the person has a name of their own for it on the screen, and title is
  // that one), and only then by that name, which a terminal opened from here has: a name made up for one session does
  // not take the terminal of another that is really called so.
  for (const called of [(one) => one.given ?? one.title, (one) => (one.given ? one.title : "")]) {
    for (const session of latestFirst) {
      if (found.has(session.id)) continue;
      const title = String(called(session) ?? "").toLowerCase().slice(0, 18);
      const term = title.length >= 4
        ? free((one) => nameOf(one).includes(title) && (!one.client || one.client === session.client) && (!one.cwd || !session.cwd || underPath(one.cwd, session.cwd)))
        : undefined;
      if (term) give(session, term);
    }
  }
  for (const session of latestFirst) {
    if (found.has(session.id)) continue;
    const client = String(session.client ?? "").toLowerCase();
    const clientWord = client ? new RegExp("(^|[^a-z0-9])" + client.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "([^a-z0-9]|$)") : null;
    const atWork = live.filter((one) => samePath(one.cwd, session.cwd) && (one.activity === "running" || one.activity === "waiting"));
    const term = free((one) => !one.client && one.cwd && underPath(one.cwd, session.cwd || "") && (
      (clientWord && clientWord.test(nameOf(one)))
      || (atWork.length === 1 && atWork[0].id === session.id && nameOf(one).startsWith("cf:"))
    ));
    if (term) give(session, term);
  }
  return found;
}

/** Read and shape the single or multi-project Context Flow map across open VS Code workspace folders. */
export async function readMultiMap({ folders = [], focusedPath = "", scope = "all", base = flowUrl(), terminals = [], headsCache = new Map() } = {}) {
  const uniqueFolders = [...new Set(folders.filter(Boolean))];
  const primaryFolder = focusedPath || uniqueFolders[0] || "";
  if (!uniqueFolders.length) {
    return { folder: "", projects: [], note: "VS Code / Cursor에서 작업 폴더를 먼저 열어 주세요" };
  }
  const reach = { base: flowUrl(base) };
  const resolved = await Promise.allSettled(
    uniqueFolders.map(async (folder) => ({ folder, project: await projectOf(folder, reach) }))
  );

  const byProject = new Map();
  let folderUnanswered = null;
  for (const entry of resolved) {
    if (entry.status === "rejected") {
      if (entry.reason instanceof Unanswered) {
        if (!folderUnanswered) folderUnanswered = entry.reason;
        continue;
      }
      throw entry.reason;
    }
    const { folder, project } = entry.value;
    if (!project) continue;
    const prev = byProject.get(project.id) ?? { project, folders: [], focused: false };
    prev.folders.push(folder);
    if (focusedPath && underPath(focusedPath, folder)) prev.focused = true;
    byProject.set(project.id, prev);
  }

  if (!byProject.size) {
    if (folderUnanswered) return { folder: primaryFolder, note: folderUnanswered.message, away: true };
    return { folder: primaryFolder, note: "이 작업 공간에 Context Flow 프로젝트가 아직 없습니다" };
  }

  const allGroups = [...byProject.values()];
  if (!allGroups.some((g) => g.focused)) allGroups[0].focused = true;
  const focusedGroup = allGroups.find((g) => g.focused) ?? allGroups[0];
  const targetGroups = scope === "focused" ? [focusedGroup] : allGroups;

  const snapped = await Promise.allSettled(
    targetGroups.map(async (group) => ({
      ...group,
      snap: await ask("/api/snapshot?project=" + encodeURIComponent(group.project.id), reach),
    }))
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

  const multi = loaded.length > 1;
  const perProject = multi ? Math.max(6, Math.floor(42 / loaded.length)) : MOST;
  const picked = [];
  const seenSession = new Set();
  const topsOf = (group) => group.snap.sessions.filter((one) => one.activity !== "archived" && one.origin !== "subagent" && one.origin !== "side");
  // a terminal runs one session, whichever project it is of: matched across every project at once
  const terminalOf = matchTerminals([...new Map(loaded.flatMap(topsOf).map((one) => [one.id, one])).values()], terminals);

  for (const group of loaded) {
    const staleSet = new Set();
    for (const c of group.snap.conclusions ?? []) {
      if (!c.replacedBy && Array.isArray(c.old)) {
        for (const sid of c.old) staleSet.add(sid);
      }
    }
    const projTops = topsOf(group);
    const candidates = projTops
      .filter((one) => !seenSession.has(one.id))
      .map((one) => {
        const term = terminalOf.get(one.id) ?? null;
        // a session at work with no terminal here runs somewhere else (another terminal app, Orca): resuming it here
        // would run it twice, so it is offered on the web hub instead
        const resumable = Boolean(!term && RESUME_CLI[one.client] && one.activity !== "running");
        const quietRaw = one.activity === "running" && !one.needs
          ? Math.max(0, Math.floor(((group.snap.madeAt ?? Date.now()) - one.updatedAt) / 60_000))
          : 0;
        return {
          raw: one,
          urgency: urgencyOf(one.activity, one.needs ?? null, Boolean(term)),
          shape: {
            id: one.id,
            title: one.title,
            client: one.client,
            activity: one.activity,
            needs: one.needs ?? null,
            quietMinutes: quietRaw >= 2 ? quietRaw : 0,
            staleConclusion: staleSet.has(one.id),
            startedAt: one.startedAt,
            updatedAt: one.updatedAt,
            counts: one.counts,
            cwd: one.cwd,
            folder: one.cwd || group.folders[0] || primaryFolder,
            terminalIndex: term?.index ?? null,
            terminalName: term?.name ?? null,
            projectId: group.project.id,
            projectName: group.project.name,
            resumable,
            web: !term && !resumable,
          },
        };
      });

    candidates.sort((a, b) => (multi ? a.urgency - b.urgency || b.shape.updatedAt - a.shape.updatedAt : b.shape.updatedAt - a.shape.updatedAt));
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

    for (const one of group.snap.items ?? []) {
      if (multi && !seenEveryone.has(one.sessionId)) continue;
      if (seenHeads.has(one.id)) continue;
      seenHeads.add(one.id);
      allHeads.push({ id: one.id, sessionId: one.sessionId, turnId: one.turnId, kind: one.kind, at: one.at, label: one.label, size: one.size, ...(one.final ? { final: true } : {}), ...(one.path ? { path: one.path } : {}) });
    }
  }

  const made = loaded.map((one) => one.project.id + "@" + one.snap.madeAt).join(",");
  headsCache.set(made, allHeads);
  if (headsCache.size > 2) headsCache.delete(headsCache.keys().next().value);

  const primary = loaded.find((one) => one.focused) ?? loaded[0];
  const projectsInfo = loaded.map((one) => {
    const mine = sessions.filter((s) => s.projectId === one.project.id);
    return {
      id: one.project.id,
      name: one.project.name,
      folder: one.folders[0] ?? "",
      focused: one.focused,
      urgentCount: mine.filter((s) => (s.activity === "running" && s.needs) || s.activity === "waiting").length,
      runningCount: mine.filter((s) => s.activity === "running" && !s.needs).length,
      url: mapUrl(one.project.id, reach.base),
    };
  });
  const webIds = scope === "all" && projectsInfo.length > 1 ? projectsInfo.slice(0, 6).map((p) => p.id).join(",") : primary.project.id;

  return {
    scope,
    folder: primary.focused ? primaryFolder : (primary.folders[0] ?? primaryFolder),
    project: { id: primary.project.id, name: primary.project.name },
    projects: projectsInfo,
    url: reach.base + "/?project=" + webIds.split(",").map(encodeURIComponent).join(","),
    hubUrl: hubUrlOf(reach.base),
    sessions,
    links: [...linkMap.values()],
    waiting: [...waitMap.values()],
    overlaps: [...overlapMap.values()],
    hooks,
    everyone,
    ways: [...wayMap.values()],
    made,
  };
}

export function readItems({ headsCache, made, from = 0 }) {
  const all = headsCache.get(made);
  if (!all) throw Object.assign(new Error("지도를 다시 읽어 주세요"), { code: "stale" });
  const items = [];
  let bytes = 0;
  for (let at = from; at < all.length; at += 1) {
    bytes += bytesOf(all[at]);
    if (bytes > PART && items.length) return { items, next: at };
    items.push(all[at]);
  }
  return { items, next: null };
}

export async function readTalk({ session, item, at, base = flowUrl() }) {
  const talk = await ask("/api/talk?session=" + encodeURIComponent(String(session ?? "")), { base: flowUrl(base) });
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
}

export const readTrace = ({ project, item, start = 0, end = 1e9, base = flowUrl() }) => {
  const q = new URLSearchParams({ project: String(project ?? ""), item: String(item ?? ""), start: String(start), end: String(end) });
  return ask("/api/trace?" + q, { base: flowUrl(base) });
};

export const readBasket = async (base = flowUrl()) => (await ask("/api/basket", { base: flowUrl(base) })).pieces;

export async function addBasket({ piece, where, base = flowUrl() }) {
  const reach = { base: flowUrl(base) };
  const kept = await readBasket(reach.base);
  if (piece && !kept.some((one) => one.itemId === piece.itemId && one.start === piece.start && one.end === piece.end && !one.summary)) {
    kept.push({ id: Math.random().toString(36).slice(2, 10), at: Date.now(), sessionId: piece.sessionId, itemId: piece.itemId, start: piece.start, end: piece.end, text: piece.text, kind: piece.kind, where });
    await tell("/api/basket", { pieces: kept }, reach);
  }
  return kept;
}

export async function removeBasket({ id, base = flowUrl() }) {
  const reach = { base: flowUrl(base) };
  const kept = (await readBasket(reach.base)).filter((one) => one.id !== id);
  await tell("/api/basket", { pieces: kept }, reach);
  return kept;
}

export async function queueToSession({ project, session, ids = [], base = flowUrl() }) {
  const reach = { base: flowUrl(base) };
  const picked = (await readBasket(reach.base)).filter((one) => ids.includes(one.id));
  const wire = picked.map((one) => ({
    sessionId: one.sessionId,
    itemId: one.itemId,
    start: one.start,
    end: one.end,
    ...(one.summary ? { summary: one.summary } : {}),
    ...(one.where?.project && one.where.project !== project ? { project: one.where.project } : {}),
  }));
  return tell("/api/queue", { project, session, pieces: wire }, reach);
}

export const cancelQueue = ({ session, id, base = flowUrl() }) => tell("/api/queue/cancel", { session, id }, { base: flowUrl(base) });
