// Zero-dependency, XSS-safe, offline Mermaid-to-SVG renderer supporting flowchart/graph, sequenceDiagram,
// stateDiagram(-v2), and pie charts. Uses CSS custom properties for automatic light/dark theme harmony.

export type MermaidKind = "flowchart" | "sequence" | "state" | "pie";

export type MermaidResult =
  | { ok: true; kind: MermaidKind; svg: string; width: number; height: number }
  | { ok: false; reason: string };

const escXml = (s: string): string =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

function hashId(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return "mmd-" + (h >>> 0).toString(36);
}

function splitLabelLines(raw: string): string[] {
  const cleaned = raw
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/\\n/g, "\n")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line, i, arr) => line.length > 0 || (arr.length === 1 && i === 0));
  return cleaned.length ? cleaned : [""];
}

function lineWidthPx(line: string): number {
  let w = 0;
  for (let i = 0; i < line.length; i += 1) {
    const code = line.charCodeAt(i);
    if (code > 0x1100) w += 13;
    else if (code >= 65 && code <= 90) w += 8.2;
    else w += 7.3;
  }
  return w;
}

function measureLines(lines: string[], fontSize = 12.5): { w: number; h: number } {
  const scale = fontSize / 12.5;
  const maxW = Math.max(18, ...lines.map((l) => lineWidthPx(l) * scale));
  return { w: Math.ceil(maxW), h: Math.ceil(lines.length * fontSize * 1.38) };
}

function renderMultilineText(
  lines: string[],
  cx: number,
  cy: number,
  cls: string,
  lineHeight = 16.5,
): string {
  if (lines.length === 1) {
    return `<text class="${cls}" x="${cx.toFixed(1)}" y="${cy.toFixed(1)}">${escXml(lines[0])}</text>`;
  }
  const startY = cy - ((lines.length - 1) * lineHeight) / 2;
  return (
    `<text class="${cls}" x="${cx.toFixed(1)}" y="${startY.toFixed(1)}">` +
    lines
      .map((line, idx) => `<tspan x="${cx.toFixed(1)}"${idx === 0 ? "" : ` dy="${lineHeight}"`}>${escXml(line)}</tspan>`)
      .join("") +
    "</text>"
  );
}

const SVG_STYLES = `
  .cf-mmd text { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
  .cf-mmd .m-node { fill: var(--surface, #ffffff); stroke: var(--edge-strong, #cbd5e1); stroke-width: 1.5; }
  .cf-mmd .m-node.accent { fill: color-mix(in srgb, var(--c, #2563eb) 10%, var(--surface, #ffffff)); stroke: color-mix(in srgb, var(--c, #2563eb) 55%, var(--edge-strong, #94a3b8)); }
  .cf-mmd .m-node.start { fill: var(--ink, #0f172a); stroke: none; }
  .cf-mmd .m-node.end-outer { fill: none; stroke: var(--ink, #0f172a); stroke-width: 2; }
  .cf-mmd .m-node.end-inner { fill: var(--ink, #0f172a); stroke: none; }
  .cf-mmd .m-sg { fill: color-mix(in srgb, var(--side, #f4f6f9) 82%, transparent); stroke: var(--edge-strong, #cbd5e1); stroke-width: 1.2; stroke-dasharray: 5 4; }
  .cf-mmd .m-sg-title { fill: var(--muted, #475569); font-size: 11px; font-weight: 700; dominant-baseline: middle; }
  .cf-mmd .m-edge { fill: none; stroke: var(--muted, #64748b); stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
  .cf-mmd .m-edge.thick { stroke: var(--ink, #0f172a); stroke-width: 2.5; }
  .cf-mmd .m-edge.dotted { stroke-dasharray: 5 4; }
  .cf-mmd .m-txt { fill: var(--ink, #0f172a); font-size: 12.5px; font-weight: 600; text-anchor: middle; dominant-baseline: central; }
  .cf-mmd .m-edge-txt { fill: var(--muted, #475569); font-size: 11px; font-weight: 600; text-anchor: middle; dominant-baseline: central; }
  .cf-mmd .m-pill { fill: var(--surface, #ffffff); stroke: var(--edge, #e2e8f0); stroke-width: 1; }
  .cf-mmd .m-note { fill: color-mix(in srgb, #eab308 13%, var(--surface, #ffffff)); stroke: color-mix(in srgb, #eab308 45%, var(--edge-strong, #cbd5e1)); stroke-width: 1.2; }
  .cf-mmd .m-life { stroke: var(--edge-strong, #cbd5e1); stroke-width: 1.3; stroke-dasharray: 4 4; }
  .cf-mmd .m-block { fill: none; stroke: var(--edge-strong, #cbd5e1); stroke-width: 1.2; }
  .cf-mmd .m-block-div { stroke: var(--edge-strong, #cbd5e1); stroke-width: 1; stroke-dasharray: 4 3; }
  .cf-mmd .m-block-tag { fill: var(--side, #f1f5f9); stroke: var(--edge-strong, #cbd5e1); stroke-width: 1; }
  .cf-mmd .m-sub { fill: var(--muted, #475569); font-size: 11px; font-weight: 600; dominant-baseline: central; }
  .cf-mmd .m-title { fill: var(--ink, #0f172a); font-size: 13.5px; font-weight: 700; text-anchor: middle; dominant-baseline: central; }
`;

