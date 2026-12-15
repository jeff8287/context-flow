// 2D multi-project Context Flow graph map, drawn by the Orca sidebar panel and the VS Code / Cursor graph tab.
// integrations/sync.mjs copies this file into both (orca/panel/graph.js, vscode/panel/graph.js): change it here.
// Lays out sessions grouped by project zone (linked/shared components, untied urgency grid),
// draws recorded/read/paste/waiting arrows and file-overlap ties with clickable hit targets,
// explicit per-card action buttons ([↗ 터미널] / [▶ 열기] / [↗ 폴더] in Orca / [↗ 웹] in VS Code), and smooth pan/zoom.
import { CLIENT } from "./web/words.js";

const NS = "http://www.w3.org/2000/svg";
const W = 174; // session node width
const H = 58; // session node height
const GX = 68; // horizontal gap between linked columns (room for arrows & file pills)
const GY = 18; // vertical gap between linked rows
const GAP = 10; // grid gap for untied nodes
const CGAP = 24; // gap between linked components / untied section
const ZP = 14; // inner padding of a project zone
const ZHEAD = 26; // project zone header height
const ZX = 24; // horizontal gap between zones
const ZY = 20; // vertical gap between zones

const SHAPE = { codex: "●", claude: "■", gemini: "◆", antigravity: "▲", agy: "▼", orca: "⬡" };
const SHORT_CLIENT = { codex: "Codex", claude: "Claude", gemini: "Gemini", antigravity: "Antigravity", agy: "agy", orca: "Orca" };
const KIND_LABEL = {
  recorded: "기록된 전달",
  read: "파일 읽음",
  paste: "붙여넣은 흔적(찾아낸 것)",
  waiting: "걸어 둔 조각",
  overlap: "같은 파일 수정",
};

const el = (tag, attrs = {}, parent = null) => {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  parent?.append(node);
  return node;
};

/** Convert an orthogonal/polyline list of [x, y] points into a smooth SVG path with rounded corners. */
function roundedPath(pts, r = 10) {
  if (pts.length < 2) return "";
  let d = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 1; i < pts.length - 1; i += 1) {
    const [px, py] = pts[i - 1];
    const [cx, cy] = pts[i];
    const [nx, ny] = pts[i + 1];
    const d1 = Math.hypot(cx - px, cy - py);
    const d2 = Math.hypot(nx - cx, ny - cy);
    if (d1 < 1 || d2 < 1) continue;
    const rad = Math.min(r, d1 / 2, d2 / 2);
    const sx = cx - ((cx - px) / d1) * rad;
    const sy = cy - ((cy - py) / d1) * rad;
    const ex = cx + ((nx - cx) / d2) * rad;
    const ey = cy + ((ny - cy) / d2) * rad;
    d += ` L${sx.toFixed(1)} ${sy.toFixed(1)} Q${cx.toFixed(1)} ${cy.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`;
  }
  const last = pts[pts.length - 1];
  return d + ` L${last[0].toFixed(1)} ${last[1].toFixed(1)}`;
}

const charCols = (ch) => {
  const code = ch.codePointAt(0);
  return (code >= 0x1100 && code <= 0x115f) || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xff00 && code <= 0xff60) ? 2 : 1;
};

const cutCols = (text, maxCols) => {
  let used = 0;
  let out = "";
  for (const ch of String(text || "").replace(/\s+/g, " ").trim()) {
    const w = charCols(ch);
    if (used + w > maxCols - 1) return out + "…";
    out += ch;
    used += w;
  }
  return out;
};

const colsWidth = (text) => [...String(text || "")].reduce((sum, ch) => sum + charCols(ch), 0);