function wrapSvg(prefix: string, width: number, height: number, body: string, extraDefs = ""): string {
  const w = Math.max(120, Math.ceil(width));
  const h = Math.max(80, Math.ceil(height));
  return (
    `<svg class="cf-mmd" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">` +
    `<defs>` +
    `<marker id="${prefix}-arr" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">` +
    `<path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="var(--muted, #64748b)"/>` +
    `</marker>` +
    `<marker id="${prefix}-arr-thick" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">` +
    `<path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="var(--ink, #0f172a)"/>` +
    `</marker>` +
    `<marker id="${prefix}-cross" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="7" markerHeight="7" orient="auto">` +
    `<path d="M 2 2 L 8 8 M 8 2 L 2 8" stroke="var(--muted, #64748b)" stroke-width="1.6" fill="none"/>` +
    `</marker>` +
    extraDefs +
    `</defs>` +
    `<style>${SVG_STYLES}</style>` +
    body +
    `</svg>`
  );
}

// ---------- Graph / Flowchart / State shared layout ----------

type NodeShape = "rect" | "round" | "stadium" | "diamond" | "circle" | "db" | "sub" | "start" | "end";

interface GraphNode {
  id: string;
  label: string;
  shape: NodeShape;
  explicit: boolean;
  subgraph?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rank: number;
  order: number;
}

interface GraphEdge {
  from: string;
  to: string;
  label: string;
  style: "solid" | "dotted" | "thick" | "open";
  bidirectional?: boolean;
}

interface SubgraphBox {
  id: string;
  title: string;
  members: Set<string>;
}

const unquote = (raw: string): string => {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) return s.slice(1, -1);
  return s;
};

function parseNodeToken(raw: string): { id: string; label?: string; shape?: NodeShape } | null {
  const text = raw.trim();
  if (!text) return null;
  const shapes: [RegExp, NodeShape][] = [
    [/^([A-Za-z0-9_.:-]+)\(\[([\s\S]*)\]\)$/, "stadium"],
    [/^([A-Za-z0-9_.:-]+)\[\(([\s\S]*)\)\]$/, "db"],
    [/^([A-Za-z0-9_.:-]+)\[\[([\s\S]*)\]\]$/, "sub"],
    [/^([A-Za-z0-9_.:-]+)\(\(([\s\S]*)\)\)$/, "circle"],
    [/^([A-Za-z0-9_.:-]+)\(([\s\S]*)\)$/, "round"],
    [/^([A-Za-z0-9_.:-]+)\{([\s\S]*)\}$/, "diamond"],
    [/^([A-Za-z0-9_.:-]+)\[([\s\S]*)\]$/, "rect"],
  ];
  for (const [re, shape] of shapes) {
    const m = re.exec(text);
    if (m) return { id: m[1], label: unquote(m[2]), shape };
  }
  const bare = /^([A-Za-z0-9_.:-]+)$/.exec(text);
  return bare ? { id: bare[1] } : null;
}

function splitTopSemicolons(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let depth = 0;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      cur += ch;
      if (ch === "\\" && i + 1 < line.length) {
        cur += line[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === "[" || ch === "(" || ch === "{") {
      depth += 1;
      cur += ch;
    } else if ((ch === "]" || ch === ")" || ch === "}") && depth > 0) {
      depth -= 1;
      cur += ch;
    } else if (ch === ";" && depth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

interface EdgeOpMatch {
  index: number;
  length: number;
  label: string;
  style: GraphEdge["style"];
  bidirectional?: boolean;
}

function findNextEdgeOp(str: string, startAt: number): EdgeOpMatch | null {
  let quote: string | null = null;
  let depth = 0;
  for (let i = startAt; i < str.length; i += 1) {
    const ch = str[i];
    if (quote) {
      if (ch === "\\" && i + 1 < str.length) i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === "[" || ch === "(" || ch === "{") { depth += 1; continue; }
    if ((ch === "]" || ch === ")" || ch === "}") && depth > 0) { depth -= 1; continue; }
    if (depth > 0) continue;

    const tail = str.slice(i);
    const patterns: [RegExp, GraphEdge["style"], boolean?][] = [
      [/^<--+>(?:\|([^|\n]+)\|)?/, "solid", true],
      [/^-\.\s*([^.\n]+?)\s*\.->/, "dotted"],
      [/^==\s*([^=\n]+?)\s*==>/, "thick"],
      [/^--\s+([^-\n]+?)\s+-->/, "solid"],
      [/^--\s+([^-\n]+?)\s+---/, "open"],
      [/^-\.->(?:\|([^|\n]+)\|)?/, "dotted"],
      [/^={2,}>(?:\|([^|\n]+)\|)?/, "thick"],
      [/^-{2,}>(?:\|([^|\n]+)\|)?/, "solid"],
      [/^-{3,}(?:\|([^|\n]+)\|)?/, "open"],
    ];
    for (const [re, style, bidirectional] of patterns) {
      const m = re.exec(tail);
      if (m) {
        return {
          index: i,
          length: m[0].length,
          label: unquote(m[1] ?? ""),
          style,
          bidirectional,
        };
      }
    }
  }
  return null;
}

function renderLayeredGraph(
  kind: "flowchart" | "state",
  dir: "TD" | "TB" | "LR" | "RL" | "BT",
  nodesMap: Map<string, GraphNode>,
  edges: GraphEdge[],
  subgraphs: SubgraphBox[],
  prefix: string,
): MermaidResult {
  const nodes = [...nodesMap.values()];
  if (!nodes.length) return { ok: false, reason: "빈 다이어그램입니다" };

  // Size every node based on its CJK-aware multiline text
  for (const node of nodes) {
    if (node.shape === "start") {
      node.w = 22;
      node.h = 22;
      continue;
    }
    if (node.shape === "end") {
      node.w = 26;
      node.h = 26;
      continue;
    }
    const lines = splitLabelLines(node.label);
    const textBox = measureLines(lines);
    if (node.shape === "diamond") {
      node.w = Math.max(76, textBox.w + 54);
      node.h = Math.max(52, textBox.h + 34);
    } else if (node.shape === "circle") {
      const d = Math.max(46, textBox.w + 26, textBox.h + 24);
      node.w = d;
      node.h = d;
    } else if (node.shape === "db") {
      node.w = Math.max(72, textBox.w + 30);
      node.h = Math.max(44, textBox.h + 26);
    } else {
      node.w = Math.max(64, textBox.w + 28);
      node.h = Math.max(36, textBox.h + 18);
    }
  }

  // Cycle-safe rank assignment
  const outgoing = new Map<string, string[]>();
  const indeg = new Map<string, number>();
  for (const n of nodes) {
    outgoing.set(n.id, []);
    indeg.set(n.id, 0);
  }
  for (const e of edges) {
    if (e.from === e.to) continue;
    outgoing.get(e.from)?.push(e.to);
    indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  }

  const visited = new Set<string>();
  const visiting = new Set<string>();
  const backEdges = new Set<number>();

  const dfs = (id: string) => {
    visited.add(id);
    visiting.add(id);
    for (let i = 0; i < edges.length; i += 1) {
      const e = edges[i];
      if (e.from !== id || e.from === e.to) continue;
      if (visiting.has(e.to)) {
        backEdges.add(i);
      } else if (!visited.has(e.to)) {
        dfs(e.to);
      }
    }
    visiting.delete(id);
  };
  for (const n of nodes) if ((indeg.get(n.id) ?? 0) === 0 && !visited.has(n.id)) dfs(n.id);
  for (const n of nodes) if (!visited.has(n.id)) dfs(n.id);

  // Relax ranks along DAG edges (ignoring detected back-edges)
  for (let pass = 0; pass < nodes.length; pass += 1) {
    let changed = false;
    for (let i = 0; i < edges.length; i += 1) {
      if (backEdges.has(i)) continue;
      const e = edges[i];
      if (e.from === e.to) continue;
      const u = nodesMap.get(e.from);
      const v = nodesMap.get(e.to);
      if (!u || !v) continue;
      if (v.rank < u.rank + 1) {
        v.rank = u.rank + 1;
        changed = true;
      }
    }
    if (!changed) break;
  }

  const maxRank = Math.max(0, ...nodes.map((n) => n.rank));
  const horizontal = dir === "LR" || dir === "RL";
  const reverseRank = dir === "BT" || dir === "RL";
  if (reverseRank) {
    for (const n of nodes) n.rank = maxRank - n.rank;
  }

  const layers = new Map<number, GraphNode[]>();
  for (const n of nodes) {
    const arr = layers.get(n.rank) ?? [];
    arr.push(n);
    layers.set(n.rank, arr);
  }
  for (const arr of layers.values()) arr.sort((a, b) => a.order - b.order);

  const RANK_GAP = horizontal ? 62 : 52;
  const CROSS_GAP = horizontal ? 28 : 30;
  const PAD = 32;

  const rankSize = new Map<number, number>();
  const rankCross = new Map<number, number>();
  let maxCrossSpan = 0;
  for (let r = 0; r <= maxRank; r += 1) {
    const arr = layers.get(r) ?? [];
    const primary = arr.length ? Math.max(...arr.map((n) => (horizontal ? n.w : n.h))) : 40;
    const cross = arr.length
      ? arr.reduce((sum, n) => sum + (horizontal ? n.h : n.w), 0) + Math.max(0, arr.length - 1) * CROSS_GAP
      : 0;
    rankSize.set(r, primary);
    rankCross.set(r, cross);
    if (cross > maxCrossSpan) maxCrossSpan = cross;
  }

  const hasSubgraph = subgraphs.some((s) => s.members.size > 0);
  const topPad = PAD + (hasSubgraph ? 18 : 0);

  let cursor = horizontal ? PAD : topPad;
  for (let r = 0; r <= maxRank; r += 1) {
    const arr = layers.get(r) ?? [];
    const span = rankCross.get(r) ?? 0;
    let crossAt = (horizontal ? topPad : PAD) + (maxCrossSpan - span) / 2;
    const pSize = rankSize.get(r) ?? 40;
    for (const n of arr) {
      if (horizontal) {
        n.x = cursor + pSize / 2;
        n.y = crossAt + n.h / 2;
        crossAt += n.h + CROSS_GAP;
      } else {
        n.x = crossAt + n.w / 2;
        n.y = cursor + pSize / 2;
        crossAt += n.w + CROSS_GAP;
      }
    }
    cursor += pSize + RANK_GAP;
  }

  // Subgraph bounds & SVG shapes
  const sgSvg: string[] = [];
  let minX = Math.min(...nodes.map((n) => n.x - n.w / 2)) - PAD;
  let minY = Math.min(...nodes.map((n) => n.y - n.h / 2)) - PAD;
  let maxX = Math.max(...nodes.map((n) => n.x + n.w / 2)) + PAD;
  let maxY = Math.max(...nodes.map((n) => n.y + n.h / 2)) + PAD;

  const sgBoxes: { x: number; y: number; w: number; h: number; title: string }[] = [];
  for (const sg of subgraphs) {
    const members = [...sg.members].map((id) => nodesMap.get(id)).filter((n): n is GraphNode => Boolean(n));
    if (!members.length) continue;
    const sx = Math.min(...members.map((n) => n.x - n.w / 2)) - 16;
    const sy = Math.min(...members.map((n) => n.y - n.h / 2)) - 28;
    const ex = Math.max(...members.map((n) => n.x + n.w / 2)) + 16;
    const ey = Math.max(...members.map((n) => n.y + n.h / 2)) + 14;
    const w = Math.max(ex - sx, lineWidthPx(sg.title) + 28);
    sgBoxes.push({ x: sx, y: sy, w, h: ey - sy, title: sg.title });
    minX = Math.min(minX, sx - 18);
    minY = Math.min(minY, sy - 18);
    maxX = Math.max(maxX, sx + w + 18);
    maxY = Math.max(maxY, ey + 18);
  }

  const dx = -minX;
  const dy = -minY;
  for (const n of nodes) {
    n.x += dx;
    n.y += dy;
  }
  for (const b of sgBoxes) {
    sgSvg.push(
      `<rect class="m-sg" x="${(b.x + dx).toFixed(1)}" y="${(b.y + dy).toFixed(1)}" width="${b.w.toFixed(1)}" height="${b.h.toFixed(1)}" rx="10"/>` +
      `<text class="m-sg-title" x="${(b.x + dx + 10).toFixed(1)}" y="${(b.y + dy + 13).toFixed(1)}">${escXml(b.title)}</text>`,
    );
  }

  let totalW = maxX - minX;
  let totalH = maxY - minY;

  // Render edges cleanly (supporting self-loops and curved detours for back-edges)
  const edgeSvg: string[] = [];
  edges.forEach((e, idx) => {
    const a = nodesMap.get(e.from);
    const b = nodesMap.get(e.to);
    if (!a || !b) return;
    const cls = "m-edge" + (e.style === "dotted" ? " dotted" : e.style === "thick" ? " thick" : "");
    const markEnd = e.style === "open" ? "" : ` marker-end="url(#${prefix}-${e.style === "thick" ? "arr-thick" : "arr"})"`;
    const markStart = e.bidirectional ? ` marker-start="url(#${prefix}-arr)"` : "";

    let d = "";
    let lx = 0;
    let ly = 0;

    if (a === b) {
      const sx = a.x + a.w / 2;
      const sy = a.y - 6;
      const ex = a.x + a.w / 2;
      const ey = a.y + 8;
      const loop = sx + 44;
      d = `M ${sx} ${sy} C ${loop} ${sy - 26}, ${loop} ${ey + 26}, ${ex} ${ey}`;
      lx = sx + 34;
      ly = a.y;
      totalW = Math.max(totalW, loop + 28);
    } else if (backEdges.has(idx) || (horizontal ? a.x > b.x : a.y > b.y)) {
      if (horizontal) {
        const sx = a.x;
        const sy = a.y + a.h / 2;
        const ex = b.x;
        const ey = b.y + b.h / 2;
        const arcY = Math.max(sy, ey) + 42 + (idx % 3) * 14;
        d = `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${sx.toFixed(1)} ${arcY.toFixed(1)}, ${ex.toFixed(1)} ${arcY.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`;
        lx = (sx + ex) / 2;
        ly = arcY - 8;
        totalH = Math.max(totalH, arcY + 24);
      } else {
        const sx = a.x + a.w / 2;
        const sy = a.y;
        const ex = b.x + b.w / 2;
        const ey = b.y;
        const arcX = Math.max(sx, ex) + 46 + (idx % 3) * 14;
        d = `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${arcX.toFixed(1)} ${sy.toFixed(1)}, ${arcX.toFixed(1)} ${ey.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`;
        lx = arcX - 8;
        ly = (sy + ey) / 2;
        totalW = Math.max(totalW, arcX + 42);
      }
    } else if (horizontal) {
      const sx = a.x + a.w / 2;
      const sy = a.y;
      const ex = b.x - b.w / 2;
      const ey = b.y;
      const mx = (sx + ex) / 2;
      d = `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${mx.toFixed(1)} ${sy.toFixed(1)}, ${mx.toFixed(1)} ${ey.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`;
      lx = mx;
      ly = (sy + ey) / 2;
    } else {
      const sx = a.x;
      const sy = a.y + a.h / 2;
      const ex = b.x;
      const ey = b.y - b.h / 2;
      const my = (sy + ey) / 2;
      d = `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${sx.toFixed(1)} ${my.toFixed(1)}, ${ex.toFixed(1)} ${my.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`;
      lx = (sx + ex) / 2;
      ly = my;
    }

    edgeSvg.push(`<path class="${cls}" d="${d}"${markStart}${markEnd}/>`);
    if (e.label) {
      const lines = splitLabelLines(e.label);
      const box = measureLines(lines, 11);
      const pw = box.w + 12;
      const ph = box.h + 6;
      edgeSvg.push(
        `<rect class="m-pill" x="${(lx - pw / 2).toFixed(1)}" y="${(ly - ph / 2).toFixed(1)}" width="${pw}" height="${ph}" rx="6"/>` +
        renderMultilineText(lines, lx, ly, "m-edge-txt", 14),
      );
      totalW = Math.max(totalW, lx + pw / 2 + 12);
    }
  });

  // Render nodes
  const nodeSvg: string[] = [];
  for (const n of nodes) {
    const x = n.x - n.w / 2;
    const y = n.y - n.h / 2;
    const lines = splitLabelLines(n.label);
    const cls = "m-node" + (n.shape === "round" || n.shape === "stadium" || n.shape === "diamond" ? " accent" : "");
    if (n.shape === "start") {
      nodeSvg.push(`<circle class="m-node start" cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="9"/>`);
      continue;
    }
    if (n.shape === "end") {
      nodeSvg.push(
        `<circle class="m-node end-outer" cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="11"/>` +
        `<circle class="m-node end-inner" cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="6"/>`,
      );
      continue;
    }
    if (n.shape === "diamond") {
      const pts = `${n.x},${y} ${x + n.w},${n.y} ${n.x},${y + n.h} ${x},${n.y}`;
      nodeSvg.push(`<polygon class="${cls}" points="${pts}"/>` + renderMultilineText(lines, n.x, n.y, "m-txt"));
    } else if (n.shape === "circle") {
      nodeSvg.push(`<circle class="${cls}" cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="${(n.w / 2).toFixed(1)}"/>` + renderMultilineText(lines, n.x, n.y, "m-txt"));
    } else if (n.shape === "db") {
      const ry = 7;
      const bodyH = n.h - ry * 2;
      const path = `M ${x} ${y + ry} A ${n.w / 2} ${ry} 0 0 1 ${x + n.w} ${y + ry} L ${x + n.w} ${y + ry + bodyH} A ${n.w / 2} ${ry} 0 0 1 ${x} ${y + ry + bodyH} Z`;
      const lid = `M ${x} ${y + ry} A ${n.w / 2} ${ry} 0 0 0 ${x + n.w} ${y + ry}`;
      nodeSvg.push(`<path class="${cls}" d="${path}"/><path class="${cls}" fill="none" d="${lid}"/>` + renderMultilineText(lines, n.x, n.y + 3, "m-txt"));
    } else if (n.shape === "sub") {
      nodeSvg.push(
        `<rect class="${cls}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${n.w.toFixed(1)}" height="${n.h.toFixed(1)}" rx="6"/>` +
        `<line class="m-edge" x1="${(x + 7).toFixed(1)}" y1="${y.toFixed(1)}" x2="${(x + 7).toFixed(1)}" y2="${(y + n.h).toFixed(1)}"/>` +
        `<line class="m-edge" x1="${(x + n.w - 7).toFixed(1)}" y1="${y.toFixed(1)}" x2="${(x + n.w - 7).toFixed(1)}" y2="${(y + n.h).toFixed(1)}"/>` +
        renderMultilineText(lines, n.x, n.y, "m-txt"),
      );
    } else {
      const rx = n.shape === "stadium" ? n.h / 2 : n.shape === "round" ? 12 : 7;
      nodeSvg.push(
        `<rect class="${cls}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${n.w.toFixed(1)}" height="${n.h.toFixed(1)}" rx="${rx}"/>` +
        renderMultilineText(lines, n.x, n.y, "m-txt"),
      );
    }
  }

  return {
    ok: true,
    kind,
    width: Math.ceil(totalW),
    height: Math.ceil(totalH),
    svg: wrapSvg(prefix, totalW, totalH, sgSvg.join("") + edgeSvg.join("") + nodeSvg.join("")),
  };
}

function renderFlowchart(lines: string[], prefix: string): MermaidResult {
  const head = /^(flowchart|graph)\s*(TD|TB|LR|RL|BT)?\s*$/i.exec(lines[0]);
  if (!head) return { ok: false, reason: "지원하지 않는 flowchart 헤더" };
  let dir = ((head[2] ?? "TD").toUpperCase() as "TD" | "TB" | "LR" | "RL" | "BT");

  const nodes = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];
  const subgraphs: SubgraphBox[] = [];
  const sgStack: SubgraphBox[] = [];
  let order = 0;

  const ensureNode = (spec: { id: string; label?: string; shape?: NodeShape }): GraphNode => {
    let existing = nodes.get(spec.id);
    if (!existing) {
      existing = {
        id: spec.id,
        label: spec.label ?? spec.id,
        shape: spec.shape ?? "rect",
        explicit: Boolean(spec.label || spec.shape),
        x: 0,
        y: 0,
        w: 0,
        h: 0,
        rank: 0,
        order: order++,
      };
      nodes.set(spec.id, existing);
    } else {
      if (spec.label && (!existing.explicit || spec.label !== spec.id)) {
        existing.label = spec.label;
        existing.explicit = true;
      }
      if (spec.shape && (!existing.explicit || spec.shape !== "rect")) {
        existing.shape = spec.shape;
      }
    }
    const activeSg = sgStack[sgStack.length - 1];
    if (activeSg) activeSg.members.add(existing.id);
    return existing;
  };

  for (const rawLine of lines.slice(1)) {
    for (const stmt of splitTopSemicolons(rawLine)) {
      if (/^(?:classDef|class|style|linkStyle|click)\b/i.test(stmt)) continue;
      const dirMatch = /^direction\s+(TD|TB|LR|RL|BT)\b/i.exec(stmt);
      if (dirMatch) {
        if (!sgStack.length) dir = dirMatch[1].toUpperCase() as typeof dir;
        continue;
      }
      if (/^end\b/i.test(stmt)) {
        sgStack.pop();
        continue;
      }
      const sgMatch = /^subgraph\s+(?:([A-Za-z0-9_.-]+)\s*\[([\s\S]+)\]|([\s\S]+))$/i.exec(stmt);
      if (sgMatch) {
        const title = unquote(sgMatch[2] ?? sgMatch[3] ?? sgMatch[1] ?? "그룹");
        const box: SubgraphBox = { id: sgMatch[1] ?? title, title, members: new Set() };
        subgraphs.push(box);
        sgStack.push(box);
        continue;
      }

      // Split chained statements `A & B --> C --> D`
      const parts: { nodes: { id: string; label?: string; shape?: NodeShape }[]; opAfter?: EdgeOpMatch }[] = [];
      let cursor = 0;
      while (cursor < stmt.length) {
        const op = findNextEdgeOp(stmt, cursor);
        const chunk = (op ? stmt.slice(cursor, op.index) : stmt.slice(cursor)).trim();
        const groupNodes: { id: string; label?: string; shape?: NodeShape }[] = [];
        for (const piece of chunk.split(/\s+&\s+/)) {
          const parsed = parseNodeToken(piece);
          if (parsed) groupNodes.push(parsed);
        }
        if (groupNodes.length) parts.push({ nodes: groupNodes, opAfter: op ?? undefined });
        if (!op) break;
        cursor = op.index + op.length;
      }

      if (!parts.length) continue;
      if (parts.length === 1 && !parts[0].opAfter) {
        for (const spec of parts[0].nodes) ensureNode(spec);
        continue;
      }
      for (let i = 0; i + 1 < parts.length; i += 1) {
        const left = parts[i];
        const right = parts[i + 1];
        const op = left.opAfter!;
        for (const ln of left.nodes) {
          ensureNode(ln);
          for (const rn of right.nodes) {
            ensureNode(rn);
            edges.push({
              from: ln.id,
              to: rn.id,
              label: op.label,
              style: op.style,
              bidirectional: op.bidirectional,
            });
          }
        }
      }
    }
  }

  return renderLayeredGraph("flowchart", dir, nodes, edges, subgraphs, prefix);
}

// ---------- Sequence diagram ----------

function renderSequence(lines: string[], prefix: string): MermaidResult {
  interface Participant { id: string; label: string; isActor: boolean }
  interface SeqRow {
    kind: "msg" | "note";
    fromIdx: number;
    toIdx: number;
    label: string;
    dashed?: boolean;
    cross?: boolean;
    placement?: "left" | "right" | "over";
  }
  interface SeqBlock {
    kind: string;
    label: string;
    startRow: number;
    endRow: number;
    dividers: { atRow: number; label: string }[];
  }

  const participants: Participant[] = [];
  const pIndex = new Map<string, number>();
  const rows: SeqRow[] = [];
  const closedBlocks: SeqBlock[] = [];
  const blockStack: SeqBlock[] = [];

  const ensureP = (rawId: string, label?: string, isActor = false): number => {
    const id = rawId.trim();
    const hit = pIndex.get(id);
    if (hit !== undefined) {
      if (label) participants[hit].label = label;
      if (isActor) participants[hit].isActor = true;
      return hit;
    }
    const idx = participants.length;
    participants.push({ id, label: label ?? id, isActor });
    pIndex.set(id, idx);
    return idx;
  };

  for (const raw of lines.slice(1)) {
    const line = raw.trim();
    if (!line || /^(?:autonumber|activate|deactivate|box|end box)\b/i.test(line)) continue;
    const decl = /^(participant|actor)\s+([^\s]+)(?:\s+as\s+([\s\S]+))?$/i.exec(line);
    if (decl) {
      ensureP(decl[2], decl[3] ? unquote(decl[3]) : undefined, decl[1].toLowerCase() === "actor");
      continue;
    }
    const blkStart = /^(alt|opt|loop|par|critical|break)\s*(.*)$/i.exec(line);
    if (blkStart) {
      blockStack.push({ kind: blkStart[1], label: blkStart[2].trim(), startRow: rows.length, endRow: rows.length, dividers: [] });
      continue;
    }
    const blkElse = /^(else|and)\s*(.*)$/i.exec(line);
    if (blkElse && blockStack.length) {
      blockStack[blockStack.length - 1].dividers.push({ atRow: rows.length, label: blkElse[2].trim() });
      continue;
    }
    if (/^end\b/i.test(line)) {
      const done = blockStack.pop();
      if (done) {
        done.endRow = Math.max(done.startRow + 1, rows.length);
        closedBlocks.push(done);
      }
      continue;
    }
    const noteMatch = /^Note\s+(left of|right of|over)\s+([^:]+):([\s\S]*)$/i.exec(line);
    if (noteMatch) {
      const pos = noteMatch[1].toLowerCase();
      const refs = noteMatch[2].split(",").map((s) => ensureP(s)).filter((n) => n >= 0);
      if (refs.length) {
        rows.push({
          kind: "note",
          fromIdx: refs[0],
          toIdx: refs[refs.length - 1],
          label: noteMatch[3].trim(),
          placement: pos.startsWith("left") ? "left" : pos.startsWith("right") ? "right" : "over",
        });
      }
      continue;
    }
    const msg = /^([^-\s:>][^\s:>]*?)\s*(-->>|->>|-->|->|--x|-x|--\)|-\))[+-]?\s*([^-\s:>][^\s:>]*?)\s*:\s*([\s\S]*)$/.exec(line);
    if (msg) {
      const fromIdx = ensureP(msg[1]);
      const toIdx = ensureP(msg[3]);
      rows.push({
        kind: "msg",
        fromIdx,
        toIdx,
        label: msg[4].trim(),
        dashed: msg[2].startsWith("--"),
        cross: msg[2].endsWith("x"),
      });
    }
  }

  while (blockStack.length) {
    const rem = blockStack.pop()!;
    rem.endRow = Math.max(rem.startRow + 1, rows.length);
    closedBlocks.push(rem);
  }

  if (!participants.length || !rows.length) return { ok: false, reason: "시퀀스 메시지가 없습니다" };

  const COL_GAP = 160;
  const boxWidths = participants.map((p) => Math.max(88, measureLines(splitLabelLines(p.label)).w + 24));
  const centers: number[] = [];
  let cx = 64;
  for (let i = 0; i < participants.length; i += 1) {
    const half = boxWidths[i] / 2;
    if (i === 0) cx = Math.max(cx, half + 28);
    else cx += Math.max(COL_GAP, boxWidths[i - 1] / 2 + half + 40);
    centers.push(cx);
  }
  const rightPad = boxWidths[boxWidths.length - 1] / 2 + 48;

  const BOX_H = 38;
  const TOP_Y = 20;
  const ROW_H = 54;
  const FIRST_ROW_Y = TOP_Y + BOX_H + 38;
  const BOTTOM_Y = FIRST_ROW_Y + rows.length * ROW_H + 14;
  const totalW = Math.max(260, centers[centers.length - 1] + rightPad + 40);
  const totalH = BOTTOM_Y + BOX_H + 22;

  const svg: string[] = [];

  // Lifelines behind everything
  for (let i = 0; i < participants.length; i += 1) {
    svg.push(`<line class="m-life" x1="${centers[i]}" y1="${TOP_Y + BOX_H}" x2="${centers[i]}" y2="${BOTTOM_Y}"/>`);
  }

  // Blocks (`alt` / `opt` / `loop`)
  for (const blk of closedBlocks) {
    const y0 = FIRST_ROW_Y + blk.startRow * ROW_H - 26;
    const y1 = FIRST_ROW_Y + blk.endRow * ROW_H - 12;
    const x0 = Math.max(12, centers[0] - boxWidths[0] / 2 - 12);
    const x1 = Math.min(totalW - 12, centers[centers.length - 1] + boxWidths[boxWidths.length - 1] / 2 + 12);
    svg.push(`<rect class="m-block" x="${x0}" y="${y0}" width="${x1 - x0}" height="${Math.max(36, y1 - y0)}" rx="6"/>`);
    const tagW = Math.max(46, blk.kind.length * 8 + 18);
    svg.push(`<rect class="m-block-tag" x="${x0}" y="${y0}" width="${tagW}" height="20" rx="4"/>`);
    svg.push(`<text class="m-sub" x="${x0 + 8}" y="${y0 + 10}">${escXml(blk.kind)}</text>`);
    if (blk.label) svg.push(`<text class="m-sub" x="${x0 + tagW + 8}" y="${y0 + 10}">[${escXml(blk.label)}]</text>`);
    for (const div of blk.dividers) {
      const dy = FIRST_ROW_Y + div.atRow * ROW_H - 22;
      svg.push(`<line class="m-block-div" x1="${x0}" y1="${dy}" x2="${x1}" y2="${dy}"/>`);
      if (div.label) svg.push(`<text class="m-sub" x="${x0 + 10}" y="${dy + 12}">[${escXml(div.label)}]</text>`);
    }
  }

  // Rows
  rows.forEach((row, idx) => {
    const y = FIRST_ROW_Y + idx * ROW_H;
    if (row.kind === "note") {
      const nLines = splitLabelLines(row.label);
      const box = measureLines(nLines, 11.5);
      const w = Math.max(78, box.w + 20);
      const h = Math.max(28, box.h + 10);
      let nx = (centers[row.fromIdx] + centers[row.toIdx]) / 2 - w / 2;
      if (row.placement === "left") nx = centers[row.fromIdx] - w - 12;
      if (row.placement === "right") nx = centers[row.fromIdx] + 12;
      nx = Math.max(12, Math.min(totalW - w - 12, nx));
      svg.push(
        `<rect class="m-note" x="${nx}" y="${y - h / 2}" width="${w}" height="${h}" rx="6"/>` +
        renderMultilineText(nLines, nx + w / 2, y, "m-edge-txt", 14),
      );
      return;
    }

    const x1 = centers[row.fromIdx];
    const x2 = centers[row.toIdx];
    const cls = "m-edge" + (row.dashed ? " dotted" : "");
    const marker = ` marker-end="url(#${prefix}-${row.cross ? "cross" : "arr"})"`;
    const mLines = splitLabelLines(row.label);

    if (row.fromIdx === row.toIdx) {
      const d = `M ${x1} ${y - 8} C ${x1 + 52} ${y - 18}, ${x1 + 52} ${y + 18}, ${x1 + 3} ${y + 10}`;
      svg.push(`<path class="${cls}" d="${d}"${marker}/>`);
      if (row.label) svg.push(renderMultilineText(mLines, x1 + 58, y, "m-edge-txt", 14));
    } else {
      const dirSign = x2 > x1 ? -3 : 3;
      svg.push(`<line class="${cls}" x1="${x1}" y1="${y}" x2="${x2 + dirSign}" y2="${y}"${marker}/>`);
      if (row.label) svg.push(renderMultilineText(mLines, (x1 + x2) / 2, y - 13, "m-edge-txt", 14));
    }
  });

  // Top & Bottom participant headers
  for (let i = 0; i < participants.length; i += 1) {
    const w = boxWidths[i];
    const x = centers[i] - w / 2;
    const pLines = splitLabelLines(participants[i].label);
    const rx = participants[i].isActor ? 16 : 7;
    for (const py of [TOP_Y, BOTTOM_Y]) {
      svg.push(
        `<rect class="m-node accent" x="${x}" y="${py}" width="${w}" height="${BOX_H}" rx="${rx}"/>` +
        renderMultilineText(pLines, centers[i], py + BOX_H / 2, "m-txt"),
      );
    }
  }

  return {
    ok: true,
    kind: "sequence",
    width: Math.ceil(totalW),
    height: Math.ceil(totalH),
    svg: wrapSvg(prefix, totalW, totalH, svg.join("")),
  };
}