/** Clean raw session titles (strip XML wrappers like <pasted_content> and surrounding quotes). */
export function cleanTitle(raw) {
  let text = String(raw ?? "");
  text = text.replace(/<\/?(?:pasted_content|context-piece)\b[^>]*>/gi, " ");
  text = text.replace(/\s+/g, " ").trim();
  text = text.replace(/^["']+/, "").replace(/["']+$/, "").trim();
  return text || "(제목 없음)";
}

const urgencyOf = (session) => {
  if (session.activity === "running" && session.needs) return 0;
  if (session.activity === "waiting") return 1;
  if (session.activity === "running") return 2;
  if (session.terminal || session.terminalName || session.chat) return 3;
  return 4;
};

/** Stable project zone ordering shared between the 2D graph and the top project jump strip.
 *  Does NOT sort by meta.focused so clicking across projects never reshuffles the graph layout. */
export function orderProjects(projects = [], sessions = []) {
  const projMeta = new Map(projects.map((p) => [p.id, p]));
  const byProject = new Map();
  for (const s of sessions) {
    const pid = s.projectId || projects[0]?.id || "default";
    const list = byProject.get(pid) ?? [];
    list.push(s);
    byProject.set(pid, list);
  }
  const zones = [...byProject.entries()].map(([pid, list]) => {
    const meta = projMeta.get(pid) ?? {
      id: pid,
      name: list[0]?.projectName || "Project",
      focused: false,
      workspaceId: list[0]?.workspaceId ?? null,
    };
    const needsCount = list.filter((s) => (s.activity === "running" && s.needs) || s.activity === "waiting").length;
    const runningCount = list.filter((s) => s.activity === "running").length;
    const openCount = list.filter((s) => s.terminal || s.terminalName || s.chat).length;
    const latest = Math.max(...list.map((s) => s.updatedAt ?? 0));
    return { pid, meta, list, needsCount, runningCount, openCount, latest };
  });
  zones.sort((a, b) =>
    Number(b.needsCount > 0) - Number(a.needsCount > 0)
    || Number(b.runningCount > 0) - Number(a.runningCount > 0)
    || Number(b.openCount > 0) - Number(a.openCount > 0)
    || b.latest - a.latest
    || String(a.meta.name || "").localeCompare(String(b.meta.name || ""))
  );
  return zones;
}

/** Compute 2D positions for a single project's sessions and its bounding box. */
function layoutProject(sessions, edges, overlaps, zoneMaxW) {
  const spots = new Map();
  if (!sessions.length) return { spots, w: W, h: H };
  const ids = new Set(sessions.map((s) => s.id));
  const localEdges = edges.filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to);
  const localOverlaps = overlaps.filter((ov) => ids.has(ov.a) && ids.has(ov.b) && ov.a !== ov.b);

  // Union-find connected components (context flows + shared file overlaps)
  const parent = new Map(sessions.map((s) => [s.id, s.id]));
  const find = (id) => {
    let cur = id;
    while (parent.get(cur) !== cur) cur = parent.get(cur);
    return cur;
  };
  for (const e of localEdges) parent.set(find(e.from), find(e.to));
  for (const ov of localOverlaps) parent.set(find(ov.a), find(ov.b));

  const groups = new Map();
  for (const s of sessions) {
    const root = find(s.id);
    const list = groups.get(root) ?? [];
    list.push(s);
    groups.set(root, list);
  }

  const tied = [];
  const alone = [];
  for (const group of groups.values()) {
    if (group.length > 1) tied.push(group);
    else alone.push(group[0]);
  }

  const groupUrgency = (g) => Math.min(...g.map(urgencyOf));
  const groupLatest = (g) => Math.max(...g.map((s) => s.updatedAt));
  tied.sort((a, b) => groupUrgency(a) - groupUrgency(b) || groupLatest(b) - groupLatest(a));
  alone.sort((a, b) => urgencyOf(a) - urgencyOf(b) || b.updatedAt - a.updatedAt);

  const aloneUrgent = alone.some((s) => urgencyOf(s) <= 2);
  const tiedUrgent = tied.some((g) => groupUrgency(g) <= 2);
  const aloneFirst = alone.length > 0 && aloneUrgent && !tiedUrgent;

  let curY = 0;
  let maxX = 0;

  const placeAlone = () => {
    if (!alone.length) return;
    const cols = Math.max(2, Math.min(3, Math.floor((zoneMaxW + GAP) / (W + GAP))));
    alone.forEach((s, idx) => {
      const c = idx % cols;
      const r = Math.floor(idx / cols);
      const x = c * (W + GAP);
      const y = curY + r * (H + GAP);
      spots.set(s.id, { x, y });
      maxX = Math.max(maxX, x + W);
    });
    const rows = Math.ceil(alone.length / cols);
    curY += rows * H + (rows - 1) * GAP + CGAP;
  };

  const placeTied = () => {
    if (!tied.length) return;
    let rowX = 0;
    let rowH = 0;
    for (const group of tied) {
      const gIds = new Set(group.map((s) => s.id));
      const mine = localEdges.filter((e) => gIds.has(e.from) && gIds.has(e.to));

      // Break cycles keeping earliest/recorded edges first (waiting last, read after recorded)
      const rankKind = (k) => (k === "recorded" ? 0 : k === "paste" ? 1 : k === "read" ? 2 : 3);
      const dag = [];
      const reaches = (from, to, seen = new Set()) => {
        if (from === to) return true;
        seen.add(from);
        return dag.some((e) => e.from === from && !seen.has(e.to) && reaches(e.to, to, seen));
      };
      const sortedEdges = [...mine].sort((a, b) => rankKind(a.kind) - rankKind(b.kind));
      for (const e of sortedEdges) {
        if (!reaches(e.to, e.from)) dag.push(e);
      }

      const depth = new Map(group.map((s) => [s.id, 0]));
      for (let pass = 0; pass < group.length; pass += 1) {
        let moved = false;
        for (const e of dag) {
          if (depth.get(e.to) < depth.get(e.from) + 1) {
            depth.set(e.to, depth.get(e.from) + 1);
            moved = true;
          }
        }
        if (!moved) break;
      }

      // Sessions tied only by file overlap stand right under their partner in the same column
      const inFlow = new Set(mine.flatMap((e) => [e.from, e.to]));
      const under = new Map();
      for (const ov of localOverlaps) {
        if (!gIds.has(ov.a) || !gIds.has(ov.b)) continue;
        if (!inFlow.has(ov.a) && inFlow.has(ov.b) && !under.has(ov.a)) {
          under.set(ov.a, ov.b);
          depth.set(ov.a, depth.get(ov.b) ?? 0);
        } else if (!inFlow.has(ov.b) && inFlow.has(ov.a) && !under.has(ov.b)) {
          under.set(ov.b, ov.a);
          depth.set(ov.b, depth.get(ov.a) ?? 0);
        }
      }

      const byCol = new Map();
      for (const s of [...group].sort((a, b) => a.startedAt - b.startedAt)) {
        if (under.has(s.id)) continue;
        const d = depth.get(s.id) ?? 0;
        const list = byCol.get(d) ?? [];
        list.push(s);
        byCol.set(d, list);
      }
      const cols = [...byCol.keys()].sort((a, b) => a - b);
      const rowIndex = new Map();
      for (const c of cols) {
        const list = byCol.get(c);
        if (c > 0) {
          const pull = (id) => {
            const parents = dag.filter((e) => e.to === id).map((e) => rowIndex.get(e.from)).filter((v) => v !== undefined);
            return parents.length ? parents.reduce((a, b) => a + b, 0) / parents.length : Infinity;
          };
          list.sort((a, b) => pull(a.id) - pull(b.id) || urgencyOf(a) - urgencyOf(b));
        }
        list.forEach((s, idx) => rowIndex.set(s.id, idx));
      }

      const byId = new Map(group.map((s) => [s.id, s]));
      for (const [id, partner] of under) {
        const list = byCol.get(depth.get(partner) ?? 0);
        const s = byId.get(id);
        if (!list || !s) continue;
        const idx = list.findIndex((x) => x.id === partner);
        list.splice(idx >= 0 ? idx + 1 : list.length, 0, s);
      }

      const tallest = Math.max(...cols.map((c) => byCol.get(c).length));
      const compW = cols.length * W + (cols.length - 1) * GX;
      const compH = tallest * H + (tallest - 1) * GY;

      if (rowX > 0 && rowX + compW > Math.max(zoneMaxW, compW)) {
        curY += rowH + CGAP;
        rowX = 0;
        rowH = 0;
      }

      cols.forEach((c, ci) => {
        const list = byCol.get(c);
        const colH = list.length * H + (list.length - 1) * GY;
        list.forEach((s, ri) => {
          const x = rowX + ci * (W + GX);
          const y = curY + (compH - colH) / 2 + ri * (H + GY);
          spots.set(s.id, { x, y });
          maxX = Math.max(maxX, x + W);
        });
      });

      rowX += compW + CGAP;
      rowH = Math.max(rowH, compH);
    }
    if (rowH > 0) curY += rowH + CGAP;
  };

  if (aloneFirst) {
    placeAlone();
    placeTied();
  } else {
    placeTied();
    placeAlone();
  }

  return { spots, w: Math.max(W, maxX), h: Math.max(H, curY - CGAP) };
}

/** The button on a card. A session carries what its host can do with it: a terminal it runs in (Orca's terminal id, or
 *  the name of a VS Code terminal), a CLI to resume, an Orca workspace to open, or (VS Code) only the web hub. */
function actionFor(session, openingSid) {
  if (session.terminal || session.terminalName) return { label: "↗ 터미널", cls: "term" };
  if (!session.chat && session.resumable) {
    return { label: openingSid === session.id ? "여는 중…" : "▶ 열기", cls: "resume" };
  }
  if (session.chat || session.workspaceId) return { label: "↗ 폴더", cls: "chat" };
  if (session.web) return { label: "↗ 웹", cls: "chat" };
  return null;
}

const ACTION_WIDTH = { "↗ 터미널": 56, "여는 중…": 54, "↗ 웹": 38 };

/** Create an interactive 2D graph controller mounted inside box (containing svg). */
export function createGraph(box, svg, callbacks) {
  let tx = 12;
  let ty = 12;
  let scale = 1;
  let bounds = { x: 0, y: 0, w: 320, h: 200 };
  let zoneFrames = new Map(); // projectId -> { x, y, w, h }
  let zoneMetaMap = new Map(); // projectId -> zone meta
  let sessionMap = new Map(); // sessionId -> session object
  let edgeDataMap = new Map(); // ekey -> grouped edge or overlap descriptor
  let lastWorldSpots = new Map(); // sessionId -> { x, y }
  let world = null;
  let initialized = false;
  let lastScopeKey = "";
  let lastViewW = 0;

  // Pointer tracking (never capture on pointerdown so clicks always resolve reliably)
  let downState = null;
  let lastCanvasTapAt = 0;
  let hoveredSid = null;

  const clearHover = () => {
    if (world) {
      world.classList.remove("focus-hover");
      world.querySelectorAll(".lit").forEach((elNode) => elNode.classList.remove("lit"));
    }
    if (hoveredSid !== null) {
      hoveredSid = null;
      callbacks.onHover?.(null);
    }
  };

  const applyTransform = () => {
    if (world) world.setAttribute("transform", `translate(${tx.toFixed(1)} ${ty.toFixed(1)}) scale(${scale.toFixed(4)})`);
    callbacks.onZoomChange?.(Math.round(scale * 100));
  };

  const fit = () => {
    const rect = box.getBoundingClientRect();
    const vw = Math.max(200, rect.width || 320);
    const vh = Math.max(180, rect.height || 360);
    const pad = 14;
    const kx = (vw - pad * 2) / Math.max(1, bounds.w);
    const ky = (vh - pad * 2) / Math.max(1, bounds.h);
    const fitBoth = Math.min(kx, ky);
    scale = Math.max(0.35, Math.min(1.04, fitBoth < 0.68 ? Math.min(kx, 0.96) : fitBoth));
    tx = (vw - bounds.w * scale) / 2 - bounds.x * scale;
    ty = fitBoth < 0.68 ? pad - bounds.y * scale : (vh - bounds.h * scale) / 2 - bounds.y * scale;
    applyTransform();
  };

  const focusProject = (projectId) => {
    const f = zoneFrames.get(projectId);
    if (!f) return;
    const rect = box.getBoundingClientRect();
    const vw = Math.max(200, rect.width || 320);
    const vh = Math.max(180, rect.height || 360);
    const pad = 16;
    const kx = (vw - pad * 2) / Math.max(1, f.w);
    const ky = (vh - pad * 2) / Math.max(1, f.h);
    scale = Math.max(0.45, Math.min(1.06, Math.min(kx, ky)));
    tx = (vw - f.w * scale) / 2 - f.x * scale;
    ty = pad - f.y * scale;
    applyTransform();
  };

  const ensureVisible = (sessionId) => {
    const spot = lastWorldSpots.get(sessionId);
    if (!spot) return;
    const rect = box.getBoundingClientRect();
    const vw = rect.width;
    const vh = rect.height;
    if (!vw || !vh) return;
    const pad = 14;
    const sx = tx + spot.x * scale;
    const sy = ty + spot.y * scale;
    const sw = W * scale;
    const sh = H * scale;
    let dx = 0;
    let dy = 0;
    if (sw > vw - pad * 2) dx = (vw - sw) / 2 - sx;
    else if (sx < pad) dx = pad - sx;
    else if (sx + sw > vw - pad) dx = vw - pad - (sx + sw);
    if (sh > vh - pad * 2) dy = (vh - sh) / 2 - sy;
    else if (sy < pad) dy = pad - sy;
    else if (sy + sh > vh - pad) dy = vh - pad - (sy + sh);
    if (dx || dy) {
      tx += dx;
      ty += dy;
      applyTransform();
    }
  };

  const zoomAt = (factor, cx, cy) => {
    const next = Math.max(0.3, Math.min(2.2, scale * factor));
    const ratio = next / scale;
    tx = cx - (cx - tx) * ratio;
    ty = cy - (cy - ty) * ratio;
    scale = next;
    applyTransform();
  };

  const zoomBy = (factor) => {
    const rect = box.getBoundingClientRect();
    zoomAt(factor, (rect.width || 320) / 2, (rect.height || 300) / 2);
  };

  svg.addEventListener("wheel", (event) => {
    event.preventDefault();
    const rect = svg.getBoundingClientRect();
    const cx = event.clientX - rect.left;
    const cy = event.clientY - rect.top;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? (box.clientHeight || 360) : 1;
    const dx = event.deltaX * unit;
    const dy = event.deltaY * unit;

    if (event.shiftKey || (!event.ctrlKey && !event.altKey && !event.metaKey && Math.abs(dx) > Math.abs(dy) * 1.35)) {
      tx -= dx || dy;
      ty -= event.shiftKey && !dx ? 0 : dy;
      applyTransform();
      return;
    }

    const rate = event.ctrlKey ? 0.0075 : 0.0014;
    const step = Math.max(-0.11, Math.min(0.11, -dy * rate));
    zoomAt(Math.exp(step), cx, cy);
  }, { passive: false });

  svg.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    downState = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: tx,
      originY: ty,
      moved: 0,
      captured: false,
      target: event.target,
    };
  });

  svg.addEventListener("pointermove", (event) => {
    if (!downState || event.pointerId !== downState.pointerId) return;
    const dx = event.clientX - downState.startX;
    const dy = event.clientY - downState.startY;
    downState.moved = Math.max(downState.moved, Math.hypot(dx, dy));
    if (downState.moved < 5) return;
    if (!downState.captured) {
      downState.captured = true;
      box.classList.add("panning");
      try { svg.setPointerCapture?.(downState.pointerId); } catch { /* synthetic pointer */ }
      clearHover();
    }
    tx = downState.originX + dx;
    ty = downState.originY + dy;
    applyTransform();
  });

  const finishPointer = (event, canceled) => {
    if (!downState || event.pointerId !== downState.pointerId) return;
    const st = downState;
    downState = null;
    if (st.captured) {
      try { svg.releasePointerCapture?.(st.pointerId); } catch { /* not captured */ }
      box.classList.remove("panning");
    }
    if (canceled || st.moved >= 5) return;

    const targetEl = st.target instanceof Element ? st.target : st.target?.parentElement;

    // 1. Explicit card action button ([↗ 터미널] / [▶ 열기] / [↗ 폴더])
    const actEl = targetEl?.closest?.(".g-node-act[data-sid]");
    if (actEl) {
      const sid = actEl.getAttribute("data-sid");
      const session = sid ? sessionMap.get(sid) : null;
      if (session) callbacks.onAction?.(session);
      return;
    }

    // 2. Session card body -> preview in #detail
    const nodeEl = targetEl?.closest?.(".g-node[data-sid]");
    if (nodeEl) {
      const sid = nodeEl.getAttribute("data-sid");
      const session = sid ? sessionMap.get(sid) : null;
      if (session) callbacks.onSelect?.(session);
      return;
    }

    // 3. Edge or file overlap line -> highlight source/target items in #detail
    const edgeEl = targetEl?.closest?.(".g-edge-group[data-ekey]");
    if (edgeEl) {
      const ekey = edgeEl.getAttribute("data-ekey");
      const edgeObj = ekey ? edgeDataMap.get(ekey) : null;
      if (edgeObj) callbacks.onSelectEdge?.(edgeObj);
      return;
    }

    // 4. Project zone header -> open project workspace
    const zoneEl = targetEl?.closest?.(".g-zone-head[data-pid]");
    if (zoneEl) {
      const pid = zoneEl.getAttribute("data-pid");
      const meta = pid ? zoneMetaMap.get(pid) : null;
      if (meta) callbacks.onOpenProject?.(meta);
      return;
    }

    // 5. Empty canvas double-tap -> fit graph
    const now = Date.now();
    if (now - lastCanvasTapAt < 320) {
      lastCanvasTapAt = 0;
      fit();
    } else {
      lastCanvasTapAt = now;
    }
  };

  svg.addEventListener("pointerup", (event) => finishPointer(event, false));
  svg.addEventListener("pointercancel", (event) => finishPointer(event, true));
  svg.addEventListener("pointerleave", () => clearHover());

  const setSelected = (chosen = null, onWay = new Set(), selectedEdgeKey = null) => {
    if (!world) return;
    for (const nodeEl of world.querySelectorAll(".g-node[data-sid]")) {
      const sid = nodeEl.getAttribute("data-sid");
      nodeEl.classList.toggle("on", sid === chosen);
      nodeEl.classList.toggle("way", Boolean(sid && onWay.has(sid)));
    }
    for (const edgeGroup of world.querySelectorAll(".g-edge-group[data-ekey]")) {
      const ekey = edgeGroup.getAttribute("data-ekey");
      const from = edgeGroup.getAttribute("data-from");
      const to = edgeGroup.getAttribute("data-to");
      const hi = Boolean(from === chosen || to === chosen || (onWay.has(from) && onWay.has(to)));
      edgeGroup.classList.toggle("selected", Boolean(selectedEdgeKey && ekey === selectedEdgeKey));
      const path = edgeGroup.querySelector(".g-edge");
      if (path) path.classList.toggle("hi", hi);
    }
  };

  const render = ({
    projects = [],
    sessions = [],
    links = [],
    waiting = [],
    overlaps = [],
    chosen = null,
    selectedEdgeKey = null,
    openingSid = null,
    onWay = new Set(),
    colour,
    stateOf,
    scopeKey = "",
  }) => {
    clearHover();
    svg.textContent = "";
    sessionMap = new Map(sessions.map((s) => [s.id, s]));
    edgeDataMap = new Map();

    // Marker definitions for edge arrowheads
    const defs = el("defs", {}, svg);
    for (const [kind, cls] of [
      ["recorded", "g-arrow-recorded"],
      ["read", "g-arrow-read"],
      ["paste", "g-arrow-paste"],
      ["waiting", "g-arrow-waiting"],
      ["cross", "g-arrow-cross"],
    ]) {
      const m = el("marker", { id: "arrow-" + kind, viewBox: "0 0 8 8", refX: 7, refY: 4, markerWidth: 6.5, markerHeight: 6.5, orient: "auto-start-reverse" }, defs);
      el("path", { d: "M1 1 L7 4 L1 7 z", class: cls }, m);
    }

    world = el("g", { class: "g-world" }, svg);
    if (!sessions.length) {
      el("text", { x: 16, y: 28, class: "g-empty" }, world).textContent = "표시할 세션이 없습니다";
      bounds = { x: 0, y: 0, w: 260, h: 80 };
      lastWorldSpots = new Map();
      zoneFrames = new Map();
      zoneMetaMap = new Map();
      applyTransform();
      return;
    }

    const shownIds = new Set(sessions.map((s) => s.id));
    const edgeMap = new Map();
    const putEdge = (from, to, kind, linkObj, filePath) => {
      if (!shownIds.has(from) || !shownIds.has(to) || from === to) return;
      const ekey = `${from}>${to}>${kind}`;
      const prev = edgeMap.get(ekey) ?? { ekey, type: "link", from, to, kind, items: [], files: [], texts: [] };
      if (linkObj) {
        prev.items.push(linkObj);
        if (linkObj.excerpt) prev.texts.push(linkObj.excerpt);
      }
      if (filePath) {
        const name = String(filePath).split("/").pop() || String(filePath);
        if (name && !prev.files.includes(name)) prev.files.push(name);
      }
      edgeMap.set(ekey, prev);
    };
    for (const l of links) {
      const k = l.grade === "read" || l.kind === "read" ? "read" : l.grade === "paste" || l.kind === "paste" ? "paste" : "recorded";
      putEdge(l.from, l.to, k, l, l.path);
    }
    for (const w of waiting) putEdge(w.from, w.to, "waiting", w, null);
    const edges = [...edgeMap.values()];

    const validOverlaps = [];
    const seenOv = new Set();
    for (const ov of overlaps) {
      if (!shownIds.has(ov.a) || !shownIds.has(ov.b) || ov.a === ov.b) continue;
      const [a, b] = ov.a < ov.b ? [ov.a, ov.b] : [ov.b, ov.a];
      const ekey = `${a}<>${b}<>overlap`;
      if (seenOv.has(ekey)) continue;
      seenOv.add(ekey);
      validOverlaps.push({ ekey, type: "overlap", from: a, to: b, kind: "overlap", ...ov });
    }

    const projectZones = orderProjects(projects, sessions);
    zoneMetaMap = new Map(projectZones.map((z) => [z.pid, z.meta]));

    const viewW = Math.max(300, box.getBoundingClientRect().width || 340);
    const zoneMaxW = Math.max(2 * W + GAP, Math.min(3 * W + 2 * GAP, viewW - 2 * ZP - 24));
    const laidZones = projectZones.map((zone) => {
      const laid = layoutProject(zone.list, edges, validOverlaps, zoneMaxW);
      return { zone, laid, fw: laid.w + 2 * ZP, fh: laid.h + ZHEAD + 2 * ZP };
    });
    const rowLimit = Math.max(viewW, ...laidZones.map((item) => item.fw));

    const placedSpots = new Map(); // sessionId -> { x, y, pid }
    const frames = [];
    let zx = 0;
    let zy = 0;
    let rowTall = 0;

    for (const { zone, laid, fw, fh } of laidZones) {
      if (zx > 0 && zx + fw > rowLimit) {
        zy += rowTall + ZY;
        zx = 0;
        rowTall = 0;
      }
      const ox = zx + ZP;
      const oy = zy + ZHEAD + ZP;
      for (const [sid, spot] of laid.spots) {
        placedSpots.set(sid, { x: ox + spot.x, y: oy + spot.y, pid: zone.pid });
      }
      frames.push({ ...zone, x: zx, y: zy, w: fw, h: fh });
      zx += fw + ZX;
      rowTall = Math.max(rowTall, fh);
    }

    const maxZoneRight = Math.max(...frames.map((f) => f.x + f.w));
    const totalH = Math.max(...frames.map((f) => f.y + f.h));
    const hasCross = edges.some((e) => {
      const a = placedSpots.get(e.from);
      const b = placedSpots.get(e.to);
      return a && b && a.pid !== b.pid;
    });
    const totalW = maxZoneRight + (hasCross ? 36 : 0);
    zoneFrames = new Map(frames.map((f) => [f.pid, { x: f.x, y: f.y, w: f.w, h: f.h }]));
    lastWorldSpots = new Map([...placedSpots].map(([sid, p]) => [sid, { x: p.x, y: p.y }]));

    const zonesLayer = el("g", { class: "g-zones" }, world);
    const edgesLayer = el("g", { class: "g-edges" }, world);
    const nodesLayer = el("g", { class: "g-nodes" }, world);

    // 1. Project frames
    for (const f of frames) {
      const g = el("g", { class: "g-zone" + (f.meta.focused ? " focused" : "") + (f.needsCount ? " urgent" : "") }, zonesLayer);
      el("rect", { x: f.x, y: f.y, width: f.w, height: f.h, rx: 10, class: "g-zone-bg" }, g);

      const head = el("g", { class: "g-zone-head", "data-pid": f.pid }, g);
      el("rect", { x: f.x, y: f.y, width: f.w, height: ZHEAD, rx: 10, class: "g-zone-head-hit" }, head);
      el("title", {}, head).textContent = f.meta.name + (f.meta.folder ? "\n" + f.meta.folder : "") + "\n누르면 이 프로젝트 작업 공간으로 이동합니다";

      const titleText = el("text", { x: f.x + 11, y: f.y + 17, class: "g-zone-title" }, head);
      titleText.textContent = cutCols(f.meta.name, 26) + (f.meta.focused ? " · 현재" : "");

      const rightLabel = f.needsCount ? `응답 필요 ${f.needsCount}` : `${f.list.length}개`;
      const stat = el("text", { x: f.x + f.w - 10, y: f.y + 17, "text-anchor": "end", class: "g-zone-stat" + (f.needsCount ? " urgent" : "") }, head);
      stat.textContent = rightLabel;
    }

    // 2. Edges & File Overlaps
    const frameByPid = new Map(frames.map((f) => [f.pid, f]));
    const allPlaced = [...placedSpots.values()];
    let crossIndex = 0;
    let minX = 0;

    const addEdgePill = (group, mx, my, label, cls) => {
      const txt = cutCols(label, 14);
      const pw = Math.max(30, colsWidth(txt) * 5.8 + 10);
      el("rect", { x: mx - pw / 2, y: my - 7.5, width: pw, height: 15, rx: 4, class: "g-edge-pill " + cls }, group);
      const t = el("text", { x: mx, y: my + 3, "text-anchor": "middle", class: "g-edge-pill-text " + cls }, group);
      t.textContent = txt;
    };

    for (const e of edges) {
      const a = placedSpots.get(e.from);
      const b = placedSpots.get(e.to);
      if (!a || !b) continue;
      edgeDataMap.set(e.ekey, e);

      const cross = a.pid !== b.pid;
      const hi = e.from === chosen || e.to === chosen || (onWay.has(e.from) && onWay.has(e.to));
      let d;
      let labelPt = null;
      const ax = a.x + W / 2;
      const ay = a.y + H / 2;
      const bx = b.x + W / 2;
      const by = b.y + H / 2;

      if (cross) {
        const chX = maxZoneRight + 14 + (crossIndex % 4) * 9;
        const aFrame = frameByPid.get(a.pid);
        const bFrame = frameByPid.get(b.pid);
        const aBlockedRight = allPlaced.some((p) => p.x > a.x + W * 0.5 && Math.abs(p.y - a.y) < H);
        const bBlockedRight = allPlaced.some((p) => p.x > b.x + W * 0.5 && Math.abs(p.y - b.y) < H);
        const bBlockedLeft = allPlaced.some((p) => p.x < b.x - W * 0.5 && Math.abs(p.y - b.y) < H);
        const pts = [];
        if (!aBlockedRight) {
          pts.push([a.x + W, ay], [chX, ay]);
        } else {
          const exitY = (aFrame ? aFrame.y + aFrame.h : a.y + H) + 8 + (crossIndex % 3) * 3;
          pts.push([ax, a.y + H], [ax, exitY], [chX, exitY]);
        }
        if (!bBlockedRight) {
          pts.push([chX, by], [b.x + W, by]);
        } else if (!bBlockedLeft) {
          const enterY = (bFrame ? bFrame.y : b.y) - 9 - (crossIndex % 3) * 3;
          const leftX = (bFrame ? bFrame.x : b.x) - 10 - (crossIndex % 3) * 6;
          minX = Math.min(minX, leftX - 6);
          pts.push([chX, enterY], [leftX, enterY], [leftX, by], [b.x, by]);
        } else {
          const enterY = (bFrame ? bFrame.y + bFrame.h : b.y + H) + 9 + (crossIndex % 3) * 3;
          const entryX = b.x + W - 22;
          pts.push([chX, enterY], [entryX, enterY], [entryX, b.y + H]);
        }
        crossIndex += 1;
        d = roundedPath(pts, 10);
      } else if (b.x > a.x + W * 0.5) {
        const sx = a.x + W;
        const sy = ay;
        const tx2 = b.x;
        const ty2 = by;
        const bend = Math.max(20, (tx2 - sx) * 0.48);
        d = `M${sx} ${sy} C${sx + bend} ${sy}, ${tx2 - bend} ${ty2}, ${tx2} ${ty2}`;
        labelPt = [(sx + tx2) / 2, (sy + ty2) / 2];
      } else if (a.x > b.x + W * 0.5) {
        const sx = ax;
        const sy = a.y;
        const tx2 = bx;
        const ty2 = b.y;
        const arch = Math.min(sy, ty2) - 24;
        d = `M${sx} ${sy} C${sx} ${arch}, ${tx2} ${arch}, ${tx2} ${ty2}`;
        labelPt = [(sx + tx2) / 2, arch + 4];
      } else {
        const sx = a.x + W;
        const sy = ay;
        const tx2 = b.x + W;
        const ty2 = by;
        const outX = Math.max(sx, tx2) + 22;
        d = `M${sx} ${sy} C${outX} ${sy}, ${outX} ${ty2}, ${tx2} ${ty2}`;
        labelPt = [outX - 4, (sy + ty2) / 2];
      }

      const group = el("g", {
        "data-ekey": e.ekey,
        "data-from": e.from,
        "data-to": e.to,
        class: `g-edge-group${selectedEdgeKey === e.ekey ? " selected" : ""}`,
      }, edgesLayer);

      el("path", { d, class: "g-edge-hit" }, group);
      const markerId = cross ? "arrow-cross" : "arrow-" + e.kind;
      el("path", {
        d,
        class: `g-edge ${e.kind}${cross ? " cross" : ""}${hi ? " hi" : ""}`,
        "marker-end": `url(#${markerId})`,
      }, group);

      if (e.kind === "read" && labelPt && e.files.length) {
        const lbl = e.files.length === 1 ? e.files[0] : `읽음 ${e.files.length}`;
        addEdgePill(group, labelPt[0], labelPt[1], lbl, "read");
      }

      const tipDesc = e.kind === "read" && e.files.length ? e.files.join(", ") : e.texts[0] || "";
      el("title", {}, group).textContent = (cross ? "[프로젝트 간] " : "") + KIND_LABEL[e.kind] + (tipDesc ? ": " + tipDesc : "") + "\n클릭 → 보낸·받은 자리 원문 보기";
    }

    // File overlaps (short dotted lines WITHOUT arrowheads; amber warning pill when edited concurrently)
    const placedList = Array.from(placedSpots.values());
    for (const ov of validOverlaps) {
      const a = placedSpots.get(ov.from);
      const b = placedSpots.get(ov.to);
      if (!a || !b) continue;
      edgeDataMap.set(ov.ekey, ov);

      const isNow = ov.nowFiles.length > 0;
      const hi = ov.from === chosen || ov.to === chosen;
      let d;
      let mx;
      let my;

      if (Math.abs(a.x - b.x) < W * 0.5) {
        // Same column: connect bottom/top center cleanly when adjacent, else curve along left side
        const top = a.y < b.y ? a : b;
        const bot = a.y < b.y ? b : a;
        if (bot.y - (top.y + H) <= GY + 8) {
          const x = top.x + W / 2;
          d = `M${x} ${top.y + H} L${x} ${bot.y}`;
          mx = x;
          my = (top.y + H + bot.y) / 2;
        } else {
          const sx = top.x;
          const sy = top.y + H / 2;
          const tx2 = bot.x;
          const ty2 = bot.y + H / 2;
          const outX = Math.min(sx, tx2) - 18;
          d = `M${sx} ${sy} C${outX} ${sy}, ${outX} ${ty2}, ${tx2} ${ty2}`;
          mx = outX + 4;
          my = (sy + ty2) / 2;
        }
      } else if (Math.abs(a.y - b.y) < H * 0.5) {
        const left = a.x < b.x ? a : b;
        const right = a.x < b.x ? b : a;
        if (right.x - (left.x + W) <= GX + 10) {
          const sx = left.x + W;
          const sy = left.y + H / 2;
          const tx2 = right.x;
          const ty2 = right.y + H / 2;
          d = `M${sx} ${sy} L${tx2} ${ty2}`;
          mx = (sx + tx2) / 2;
          my = (sy + ty2) / 2;
        } else {
          // Skipped middle column on same row: arch below row so middle card never hides pill
          const ax = left.x + W / 2;
          const bx = right.x + W / 2;
          const archY = Math.max(left.y, right.y) + H + 11;
          const r = 6;
          d = `M${ax} ${left.y + H} L${ax} ${archY - r} Q${ax} ${archY} ${ax + r} ${archY} L${bx - r} ${archY} Q${bx} ${archY} ${bx} ${archY - r} L${bx} ${right.y + H}`;
          mx = (ax + bx) / 2;
          my = archY;
        }
      } else {
        // Cross-row, cross-column: clean rounded elbow above bottom row so it stays off row pills
        const top = a.y < b.y ? a : b;
        const bot = a.y < b.y ? b : a;
        const fromLeft = top.x < bot.x;
        const sx = fromLeft ? top.x + W : top.x;
        const sy = top.y + H / 2;
        const bx = bot.x + W / 2;
        const topBlocked = placedList.some(
          (p) =>
            p !== top &&
            p !== bot &&
            Math.abs(p.y - top.y) < H * 0.5 &&
            (fromLeft ? p.x < bx && p.x + W > sx : p.x + W > bx && p.x < sx)
        );
        if (!topBlocked && bot.y - sy > 12 && Math.abs(bx - sx) > 12) {
          const r = 10;
          d = fromLeft
            ? `M${sx} ${sy} L${bx - r} ${sy} Q${bx} ${sy} ${bx} ${sy + r} L${bx} ${bot.y}`
            : `M${sx} ${sy} L${bx + r} ${sy} Q${bx} ${sy} ${bx} ${sy + r} L${bx} ${bot.y}`;
          mx = (sx + bx) / 2;
          my = sy;
        } else {
          const ax = top.x + W / 2;
          const gutY = top.y + H + Math.round(GY / 2);
          const dir = ax < bx ? 1 : -1;
          const r = 5;
          d = `M${ax} ${top.y + H} L${ax} ${gutY - r} Q${ax} ${gutY} ${ax + dir * r} ${gutY} L${bx - dir * r} ${gutY} Q${bx} ${gutY} ${bx} ${gutY + r} L${bx} ${bot.y}`;
          mx = (ax + bx) / 2;
          my = gutY;
        }
      }

      const group = el("g", {
        "data-ekey": ov.ekey,
        "data-from": ov.from,
        "data-to": ov.to,
        class: `g-edge-group${selectedEdgeKey === ov.ekey ? " selected" : ""}`,
      }, edgesLayer);
      el("path", { d, class: "g-edge-hit" }, group);
      el("path", { d, class: `g-edge overlap${isNow ? " now" : ""}${hi ? " hi" : ""}` }, group);

      const mainFile = isNow ? ov.nowFiles[0] : ov.files[0];
      if (mainFile) {
        const pillText = isNow ? `⚠ ${mainFile}` : ov.files.length > 1 ? `${mainFile} +${ov.files.length - 1}` : mainFile;
        addEdgePill(group, mx, my, pillText, isNow ? "overlap now" : "overlap");
      }

      el("title", {}, group).textContent = `${isNow ? "⚠ 지금 함께 수정 중" : "같은 파일 수정"}: ${ov.files.join(", ")}\n클릭 → 각 세션 변경 자리 보기`;
    }

    bounds = { x: minX, y: 0, w: totalW - minX, h: totalH };

    // 3. Session node cards
    for (const s of sessions) {
      const spot = placedSpots.get(s.id);
      if (!spot) continue;
      const [said, tone] = stateOf(s);
      const isSelected = s.id === chosen;
      const isWay = onWay.has(s.id);
      const c = colour(s.id);

      const g = el("g", {
        "data-sid": s.id,
        class: `g-node ${tone}${isSelected ? " on" : ""}${isWay ? " way" : ""}`,
        transform: `translate(${spot.x} ${spot.y})`,
      }, nodesLayer);
      g.style.setProperty("--c", c);

      el("rect", { x: 0, y: 0, width: W, height: H, rx: 7, class: "g-card" }, g);
      el("rect", { x: 0.75, y: 0.75, width: 3.5, height: H - 1.5, rx: 2, class: "g-bar" }, g);

      if (tone === "blocked") {
        el("circle", { cx: 14, cy: 17, r: 6.2, class: "g-pulse" }, g);
      }
      el("circle", { cx: 14, cy: 17, r: 3.6, class: "g-dot " + tone }, g);

      const titleCols = s.staleConclusion ? 14 : 21;
      const title = el("text", { x: 23, y: 20.5, class: "g-title" }, g);
      title.textContent = cutCols(cleanTitle(s.title), titleCols);

      if (s.staleConclusion) {
        el("rect", { x: W - 40, y: 8, width: 34, height: 14, rx: 4, class: "g-stale-pill" }, g);
        const st = el("text", { x: W - 23, y: 18, "text-anchor": "middle", class: "g-stale-text" }, g);
        st.textContent = "!결론";
      }

      const act = actionFor(s, openingSid);
      const subMax = act ? (act.label.length >= 5 ? 21 : 22) : 27;
      const sub = el("text", { x: 11, y: 41.5, class: "g-sub " + tone }, g);
      sub.textContent = cutCols(`${SHAPE[s.client] ?? "•"} ${SHORT_CLIENT[s.client] ?? CLIENT[s.client] ?? s.client} · ${said}`, subMax);

      if (act) {
        const bw = ACTION_WIDTH[act.label] ?? 46;
        const bx = W - bw - 6;
        const ag = el("g", { class: `g-node-act ${act.cls}`, "data-sid": s.id }, g);
        el("rect", { x: bx, y: 29, width: bw, height: 21, rx: 5, class: "g-act-bg" }, ag);
        const bt = el("text", { x: bx + bw / 2, y: 42.5, "text-anchor": "middle", class: "g-act-text" }, ag);
        bt.textContent = act.label;
      }

      g.addEventListener("pointerenter", () => {
        if (downState?.captured) return;
        hoveredSid = s.id;
        const litIds = new Set([s.id]);
        let hasIncident = false;
        for (const edgeGroup of edgesLayer.querySelectorAll(".g-edge-group[data-from]")) {
          const from = edgeGroup.getAttribute("data-from");
          const to = edgeGroup.getAttribute("data-to");
          if (from === s.id || to === s.id) {
            hasIncident = true;
            edgeGroup.classList.add("lit");
            if (from) litIds.add(from);
            if (to) litIds.add(to);
          } else {
            edgeGroup.classList.remove("lit");
          }
        }
        if (hasIncident) {
          world.classList.add("focus-hover");
          for (const nodeEl of nodesLayer.querySelectorAll(".g-node[data-sid]")) {
            nodeEl.classList.toggle("lit", litIds.has(nodeEl.getAttribute("data-sid")));
          }
        } else {
          world.classList.remove("focus-hover");
          nodesLayer.querySelectorAll(".g-node.lit").forEach((elNode) => elNode.classList.remove("lit"));
        }
        callbacks.onHover?.(s);
      });

      g.addEventListener("pointerleave", () => {
        if (hoveredSid === s.id) clearHover();
      });
    }

    const widthChanged = Math.abs(viewW - lastViewW) > 12;
    lastViewW = viewW;
    if (!initialized || scopeKey !== lastScopeKey || widthChanged) {
      initialized = true;
      lastScopeKey = scopeKey;
      fit();
      if (chosen && widthChanged) ensureVisible(chosen);
    } else {
      applyTransform();
    }
  };

  return { render, setSelected, fit, zoomBy, focusProject, ensureVisible };
}