// ---------- State diagram ----------

function renderStateDiagram(lines: string[], prefix: string): MermaidResult {
  const nodes = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];
  let dir: "TD" | "LR" = "TD";
  let order = 0;

  const ensureState = (rawId: string, kind: "src" | "dst"): string => {
    const clean = rawId.trim();
    if (clean === "[*]") {
      const key = kind === "src" ? "__start__" : "__end__";
      if (!nodes.has(key)) {
        nodes.set(key, {
          id: key,
          label: "",
          shape: kind === "src" ? "start" : "end",
          explicit: true,
          x: 0,
          y: 0,
          w: 0,
          h: 0,
          rank: 0,
          order: order++,
        });
      }
      return key;
    }
    if (!nodes.has(clean)) {
      nodes.set(clean, {
        id: clean,
        label: clean,
        shape: "round",
        explicit: false,
        x: 0,
        y: 0,
        w: 0,
        h: 0,
        rank: 0,
        order: order++,
      });
    }
    return clean;
  };

  for (const raw of lines.slice(1)) {
    const line = raw.trim();
    if (!line || line === "{" || line === "}" || /^note\b/i.test(line)) continue;
    const dirM = /^direction\s+(TD|LR)\b/i.exec(line);
    if (dirM) {
      dir = dirM[1].toUpperCase() as "TD" | "LR";
      continue;
    }
    const alias = /^state\s+"([^"]+)"\s+as\s+([^\s]+)$/i.exec(line);
    if (alias) {
      const id = ensureState(alias[2], "src");
      nodes.get(id)!.label = alias[1];
      nodes.get(id)!.explicit = true;
      continue;
    }
    const trans = /^(\[\*\]|[^-\s:][^\s:]*?)\s*-->\s*(\[\*\]|[^-\s:][^\s:]*?)(?:\s*:\s*([\s\S]*))?$/.exec(line);
    if (trans) {
      const from = ensureState(trans[1], "src");
      const to = ensureState(trans[2], "dst");
      edges.push({ from, to, label: (trans[3] ?? "").trim(), style: "solid" });
      continue;
    }
    const desc = /^([^\s:]+)\s*:\s*([\s\S]+)$/.exec(line);
    if (desc) {
      const id = ensureState(desc[1], "src");
      nodes.get(id)!.label = `${id}\n${desc[2].trim()}`;
      nodes.get(id)!.explicit = true;
    }
  }

  return renderLayeredGraph("state", dir, nodes, edges, [], prefix);
}

// ---------- Pie chart ----------

const PIE_PALETTE = [
  "#2F77B4",
  "#10A37F",
  "#D97706",
  "#7C3AED",
  "#E11D48",
  "#0284C7",
  "#65A30D",
  "#EA580C",
];

function renderPie(lines: string[], prefix: string): MermaidResult {
  let title = "";
  const slices: { label: string; value: number }[] = [];
  for (const raw of lines.slice(1)) {
    const line = raw.trim();
    const tm = /^title\s+(.+)$/i.exec(line);
    if (tm) {
      title = unquote(tm[1]);
      continue;
    }
    const sm = /^"([^"]+)"\s*:\s*([0-9]+(?:\.[0-9]+)?)$/.exec(line);
    if (sm) {
      const val = Number(sm[2]);
      if (Number.isFinite(val) && val > 0) slices.push({ label: sm[1], value: val });
    }
  }
  const total = slices.reduce((sum, s) => sum + s.value, 0);
  if (!slices.length || total <= 0) return { ok: false, reason: "파이 차트 데이터가 없습니다" };

  const cx = 110;
  const cy = (title ? 46 : 24) + 84;
  const r = 74;
  const legendX = cx + r + 32;
  const maxLegendW = Math.max(120, ...slices.map((s) => lineWidthPx(`${s.label} (100.0%)`) + 24));
  const totalW = Math.max(320, legendX + maxLegendW + 18);
  const totalH = Math.max(cy + r + 24, (title ? 46 : 24) + slices.length * 24 + 24);

  const svg: string[] = [];
  if (title) svg.push(`<text class="m-title" x="${(totalW / 2).toFixed(1)}" y="22">${escXml(title)}</text>`);

  let angle = -Math.PI / 2;
  slices.forEach((slice, idx) => {
    const color = PIE_PALETTE[idx % PIE_PALETTE.length];
    const frac = slice.value / total;
    if (slices.length === 1) {
      svg.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}" stroke="var(--surface, #fff)" stroke-width="1.5"/>`);
    } else {
      const next = angle + frac * Math.PI * 2;
      const x1 = cx + r * Math.cos(angle);
      const y1 = cy + r * Math.sin(angle);
      const x2 = cx + r * Math.cos(next);
      const y2 = cy + r * Math.sin(next);
      const large = frac > 0.5 ? 1 : 0;
      svg.push(
        `<path d="M ${cx} ${cy} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z" fill="${color}" stroke="var(--surface, #fff)" stroke-width="1.5"/>`,
      );
      angle = next;
    }

    const ly = (title ? 48 : 26) + idx * 24;
    const pct = (frac * 100).toFixed(1);
    svg.push(
      `<rect x="${legendX}" y="${ly}" width="12" height="12" rx="3" fill="${color}"/>` +
      `<text class="m-sub" x="${legendX + 18}" y="${ly + 6}">${escXml(slice.label)} (${pct}%)</text>`,
    );
  });

  return {
    ok: true,
    kind: "pie",
    width: Math.ceil(totalW),
    height: Math.ceil(totalH),
    svg: wrapSvg(prefix, totalW, totalH, svg.join("")),
  };
}

/** Render a Mermaid diagram source into an offline self-contained SVG string. */
export function renderMermaidSvg(source: string): MermaidResult {
  const lines = source
    .split(/\r?\n/)
    .map((line) => line.replace(/%%.*$/, "").trim())
    .filter(Boolean);
  if (!lines.length) return { ok: false, reason: "빈 다이어그램" };

  const prefix = hashId(source);
  const head = lines[0];
  if (/^(?:flowchart|graph)\b/i.test(head)) return renderFlowchart(lines, prefix);
  if (/^sequenceDiagram\b/i.test(head)) return renderSequence(lines, prefix);
  if (/^stateDiagram(?:-v2)?\b/i.test(head)) return renderStateDiagram(lines, prefix);
  if (/^pie\b/i.test(head)) return renderPie(lines, prefix);
  return { ok: false, reason: "지원하지 않는 다이어그램 형식: " + head.slice(0, 24) };
}
