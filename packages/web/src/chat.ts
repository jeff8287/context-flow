// The pane on the right. For one session: its talk (what was asked on the right, what was answered on the left, the
// work in between folded), the box in which the talk is carried on, and its context (what it took from other
// sessions and what it gave). For a line of the map: the pieces that went along it.
// A piece is a stretch of something said: it is picked by selecting text, kept in a basket, and sent along with a
// message to another session, where it becomes a line on the map. It can also be set to wait: it then goes with the
// next thing said to that session, wherever that is typed (the hook of the session's client takes it).
// A piece can be carried: dragged onto a session of the map it is attached to what is said to that session next;
// dragged onto the empty map it begins a session (drag.ts). The pane also shows where a new session is begun.
// A request can be said again, in other words or the same: the session it was said in is not changed, and what is
// sent goes to a fork of that session as it stood before the request.
// While the time drawer is open, the other sessions on it are listed folded over the talk, each with what it was
// doing at the moment of the drawer's white line; one pressed is opened at that moment, and the one open folds away.
import type { ClaudeClientStatus, Client, ConclusionView, FarLink, FollowUp, HookState, Item, Link, Project, Session, Step, TraceStep, TurnEvent, Waiting } from "../../core/src/model.ts";
import type { Folder, Folders } from "../../core/src/folders.ts";
import katex from "katex";
import "katex/dist/katex.min.css";
import { freshPlan } from "../../core/src/fresh.ts";
import { filesIn, withoutPieces } from "../../core/src/links.ts";
import { forks, keepsModel, runsLike, STARTING, talks } from "../../core/src/util.ts";
import { composerMenu, type ComposerCommand } from "./composer-menu.ts";
import { dictation, stopDictation } from "./dictate.ts";
import { carries, onLanding, press, type Spec } from "./drag.ts";
import { INLINE } from "./inline.ts";
import { langFromPath, normalizeLang, parseDiff, tokenizeCode } from "./highlight.ts";
import { doingWords } from "./lanework.ts";
import { browsersOwn, copyText, menuPress, openMenu, placeOfMenu, type Choice } from "./menu.ts";
import { renderMermaidSvg } from "./mermaid.ts";
import { rowAt, topOf } from "./playhead.ts";
import { act, afar, branchWords, call, CLIENT, clock, colorOf, day, el, flowLabel, h, HOOK_KIND, hookTrouble, ICON, keepBasket, KIND, LINK, many, owner, placeOf, post, projectOf, projectsOn, projName, state, stateWord, top, whose, type Held, type Span } from "./state.ts";
import { letGo, toOffer, wentOut, type Untaken } from "./untaken.ts";
import { farNote, fromSpan, toSpan, wayOf, type Hop, type Stop } from "./way.ts";
import { ofText, STANDS } from "./words.ts";
import { drawTerminalPane, focusTerminal, hasLiveTerminal } from "./terminal-pane.ts";
import { drawWinDock, syncWindowChrome } from "./window.ts";

type Said = Item & { more?: number };
const TICK = String.fromCharCode(96);
const FENCE = TICK + TICK + TICK;
const LAST = 120; // how many items are laid out at first; the rest wait behind a button
const STEP = { command: "명령", change: "변경", tool: "도구", orca: "Orca" } as const;
/** What the talk laid out now was laid out from. doing: what its session was at then (at work, waiting for leave):
 *  the talk says that at its foot, so it is laid out again when that changes with nothing new said. */
let have: { id: string; count: number; updatedAt?: number; doing?: string } = { id: "", count: -1 };
/** The conclusions of the open talk as their cards were last drawn (conclusionsOf): they are drawn again only when that changes. */
let concluded = "";
/** The turn this screen is following: one it sent, or one it found under way when the talk was opened. */
let live: { session: string; turn: string; source: EventSource } | null = null;
/** Why the last thing said to a session from here came to nothing, by session, and when that was seen: kept on show at
 *  the foot of its talk until something is said there again. */
const troubles = new Map<string, { text: string; at: number }>();
/** What was last sent from here, so that it can be put back in the box if the session did not take it. */
let sent = { turn: "", text: "", pieces: [] as string[], files: [] as { file: File; url: string | null }[] };
const followUps = new Map<string, FollowUp>();
const submitting = new Set<string>();
const cancelling = new Set<string>();
const checkingTurn = new Map<string, AbortController>();
/** The fork being composed in the open talk. draft, attached, picked: what was in the box, and the
 *  pieces and files that were with it before, put back if it is given up. lost: what went with the request and
 *  could not be had again (a file that is gone). */
let redo: { session: string; item: string; after?: { end: boolean; title: string }; draft: string; attached: string[]; picked: { file: File; url: string | null }[]; lost: string[] } | null = null;
/** The session a fork of which is being begun: until it is, nothing more is sent from its talk. */
let forking = "";
/** Each item now on the page, by its id: a piece is cut from its text. */
const texts = new Map<string, Said>();
let endAnswer: Said | undefined;
/** The session whose talk is on the page, read to its end (empty while one is being read). */
let readTo = "";
/** A stretch of the open talk that was said and then taken back, and the request it is shown before. */
interface Left { before: string | null; items: Said[] }
/** Those of the talk that is open, and the ids of what is in them. */
let left: Left[] = [];
const leftIds = new Set<string>();
/** The stretch of text now selected, if it can be kept as a piece. */
let chosen: { itemId: string; start: number; end: number } | null = null;
let wired = false;

const pane = () => el<HTMLElement>("chat");
const part = <T extends HTMLElement = HTMLElement>(cls: string) => pane().querySelector<T>(":scope > ." + cls);
const flat = (text: string, room: number) => { const one = text.replace(/\s+/g, " ").trim(); return one.length > room ? one.slice(0, room - 1) + "…" : one; };
const name = (id: string) => state.sessions.get(id)?.title ?? "";

const draftKey = (id: string) => "context-flow.draft." + id;
function readDraft(id: string): string {
  const saved = state.drafts.get(id);
  if (saved !== undefined) return saved;
  try {
    return sessionStorage.getItem(draftKey(id)) ?? "";
  } catch {
    return "";
  }
}

function saveDraft(id: string, text: string) {
  // The comparison panes share this map. A cleared draft takes precedence over browser storage too.
  state.drafts.set(id, text);
  try {
    if (text) sessionStorage.setItem(draftKey(id), text);
    else sessionStorage.removeItem(draftKey(id));
  } catch { /* keep the draft in the page when the browser disallows storage */ }
}

// ---------- the talk and the white line of the time drawer, kept at one moment (playhead.ts) ----------

/** Where the talk was last put from elsewhere (the line dragged; an item opened at the top of the page), so that its
 *  moving there is not taken for the reader's. */
let steered = NaN;
let reading = 0;

/** What has a time on the page of the talk, in its order: messages, and stretches of work and of what was taken back. */
function timed(body: HTMLElement): { node: HTMLElement; at: number }[] {
  const out: { node: HTMLElement; at: number }[] = [];
  for (const node of body.querySelectorAll<HTMLElement>("[data-item], details.work, details.gone")) {
    const at = texts.get(node.dataset.item ?? (node.dataset.items ?? "").split(" ")[0])?.at;
    if (at && node.getClientRects().length) out.push({ node, at });
  }
  return out;
}

/** The white line goes to the moment of what stands at the top of the talk's page (in the next frame, once). */
function report(body: HTMLElement) {
  cancelAnimationFrame(reading);
  reading = requestAnimationFrame(() => {
    if (!state.open || state.tab !== "talk" || !body.isConnected) return;
    const edge = body.getBoundingClientRect().top + 1;
    const at = topOf(timed(body).map(({ node, at }) => { const box = node.getBoundingClientRect(); return { top: box.top, bottom: box.bottom, at }; }), edge);
    if (at !== null) act.reading(at);
  });
}

/** The reader moved the talk: the white line goes along. */
function watchReading(body: HTMLElement) {
  body.addEventListener("scroll", () => {
    if (Math.abs(body.scrollTop - steered) < 2) return;
    steered = NaN;
    report(body);
  }, { passive: true });
}

/** The moment of the white line of the time drawer, for the sessions listed folded over the talk. */
let moment: number | null = null;
/** The list of those sessions is folded up to its heading. */
let othersShut = false;

/** What a session was doing at the moment of the white line, in a line; nothing: it was idle then. */
function doing(id: string): string {
  if (moment === null || !state.snap) return "";
  return doingWords(state.snap.items, id, moment);
}

/** The other sessions on the time drawer, folded over the talk: each a line, pressed to open it at the moment of the
 *  white line. Only while the drawer is open, and only over a talk. */
export function drawOthers() {
  const box = part("others");
  if (!box) return;
  const open = state.open;
  const mine = open ? owner(open)?.id ?? open : null;
  const list = state.lanes && open
    ? [...state.on].filter((id) => id !== open && id !== mine).map((id) => state.sessions.get(id)).filter((session): session is Session => Boolean(session)).sort((a, b) => a.startedAt - b.startedAt)
    : [];
  box.hidden = !list.length;
  box.textContent = "";
  if (!list.length) return;
  const head = h("button", "others-head");
  head.title = othersShut ? "시간 흐름에 켠 다른 세션을 펼칩니다" : "목록을 접습니다";
  head.append(h("span", "", "시간 흐름의 다른 세션 " + list.length), h("i", "", othersShut ? "펼치기" : "접기"));
  head.onclick = () => { othersShut = !othersShut; drawOthers(); };
  box.append(head);
  if (othersShut) return;
  const rows = h("div", "others-list");
  for (const session of list) {
    const row = h("button", "other");
    row.dataset.id = session.id; // lit with its lane and tile
    row.style.setProperty("--c", colorOf(session.id));
    row.append(h("span", "sw " + session.client), h("b", "", session.title), h("span", "said", doing(session.id)));
    row.title = session.title + " · 누르면 하얀 선의 시각에서 엽니다";
    row.onclick = () => {
      const said = (state.snap?.items ?? []).filter((item) => item.sessionId === session.id && (item.kind === "prompt" || (item.kind === "answer" && item.final)));
      const to = moment === null ? null : rowAt(said, moment);
      if (to) act.openChat(session.id, to.id, undefined, true);
      else act.openChat(session.id);
    };
    row.onpointerenter = () => act.hover(session.id);
    row.onpointerleave = () => act.hover(null);
    rows.append(row);
  }
  box.append(rows);
}

/** The white line stands at another moment: the folded sessions say what they were doing then. */
export function othersAt(at: number) {
  moment = at;
  for (const row of part("others")?.querySelectorAll<HTMLElement>(".other") ?? []) {
    const said = row.querySelector(".said");
    if (said) said.textContent = doing(row.dataset.id ?? "");
  }
}

/** The white line was dragged to a moment: the talk goes to the last thing said by then, at the top of its page. */
export function scrubTo(at: number) {
  const body = part("talk");
  if (!body || pane().hidden || !state.open || state.tab !== "talk") return;
  let rows = timed(body);
  const earlier = body.firstElementChild;
  if (rows.length && at < Math.min(...rows.map((row) => row.at)) && earlier instanceof HTMLButtonElement && earlier.classList.contains("more")) {
    earlier.click(); // what was said before is not laid out yet
    rows = timed(body);
  }
  const row = rowAt(rows, at);
  if (!row) return;
  body.scrollTop += row.node.getBoundingClientRect().top - body.getBoundingClientRect().top - 16;
  steered = body.scrollTop;
}

// ---------- text that remembers where it came from ----------

/** A run of letters on the page that says where in its item's text it starts. A run that is not letter for letter
 *  what the item says (a list mark, a picture's name) says how many of the item's letters it stands for. */
function run(text: string, at: number, stands?: number): HTMLSpanElement {
  const made = h("span", "", text);
  made.dataset.o = String(at);
  if (stands !== undefined) made.dataset.n = String(stands);
  return made;
}
function math(parent: HTMLElement, source: string, at: number, length: number, display = false) {
  const wrapper = h(display ? "div" : "span", display ? "math-display" : "math-inline");
  wrapper.dataset.o = String(at);
  wrapper.dataset.n = String(length);
  const rendered = h("span", "math-render");
  katex.render(source, rendered, { displayMode: display, throwOnError: false, trust: false, strict: "ignore" });
  wrapper.append(rendered);
  parent.append(wrapper);
}
function localPicture(path: string): string | null {
  const project = state.snap?.project.id;
  if (!project || state.bundle) return null;
  let target = path.trim();
  if (/^file:/i.test(target)) {
    try { target = decodeURIComponent(new URL(target).pathname); } catch { return null; }
  } else {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//")) return null;
    try { target = decodeURIComponent(target); } catch { /* a literal percent is still a possible path character */ }
  }
  return "/api/local-picture?project=" + encodeURIComponent(project) + "&path=" + encodeURIComponent(target);
}
function inline(parent: HTMLElement, text: string, base: number, markdown = true) {
  let last = 0;
  for (const found of text.matchAll(INLINE)) {
    const at = found.index ?? 0;
    const whole = found[0];
    if (at > last) parent.append(run(text.slice(last, at), base + last));
    if (found[1]) {
      if (markdown) {
        const code = h("code");
        code.append(run(whole.slice(1, -1), base + at + 1));
        parent.append(code);
      } else parent.append(run(whole, base + at));
    } else if (found[2]) {
      math(parent, whole.slice(2, -2), base + at, whole.length, true);
    } else if (found[3]) math(parent, whole.slice(1, -1), base + at, whole.length);
    else if (found[4]) math(parent, whole.slice(2, -2), base + at, whole.length);
    else if (found[5]) {
      if (markdown) {
        const bold = h("b");
        bold.append(run(whole.slice(2, -2), base + at + 2));
        parent.append(bold);
      } else parent.append(run(whole, base + at));
    } else if (found[6]) {
      const label = whole.slice(2, whole.indexOf("]")) || "그림";
      if (markdown) {
        const inside = whole.slice(whole.indexOf("](") + 2, -1).trim();
        const target = inside.startsWith("<") ? inside.match(/^<([^>]+)>/)?.[1] ?? "" : inside.split(/\s+/, 1)[0];
        const src = localPicture(target);
        if (src) {
          const wrap = h("span", "record-image");
          wrap.dataset.o = String(base + at);
          wrap.dataset.n = String(whole.length);
          const image = h("img", "", "");
          image.loading = "lazy";
          image.alt = label;
          image.title = "누르면 크게 봅니다";
          image.src = src;
          image.onclick = () => showPicture(src);
          image.onerror = () => wrap.replaceWith(run("[그림: " + label + "]", base + at, whole.length));
          wrap.append(image);
          parent.append(wrap);
        } else parent.append(run("[그림: " + label + "]", base + at, whole.length));
      } else parent.append(run(whole, base + at));
    } else if (markdown) parent.append(run(whole.slice(1, whole.indexOf("](")), base + at + 1));
    else parent.append(run(whole, base + at));
    last = at + whole.length;
  }
  if (last < text.length) parent.append(run(text.slice(last), base + last));
}
/** Render math in a user request while keeping its Markdown and code exactly as typed. */
function plainMath(parent: HTMLElement, text: string, base = 0) {
  parent.textContent = "";
  let at = 0;
  const pieces = text.split(FENCE);
  pieces.forEach((piece, index) => {
    if (index > 0) {
      parent.append(run(FENCE, base + at));
      at += FENCE.length;
    }
    if (index % 2) parent.append(run(piece, base + at));
    else inline(parent, piece, base + at, false);
    at += piece.length;
  });
}
/** The cells of a row of a table, each with where in the line it starts. A bar inside code, or after a backslash, is no cell's edge. */
function cells(line: string): { text: string; at: number }[] {
  const bars: number[] = [];
  let code = false;
  for (let at = 0; at < line.length; at += 1) {
    if (line[at] === "\\") at += 1;
    else if (line[at] === TICK) code = !code;
    else if (line[at] === "|" && !code) bars.push(at);
  }
  const edges = [-1, ...bars, line.length];
  const out: { text: string; at: number }[] = [];
  for (let n = 0; n + 1 < edges.length; n += 1) {
    const raw = line.slice(edges[n] + 1, edges[n + 1]);
    if ((n === 0 || n === edges.length - 2) && !raw.trim()) continue; // what lies outside the bars at either end of a row
    out.push({ text: raw.trim(), at: edges[n] + 1 + raw.length - raw.trimStart().length });
  }
  return out;
}
/** The line under a table's head: nothing but bars, dashes and colons. */
const ruled = (line: string | undefined) => line !== undefined && /^[\s|:-]+$/.test(line) && line.includes("|") && line.includes("--");

/** Highlight source tokens while retaining exact character `[data-o]` offsets on every node. */
function appendHighlighted(target: HTMLElement, source: string, baseOffset: number, rawLang: string) {
  for (const token of tokenizeCode(source, rawLang)) {
    const node = run(token.text, baseOffset + token.offset);
    if (token.kind !== "plain") node.className = "tok-" + token.kind;
    target.append(node);
  }
}

function copyButton(getText: () => string, label = "복사"): HTMLButtonElement {
  const btn = h("button", "code-act", label);
  btn.type = "button";
  btn.onclick = (event) => {
    event.stopPropagation();
    void navigator.clipboard?.writeText(getText()).then(() => {
      btn.textContent = "복사됨";
      window.setTimeout(() => { btn.textContent = label; }, 1200);
    }).catch(() => {});
  };
  return btn;
}

function appendDiffLines(parent: HTMLElement, source: string, baseOffset: number) {
  const { lines } = parseDiff(source);
  for (const line of lines) {
    const row = h("div", "diff-line " + line.kind);
    row.append(run(line.text + (line.hasNewline ? "\n" : ""), baseOffset + line.offset));
    parent.append(row);
  }
}

function importSvgNode(svgMarkup: string): Element | null {
  const parsed = new DOMParser().parseFromString(svgMarkup, "image/svg+xml");
  const root = parsed.documentElement;
  if (!root || root.tagName.toLowerCase() !== "svg") return null;
  return document.importNode(root, true);
}

function renderCodeBlock(parent: HTMLElement, rawBody: string, bodyOffset: number, rawLang: string) {
  const lang = normalizeLang(rawLang);

  if (lang === "mermaid") {
    const rendered = renderMermaidSvg(rawBody);
    if (rendered.ok) {
      const box = h("div", "code-block mermaid-block");
      const head = h("div", "code-head");
      const acts = h("div", "code-acts");
      const toggleBtn = h("button", "code-act", "소스 보기");
      toggleBtn.type = "button";
      const zoomBtn = h("button", "code-act", "크게 보기");
      zoomBtn.type = "button";
      zoomBtn.onclick = (event) => { event.stopPropagation(); showSvgModal(rendered.svg); };
      acts.append(toggleBtn, zoomBtn, copyButton(() => rawBody));
      head.append(h("span", "code-lang", "mermaid"), acts);

      const body = h("div", "mermaid-body");
      let mode: "diagram" | "source" = "diagram";
      const showDiagram = () => {
        mode = "diagram";
        body.textContent = "";
        const wrap = h("div", "mermaid-view");
        wrap.dataset.o = String(bodyOffset);
        wrap.dataset.n = String(rawBody.length);
        const svgEl = importSvgNode(rendered.svg);
        if (svgEl) wrap.append(svgEl);
        body.append(wrap);
        toggleBtn.textContent = "소스 보기";
        zoomBtn.hidden = false;
      };
      const showSource = () => {
        mode = "source";
        body.textContent = "";
        const pre = h("pre");
        const code = h("code");
        appendHighlighted(code, rawBody, bodyOffset, "mermaid");
        pre.append(code);
        body.append(pre);
        toggleBtn.textContent = "다이어그램";
        zoomBtn.hidden = true;
      };
      toggleBtn.onclick = (event) => {
        event.stopPropagation();
        if (mode === "diagram") showSource();
        else showDiagram();
      };
      showDiagram();
      box.append(head, body);
      parent.append(box);
      return;
    }
  }

  if (lang === "diff") {
    const diff = parseDiff(rawBody);
    const box = h("div", "code-block diff-code-block");
    const head = h("div", "code-head");
    const labelWrap = h("div", "code-lang-group");
    labelWrap.append(h("span", "code-lang", rawLang.trim() || "diff"));
    if (diff.adds) labelWrap.append(h("span", "diff-stat add", "+" + diff.adds));
    if (diff.dels) labelWrap.append(h("span", "diff-stat del", "-" + diff.dels));
    const acts = h("div", "code-acts");
    acts.append(copyButton(() => rawBody));
    head.append(labelWrap, acts);
    const pre = h("pre", "diff-pre");
    const code = h("code");
    appendDiffLines(code, rawBody, bodyOffset);
    pre.append(code);
    box.append(head, pre);
    parent.append(box);
    return;
  }

  const box = h("div", "code-block");
  const head = h("div", "code-head");
  const label = lang === "mermaid" ? "mermaid · 소스" : (rawLang.trim() || "code");
  const acts = h("div", "code-acts");
  acts.append(copyButton(() => rawBody));
  head.append(h("span", "code-lang", label), acts);
  const pre = h("pre");
  const code = h("code");
  appendHighlighted(code, rawBody, bodyOffset, lang || rawLang);
  pre.append(code);
  box.append(head, pre);
  parent.append(box);
}

/** Enough of Markdown for an answer to read the way it does in its own client: code, bold, headings, list marks, tables. */
function rich(parent: HTMLElement, text: string) {
  parent.textContent = "";
  let at = 0;
  text.split(FENCE).forEach((piece, index) => {
    if (index % 2) {
      const langMatch = /^([a-zA-Z0-9_+#.-]*)[ \t]*\r?\n/.exec(piece);
      const rawLang = langMatch?.[1] ?? "";
      const skip = langMatch?.[0].length ?? 0;
      const rawBody = piece.slice(skip).replace(/\n$/, "");
      renderCodeBlock(parent, rawBody, at + skip, rawLang);
    } else {
      let lineAt = at;
      const lines = piece.split("\n");
      let table: { body: HTMLTableSectionElement; sides: string[] } | null = null;
      for (let n = 0; n < lines.length; n += 1) {
        const line = lines[n];
        // A display equation may span lines; keep its complete source range attached for picking and tracing.
        const open = /^(\s*)(\$\$|\\\[)/.exec(line);
        if (open) {
          const close = open[2] === "$$" ? "$$" : "\\]";
          const start = open[1].length;
          const tail = line.slice(open[0].length);
          let endLine = n;
          let endAt = tail.indexOf(close);
          let source = endAt >= 0 ? tail.slice(0, endAt) : tail;
          if (endAt < 0) {
            for (let next = n + 1; next < lines.length; next += 1) {
              const closing = lines[next].indexOf(close);
              if (closing >= 0) {
                source += "\n" + lines.slice(n + 1, next).join("\n") + (next > n + 1 ? "\n" : "") + lines[next].slice(0, closing);
                endLine = next;
                endAt = closing;
                break;
              }
            }
          }
          if (endAt >= 0) {
            table = null;
            const closeLineOffset = endLine === n ? open[0].length + endAt : endAt;
            const closeOffset = lines.slice(n, endLine).reduce((sum, row) => sum + row.length + 1, 0) + closeLineOffset;
            const blockLength = closeOffset - start + close.length;
            math(parent, source, lineAt + start, blockLength, true);
            const consumed = lines.slice(n, endLine + 1).reduce((sum, row) => sum + row.length, 0) + endLine - n;
            if (endLine < lines.length - 1) parent.append(run("\n", lineAt + consumed));
            lineAt += consumed + (endLine < lines.length - 1 ? 1 : 0);
            n = endLine;
            continue;
          }
        }
        // a table: a row with bars, then a ruled line, then rows as long as they have bars. Each cell keeps the place of its letters.
        if (!table && line.includes("|") && ruled(lines[n + 1])) {
          const wrap = h("div", "table-wrap");
          const made = h("table");
          const head = made.createTHead().insertRow();
          const sides = cells(lines[n + 1]).map((cell) => (cell.text.startsWith(":") && cell.text.endsWith(":") ? "center" : cell.text.endsWith(":") ? "right" : ""));
          cells(line).forEach((cell, column) => {
            const th = h("th");
            if (sides[column]) th.style.textAlign = sides[column];
            inline(th, cell.text, lineAt + cell.at);
            head.append(th);
          });
          table = { body: made.createTBody(), sides };
          wrap.append(made);
          parent.append(wrap);
          lineAt += line.length + 1;
          continue;
        }
        if (table && line.includes("|") && line.trim()) {
          if (!ruled(line) || table.body.rows.length) {
            const row = table.body.insertRow();
            cells(line).forEach((cell, column) => {
              const td = row.insertCell();
              if (table!.sides[column]) td.style.textAlign = table!.sides[column];
              inline(td, cell.text, lineAt + cell.at);
            });
          }
          lineAt += line.length + 1;
          continue;
        }
        table = null;
        const heading = /^#{1,4} +/.exec(line);
        const bullet = heading ? null : /^(\s*)[-*] +/.exec(line);
        const skip = heading?.[0].length ?? bullet?.[0].length ?? 0;
        let target = parent;
        if (heading) {
          target = h("b", "h");
          parent.append(target);
        } else if (bullet) parent.append(run(bullet[1] + "• ", lineAt, skip));
        inline(target, line.slice(skip), lineAt + skip);
        if (n < lines.length - 1) parent.append(run("\n", lineAt + line.length));
        lineAt += line.length + 1;
      }
    }
    at += piece.length + FENCE.length;
  });
}

/** The other way: the place on the page of a letter of the item's text. */
function edgeText(node: Node | null, end: boolean): Text | null {
  if (!node) return null;
  if (node.nodeType === Node.TEXT_NODE) return (node as Text).length ? node as Text : null;
  const children = [...node.childNodes];
  if (end) children.reverse();
  for (const child of children) {
    const found = edgeText(child, end);
    if (found) return found;
  }
  return null;
}
function pagePlace(holder: HTMLElement, at: number, end: boolean): [Node, number] | null {
  let found: [Node, number] | null = null;
  for (const one of holder.querySelectorAll<HTMLElement>("[data-o]")) {
    const from = Number(one.dataset.o);
    const image = one.classList.contains("record-image") ? one.querySelector("img") : null;
    if (image?.parentNode) {
      const index = [...image.parentNode.childNodes].indexOf(image);
      const long = Number(one.dataset.n);
      if (end ? at > from && at <= from + long : at >= from && at < from + long) return [image.parentNode, index + (end ? 1 : 0)];
    }
    const text = one.dataset.n ? edgeText(one.querySelector(".katex-html") ?? one, end) : one.firstChild;
    if (!text) continue;
    const long = one.dataset.n ? Number(one.dataset.n) : (text as Text).length;
    if (end ? at > from && at <= from + long : at >= from && at < from + long) return [text, one.dataset.n ? (end ? (text as Text).length : 0) : at - from];
    if (from <= at) found = [text, (text as Text).length]; // the letter itself is not on the page (a mark of Markdown): the nearest run before it
  }
  return found;
}
/** Mark a stretch of an item on the page, so that a piece is seen where it was said. */
function markSpan(holder: HTMLElement, span: Span) {
  const marks = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
  const Mark = (window as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
  if (!marks || !Mark) return;
  // a paste is marked stretch by stretch, so that what lies between the stretches is not taken for a match
  const ranges: Range[] = [];
  for (const [start, end] of span.parts?.length ? span.parts : [[span.start, span.end] as [number, number]]) {
    const from = pagePlace(holder, start, false);
    const to = pagePlace(holder, end, true);
    if (!from || !to) continue;
    const range = document.createRange();
    range.setStart(from[0], from[1]);
    range.setEnd(to[0], to[1]);
    ranges.push(range);
  }
  if (!ranges.length) return;
  marks.set("piece", new Mark(...ranges));
  const first = ranges.reduce((a, b) => (a.compareBoundaryPoints(Range.START_TO_START, b) <= 0 ? a : b));
  const foldedDiff = first.startContainer.parentElement?.closest<HTMLElement>(".diff-body.folded");
  if (foldedDiff) {
    foldedDiff.classList.remove("folded");
    const toggle = foldedDiff.closest(".work-item")?.querySelector<HTMLButtonElement>(".diff-toggle");
    if (toggle) toggle.textContent = "접기";
  }
  first.startContainer.parentElement?.scrollIntoView({ block: "center" });
}

/** Where in its item's text a place on the page is. */
function rawOffset(container: Node, offset: number, end: boolean): number | null {
  let node: Node | null = container;
  let inside = offset;
  if (container.nodeType !== Node.TEXT_NODE) {
    // the place is between elements: take the run of letters next to it
    node = (end ? container.childNodes[offset - 1] : container.childNodes[offset]) ?? null;
    if (node instanceof Element && node.closest(".code-head, .diff-head")) {
      const siblingBox = node.closest(".code-block, .work-item");
      const runs = siblingBox?.querySelectorAll<HTMLElement>("[data-o]");
      node = runs?.length ? (end ? runs[runs.length - 1] : runs[0]) : null;
    } else if (node instanceof Element && !node.matches("[data-o]") && !node.closest("[data-o]")) {
      const runs = node.querySelectorAll<HTMLElement>("[data-o]");
      if (runs.length) node = end ? runs[runs.length - 1] : runs[0];
    }
    const image = node instanceof Element ? node.closest<HTMLElement>(".record-image") : null;
    if (image) return Number(image.dataset.o) + (end ? Number(image.dataset.n) : 0);
    while (node && node.nodeType !== Node.TEXT_NODE) node = end ? node.lastChild : node.firstChild;
    inside = node && end ? (node as Text).length : 0;
  }
  const holder = node?.parentElement?.closest<HTMLElement>("[data-o]");
  if (!holder) return null;
  const from = Number(holder.dataset.o);
  if (holder.dataset.n) return end ? from + Number(holder.dataset.n) : from;
  return from + inside;
}

// ---------- pieces: picking, keeping, showing ----------

/** What the person typed, apart from the pieces that were sent along with it. */
const typedPart = withoutPieces; // what was typed: without the pieces and the list of files that went along
const MARK = /<context-piece id="([^"]+)" from="([^"]*)" kind="([^"]*)">\n([\s\S]*?)\n<\/context-piece>/g;
/** A piece that went along with a message, folded under it. hooked: it was set to wait and came with a message typed somewhere else. */
function sentCards(text: string, hooked = false): HTMLElement[] {
  return [...text.matchAll(MARK)].map((found) => {
    const card = h("details", "sent-piece");
    if (hooked) card.title = "걸어 둔 조각이 이 말에 실려 왔습니다";
    const summary = h("summary", "");
    summary.innerHTML = ICON.link;
    summary.append(h("b", "", found[2]), found[3] + " · " + found[4].length.toLocaleString() + "자");
    card.append(summary, h("div", "sent-text", found[4]));
    return card;
  });
}

function drawBasket() {
  const row = pane().querySelector<HTMLElement>(".basket");
  if (!row) return;
  row.textContent = "";
  row.hidden = !state.basket.length;
  if (!state.basket.length) return;
  row.append(h("span", "basket-label", "담아 둔 조각"));
  row.scrollTop = 0; // a piece that has just been attached moves to the front: the row goes there with it
  // the pieces that go with the next message come first, so that they are in sight however many are kept
  for (const piece of [...state.basket].sort((a, b) => Number(state.attached.has(b.id)) - Number(state.attached.has(a.id)))) {
    const on = state.attached.has(piece.id);
    const chip = h("span", "piece" + (on ? " on" : ""));
    chip.style.setProperty("--c", colorOf(piece.sessionId));
    const body = h("button", "piece-body", (piece.summary ? "요약 · " : "") + flat(piece.text, 20));
    body.type = "button";
    body.title = "‘" + whose(piece) + "’" + (piece.summary ? " 대화의 요약" : "의 " + KIND[piece.kind] + "에서") + (piece.left ? " (고치거나 되감기 전의 말)" : "") + (afar(piece) && piece.where?.projectName ? " (프로젝트 " + piece.where.projectName + ")" : "") + "\n" + piece.text.slice(0, 400) + "\n\n" + (on ? "누르면 이 말에서 뗍니다 · 끌면 붙인 조각이 모두 함께 갑니다" : "누르면 이 말에 붙여 보냅니다 · 끌어서 다른 세션에 놓을 수 있습니다");
    carries(body, () => together(piece));
    body.onclick = () => {
      if (on) state.attached.delete(piece.id);
      else state.attached.add(piece.id);
      drawBasket();
      tune();
    };
    const drop = h("button", "piece-drop", "×");
    drop.type = "button";
    drop.title = "바구니에서 빼기";
    drop.onclick = () => unhold(piece.id);
    chip.append(body, drop);
    row.append(chip);
  }
}

function unhold(id: string) {
  state.basket = state.basket.filter((one) => one.id !== id);
  state.attached.delete(id);
  keepBasket();
  drawBasket();
  tune();
  redrawContext();
}

/** A kept piece as the server is told of it: where it is, and in which project when that is not the one on the screen. */
const wire = (piece: Spec) => ({ sessionId: piece.sessionId, itemId: piece.itemId, start: piece.start, end: piece.end, ...(piece.summary ? { summary: piece.summary } : {}), ...(afar(piece) && piece.where?.project ? { project: piece.where.project } : {}) });

/** What is carried when a kept piece is dragged: a piece that is attached takes the other attached pieces along. */
const together = (piece: Spec & { id: string }): Spec[] => (state.attached.has(piece.id) && state.attached.size > 1 ? state.basket.filter((one) => state.attached.has(one.id)) : [piece]);

/** A stretch of an item now on the page, as a piece to be kept or carried. Null when there is nothing in it. */
function specOf(itemId: string, start: number, end: number): Spec | null {
  const item = texts.get(itemId);
  const text = item?.text.slice(start, end) ?? "";
  return item && text.trim() ? { sessionId: item.sessionId, itemId, start, end, text, kind: item.kind, where: placeOf(item.sessionId), ...(leftIds.has(itemId) ? { left: true } : {}) } : null;
}

function wholeLength(item: Said): number {
  const text = texts.get(item.id)?.text ?? item.text;
  return (item.kind === "prompt" ? typedPart(text) : text).length;
}

const selectedSpec = () => chosen ? specOf(chosen.itemId, chosen.start, chosen.end) : null;

function comparisonDestination(): Session | undefined {
  const source = state.open ? state.sessions.get(state.open) : undefined;
  if (state.bundle || !state.snap || !source || !top(source)) return;
  const id = act.comparisonTarget();
  const target = id ? state.sessions.get(id) : undefined;
  if (target && top(target) && target.activity !== "archived") return target;
}

function comparisonPiece(button: HTMLButtonElement, target: Session): Spec | null {
  const itemId = button.closest<HTMLElement>(".msg")?.dataset.item;
  const item = itemId ? texts.get(itemId) : undefined;
  const piece = button.id === "pick-compare" ? selectedSpec() : item && specOf(item.id, 0, wholeLength(item));
  if (!piece || piece.sessionId !== state.open || (piece.sessionId === target.id && !piece.left)) return null;
  return piece;
}

function showComparisonButton(button: HTMLButtonElement, target?: Session) {
  button.hidden = !target || !comparisonPiece(button, target);
  button.title = target && !button.hidden ? "‘" + flat(target.title, 48) + "’의 다음 말에 이 조각을 겁니다" : "";
}

async function queueComparison(button: HTMLButtonElement) {
  const target = comparisonDestination();
  const piece = target && comparisonPiece(button, target);
  const status = part("comparison-status");
  if (!target || !piece) {
    if (status) status.textContent = "조각을 걸 수 없습니다. 옆 창과 보낼 조각을 확인해 주세요.";
    return;
  }
  const selection = button.id === "pick-compare" ? chosen : null;
  button.disabled = true;
  if (status) status.textContent = "옆 창에 조각을 거는 중…";
  try {
    await post("/api/queue", { project: state.snap!.project.id, session: target.id, pieces: [wire(piece)] });
  } catch (error) {
    if (status) status.textContent = "조각을 걸지 못했습니다. " + (error as Error).message;
    return;
  } finally {
    button.disabled = false;
  }
  if (selection && chosen === selection) {
    chosen = null;
    document.getSelection()?.removeAllRanges();
    el<HTMLElement>("pick").hidden = true;
  }
  const said = "‘" + flat(target.title, 48) + "’의 다음 말에 조각을 걸었습니다.";
  if (status) status.textContent = said;
  await act.refresh().catch(() => {
    if (status?.textContent === said) status.textContent += " 대기 목록을 다시 읽지 못했습니다.";
  });
}

function appendComparisonButton(parent: HTMLElement, id = "") {
  const button = h("button", "comparison-queue", "옆 창에 걸기");
  if (id) button.id = id;
  button.type = "button";
  button.onclick = () => void queueComparison(button);
  parent.append(button);
  showComparisonButton(button, comparisonDestination());
}

function placePick(pick: HTMLElement, range: Range) {
  const box = range.getBoundingClientRect();
  pick.style.left = Math.max(8, Math.min(window.innerWidth - pick.offsetWidth - 8, box.right - pick.offsetWidth)) + "px";
  pick.style.top = Math.min(window.innerHeight - pick.offsetHeight - 8, box.bottom + 6) + "px";
}

function redrawComparisonButtons() {
  const target = comparisonDestination();
  for (const button of pane().querySelectorAll<HTMLButtonElement>(".acts > .comparison-queue")) showComparisonButton(button, target);
  const button = el<HTMLButtonElement>("pick-compare");
  if (!button) return;
  const hidden = button.hidden;
  showComparisonButton(button, target);
  const pick = el<HTMLElement>("pick");
  const selection = document.getSelection();
  if (hidden !== button.hidden && !pick.hidden && selection?.rangeCount) placePick(pick, selection.getRangeAt(0));
}

/** Shared basket and sibling changes leave the current chat stream in place. */
export function refreshComparisonControls() {
  if (pane()?.hidden !== false) return;
  if (!comparisonDestination()) {
    const status = part("comparison-status");
    if (status) status.textContent = "";
  }
  drawBasket();
  tune();
  redrawContext();
  redrawComparisonButtons();
}

/** Put a piece in the basket, once; the id it is kept under. */
function keep(spec: Spec): string {
  let held = state.basket.find((one) => one.itemId === spec.itemId && one.start === spec.start && one.end === spec.end && one.summary === spec.summary);
  if (!held) {
    held = { ...spec, id: Math.random().toString(36).slice(2, 10), at: Date.now() };
    state.basket.push(held);
  }
  return held.id;
}

// A carried piece landed: it is kept, attached to what is said next, and the pane goes to where that is written:
// the talk of the session it landed on, or the beginning of a new session.
onLanding((drop, specs) => {
  if ("session" in drop && act.routeComparisonDrop(drop.session, specs)) {
    document.getSelection()?.removeAllRanges();
    el<HTMLElement>("pick").hidden = true;
    return;
  }
  // a session is not sent its own words back: of several pieces, the ones that came out of it stay behind (what it
  // said and then left behind it has no more, and is sent like another session's)
  const going = "fresh" in drop ? specs : specs.filter((spec) => spec.left || home(spec.sessionId) !== drop.session);
  state.attached = new Set(going.map(keep));
  keepBasket();
  document.getSelection()?.removeAllRanges();
  el<HTMLElement>("pick").hidden = true;
  if ("fresh" in drop) act.openNew();
  else act.openChat(drop.session);
  // where the piece went: the basket over the box, marked for a moment, and the box ready to be written in
  const row = pane().querySelector<HTMLElement>(".basket");
  if (row) row.scrollTop = 0;
  row?.classList.remove("landed");
  void row?.offsetWidth;
  row?.classList.add("landed");
  const box = pane().querySelector<HTMLTextAreaElement>(".composer textarea");
  if (box && !box.disabled) box.focus();
});

/** Attach pieces carried to the session this view shows, keeping what was already attached. */
export function attachComparisonPieces(specs: Spec[]) {
  const id = state.open;
  if (!id) return;
  for (const spec of specs) if (spec.left || home(spec.sessionId) !== id) state.attached.add(keep(spec));
  keepBasket();
  drawBasket();
  tune();
  const box = pane().querySelector<HTMLTextAreaElement>(".composer textarea");
  if (box && !box.disabled) box.focus();
}

/** Keep a stretch of an item's text in the basket. */
function hold(itemId: string, start: number, end: number) {
  const spec = specOf(itemId, start, end);
  if (spec) put(spec);
}

/** Keep a piece in the basket, and show where it went. */
function put(spec: Spec) {
  keep(spec);
  keepBasket();
  drawBasket();
  tune();
  redrawContext();
  const tab = pane().querySelector<HTMLElement>(".tab.t-context");
  tab?.classList.remove("bump");
  void tab?.offsetWidth; // so that the mark plays again
  tab?.classList.add("bump");
}

/** The sessions whose agent is writing a summary now, asked from this page. */
const summarizing = new Set<string>();

/** The button that has a Codex or Claude Code session's agent write a summary of its talk so far, kept in the basket as
 *  a piece to be handed on. The server asks it on a copy of the session that is not kept, with nothing to change
 *  anything with. */
/** Have a session's agent write the summary and put it in the basket, from wherever it was asked. Says what went wrong. */
export async function summarize(session: Session): Promise<string | void> {
  if (summarizing.has(session.id)) return "이 세션은 요약하는 중입니다";
  summarizing.add(session.id);
  const set = () => {
    // the head may have been drawn again meanwhile: its button is the one to set right
    const now = pane().querySelector<HTMLButtonElement>(".sum-act");
    if (!now || state.open !== session.id) return;
    now.disabled = summarizing.has(session.id);
    now.textContent = now.disabled ? "요약하는 중…" : "요약 담기";
  };
  set();
  const where = placeOf(session.id); // (it takes a while: by then its project may be off the map)
  try {
    const { summary } = await post<{ summary: { id: string; itemId: string; text: string; kind: Held["kind"] } }>("/api/summary", { project: state.snap!.project.id, session: session.id });
    put({ sessionId: session.id, itemId: summary.itemId, start: 0, end: 0, text: summary.text, kind: summary.kind, where, summary: summary.id });
  } catch (error) {
    return (error as Error).message;
  } finally {
    summarizing.delete(session.id);
    set();
  }
}

function summaryButton(session: Session): HTMLElement {
  const button = h("button", "chip-btn sum-act", summarizing.has(session.id) ? "요약하는 중…" : "요약 담기");
  button.type = "button";
  button.disabled = summarizing.has(session.id);
  button.title = "이 세션의 사본에서 에이전트에게 지금까지의 요약을 받아 바구니에 담습니다. 사본은 남지 않고, 에이전트는 파일을 고치거나 명령으로 무엇을 바꿀 수 없습니다";
  button.onclick = async () => {
    const wrong = await summarize(session);
    if (wrong && state.open === session.id) part("talk")?.append(h("div", "turn-error", "요약하지 못했습니다: " + wrong));
  };
  return button;
}

/** The whole of what was said: the page has only the beginning of a long one. */
async function wholeText(item: Said): Promise<string> {
  const all = item.more ? await call<Item>("/api/item?id=" + encodeURIComponent(item.id)) : item;
  return item.kind === "prompt" ? typedPart(all.text) : all.text;
}

/** The menu of something said in the talk: what its own buttons do (they stand over it while the pointer is on it),
 *  its words copied whole, and the way it went. Over text that was chosen, in the box and on a link the browser's own
 *  menu comes. */
function sayMenu(event: MouseEvent) {
  const node = (event.target as Element).closest?.<HTMLElement>("[data-item]");
  const item = node ? texts.get(node.dataset.item!) : undefined;
  if (!node || !item || browsersOwn(event, true)) return;
  event.preventDefault();
  event.stopPropagation();
  const LONGER: Record<string, string> = { grab: "조각으로 담기", "fork-after": "여기서 포크하기…", "comparison-queue": "옆 창의 다음 말에 걸기" };
  // (the talk may be laid out anew while the menu is open: the button is looked for again when it is chosen)
  const own = [...node.querySelectorAll<HTMLButtonElement>(".acts > button")].filter((button) => !button.hidden).map((button): Choice => {
    const kind = button.className.split(" ")[0];
    const label = button.textContent ?? "";
    return {
      label: LONGER[kind] ?? (label === "고쳐 보내기" ? "고쳐 보내기…" : label),
      why: button.getAttribute("aria-disabled") === "true" || button.disabled ? button.title || "지금은 할 수 없습니다" : undefined,
      run: () => {
        const now = [...pane().querySelectorAll<HTMLButtonElement>('[data-item="' + CSS.escape(item.id) + '"] .acts > button')];
        (now.find((one) => one.classList.contains(kind) && one.textContent === label) ?? button).click();
      },
    };
  });
  const order = ["조각으로 담기", "옆 창의 다음 말에 걸기"];
  const keeps = own.filter((one) => order.includes(one.label)).sort((a, b) => order.indexOf(a.label) - order.indexOf(b.label));
  const whole = { sessionId: item.sessionId, itemId: item.id, start: 0, end: wholeLength(item) };
  openMenu(placeOfMenu(event), "", [
    keeps.length ? keeps : [{ label: "조각으로 담기", run: () => hold(item.id, 0, wholeLength(item)) }],
    own.filter((one) => !order.includes(one.label)),
    [
      { label: item.kind === "change" ? "바뀐 내용 복사" : "글 복사", run: () => void wholeText(item).then(copyText).catch((error: Error) => act.tell("복사하지 못했습니다", error.message)) },
      item.kind !== "change" && !leftIds.has(item.id) && { label: "이 말이 오간 길 보기", run: () => act.openTrace(whole, item.text.slice(0, 600)) },
    ],
  ]);
}

/** The pieces that would be given to other sessions now: the ones attached to what is said next, or else all that are
 *  kept in the basket. */
export function toGive(): Held[] {
  const attached = state.basket.filter((piece) => state.attached.has(piece.id));
  return attached.length ? attached : state.basket;
}

/** Set the kept pieces to wait for the next thing said to each of these sessions. A session is not given its own
 *  words, nor a piece that waits for it already. undo: takes back what was set; says what could not be. */
export async function giveTo(ids: string[]): Promise<{ given: string[]; trouble: string[]; undo: () => Promise<string | void> }> {
  const pieces = toGive();
  const attached = [...state.attached];
  const set: { session: string; id: string }[] = [];
  const given: string[] = [];
  const trouble: string[] = [];
  const already: string[] = [];
  // (what goes where is settled before the first of them goes: another project may be put on the map meanwhile)
  const project = state.snap!.project.id;
  const waits = (id: string, piece: Held) => state.snap!.waiting.some(({ from, to }) => to.sessionId === id && from.itemId === piece.itemId && from.start === piece.start && from.end === piece.end && from.summary === piece.summary);
  const jobs = ids.flatMap((id) => {
    const session = state.sessions.get(id);
    const own = pieces.filter((piece) => piece.left || home(piece.sessionId) !== id);
    const going = own.filter((piece) => !waits(id, piece));
    if (session && own.length && !going.length) already.push("‘" + flat(session.title, 24) + "’ 세션에는 이미 걸려 있습니다");
    return session && going.length ? [{ id, session, going: going.map(wire) }] : [];
  });
  for (const { id, session, going } of jobs) {
    try {
      const { queued, hook } = await post<{ queued: string[]; hook: HookState }>("/api/queue", { project, session: id, pieces: going });
      for (const one of queued) set.push({ session: id, id: one });
      given.push(id);
      if (state.sessions.has(id)) state.on.add(id);
      const why = hookTrouble(session.client, hook, false);
      if (why && !trouble.includes(why)) trouble.push(why);
    } catch (error) {
      trouble.push("‘" + flat(session.title, 24) + "’: " + (error as Error).message);
    }
  }
  if (given.length) {
    for (const piece of pieces) if (state.sessions.has(piece.sessionId)) state.on.add(home(piece.sessionId)); // so that the lines of what waits are on the map
    state.attached.clear();
    drawBasket();
    tune();
    await act.refresh();
  }
  // (what went wrong comes first: the first of these may be all that is said)
  return { given, trouble: [...trouble, ...already], undo: async () => {
    let gone = 0; // (not waiting any more: it went with something said to the session since, or was taken back there)
    let wrong = "";
    for (const one of set) await post<{ ok: boolean }>("/api/queue/cancel", one).then(({ ok }) => { if (!ok) gone += 1; }, (error: Error) => { wrong = error.message; });
    if (!wrong) {
      // what had been attached to the next thing said in the open talk is attached to it again
      for (const id of attached) if (state.basket.some((piece) => piece.id === id)) state.attached.add(id);
      drawBasket();
      tune();
    }
    await act.refresh();
    return wrong || (gone ? "조각 " + gone + "개는 그사이 그 세션에 갔거나 이미 취소되었습니다" : undefined);
  } };
}

/** Open a session's talk with its composer set to fork it from its end. Says what stands in the way. */
export async function forkEnd(id: string): Promise<string | void> {
  if (state.open !== id) return "이 세션의 대화가 열려 있지 않습니다";
  if (state.tab !== "talk") state.tab = "talk";
  await drawChat(id, undefined, true);
  // (its talk may still be on its way from the server: what it ends with is not known before)
  for (let waited = 0; readTo !== id && state.open === id && waited < 10_000; waited += 80) await new Promise((resolve) => window.setTimeout(resolve, 80));
  const session = state.sessions.get(id);
  if (!session || state.open !== id) return "이 세션의 대화가 열려 있지 않습니다";
  if (readTo !== id) return "대화를 아직 읽지 못했습니다. 잠시 뒤 다시 해 주세요";
  const why = forkBlocked(session, endAnswer);
  if (why) return why;
  pane().querySelector<HTMLButtonElement>(".chat-head .fork-end")?.click();
}

/** The person looks at the talk of a session to which the last thing said came to nothing: why is said at the foot of
 *  it, and nothing else need tell of it any more. (Of a reservation that could not be sent the row over the box tells,
 *  until it is sent again or taken back.) */
export function lookAtFailure(id: string) {
  offerBack(id);
  const failed = state.sessions.get(id)?.failed;
  if (!failed || failed.reserved || state.open !== id || state.minimized || state.tab !== "talk" || state.trace?.shown || !looksOn()) return; // (a trace is drawn in the place of the talk)
  // (followed here to its end, it was said as it came: a moment before the server told of it)
  if (live?.session !== id && failed.at > (troubles.get(id)?.at ?? 0) + 2000) {
    const text = failed.error ?? "끝내지 못했습니다";
    troubles.set(id, { text, at: failed.at });
    const body = part("talk");
    if (body && readTo === id) {
      body.querySelectorAll(":scope > .turn-error, :scope > .turn-live > .turn-error").forEach((node) => node.remove());
      body.append(h("div", "turn-error", text));
    }
  }
  void post("/api/sent/seen", { session: id, id: failed.id }).catch(() => {}); // (it is told of again at the next look)
}

/** Whether the person can see this page's talk now: a pane of its own may be folded away, and is looked at with the page it is in. */
function looksOn(): boolean {
  if (document.visibilityState !== "visible") return false;
  if (!state.embedded) return document.hasFocus();
  try {
    return Boolean(window.frameElement?.getClientRects().length) && window.parent.document.hasFocus();
  } catch {
    return document.hasFocus();
  }
}
/** A pane was unfolded, or the page it is in is looked at again: what failed in its talk meanwhile is seen now. */
export function watchLooks() {
  const look = () => { if (state.open) lookAtFailure(state.open); };
  new ResizeObserver(look).observe(document.documentElement);
  window.addEventListener("focus", look);
  const page = window.parent;
  page.addEventListener("focus", look);
  window.addEventListener("pagehide", () => page.removeEventListener("focus", look)); // (else the page keeps all of a pane that is gone)
}

/** What the session did not take goes back into the box, with its pieces; or stands over it when something else is being
 *  written there. */
function offerBack(id: string) {
  const input = pane().querySelector<HTMLTextAreaElement>(".composer textarea");
  if (!input || state.open !== id) return;
  const free = !(redo?.session === id || input.value || readDraft(id) || state.attached.size || picked.length);
  const { fill } = toOffer(state.untaken, id, free);
  if (fill) putBack(id, fill);
  drawUntaken(id);
}
function putBack(id: string, was: Untaken) {
  const input = pane().querySelector<HTMLTextAreaElement>(".composer textarea");
  if (!input || state.open !== id) return;
  letGo(state.untaken, id, was.turn);
  input.value = [input.value.trimEnd(), was.text].filter(Boolean).join("\n\n");
  input.dispatchEvent(new Event("input"));
  for (const piece of was.pieces) if (state.basket.some((one) => one.id === piece)) state.attached.add(piece);
  drawBasket();
}
/** The words that wait over the box for the person to say what is to be done with them. */
function drawUntaken(id: string) {
  const box = pane().querySelector<HTMLElement>(".composer .untaken");
  if (!box) return;
  const shown = (state.untaken.get(id) ?? []).filter((one) => one.shown);
  const view = JSON.stringify(shown.map((one) => [one.turn, one.now]));
  if (box.dataset.view === view) return;
  box.dataset.view = view;
  box.hidden = !shown.length;
  box.replaceChildren(...shown.map((one) => {
    const row = h("div", "follow-up");
    const details = h("details", "");
    const head = h("summary", "", one.now === "doubt" ? "들어갔는지 알 수 없는 말" : "보내지 못한 말");
    head.append(" ", h("span", "follow-up-said", flat(one.text, 80)));
    details.append(head, h("div", "follow-up-text", one.text));
    const press = (label: string, run: () => void) => {
      const made = h("button", "", label);
      made.type = "button";
      made.onclick = () => { run(); drawUntaken(id); tune(); };
      return made;
    };
    row.append(details, press("입력칸에 넣기", () => { putBack(id, one); pane().querySelector<HTMLTextAreaElement>(".composer textarea")?.focus(); }), press("지우기", () => letGo(state.untaken, id, one.turn)));
    return row;
  }));
}

/** Say something to a session, whether or not its talk is open: at once, or, while it is at work, once its turn has
 *  ended. id: what the server tells of it by (the turn that began, or the reservation). */
export async function sayTo(session: Pick<Session, "id" | "activity"> & { inOrca?: Session["inOrca"] }, project: string, text: string): Promise<{ id: string; later: boolean }> {
  const { id } = session;
  if (submitting.has(id)) throw new Error("앞서 보낸 말을 준비하는 중입니다");
  troubles.delete(id);
  const here = state.sessions.get(id) ?? session;
  const payload = { project, session: id, text, pieces: [], ...(here.inOrca && !throughOrca(here) ? { via: "own" } : {}) };
  const later = async () => {
    const { followUp } = await post<{ followUp: FollowUp }>("/api/follow-up", payload);
    followUps.set(id, followUp);
    return { id: followUp.id, later: true };
  };
  if (live?.session === id || session.activity === "running") return later();
  try {
    return { id: (await post<{ turn: string }>("/api/send", payload)).turn, later: false };
  } catch (error) {
    // (it has begun to work since the records were last read)
    if (/다른 곳에서 작업 중|답하는 중/.test((error as Error).message)) return later();
    throw error;
  }
}

/** A talk that shows a session something was just said to from elsewhere takes up its turn, or what waits for it. */
export function saidElsewhere(id: string) { if (state.open === id) void rejoin(id); }

/** The button that follows the selection: shown only over text a piece can be cut from. */
function watchSelection() {
  pane().addEventListener("contextmenu", sayMenu);
  const pick = el<HTMLElement>("pick");
  appendComparisonButton(pick, "pick-compare");
  const compare = el<HTMLButtonElement>("pick-compare");
  pick.onmousedown = (event) => event.preventDefault(); // pressing it must not drop the selection
  pick.onclick = (event) => {
    if ((event.target as HTMLElement).closest("#pick-compare")) return;
    const went = chosen; // dropping the selection forgets what was chosen
    const trace = Boolean((event.target as HTMLElement).closest("#pick-trace"));
    const conclude = Boolean((event.target as HTMLElement).closest("#pick-conclude"));
    document.getSelection()?.removeAllRanges();
    pick.hidden = true;
    const item = went ? texts.get(went.itemId) : undefined;
    if (!went || !item) return;
    if (trace) act.openTrace({ sessionId: item.sessionId, itemId: item.id, start: went.start, end: went.end }, item.text.slice(went.start, went.end).slice(0, 600));
    else if (conclude) void markConclusion(item.id, went.start, went.end);
    else hold(went.itemId, went.start, went.end);
  };
  // the selection can be carried by its button, or by the selected text itself
  const picked = () => { const spec = selectedSpec(); return spec ? [spec] : []; };
  carries(el<HTMLElement>("pick-hold"), picked);
  pane().addEventListener("mousedown", (event) => {
    const selection = document.getSelection();
    if (!chosen || state.bundle || event.button !== 0 || menuPress(event) || !selection || selection.isCollapsed || !selection.rangeCount) return;
    if ((event.target as HTMLElement).closest("button, summary, textarea, a")) return;
    const inside = [...selection.getRangeAt(0).getClientRects()].some((box) => event.clientX >= box.left - 1 && event.clientX <= box.right + 1 && event.clientY >= box.top - 1 && event.clientY <= box.bottom + 1);
    if (!inside) return;
    event.preventDefault(); // the selection stays, and the browser does not drag the text itself
    const went = picked();
    press(event, () => went, () => document.getSelection()?.removeAllRanges()); // a press that goes nowhere drops the selection, as a click does
  });
  document.addEventListener("selectionchange", () => {
    chosen = null;
    const selection = document.getSelection();
    if (selection && !selection.isCollapsed && selection.rangeCount) {
      const range = selection.getRangeAt(0);
      const common = range.commonAncestorContainer;
      const holder = (common.nodeType === Node.ELEMENT_NODE ? (common as Element) : common.parentElement)?.closest<HTMLElement>("[data-item]");
      const item = holder && pane().contains(holder) ? texts.get(holder.dataset.item ?? "") : undefined;
      const start = rawOffset(range.startContainer, range.startOffset, false);
      const end = rawOffset(range.endContainer, range.endOffset, true);
      if (item && start !== null && end !== null && end > start && item.text.slice(start, end).trim()) {
        chosen = { itemId: item.id, start, end: Math.min(end, item.text.length) };
        pick.style.setProperty("--c", colorOf(item.sessionId));
        showComparisonButton(compare, comparisonDestination());
        pick.hidden = false;
        placePick(pick, range);
        return;
      }
    }
    pick.hidden = true;
    compare.hidden = true;
  });
}

// ---------- the talk ----------

function leave() {
  live?.source.close();
  live = null;
}
/** The talk goes, and its box with it: what was being spoken into the box is listened to no longer. */
function gone() {
  leave();
  stopDictation();
  // (and what its session is doing is asked no longer: asked again when a talk is opened on it)
  doingRound += 1;
  window.clearTimeout(doingTimer);
  doingFor = "";
}

export function closeChat() {
  gone();
  dropPicked();
  dropRedo();
  state.open = null;
  state.edge = null;
  state.trace = null;
  state.fresh = null;
  state.focus = null;
  state.minimized = false;
  have = { id: "", count: -1 };
  pane().hidden = true;
  pane().classList.remove("minimized", "term-on");
  el<HTMLElement>("pick").hidden = true;
  drawWinDock();
  act.render();
}

function chip(sign: string, kind: string, id: string, item?: string): HTMLElement {
  const made = h("button", "tie-chip");
  made.append(sign + " " + kind, h("b", "", name(id)));
  made.title = item ? "이 세션의 대화를 그 요청에서 열기" : "이 세션의 대화 열기";
  made.onclick = () => act.openChat(id, item);
  made.onpointerenter = () => act.hover(id);
  made.onpointerleave = () => act.hover(null);
  return made;
}

/** The sessions this one is tied to, as buttons that open them. */
function ties(session: Session): HTMLElement {
  const box = h("div", "ties");
  for (const flow of state.graph.flows) {
    if (flow.to === session.id) box.append(chip("←", flowLabel(flow), flow.from));
    if (flow.from === session.id) box.append(chip("→", flowLabel(flow), flow.to));
  }
  // sessions given the same request: each opens at it, where its answer follows
  for (const one of state.graph.same) {
    if (!one.members.some((member) => member.sessionId === session.id)) continue;
    for (const member of one.members) if (member.sessionId !== session.id) box.append(chip("=", "같은 요청", member.sessionId, member.itemId));
  }
  // sessions that changed the same files: one button that puts them on the map, where the tie is drawn
  const others = state.graph.shares.filter((share) => share.a === session.id || share.b === session.id).map((share) => (share.a === session.id ? share.b : share.a)).filter((id) => !state.sessions.get(id)?.hidden);
  if (others.length) {
    const made = h("button", "tie-chip");
    made.append("≈ 같은 파일을 고친 세션", h("b", "", String(others.length)));
    made.title = "지도에 올립니다: " + others.map(name).join(", ");
    made.onclick = () => { others.forEach((id) => state.on.add(id)); act.render(); };
    box.append(made);
  }
  const kids = state.graph.kids.get(session.id)?.length ?? 0;
  if (kids) {
    const made = h("span", "tie-more");
    made.innerHTML = ICON.branch;
    made.append("서브에이전트·곁가지 " + kids);
    box.append(made);
  }
  box.hidden = !box.childElementCount;
  return box;
}

/** The ways the talk went on from where a request stands: the request itself, and the first request of each fork
 *  that was made before it (a request said again in other words is one). A fork of such a fork, made before its
 *  first request, is another way on from the same place. In the order they were said. */
function waysFrom(item: Said): { sessionId: string; itemId: string; at: number }[] {
  const forks = (state.snap?.links ?? []).filter((link) => link.kind === "fork" && link.from.itemId && state.sessions.has(link.to.sessionId));
  // most requests are where the talk simply went on: only one a fork was made before, or a fork's own, is looked into
  if (!forks.some((link) => link.from.itemId === item.id || link.to.sessionId === item.sessionId)) return [];
  const firstOf = (session: string) => state.snap!.items.find((head) => head.sessionId === session && head.kind === "prompt");
  const heads = new Map(state.snap!.items.map((head) => [head.id, head]));
  // up, while this is the first request of a fork that was made before a request: that request is the same place
  let root = { sessionId: item.sessionId, itemId: item.id };
  for (let guard = 0; guard < 16; guard += 1) {
    const came = forks.find((link) => link.to.sessionId === root.sessionId);
    if (!came || firstOf(root.sessionId)?.id !== root.itemId) break;
    root = { sessionId: came.from.sessionId, itemId: came.from.itemId! };
  }
  // and down from there
  const out = [root];
  for (let at = 0; at < out.length && out.length < 64; at += 1) {
    for (const link of forks) {
      const first = link.from.itemId === out[at].itemId ? firstOf(link.to.sessionId) : undefined;
      if (first && !out.some((one) => one.itemId === first.id)) out.push({ sessionId: link.to.sessionId, itemId: first.id });
    }
  }
  return out.length > 1 ? out.map((one) => ({ ...one, at: heads.get(one.itemId)?.at ?? 0 })).sort((a, b) => a.at - b.at) : [];
}

/** Steps between one place in the talks of several sessions: which of them this is, and the ones before and after it.
 *  head: what the places are, before the steps (none: only the steps). */
function stepBar(places: { sessionId: string; itemId: string }[], here: number, words: { back: string; on: string; count: string; head?: string }): HTMLElement {
  const bar = h("div", "ways");
  if (words.head) bar.append(h("b", "", words.head));
  const step = (by: number, sign: string, label: string) => {
    const to = places[here + by];
    const made = h("button", "", sign);
    made.type = "button";
    made.disabled = !to;
    made.setAttribute("aria-label", label);
    if (to) {
      const client = state.sessions.get(to.sessionId)?.client;
      made.title = label + ": ‘" + flat(name(to.sessionId), 40) + "’" + (client ? " · " + CLIENT[client] : "");
      made.onclick = () => act.openChat(to.sessionId, to.itemId);
      made.onpointerenter = () => act.hover(to.sessionId);
      made.onpointerleave = () => act.hover(null);
    }
    return made;
  };
  const count = h("span", "", here + 1 + "/" + places.length);
  count.title = words.count;
  bar.append(step(-1, "‹", words.back), count, step(1, "›", words.on));
  return bar;
}

/** Under a request from which the talk went on in more than one way: which of them this is, and the steps to the others. */
function waysBar(item: Said): HTMLElement | null {
  const ways = waysFrom(item);
  const here = ways.findIndex((one) => one.itemId === item.id);
  if (here === -1) return null;
  return stepBar(ways, here, { back: "앞 갈래", on: "다음 갈래", count: "이 자리에서 대화가 " + ways.length + "갈래로 이어졌습니다. 요청을 고쳐 보내거나 세션을 갈라 낸 것입니다. 넘기면 그 갈래의 세션이 열립니다" });
}

/** Under a request that was typed into other sessions too: which of them this is, and the steps to the others, where
 *  each one's answer to it follows. In the order the request was said. */
function sameBar(item: Said): HTMLElement | null {
  const one = state.graph.same.find((group) => group.members.some((member) => member.itemId === item.id));
  if (!one) return null;
  const here = one.members.findIndex((member) => member.itemId === item.id);
  return stepBar(one.members, here, { head: "같은 요청", back: "앞 세션", on: "다음 세션", count: "같은 요청을 세션 " + one.members.length + "개에 30분 안에 보냈습니다. 넘기면 그 세션의 같은 요청이 열리고, 그 아래에 그 세션의 답이 있습니다" });
}

function bubble(item: Said, who: "user" | "agent"): HTMLElement {
  const made = h("div", "msg " + who);
  made.dataset.item = item.id;
  const text = h("div", "text");
  const put = (body: string) => {
    if (who === "agent") return rich(text, body);
    plainMath(text, typedPart(body));
  };
  put(item.text);
  made.append(text);
  if (who === "user") made.append(...fileCards(item.text, item.images, item.id), ...sentCards(item.text), ...sentCards(item.added ?? "", true));
  // what can be done with a message stands over it while the pointer is on it
  const acts = h("div", "acts");
  const session = state.sessions.get(item.sessionId);
  if (who === "user" && session && forks(session.client) && top(session) && !state.bundle) {
    const again = h("button", "redo", "고쳐 보내기");
    again.title = "이 요청을 고쳐서 다시 보냅니다. 이 세션은 그대로 두고, 이 요청 앞까지의 대화를 물려받은 새 세션이 갈라져 나옵니다";
    again.onclick = () => void beginRedo(item);
    acts.append(again);
  }
  // the whole of what was said, kept as one piece
  const grab = h("button", "grab", "담기");
  grab.title = "누르면 이 말 전체를 조각으로 담습니다. 끌어서 지도의 세션에 놓을 수도 있습니다. 일부만 담으려면 글을 끌어서 고르세요";
  const whole = () => wholeLength(item);
  grab.onclick = () => hold(item.id, 0, whole());
  carries(grab, () => { const spec = specOf(item.id, 0, whole()); return spec ? [spec] : []; });
  acts.append(grab);
  made.append(acts);
  appendComparisonButton(acts);
  if (who === "user") made.append(...[waysBar(item), sameBar(item)].filter((bar): bar is HTMLElement => bar !== null));
  made.append(...(state.snap?.conclusions ?? []).filter((one) => one.itemId === item.id).map(conclusionCard));
  const long = who === "user" && typedPart(item.text).length > 600;
  if (long) text.classList.add("clip");
  if (item.more || long) {
    const more = h("button", "more", item.more ? "전체 보기 (" + (item.text.length + item.more).toLocaleString() + "자)" : "펼치기");
    const whole = async () => {
      if (item.more) {
        const all = await call<Item>("/api/item?id=" + encodeURIComponent(item.id));
        texts.set(item.id, all);
        wholes.set(item.id, all);
        put(all.text);
      }
      text.classList.remove("clip");
      more.remove();
      unclipped.add(item.id);
    };
    more.onclick = () => void whole();
    made.append(more);
    // (opened before, and the talk was laid out again: open still)
    if (unclipped.has(item.id) && !item.more) {
      text.classList.remove("clip");
      more.remove();
    }
  }
  return made;
}

/** What the agent did between a request and its answer: folded, and filled in only when opened. */
function work(items: Said[], steps?: TurnSteps): HTMLDetailsElement {
  const box = h("details", "work");
  box.dataset.items = items.map((item) => item.id).join(" ") || "steps:" + (steps?.turn ?? "");
  const answers = items.filter((item) => item.kind === "answer").length;
  // a file the record says was made is named apart from one that was changed (only Gemini CLI's record says so)
  const changes = items.filter((item) => item.kind === "change");
  const fileName = (item: Said) => (item.path ?? "").split("/").pop()!;
  const made = [...new Set(changes.filter((item) => item.operation === "create").map(fileName))].filter(Boolean);
  const changed = [...new Set(changes.map(fileName))].filter((name) => name && !made.includes(name));
  const listed = (names: string[]) => names.slice(0, 3).join(", ") + (names.length > 3 ? " 외 " + (names.length - 3) : "");
  const parts: string[] = [];
  if (steps) parts.push("단계 " + steps.count + (steps.failed ? "(실패 " + steps.failed + ")" : ""));
  if (made.length) parts.push("만든 파일 " + listed(made));
  if (changed.length) parts.push("고친 파일 " + listed(changed));
  if (answers) parts.push("중간 말 " + answers);
  const summary = h("summary", "");
  summary.append(h("b", "", "작업 과정"), parts.join(" · "));
  box.append(summary);
  box.addEventListener("toggle", () => {
    if (!box.open || box.dataset.full) return;
    box.dataset.full = "1";
    for (const item of items) {
      const row = h("div", "work-item " + item.kind);
      row.dataset.item = item.id;
      if (item.kind === "change") {
        const parsed = parseDiff(item.text);
        const head = h("div", "diff-head");
        const meta = h("div", "diff-meta");
        if (item.operation === "create") meta.append(h("span", "diff-op create", "생성"));
        else if (item.operation === "edit") meta.append(h("span", "diff-op edit", "수정"));
        const pathEl = h("code", "diff-path", item.path ?? "");
        pathEl.title = item.path ?? "";
        meta.append(pathEl);
        if (parsed.adds) meta.append(h("span", "diff-stat add", "+" + parsed.adds));
        if (parsed.dels) meta.append(h("span", "diff-stat del", "-" + parsed.dels));

        const acts = h("div", "code-acts");
        acts.append(copyButton(() => item.text));

        const body = h("div", "diff-body" + (parsed.lines.length > 14 ? " folded" : ""));
        if (parsed.lines.length > 14) {
          const toggle = h("button", "code-act diff-toggle", "펼치기");
          toggle.type = "button";
          toggle.onclick = (event) => {
            event.stopPropagation();
            const isFolded = body.classList.toggle("folded");
            toggle.textContent = isFolded ? "펼치기" : "접기";
          };
          acts.append(toggle);
        }
        head.append(meta, acts);

        if (parsed.isDiff) {
          appendDiffLines(body, item.text, 0);
        } else {
          const pre = h("pre", "diff-code");
          const code = h("code");
          appendHighlighted(code, item.text, 0, langFromPath(item.path ?? ""));
          pre.append(code);
          body.append(pre);
        }

        row.append(head, body);
        if (item.more) row.append(h("div", "diff-more", "… (" + item.more.toLocaleString() + "자 더 있음)"));
      } else {
        const body = h("div", "");
        body.append(run(item.text, 0));
        if (item.more) body.append("\n… (" + item.more.toLocaleString() + "자 더 있음)");
        row.append(body);
      }
      box.append(row);
    }
    if (steps) void putSteps(box, items, steps);
  });
  return box;
}

/** How many steps a turn took (the tools it ran), and how many failed. What they were is asked for when its fold is opened. */
interface TurnSteps { session: string; turn: string; count: number; failed: number }
/** The open talk's, by turn, as they came with it. The turn under way is not among them (doingBox tells it). */
let talkSteps: { session: string; turns: Record<string, [number, number]> } = { session: "", turns: {} };
/** The steps that were asked for, by turn and how many they were: a fold that was open is filled at once when the talk is laid out again. */
const stepLists = new Map<string, Step[]>();
/** The stretches of steps the reader opened. */
const stepFolds = new Set<string>();

/** The steps of a turn, for the first fold of it (told: the turns that have theirs). */
function stepsFor(session: string, turn: string | null | undefined, told: Set<string>): TurnSteps | undefined {
  const count = turn && talkSteps.session === session ? talkSteps.turns[turn] : undefined;
  if (!turn || !count || told.has(turn)) return undefined;
  told.add(turn);
  return { session, turn, count: count[0], failed: count[1] };
}

const STEP_STATE = { running: "실행 중: ", failed: "실패: ", cut: "끝나기 전에 멈춤: ", done: "" } as const;
function stepRow(step: Pick<Step, "name" | "what" | "state">): HTMLElement {
  const row = h("li", step.state);
  row.append(h("i", ""), h("b", "", step.name), h("span", "", step.what));
  row.title = STEP_STATE[step.state] + step.name + " " + step.what;
  return row;
}

/** Put a turn's steps into its opened fold, each stretch of them where it was taken: before what was said or changed
 *  next. A long stretch is folded once more, with what it was made of on its line. */
async function putSteps(box: HTMLDetailsElement, items: Said[], { session, turn, count }: TurnSteps) {
  const key = session + " " + turn + " " + count;
  let steps = stepLists.get(key);
  if (!steps) {
    const wait = h("div", "work-item steps-wait", "단계를 읽는 중");
    box.append(wait);
    try {
      ({ steps } = await call<{ steps: Step[] }>("/api/steps?session=" + encodeURIComponent(session) + "&turn=" + encodeURIComponent(turn)));
      stepLists.set(key, steps);
      wait.remove();
    } catch {
      const again = h("button", "", "다시 읽기");
      again.type = "button";
      again.onclick = () => {
        wait.remove();
        void putSteps(box, items, { session, turn, count, failed: 0 });
      };
      wait.replaceChildren("단계를 읽지 못했습니다 ", again);
      return;
    }
  }
  const rows = [...box.querySelectorAll<HTMLElement>(":scope > .work-item[data-item]")];
  let from = 0;
  for (let at = 0; at <= items.length && from < steps.length; at += 1) {
    let to = from;
    while (to < steps.length && (at === items.length || steps[to].at <= items[at].at)) to += 1;
    if (to === from) continue;
    const some = steps.slice(from, to);
    const list = h("ol", "doing-steps");
    list.append(...some.map(stepRow));
    const holder = h("div", "work-item work-steps");
    if (some.length <= 5 || !items.length) {
      if (some.length > 12) list.classList.add("whole");
      holder.append(list);
    } else {
      const id = key + " " + from;
      const fold = h("details", "step-fold");
      const kinds = new Map<string, number>();
      for (const step of some) kinds.set(step.name, (kinds.get(step.name) ?? 0) + 1);
      const most = [...kinds].sort((one, other) => other[1] - one[1]);
      const failed = some.filter((step) => step.state === "failed").length;
      const line = h("summary", "");
      line.append(h("b", "", "단계 " + some.length), most.slice(0, 4).map(([name, n]) => name + (n > 1 ? " " + n : "")).join(", ") + (most.length > 4 ? " 외 " + (most.length - 4) : "") + (failed ? " · 실패 " + failed : ""));
      if (some.length > 12) list.classList.add("whole");
      fold.append(line, list);
      fold.open = stepFolds.has(id);
      fold.addEventListener("toggle", () => { if (fold.open) stepFolds.add(id); else stepFolds.delete(id); });
      holder.append(fold);
    }
    box.insertBefore(holder, rows[at] ?? null);
    from = to;
  }
}

/** Something said in a stretch that was taken back: its words, from which a piece can be kept like from any others.
 *  It is not said again from here: it is not of the talk. */
function was(item: Said): HTMLElement {
  const who = item.kind === "prompt" ? "user" : "agent";
  const made = h("div", "msg was " + who);
  made.dataset.item = item.id;
  const text = h("div", "text");
  const put = (body: string) => {
    text.textContent = "";
    if (who === "agent") rich(text, body);
    else plainMath(text, typedPart(body) || "(조각만 보냄)");
  };
  put(item.text);
  made.append(text);
  if (item.images) made.append(h("div", "was-with", "그림 " + item.images + "장이 함께 갔습니다"));
  const acts = h("div", "acts");
  const grab = h("button", "grab", "담기");
  grab.title = "누르면 이 말 전체를 조각으로 담습니다. 지금 대화에는 없는 말이라, 다른 세션은 물론 이 세션에도 다시 보낼 수 있습니다. 일부만 담으려면 글을 끌어서 고르세요";
  const whole = () => wholeLength(item);
  grab.onclick = () => hold(item.id, 0, whole());
  carries(grab, () => { const spec = specOf(item.id, 0, whole()); return spec ? [spec] : []; });
  acts.append(grab);
  made.append(acts);
  appendComparisonButton(acts);
  if (item.more) {
    const more = h("button", "more", "전체 보기 (" + (item.text.length + item.more).toLocaleString() + "자)");
    more.onclick = async () => {
      const all = await call<Item>("/api/item?id=" + encodeURIComponent(item.id));
      texts.set(item.id, all);
      put(all.text);
      more.remove();
    };
    made.append(more);
  }
  return made;
}

/** A stretch of the talk that was said and then taken back: a request of it was said again in another way, or the
 *  talk was taken back to before it. It is folded where it was said, and filled in only when opened. The agent no
 *  longer has it, so nothing in it is said again; a piece can be kept from it and sent on, to this session too. */
function goneFold(session: Session, stretch: Left): HTMLDetailsElement {
  const box = h("details", "gone");
  box.dataset.items = stretch.items.map((item) => item.id).join(" ");
  const asks = stretch.items.filter((item) => item.kind === "prompt");
  const answers = stretch.items.filter((item) => item.kind === "answer" && item.final).length;
  const edited = session.client === "codex";
  const summary = h("summary", "");
  const mark = h("i", "gone-mark");
  mark.innerHTML = ICON.back;
  const first = stretch.items[0];
  summary.append(mark, h("b", "", edited ? "고치기 전의 대화" : "되감기 전의 대화"), h("span", "gone-count", "요청 " + asks.length + (answers ? " · 답 " + answers : "")),
    h("span", "gone-said", flat(typedPart(asks[0]?.text ?? first.text), 80)), h("time", "", day(first.at) + " " + clock(first.at)));
  summary.title = (edited ? "이 뒤의 요청을 고쳐 다시 보내기 전에 오간 말입니다." : "대화를 되감기 전에 오간 말입니다.") + " 누르면 펼칩니다";
  box.append(summary);
  box.addEventListener("toggle", () => {
    if (!box.open || box.dataset.full) return;
    box.dataset.full = "1";
    const inside = h("div", "gone-body");
    inside.append(h("p", "gone-note", (edited ? "Codex 앱에서 요청을 고쳐 다시 보내기 전에 오간 말입니다. " : "Claude Code에서 대화를 되감기 전에 오간 말입니다. ") + "지금 대화에는 들어 있지 않아서 에이전트는 이 말을 기억하지 못합니다. 쓸 만한 것은 조각으로 담아 다른 세션이나 이 세션에 다시 보낼 수 있습니다."));
    let pending: Said[] = [];
    let turn: string | null = null;
    const told = new Set<string>();
    const flush = () => {
      const steps = stepsFor(session.id, pending[0]?.turnId ?? turn, told);
      if (pending.length || steps) inside.append(work(pending, steps));
      pending = [];
    };
    for (const item of stretch.items) {
      if (item.kind === "prompt" || (item.kind === "answer" && item.final)) {
        flush();
        inside.append(was(item));
        turn = item.turnId;
      } else pending.push(item);
    }
    flush();
    box.append(inside);
  });
  return box;
}

// ---------- where a talk stands, and what is kept of it while it is read ----------

/** A talk just opened stands where it is read from (stand), not at its end. */
let opening = false;
/** The session whose talk is laid out whole, the stretch behind the button too. */
let wholeOf = "";
/** The first item of the talk that is laid out, and whose talk: read again, the talk begins no later than there, so
 *  that what is being read stays in it. */
let firstOf = { session: "", item: "" };
/** The long requests the reader opened to their full length: they stay open when the talk is laid out again. */
const unclipped = new Set<string>();
/** The whole of the texts that came cut short and were asked for in full: laid out whole when the talk is laid out
 *  again, so that a reader far down one of them is not left in a shorter text. */
const wholes = new Map<string, Item>();

/** A talk read while it is out of sight, folded away or behind another side of its session, has no view to stand in:
 *  it stands where a talk just opened does once it has one. (A page inside a window does this by itself, for every
 *  talk it held: comparison-pane.ts.) */
let unseen: ResizeObserver | undefined;
function standOnceSeen(body: HTMLElement) {
  unseen?.disconnect();
  const watch = new ResizeObserver(() => {
    if (!body.clientHeight) return;
    watch.disconnect();
    standTalk(body);
  });
  unseen = watch;
  watch.observe(body);
}

/** Where a talk stands when it is opened with nothing in it asked for: at its last request, when that and what
 *  followed are more than the view holds, so that what was asked is read before the answer; else at its end. A
 *  session at work is shown at its end, where its work comes in. */
export function standTalk(body: HTMLElement) {
  const asks = body.querySelectorAll<HTMLElement>(":scope > .msg.user");
  const last = asks[asks.length - 1];
  const working = Boolean(body.querySelector(":scope > .live, :scope > .turn-live"));
  if (last && body.clientHeight && !working) {
    const top = last.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
    if (body.scrollHeight - top > body.clientHeight) {
      body.scrollTop = Math.max(0, top - 10);
      return tellAsk(body);
    }
  }
  body.scrollTop = body.scrollHeight;
  tellAsk(body);
}

/** The request the talk in view answers, in a line at the top of the talk while the request itself is out of sight
 *  above: what the long answer under the eye is an answer to, without going back up for it. Pressed, it goes there. */
function askLine(): HTMLElement {
  const line = h("div", "ask-line");
  line.hidden = true;
  const go = h("button", "");
  go.type = "button";
  go.title = "이 답을 부른 요청으로 갑니다";
  go.append(h("i", "", "요청"), h("span", ""));
  go.onclick = () => {
    const body = line.parentElement;
    const at = line.dataset.at === "live" ? body?.querySelector<HTMLElement>(":scope > .turn-live > .msg.user")
      : line.dataset.at ? body?.querySelector<HTMLElement>(':scope > .msg.user[data-item="' + CSS.escape(line.dataset.at) + '"]') : null;
    if (!body || !at) return;
    body.scrollTop += at.getBoundingClientRect().top - body.getBoundingClientRect().top - 10;
  };
  line.append(go);
  return line;
}
function tellAsk(body: HTMLElement) {
  const line = body.querySelector<HTMLElement>(":scope > .ask-line");
  if (!line) return;
  const top = body.getBoundingClientRect().top;
  let above: HTMLElement | undefined;
  for (const one of body.querySelectorAll<HTMLElement>(":scope > .msg.user[data-item], :scope > .turn-live > .msg.user")) {
    const box = one.getBoundingClientRect();
    if (box.bottom < top + 6) {
      above = one;
      continue;
    }
    // (a request that stands where the line would stand is read where it is: the line would lie over it, saying another)
    if (box.top < top + 36) above = undefined;
    break;
  }
  // (the request just sent is known by its box until the record holds it)
  const said = above ? above.dataset.said ?? texts.get(above.dataset.item ?? "")?.text : undefined;
  const words = said === undefined ? "" : flat(typedPart(said) || "(조각만 보냄)", 160);
  const at = above?.dataset.item ?? "live";
  line.hidden = !words;
  if (!words || (line.dataset.at === at && line.querySelector("span")!.textContent === words)) return;
  line.dataset.at = at;
  line.querySelector("span")!.textContent = words;
}
let askFrame = 0;
function watchAsk(body: HTMLElement) {
  body.addEventListener("scroll", () => {
    cancelAnimationFrame(askFrame);
    askFrame = requestAnimationFrame(() => {
      tellAsk(body);
      if (body.scrollHeight - body.scrollTop - body.clientHeight <= 40) body.querySelector(":scope > .more-below")?.remove();
    });
  }, { passive: true });
}

/** A button at the foot of a talk that is being read higher up: more was said below. */
function moreBelow(body: HTMLElement) {
  if (body.querySelector(":scope > .more-below")) return;
  const box = h("div", "more-below");
  const go = h("button", "", "새 내용 ↓");
  go.type = "button";
  go.title = "읽는 동안 대화에 더해진 말로 갑니다";
  go.onclick = () => {
    box.remove();
    const session = state.open ? state.sessions.get(state.open) : undefined;
    if (session && have.id === session.id && have.count < 0) void drawChat(session.id).then(() => { body.scrollTop = body.scrollHeight; });
    else body.scrollTop = body.scrollHeight;
  };
  box.append(go);
  body.append(box);
}

/** Note where a talk is being read, to put it back there once it is laid out again with what was added: the item at
 *  the top of the view stays where it was, the stretches of work that were opened stay open, and a talk read at its
 *  end stays at its end. What it returns puts it back; it says with a button that there is more below, when the
 *  reader is not at the end. */
function keepView(body: HTMLElement): () => void {
  const top = body.getBoundingClientRect().top;
  const atEnd = body.scrollHeight - body.scrollTop - body.clientHeight <= 80;
  const anchor = [...body.querySelectorAll<HTMLElement>(":scope > [data-item], :scope > details.work")].find((one) => one.getBoundingClientRect().bottom > top + 1);
  const key = anchor?.dataset.item ?? anchor?.dataset.items?.split(" ")[0];
  const offset = anchor ? anchor.getBoundingClientRect().top - top : 0;
  const opened = new Set([...body.querySelectorAll<HTMLDetailsElement>(":scope > details[open]")].map((one) => one.dataset.items?.split(" ")[0] ?? ""));
  const height = body.scrollHeight;
  const told = Boolean(body.querySelector(":scope > .more-below"));
  const steps = body.querySelector<HTMLElement>(":scope > .doing .doing-steps.whole");
  const stepsAt = steps && steps.scrollHeight - steps.scrollTop - steps.clientHeight > 12 ? steps.scrollTop : null;
  return () => {
    const list = stepsAt === null ? null : body.querySelector<HTMLElement>(":scope > .doing .doing-steps.whole");
    if (list) list.scrollTop = stepsAt!;
    for (const one of body.querySelectorAll<HTMLDetailsElement>(":scope > details")) {
      if (!opened.has(one.dataset.items?.split(" ")[0] ?? "") || one.open) continue;
      one.open = true;
      one.dispatchEvent(new Event("toggle"));
    }
    if (atEnd) body.scrollTop = body.scrollHeight;
    else {
      const now = key ? [...body.querySelectorAll<HTMLElement>(":scope > [data-item], :scope > details.work")].find((one) => one.dataset.item === key || one.dataset.items?.split(" ")[0] === key) : undefined;
      if (now) body.scrollTop += now.getBoundingClientRect().top - top - offset;
      if (told || body.scrollHeight > height + 24) moreBelow(body);
    }
    tellAsk(body);
  };
}

// ---------- what a session at work somewhere else is doing now ----------

/** The steps of the turn under way, as the server reads them: from Orca when it runs the turn (orca-chat.ts
 *  readOrcaDoing), which also knows what was said between them and what is asked; else from the client's record (steps.ts). */
interface Doing { at: number; steps: Pick<Step, "id" | "name" | "what" | "state">[]; count: number; said: string; asks?: string }
/** What each session was last found doing. null: no step of a turn under way is known. */
const doings = new Map<string, Doing | null>();
let doingTimer = 0;
let doingFor = "";

function doingBox(id: string): HTMLElement {
  const box = h("div", "doing");
  const doing = doings.get(id);
  box.hidden = true;
  if (!doing) return box;
  // (what it said last is in the talk already when the record has it: it is said here only when it is not)
  const shown = [...pane().querySelectorAll<HTMLElement>(":scope > .talk > .msg.agent")].at(-1)?.textContent ?? "";
  const said = flat(doing.said, 320);
  if (said && !flat(shown, 1e6).includes(said.slice(0, 60))) box.append(h("p", "doing-said", said));
  if (doing.asks) box.append(h("p", "doing-asks", doing.asks));
  if (doing.steps.length) {
    const list = h("ol", "doing-steps" + (doingWhole.has(id) ? " whole" : ""));
    if (doing.count > doing.steps.length) {
      const before = h("li", "before");
      const more = h("button", "", "앞선 단계 " + (doing.count - doing.steps.length) + "개");
      more.type = "button";
      more.disabled = doingWhole.has(id);
      more.title = doingWhole.has(id) ? "가장 최근 60단계까지 보입니다" : "이 턴의 앞선 단계도 봅니다";
      more.onclick = () => {
        doingWhole.add(id);
        doingFor = ""; // (asked again at once, with the earlier steps)
        watchDoing();
      };
      before.append(more);
      list.append(before);
    }
    list.append(...doing.steps.map(stepRow));
    box.append(list);
  }
  box.hidden = !box.childElementCount;
  return box;
}

function drawDoing(id: string) {
  const body = part("talk");
  const old = body?.querySelector<HTMLElement>(":scope > .doing");
  if (!body || !old || state.open !== id) return;
  const atEnd = body.scrollHeight - body.scrollTop - body.clientHeight <= 80;
  const made = doingBox(id);
  // (the earlier steps are read where they were being read; at their end, the newest stays in sight)
  const was = old.querySelector<HTMLElement>(".doing-steps.whole");
  const kept = was && was.scrollHeight - was.scrollTop - was.clientHeight > 12 ? was.scrollTop : null;
  old.replaceWith(made);
  const steps = made.querySelector<HTMLElement>(".doing-steps.whole");
  if (steps) steps.scrollTop = kept ?? steps.scrollHeight;
  if (atEnd) body.scrollTop = body.scrollHeight;
}

/** Ask, once a second while a talk is open on a session at work somewhere else, what it is doing. Nothing is asked
 *  of a session this tool runs itself (its turn is followed as it comes: follow), nor of one that rests. One asking
 *  goes on at a time: each bears the number of its beginning, and ends when another has begun since. */
let doingRound = 0;
/** The sessions whose turn is listed with its earlier steps too (the line of how many there were was pressed). */
const doingWhole = new Set<string>();
function watchDoing() {
  const id = state.open ?? "";
  const session = id ? state.sessions.get(id) : undefined;
  const wanted = Boolean(session && session.activity === "running" && live?.session !== id && !state.bundle && state.tab === "talk");
  if (!wanted) {
    doingRound += 1;
    window.clearTimeout(doingTimer);
    doingFor = "";
    return;
  }
  if (doingFor === id) return;
  window.clearTimeout(doingTimer);
  doingFor = id;
  const round = (doingRound += 1);
  const going = () => round === doingRound && state.open === id;
  const ask = async () => {
    if (!going()) {
      if (round === doingRound) doingFor = ""; // (its talk is gone: asked again when it is back)
      return;
    }
    let wait = 1000;
    try {
      const { doing } = await call<{ doing: Doing | null }>("/api/doing?session=" + encodeURIComponent(id) + (doingWhole.has(id) ? "&more=1" : ""));
      if (!going()) return;
      const before = JSON.stringify(doings.get(id) ?? null);
      doings.set(id, doing);
      if (JSON.stringify(doing) !== before) drawDoing(id);
      if (!doing) wait = 2500; // no step taken yet, or between two turns
    } catch {
      wait = 6000; // an older server, or none
    }
    if (going()) doingTimer = window.setTimeout(ask, document.visibilityState === "visible" ? wait : 5000);
  };
  doingTimer = window.setTimeout(ask, 0);
}

function fill(body: HTMLElement, session: Session, items: Said[], all: boolean, focus?: string, span?: Span, atTop = false) {
  // A turn that is followed here writes into a box of its own (follow), and so does a request that is being sent. The
  // talk may be laid out again meanwhile (it was asked for before the turn was joined): the box goes back in at its
  // end. Left out, the turn would go on unseen, and what it asks could not be answered.
  const followed = live?.session === session.id || submitting.has(session.id) ? body.querySelector<HTMLElement>(":scope > .turn-live") : null;
  body.textContent = "";
  texts.clear();
  const lastPrompt = items.findLast((item) => item.kind === "prompt");
  const lastAnswer = items.findLast((item) => item.kind === "answer" && item.final);
  endAnswer = lastAnswer?.turnId === lastPrompt?.turnId ? lastAnswer : undefined;
  for (const item of items) texts.set(item.id, item);
  leftIds.clear();
  for (const one of left) for (const item of one.items) { texts.set(item.id, item); leftIds.add(item.id); }
  if (all) wholeOf = session.id;
  // (a text that came cut short and was read in full is laid out in full)
  for (const item of items) {
    const whole = wholes.get(item.id);
    if (!whole || !item.more) continue;
    item.text = whole.text;
    delete item.more;
  }
  let from = all || items.length <= LAST ? 0 : items.length - LAST;
  const cut = from;
  while (from > 0 && from < items.length && items[from].kind !== "prompt") from += 1; // start at a request, not in the middle of a turn
  // (no request after there: a turn longer than what is laid out at first. It begins at its own request.)
  if (from >= items.length) for (from = cut; from > 0 && items[from].kind !== "prompt";) from -= 1;
  if (focus && items.findIndex((item) => item.id === focus) < from) from = 0;
  const began = firstOf.session === session.id ? items.findIndex((item) => item.id === firstOf.item) : -1;
  if (began >= 0 && began < from) from = began;
  firstOf = { session: session.id, item: items[from]?.id ?? "" };
  if (from > 0) {
    const more = h("button", "more", "앞선 대화 더 보기");
    more.onclick = () => {
      const tall = body.scrollHeight - body.scrollTop;
      fill(body, session, items, true);
      body.scrollTop = body.scrollHeight - tall; // (what was being read stays where it was: the earlier talk comes in above it)
      tellAsk(body);
      tune();
    };
    body.append(more);
  }
  // A fork's talk is what was said in the fork: what it was given when it was made is the other session's.
  const base = from === 0 && session.origin === "fork" && session.parentId ? state.sessions.get(session.parentId) : undefined;
  if (base) {
    // where in the other session it was made, when that is known: the request it was made before
    const before = state.snap?.links.find((link) => link.kind === "fork" && link.to.sessionId === session.id)?.from.itemId;
    const note = h("button", "fork-note");
    note.innerHTML = ICON.branch;
    note.append(h("span", "", "‘" + flat(base.title, 30) + "’에서 갈라져 나온 세션입니다. 갈라지기 전의 대화는 그 세션에 있습니다."), h("u", "", before ? "갈라진 자리 열기" : "열기"));
    note.onclick = () => act.openChat(base.id, before);
    note.onpointerenter = () => act.hover(base.id);
    note.onpointerleave = () => act.hover(null);
    body.append(note);
  }
  let pending: Said[] = [];
  let lastDay = "";
  let asked: Said | null = null;
  let answered: { asked: Said; at: HTMLElement } | null = null;
  const told = new Set<string>();
  const flush = (turn = asked?.turnId) => {
    const steps = stepsFor(session.id, pending[0]?.turnId ?? turn, told);
    if (pending.length || steps) body.append(work(pending, steps));
    pending = [];
  };
  // what was said and then taken back, by the request it is shown before
  const folds = new Map<string | null, Left[]>();
  for (const one of left) folds.set(one.before, [...(folds.get(one.before) ?? []), one]);
  const unfold = (before: string | null) => {
    const here = folds.get(before);
    if (!here) return;
    flush();
    body.append(...here.map((one) => goneFold(session, one)));
  };
  for (const item of items.slice(from)) {
    unfold(item.id);
    if (item.kind === "prompt") {
      flush();
      if (day(item.at) !== lastDay) body.append(h("div", "stamp", day(item.at) + " " + clock(item.at)));
      lastDay = day(item.at);
      body.append(bubble(item, "user"));
      asked = item;
      answered = null;
    } else if (item.kind === "answer" && item.final) {
      flush(item.turnId);
      const made = bubble(item, "agent");
      if (forks(session.client) && !state.bundle) made.querySelector(".acts")?.prepend(forkButton(session, item));
      body.append(made);
      if (asked) answered = { asked, at: made };
    } else pending.push(item);
  }
  flush();
  unfold(null);
  const waits = awaited.get(session.id);
  if (waits && inRecord(items, waits)) awaited.delete(session.id);
  else if (waits) {
    const box = h("div", "sent-wait");
    box.append(sentBubble(waits.text, waits.at), h("div", "sent-note", "Orca 채팅에 보냈습니다"));
    body.append(box);
  }
  // the answer to the last request can be asked for once more: the same request, said to a fork
  if (answered && forks(session.client) && session.activity !== "running" && top(session) && !state.bundle) {
    const { asked: request, at } = answered;
    const again = h("button", "redo", "다시 받기");
    again.title = "같은 요청을 다시 보내 답을 새로 받습니다. 이 세션은 그대로 두고, 그 요청 앞까지의 대화를 물려받은 새 세션이 갈라져 나옵니다";
    again.onclick = () => void beginRedo(request, true);
    at.querySelector(".acts")?.prepend(again);
  }
  if (session.activity === "running") {
    const busy = h("div", "live");
    if (session.needs) busy.append(h("i", "bang", "!"), session.needs === "approval" ? "허용을 기다리는 중입니다. 이 세션을 연 창에서 답해 주세요" : "질문에 답하기를 기다리는 중입니다");
    else busy.append(h("i", "pulse"), "작업 중");
    body.append(busy);
    if (live?.session !== session.id) {
      body.append(doingBox(session.id)); // what it is doing (watchDoing)
      const steps = body.querySelector<HTMLElement>(":scope > .doing .doing-steps.whole");
      if (steps) steps.scrollTop = steps.scrollHeight; // (the newest step in sight; keepView puts a reader of the earlier ones back)
    }
  }
  if (followed) {
    body.querySelectorAll(":scope > .live, :scope > .doing").forEach((node) => node.remove());
    body.append(followed);
    dropSaid(body, followed);
  } else if (!items.length) body.append(h("div", "stamp none-yet", "아직 주고받은 말이 없습니다"));
  const trouble = troubles.get(session.id);
  if (trouble && items.some((item) => item.kind === "prompt" && item.at > trouble.at)) troubles.delete(session.id); // it went on since, here or elsewhere
  else if (trouble) body.append(h("div", "turn-error", trouble.text));
  let target = focus ? body.querySelector<HTMLElement>('[data-item="' + CSS.escape(focus) + '"]') : null;
  if (focus && !target) {
    // the item is in what was left behind: that is filled in first, and then looked through like the rest
    const behind = [...body.querySelectorAll<HTMLDetailsElement>("details.gone")].find((one) => (one.dataset.items ?? "").split(" ").includes(focus));
    if (behind) {
      behind.open = true;
      behind.dispatchEvent(new Event("toggle"));
      target = behind.querySelector<HTMLElement>('[data-item="' + CSS.escape(focus) + '"]');
    }
  }
  if (focus && !target) {
    // the item is inside a folded stretch of work: open that stretch
    const fold = [...body.querySelectorAll<HTMLDetailsElement>("details.work")].find((one) => (one.dataset.items ?? "").split(" ").includes(focus));
    if (fold) {
      fold.open = true;
      fold.dispatchEvent(new Event("toggle"));
      target = fold.querySelector<HTMLElement>('[data-item="' + CSS.escape(focus) + '"]') ?? fold;
    }
  }
  (CSS as unknown as { highlights?: Map<string, unknown> }).highlights?.delete("piece");
  if (target) {
    unseen?.disconnect();
    target.scrollIntoView({ block: atTop ? "start" : "center" });
    if (atTop) steered = body.scrollTop; // the white line is already where it was opened from
    else report(body); // a talk too short to be moved says where it is all the same
    target.classList.add("flash");
    if (span) {
      // a long request is shown cut short: the stretch to be marked may lie in the part that is folded away
      const folded = target.querySelector(".text.clip");
      if (folded) {
        folded.classList.remove("clip");
        [...target.querySelectorAll<HTMLElement>(":scope > .more")].find((button) => button.textContent === "펼치기")?.remove();
      }
      markSpan(target, span);
    }
  } else {
    if (opening) {
      standTalk(body);
      if (!body.clientHeight && !state.embedded) standOnceSeen(body);
    } else body.scrollTop = body.scrollHeight;
    report(body);
  }
  opening = false;
  body.prepend(askLine());
  tellAsk(body);
  markRedo();
}

// ---------- carrying the talk on ----------

/** Set the box to what can be done now: write; stop the answer under way; or wait for work going on somewhere else. */
// ---------- what goes with a message besides pieces: pictures, other files, and another model ----------

/** A file picked to go with the next message. url: a picture's, to show it small. */
interface Picked { file: File; url: string | null }
let picked: Picked[] = [];
/** The model chosen for the open session's next message; "" is the session's own. */
let wantModel = "";
/** What each client offers to answer with, as the server found out: asked for once a client, and again a while later
 *  while the answer was none (Codex is slow to say the first time it is started, and the server does not wait long). */
const offered = new Map<Client, { id: string; name: string; efforts?: string[]; effort?: string }[]>();
const offeredAt = new Map<Client, number>();
/** How hard each client's model is told to think about a message: chosen once, it stays chosen for that client's
 *  sessions (here and in the browser's storage), as the setting of a client's own app does. "" is the client's own. */
const efforts = new Map<Client, string>();
const EFFORT: Record<string, string> = { minimal: "아주 낮음", low: "낮음", medium: "보통", high: "높음", xhigh: "매우 높음", max: "최대", ultra: "울트라", persistent: "끈질기게" };
function wantEffort(client: Client): string {
  // (read where it is kept each time: a window of its own is another document, and the choice made there is this one's too)
  try {
    const kept = localStorage.getItem("cf-effort-" + client) ?? "";
    efforts.set(client, /^[a-z]{1,16}$/.test(kept) ? kept : "");
  } catch { /* storage may be shut off: the choice lasts for this page only */ }
  return efforts.get(client) ?? "";
}
function setEffort(client: Client, effort: string) {
  efforts.set(client, effort);
  try {
    if (effort) localStorage.setItem("cf-effort-" + client, effort);
    else localStorage.removeItem("cf-effort-" + client);
  } catch { /* the choice then lasts for this page only */ }
}
/** The efforts a client's model can be told to think with: the named model's, or, when the client does not list that
 *  model (Claude Code lists short names), those of the first model that has any. None: the client takes no effort. */
function effortsFor(client: Client, model: string | null | undefined): string[] {
  const list = offered.get(client) ?? [];
  const named = list.find((one) => one.id === model);
  return (named ?? list.find((one) => one.efforts?.length))?.efforts ?? []; // (a model that is listed with none takes none)
}
/** The effort that goes with a message to a client's model now: the one chosen, while that model takes it. */
const effortNow = (client: Client, model: string | null | undefined) => {
  const want = wantEffort(client);
  return want && effortsFor(client, model).includes(want) ? want : "";
};
/** Fill a box of efforts for a client's model. false: there are none to choose from. */
function drawEfforts(select: HTMLSelectElement, client: Client, model: string | null | undefined, fresh = false): boolean {
  const levels = effortsFor(client, model);
  const drawn = JSON.stringify([levels, client, fresh]);
  if (select.dataset.drawn !== drawn) {
    select.dataset.drawn = drawn;
    // (Codex goes on with what the thread's last turn thought with; Claude Code with what it is set to)
    const lastTurn = client === "codex" && !fresh;
    const first = h("option", "", lastTurn ? "지난 턴대로" : "기본");
    first.value = "";
    first.title = lastTurn ? "이 스레드의 지난 턴이 쓰던 대로" : client === "codex" ? "따르는 세션이 쓰던 대로, 없으면 Codex에 설정된 대로" : CLIENT[client] + "에 설정된 대로";
    select.replaceChildren(first, ...levels.map((level) => { const made = h("option", "", (EFFORT[level] ?? level) + " · " + level); made.value = level; return made; }));
  }
  select.value = effortNow(client, model);
  select.classList.toggle("set", Boolean(select.value));
  return levels.length > 0;
}
// chosen in another window (or another tab) of this tool: the box here says the same
window.addEventListener("storage", (event) => {
  if (!event.key?.startsWith("cf-effort-")) return;
  const open = state.open ? state.sessions.get(state.open) : undefined;
  if (state.fresh) tune();
  else if (open) drawModels(open);
});
const PICTURE = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const ROOM = 10 * 1024 * 1024;
const MOST = 8;
const sizeOf = (bytes: number) => (bytes < 1024 ? bytes + "B" : bytes < 1024 * 1024 ? Math.round(bytes / 1024) + "KB" : (bytes / 1024 / 1024).toFixed(1) + "MB");

function dropPicked() {
  for (const one of picked) if (one.url) URL.revokeObjectURL(one.url);
  picked = [];
}

/** Take files to go with the next message: chosen, pasted, or dropped on the pane. A session spoken to only where it
 *  was opened has no box to write in, and takes none: files do not go with what waits. */
function takeFiles(files: Iterable<File>) {
  const box = pane().querySelector<HTMLTextAreaElement>(".composer textarea");
  if (!box || box.disabled || pane().classList.contains("no-send")) return;
  let said = "";
  for (const file of files) {
    if (picked.length >= MOST) { said = "한 번에 " + MOST + "개까지 붙일 수 있습니다"; break; }
    if (picked.reduce((sum, one) => sum + one.file.size, 0) + file.size > ROOM) { said = "붙인 것이 모두 합쳐 10MB를 넘습니다"; break; }
    picked.push({ file, url: PICTURE.has(file.type) ? URL.createObjectURL(file) : null });
  }
  drawPicked(said);
  tune();
}

/** The files picked, in a row over the box; each can be taken off again. */
function drawPicked(said = "") {
  const row = pane().querySelector<HTMLElement>(".composer .files");
  if (!row) return;
  row.textContent = "";
  row.hidden = !picked.length && !said;
  for (const one of picked) {
    const name = one.file.name || "붙여넣은 그림";
    const chip = h("span", "file" + (one.url ? " pic" : ""));
    if (one.url) {
      const img = h("img");
      img.src = one.url;
      img.alt = "";
      chip.append(img);
    } else chip.insertAdjacentHTML("beforeend", ICON.file);
    chip.append(h("b", "", name), h("i", "", sizeOf(one.file.size)));
    chip.title = name + " · " + (one.url ? "그림으로 보냅니다" : "파일로 두고, 어디 있는지 에이전트에게 알려 줍니다");
    const off = h("button", "", "×");
    off.type = "button";
    off.title = "떼기";
    off.onclick = () => {
      if (one.url) URL.revokeObjectURL(one.url);
      picked = picked.filter((other) => other !== one);
      drawPicked();
      tune();
    };
    chip.append(off);
    row.append(chip);
  }
  if (said) row.append(h("span", "files-said", said));
}

/** The files as they are sent: their bytes in base64. */
async function wireFiles(list: Picked[]): Promise<{ name: string; type: string; data: string }[]> {
  const out: { name: string; type: string; data: string }[] = [];
  for (const one of list) {
    const bytes = new Uint8Array(await one.file.arrayBuffer());
    let binary = "";
    for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
    out.push({ name: one.file.name || "pasted." + (one.file.type.split("/")[1] ?? "png"), type: one.file.type, data: btoa(binary) });
  }
  return out;
}

/** What shows of the pictures in the message just sent. (The other files are named by the message itself.) */
function sentPictures(list: Picked[]): HTMLElement | null {
  const pictures = list.filter((one) => one.url);
  if (!pictures.length) return null;
  const row = h("div", "sent-files");
  for (const one of pictures) {
    const img = h("img");
    img.src = one.url!;
    img.alt = one.file.name;
    row.append(img);
  }
  return row;
}

/** What went with a message besides its words: the pictures the record says came with it, and the files it says
 *  were sent along, by name. of: the request, when its pictures can be asked for. The pictures are in the client's
 *  record and are read from there when they come into view; an exported record holds none, and says how many there were. */
function fileCards(text: string, images = 0, of?: string): HTMLElement[] {
  const row = h("div", "sent-files");
  if (images && of && !state.bundle) for (let n = 0; n < images; n += 1) row.append(thumb(pictureOf(of, n), n));
  else if (images) row.append(h("span", "file", "그림 " + images + "개"));
  for (const path of filesIn(text)) {
    const chip = h("span", "file");
    chip.insertAdjacentHTML("beforeend", ICON.file);
    chip.append(h("b", "", path.split("/").pop() ?? path));
    chip.title = path;
    row.append(chip);
  }
  return row.childElementCount ? [row] : [];
}
const pictureOf = (item: string, n: number) => "/api/picture?item=" + encodeURIComponent(item) + "&n=" + n;

/** A picture of a request, small; pressed, it is shown as large as the window lets it be. */
function thumb(src: string, n: number): HTMLElement {
  const img = h("img");
  img.loading = "lazy";
  img.alt = "함께 보낸 그림 " + (n + 1);
  img.title = "누르면 크게 봅니다";
  img.src = src;
  img.onclick = () => showPicture(src);
  img.onerror = () => img.replaceWith(h("span", "file", "그림 (기록에서 꺼내지 못했습니다)"));
  return img;
}
function showModal(content: Node) {
  const veil = h("div", "lightbox");
  veil.append(content);
  const key = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.stopPropagation(); // Escape puts the preview away, and leaves the talk open
    close();
  };
  const close = () => { veil.remove(); window.removeEventListener("keydown", key, true); };
  veil.onclick = close;
  window.addEventListener("keydown", key, true);
  document.body.append(veil);
}
function showPicture(src: string) {
  const img = h("img");
  img.src = src;
  img.alt = "";
  showModal(img);
}
function showSvgModal(svgMarkup: string) {
  const svgEl = importSvgNode(svgMarkup);
  if (!svgEl) return;
  const wrap = h("div", "lightbox-svg");
  wrap.onclick = (event) => event.stopPropagation();
  wrap.append(svgEl);
  showModal(wrap);
}

/** The button that opens the file chooser, the row the chosen files show in, and pasting files into the box. */
function attachParts(box: HTMLTextAreaElement): { clip: HTMLButtonElement; files: HTMLElement; input: HTMLInputElement } {
  const input = h("input", "");
  input.type = "file";
  input.multiple = true;
  input.hidden = true;
  input.onchange = () => { takeFiles(input.files ?? []); input.value = ""; };
  const clip = h("button", "clip");
  clip.type = "button";
  clip.innerHTML = ICON.clip;
  clip.title = "그림이나 파일 붙이기. 입력칸에 붙여넣거나 대화창에 끌어다 놓아도 됩니다";
  clip.setAttribute("aria-label", "그림이나 파일 붙이기");
  clip.onclick = () => input.click();
  const files = h("div", "files");
  files.hidden = true;
  box.addEventListener("paste", (event) => {
    const pasted = [...(event.clipboardData?.files ?? [])];
    if (!pasted.length) return; // words are pasted as words
    event.preventDefault();
    takeFiles(pasted);
  });
  return { clip, files, input };
}

/** Files of the system dropped on the pane go with the next message. (Pieces are carried another way: drag.ts.) */
function watchDrops() {
  const box = pane();
  const files = (event: DragEvent) => Boolean(event.dataTransfer?.types.includes("Files")) && Boolean(box.querySelector(".composer textarea")) && !box.classList.contains("no-send");
  box.addEventListener("dragover", (event) => {
    if (!files(event)) return;
    event.preventDefault();
    box.classList.add("dropping");
  });
  box.addEventListener("dragleave", (event) => { if (!box.contains(event.relatedTarget as Node | null)) box.classList.remove("dropping"); });
  box.addEventListener("drop", (event) => {
    box.classList.remove("dropping");
    if (!files(event)) return;
    event.preventDefault();
    takeFiles(event.dataTransfer?.files ?? []);
  });
}

/** The models the open session's next message can be answered with: what its client offers, and what this client's
 *  sessions on the map were seen to run on. Drawn again only when the choices have changed, so that a list that is
 *  open is not shut under the hand. */
function drawModels(session: Session) {
  const foot = pane().querySelector<HTMLElement>(".composer .composer-foot");
  const select = foot?.querySelector<HTMLSelectElement>(".model:not(.effort, .way) select");
  const effort = foot?.querySelector<HTMLSelectElement>(".effort select");
  if (!foot || !select || !effort) return;
  askModels(session.client, () => {
    const open = state.open ? state.sessions.get(state.open) : undefined;
    if (open?.client === session.client) drawModels(open);
  });
  const names = new Map<string, string>();
  for (const one of offered.get(session.client) ?? []) names.set(one.id, one.name);
  for (const other of [...state.sessions.values()].sort((a, b) => b.updatedAt - a.updatedAt)) if (other.client === session.client && other.model && !names.has(other.model)) names.set(other.model, other.model);
  // With none chosen the session answers with the model its last turn ran on; a Gemini CLI session, with the model the
  // CLI is set to, so the one its last turn ran on is a choice like any other.
  const own = keepsModel(session.client) ? session.model ?? "기본 모델" : CLIENT[session.client] + " 설정대로";
  if (session.model && keepsModel(session.client)) names.delete(session.model);
  if (wantModel && !names.has(wantModel)) wantModel = "";
  const drawn = JSON.stringify([own, ...names]);
  if (select.dataset.drawn !== drawn) {
    select.dataset.drawn = drawn;
    select.textContent = "";
    const first = h("option", "", own);
    first.value = "";
    select.append(first);
    for (const [id, name] of names) {
      const option = h("option", "", name === id ? id : name + " · " + id);
      option.value = id;
      select.append(option);
    }
  }
  select.value = wantModel;
  select.classList.toggle("set", Boolean(wantModel));
  select.parentElement!.hidden = !names.size;
  effort.parentElement!.hidden = !drawEfforts(effort, session.client, wantModel || session.model);
  foot.hidden = !names.size && effort.parentElement!.hidden && !session.inOrca;
}

/** The sessions Orca holds that are to be spoken to from here all the same, not by way of Orca. */
const sendOwn = new Set<string>();
/** Whether what is said next to a session goes by way of Orca. A request said again goes to a fork, which is this tool's to make. */
const throughOrca = (session: Pick<Session, "id"> & { inOrca?: Session["inOrca"] }) => Boolean(session.inOrca) && !state.bundle && !sendOwn.has(session.id) && redo?.session !== session.id;

/** Ask the server what a client offers, unless that is known (then: done is not called); a while after it was told
 *  there is none, it is asked again. done: called once the answer is in. */
function askModels(client: Client, done: () => void) {
  if (offered.has(client) && (offered.get(client)!.length || Date.now() - (offeredAt.get(client) ?? 0) <= 30_000)) return;
  if (!offered.has(client)) offered.set(client, []);
  offeredAt.set(client, Date.now());
  void call<{ models: { id: string; name: string; efforts?: string[]; effort?: string }[] }>("/api/models?client=" + client).then(({ models }) => {
    offered.set(client, models);
    done();
  }).catch(() => {});
}

function tune() {
  if (state.fresh) return tuneNew();
  const session = state.open ? state.sessions.get(state.open) : undefined;
  if (!session) return;
  // A request said again goes to a fork, so it can be sent whatever the session itself is at.
  const again = redo?.session === session.id;
  const later = pane().querySelector<HTMLButtonElement>(".composer .later");
  if (later) {
    later.hidden = !state.attached.size || again;
    later.disabled = submitting.has(session.id);
  }
  const box = pane().querySelector<HTMLTextAreaElement>(".composer textarea");
  const go = pane().querySelector<HTMLButtonElement>(".composer .go");
  if (!box || !go) return; // a session spoken to only where it was opened has no box: what is attached can only wait for it
  const byOrca = throughOrca(session);
  const foot = pane().querySelector<HTMLElement>(".composer .composer-foot");
  const way = foot?.querySelector<HTMLElement>(".way");
  if (foot && way) {
    foot.classList.toggle("by-orca", byOrca); // (the model and how hard it thinks are then Orca's to say)
    way.hidden = !session.inOrca || again;
    way.querySelector("select")!.value = byOrca ? "orca" : "own";
  }
  const after = again && redo?.after;
  const held = forking === session.id || submitting.has(session.id);
  const busy = !again && (live?.session === session.id || session.activity === "running");
  const queued = followUps.get(session.id);
  const chosen = after && redo ? texts.get(redo.item) : undefined;
  const blocked = after && !held
    ? chosen ? forkBlocked(session, chosen) : "고른 답을 현재 대화에서 찾지 못했습니다"
    : "";
  box.disabled = held;
  const title = pane().querySelector<HTMLInputElement>(".composer .fork-title input");
  if (title) title.disabled = held;
  const cancel = pane().querySelector<HTMLButtonElement>(".composer .redo-bar button");
  if (cancel) cancel.disabled = held;
  const sendLabel = after ? "새 세션으로 포크해서 보내기" : again ? "갈라서 새 세션으로 보내기" : busy ? "예약 전송" : "보내기";
  box.placeholder = after ? "포크한 세션의 첫 말을 적어 주세요" : again ? "고친 요청을 적어 주세요" : busy ? "턴이 끝나면 보낼 말" : byOrca ? "Orca 채팅에 이어서 쓰기" : CLIENT[session.client] + " 세션에 이어서 쓰기";
  if (busy) go.textContent = sendLabel;
  else go.innerHTML = ICON.send;
  go.title = queued && !again ? "이 세션에 이미 예약한 메시지가 있습니다" : sendLabel;
  go.setAttribute("aria-label", sendLabel);
  go.classList.toggle("reserve", busy);
  const stopTurn = pane().querySelector<HTMLButtonElement>(".composer .stop-turn");
  if (stopTurn) stopTurn.hidden = live?.session !== session.id;
  // pieces can go by themselves; pictures and files go with words that say what is wanted of them
  go.disabled = held || Boolean(blocked) || (again ? !box.value.trim() : Boolean(queued) || !(box.value.trim() || (state.attached.size && !picked.length)));
  if (!again && picked.length && !box.value.trim()) box.placeholder = "붙인 것과 함께 보낼 말을 적어 주세요";
  const clip = pane().querySelector<HTMLButtonElement>(".composer .clip");
  if (clip) clip.disabled = held;
  drawUntaken(session.id);
  drawFollowUp(session.id, queued);
  for (const button of pane().querySelectorAll<HTMLButtonElement>(".fork-after, .fork-end")) {
    const item = button.dataset.answer ? texts.get(button.dataset.answer) : endAnswer;
    const why = forkBlocked(session, item);
    button.setAttribute("aria-disabled", String(Boolean(why)));
    if (why) button.setAttribute("aria-description", why);
    else button.removeAttribute("aria-description");
    button.title = why || (button.dataset.answer ? "이 답까지의 대화로 새 세션을 포크합니다" : "이 세션을 새 세션으로 포크합니다");
  }
  const why = pane().querySelector<HTMLElement>(".composer .fork-blocked");
  if (why) why.textContent = blocked;
}

// ---------- saying a request again ----------

function forkBlocked(session: Session, item: Said | undefined): string {
  if (!top(session)) return "다른 세션에 딸린 대화는 포크할 수 없습니다";
  if (session.activity === "running" || live?.session === session.id) return "작업 중인 세션입니다. 끝난 뒤에 포크하세요";
  if (forking || submitting.has(session.id)) return "앞서 보낸 말을 준비하는 중입니다";
  if (!item) return "세션 끝에 턴을 끝낸 답이 있어야 포크할 수 있습니다";
  if (leftIds.has(item.id)) return "현재 대화에 남아 있는 답에서만 포크할 수 있습니다";
  if (!item.turnId) return "이 기록에는 포크할 턴이 표시되어 있지 않습니다";
  return "";
}

function forkButton(session: Session, item?: Said): HTMLButtonElement {
  const button = h("button", item ? "fork-after" : "fork-end", item ? "여기서 포크하기" : "세션 포크");
  button.type = "button";
  if (item) button.dataset.answer = item.id;
  button.onclick = () => {
    const current = state.sessions.get(session.id);
    const answer = item ?? endAnswer;
    if (!current || state.open !== session.id || !answer || forkBlocked(current, answer)) return;
    beginAnswerFork(answer, !item);
  };
  return button;
}

function beginAnswerFork(item: Said, end: boolean) {
  const box = pane().querySelector<HTMLTextAreaElement>(".composer textarea");
  if (!box) return;
  if (redo?.after && redo.session === item.sessionId) {
    redo.item = item.id;
    redo.after.end = end;
  } else {
    if (redo) endRedo();
    redo = { session: item.sessionId, item: item.id, after: { end, title: "" }, draft: box.value, attached: [...state.attached], picked, lost: [] };
    box.value = "";
    picked = [];
    state.attached.clear();
    drawPicked();
    drawBasket();
  }
  drawRedo();
  markRedo();
  box.dispatchEvent(new Event("input"));
  box.focus();
}

/** The pieces that came with a request, as pieces that can be attached again: where each was cut from is known from
 *  the line it left on the map (or, for one from another project, from the list of those). */
async function cameWith(item: Said): Promise<Spec[]> {
  const out: Spec[] = [];
  for (const link of state.snap?.links ?? []) {
    const { itemId, start, end, sessionId } = link.from;
    if (link.kind !== "transfer" || link.to.itemId !== item.id || !itemId || start === undefined || end === undefined) continue;
    const whole = await call<Item>("/api/item?id=" + encodeURIComponent(itemId)).catch(() => null);
    out.push({ sessionId, itemId, start, end, text: whole?.text.slice(start, end) || link.excerpt || "", kind: whole?.kind ?? "answer", where: placeOf(sessionId) });
  }
  for (const far of state.snap?.far ?? []) {
    const { itemId, start, end, sessionId, ...where } = far.other;
    if (far.dir !== "in" || far.itemId !== item.id || !itemId || start === undefined || end === undefined) continue;
    out.push({ sessionId, itemId, start, end, text: far.excerpt, kind: "answer", where });
  }
  return out;
}

/** Whether nothing was said in the open talk before a request, so that a fork made there would be given nothing. */
function nothingBefore(item: string): boolean {
  const session = state.open ? state.sessions.get(state.open) : undefined;
  return session?.origin !== "fork" && [...texts.values()].find((one) => one.kind === "prompt")?.id === item;
}

/** The line over the box that says what sending will do while a request is being said again. */
function drawRedo() {
  const bar = pane().querySelector<HTMLElement>(".composer .redo-bar");
  if (!bar) return;
  const on = redo && redo.session === state.open ? redo : null;
  bar.hidden = !on;
  if (!on) return;
  bar.textContent = "";
  const says = h("div", "");
  if (on.after) {
    const title = h("label", "fork-title", "세션 이름");
    const input = h("input", "");
    input.placeholder = "선택 사항";
    input.maxLength = 80;
    input.value = on.after.title;
    input.oninput = () => { if (on.after) on.after.title = input.value; };
    title.append(input);
    says.append(h("b", "", "세션 포크"), on.after.end ? "지금까지의 대화를 물려받습니다." : "고른 답까지의 대화를 물려받습니다.", title, h("span", "redo-lost fork-blocked"));
  } else says.append(h("b", "", "고쳐 보내기"), nothingBefore(on.item)
    ? "첫 요청이어서 물려받을 대화가 없습니다. 같은 폴더와 모델의 새 세션으로 시작합니다."
    : "이 요청 앞까지의 대화를 물려받은 새 세션이 갈라져 나옵니다. 이 세션은 그대로 남습니다.");
  if (on.lost.length) says.append(h("span", "redo-lost", "함께 보냈던 것 가운데 다시 꺼내지 못한 것: " + on.lost.join(", ") + ". 필요하면 다시 붙여 주세요."));
  const cancel = h("button", "", "취소");
  cancel.type = "button";
  cancel.onclick = () => endRedo();
  bar.append(says, cancel);
}

/** Mark, in the talk, the request being said again and what the fork will not know: everything from it onwards. */
function markRedo() {
  const body = part("talk");
  if (!body) return;
  body.querySelectorAll(".redoing, .after-redo").forEach((node) => node.classList.remove("redoing", "after-redo"));
  if (!redo || redo.session !== state.open) return;
  const target = body.querySelector<HTMLElement>(':scope > .msg.' + (redo.after ? 'agent' : 'user') + '[data-item="' + CSS.escape(redo.item) + '"]');
  if (!target) return;
  target.classList.add("redoing");
  for (let node = target.nextElementSibling; node; node = node.nextElementSibling) if (!node.classList.contains("turn-live")) node.classList.add("after-redo");
}

/** The pictures and other files that went with a request, as files to be sent again. The pictures are read from the
 *  client's record; the other files are those this tool kept when the request was sent from here. lost: what could
 *  not be had (a file that is gone, a picture the record no longer gives). */
async function wentWith(item: Said): Promise<{ files: File[]; lost: string[] }> {
  const files: File[] = [];
  const lost: string[] = [];
  const ask = async (path: string) => {
    try {
      const got = await fetch(path);
      return got.ok ? await got.blob() : null;
    } catch {
      return null;
    }
  };
  const END: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
  for (let n = 0; n < (item.images ?? 0); n += 1) {
    const blob = await ask(pictureOf(item.id, n));
    if (blob && PICTURE.has(blob.type)) files.push(new File([blob], "그림 " + (n + 1) + "." + END[blob.type], { type: blob.type }));
    else lost.push("그림 " + (n + 1));
  }
  const paths = filesIn(item.text);
  for (let n = 0; n < paths.length; n += 1) {
    const name = paths[n].split("/").pop() || "파일 " + (n + 1);
    const blob = await ask("/api/attached?item=" + encodeURIComponent(item.id) + "&n=" + n);
    if (blob) files.push(new File([blob], name, { type: "application/octet-stream" }));
    else lost.push(name);
  }
  return { files, lost };
}

/** Let go of the request that was being said again, and of what was kept to be put back. */
function dropRedo() {
  if (redo) for (const one of redo.picked) if (one.url) URL.revokeObjectURL(one.url);
  redo = null;
}

/** Take a request up to say it again: its words go into the box, and its pieces, pictures and files are attached,
 *  to be changed there. same: it is sent as it is, at once (unless something that went with it could not be had). */
async function beginRedo(item: Said, same = false) {
  const session = state.sessions.get(item.sessionId);
  if (!session || state.open !== session.id || forking || submitting.has(session.id)) return;
  let whole = texts.get(item.id) ?? item;
  if (whole.more) {
    const all = await call<Item>("/api/item?id=" + encodeURIComponent(item.id)).catch(() => null);
    if (!all) return;
    whole = all;
    texts.set(item.id, all);
  }
  const pieces = await cameWith(whole);
  const { files, lost } = await wentWith(whole);
  const box = pane().querySelector<HTMLTextAreaElement>(".composer textarea");
  if (!box || state.open !== session.id || forking || submitting.has(session.id)) return; // the pane has gone elsewhere meanwhile
  if (redo?.after) endRedo();
  // what was in the box and with it is kept to be put back; another request taken up meanwhile changes only what is said again
  const before = redo?.session === session.id ? redo : null;
  if (before) dropPicked();
  redo = { session: session.id, item: item.id, draft: before ? before.draft : box.value, attached: before ? before.attached : [...state.attached], picked: before ? before.picked : picked, lost };
  picked = [];
  state.attached = new Set(pieces.map(keep));
  if (pieces.length) keepBasket();
  box.value = typedPart(whole.text);
  takeFiles(files);
  drawBasket();
  drawRedo();
  markRedo();
  box.dispatchEvent(new Event("input")); // the box takes the height of what is in it, and the button what can be done
  if (same && !lost.length && picked.length === files.length) return void submitRedo(session.id);
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
}

/** Give up saying a request again: the box is as it was. */
function endRedo() {
  const was = redo;
  if (!was || forking === was.session) return;
  redo = null;
  const box = pane().querySelector<HTMLTextAreaElement>(".composer textarea");
  if (box && state.open === was.session) {
    box.value = was.draft;
    state.attached = new Set(was.attached.filter((id) => state.basket.some((piece) => piece.id === id)));
    dropPicked();
    picked = was.picked;
    drawPicked();
    box.dispatchEvent(new Event("input"));
  }
  drawBasket();
  drawRedo();
  markRedo();
  tune();
}

/** Wait until a session that has just been begun can be read: its client writes its record a moment after it begins.
 *  given: whether there is no more to wait for (its first turn came to nothing). */
export async function seen(id: string, given: () => boolean = () => false): Promise<boolean> {
  for (let tries = 0; tries < 24; tries += 1) {
    await act.refresh();
    if (state.sessions.has(id)) return true;
    if (given()) return false;
    await new Promise((resolve) => window.setTimeout(resolve, 800));
  }
  return false;
}

/** Send the first request to a fork of the session and open that fork. */
async function submitRedo(id: string) {
  const box = pane().querySelector<HTMLTextAreaElement>(".composer textarea");
  const body = part("talk");
  const going = redo;
  if (!box || !body || !going || going.session !== id || forking) return;
  const session = state.sessions.get(id);
  if (going.after && (!session || forkBlocked(session, texts.get(going.item)))) return;
  const text = box.value.trim();
  if (!text) return;
  stopDictation();
  const along = state.basket.filter((piece) => state.attached.has(piece.id));
  const taken = picked;
  body.querySelectorAll(":scope > .turn-error, :scope > .forking").forEach((node) => node.remove());
  const sending = h("div", "turn-live forking");
  const mine = h("div", "msg user");
  const shown = sentPictures(taken);
  if (shown) mine.append(shown);
  const words = h("div", "text");
  plainMath(words, text);
  mine.append(words);
  const others = taken.filter((one) => !one.url).length;
  if (along.length || others) mine.append(h("div", "sent-note", [along.length ? "조각 " + along.length + "개" : "", others ? "파일 " + others + "개" : ""].filter(Boolean).join(", ") + "와 함께"));
  const wait = h("div", "live");
  wait.append(h("i", "pulse"), going.after ? "세션 포크 중…" : "갈라서 새 세션으로 보내는 중");
  sending.append(mine, wait);
  body.append(sending);
  body.scrollTop = body.scrollHeight;
  forking = id;
  tune();
  try {
    const files = await wireFiles(taken);
    const boundary = going.after ? { after: going.item, title: going.after.title } : { item: going.item };
    const made = await post<{ turn: string; session: string }>("/api/fork", { project: state.snap!.project.id, session: id, ...boundary, text, pieces: along.map(wire), ...(files.length ? { files } : {}), ...(wantModel ? { model: wantModel } : {}), ...(session && effortNow(session.client, wantModel || session.model) ? { effort: effortNow(session.client, wantModel || session.model) } : {}) });
    sent = { turn: made.turn, text, pieces: [], files: taken };
    wentOut(state.untaken, made.session, { turn: made.turn, text, pieces: [] });
    for (const piece of along) state.on.add(home(piece.sessionId)); // so that the line to the fork is on the map
    if (redo === going) {
      dropRedo();
      box.value = "";
      box.style.height = "auto";
      picked = [];
      wantModel = "";
      state.attached.clear();
      drawPicked();
      drawBasket();
      drawRedo();
      markRedo();
    }
    const found = await seen(made.session);
    forking = "";
    if (found) state.on.add(made.session);
    if (state.open !== id) return act.render(); // the pane has gone elsewhere meanwhile: the fork is on the map all the same
    if (found) return act.openChat(made.session);
    wait.remove();
    sending.append(h("div", "turn-error", (going.after ? "세션을 포크했지만" : "세션은 갈라져 나왔지만") + " 기록이 아직 보이지 않습니다. 잠시 뒤 ‘기록 다시 읽기’를 눌러 주세요."));
    tune();
  } catch (error) {
    forking = "";
    sending.remove();
    if (state.open === id) {
      body.append(h("div", "turn-error", (going.after ? "포크하지 못했습니다: " : "갈라 보내지 못했습니다: ") + (error as Error).message));
      body.scrollTop = body.scrollHeight;
    }
    tune();
  }
}

/** The pieces that wait for this session's next prompt, in a line over the box; pressing it shows them. */
function drawWaitbar(session: Session) {
  const bar = pane().querySelector<HTMLButtonElement>(".composer .waitbar");
  if (!bar) return;
  const waiting = (state.snap?.waiting ?? []).filter((piece) => piece.to.sessionId === session.id);
  bar.hidden = !waiting.length;
  if (!waiting.length) return;
  const trouble = hookTrouble(session.client, state.snap!.hooks[session.client], waiting.some((piece) => piece.missed));
  bar.className = "waitbar" + (trouble ? " warn" : "");
  bar.textContent = "";
  const hook = state.snap!.hooks[session.client];
  bar.append(h("b", "", "대기 " + waiting.length), hook === "absent" ? HOOK_KIND[session.client] + "을 설치해야 실립니다" : hook === "untrusted" ? "훅을 승인해야 실립니다" : trouble ? "말을 했는데 실리지 않았습니다" : "이 세션에 다음 말을 치면 함께 갑니다", h("span", "", "보기"));
  bar.title = trouble || (talks(session.client) ? "그 클라이언트의 앱이나 터미널에서 이 세션에 말을 쳐도, 여기서 보내도 함께 갑니다" : saidIn(session) + "에서 이 세션에 말을 치면 함께 갑니다");
  bar.onclick = () => { state.tab = "context"; void drawChat(session.id); };
}

// ---------- conclusions: what the person marked, and who has which ----------

/** Mark a stretch of what was said as a conclusion. It takes the place of no other until the person says so on its card. */
async function markConclusion(itemId: string, start: number, end: number) {
  try {
    await post("/api/conclusions", { project: state.snap!.project.id, item: itemId, start, end });
    await act.refresh();
  } catch (error) {
    part("talk")?.append(h("div", "turn-error", "결론으로 표시하지 못했습니다: " + (error as Error).message));
  }
}

/** What the cards of a talk's conclusions are drawn from: its conclusions, and the pieces of them set to wait. */
const conclusionsOf = (id: string) => JSON.stringify([(state.snap?.conclusions ?? []).filter((one) => one.sessionId === id), (state.snap?.waiting ?? []).filter((piece) => piece.from.sessionId === id).map((piece) => piece.id)]);

/** The cards of the open talk's conclusions, drawn again where they stand when they changed: marking one, or a piece
 *  reaching a session, changes them and nothing else of the talk, which keeps its place on the page. */
function redrawConclusions(id: string) {
  const now = conclusionsOf(id);
  if (now === concluded) return;
  concluded = now;
  for (const made of part("talk")?.querySelectorAll<HTMLElement>(".msg[data-item]") ?? []) {
    made.querySelectorAll(":scope > .concl").forEach((card) => card.remove());
    made.append(...(state.snap?.conclusions ?? []).filter((one) => one.itemId === made.dataset.item).map(conclusionCard));
  }
}

/** Under what a conclusion was cut from: the conclusion, what it takes the place of, and, while nothing takes the
 *  place of it, who has it: the sessions it reached, those that have only a conclusion it takes the place of, and
 *  those at work or waiting that have none. The new conclusion can be set to wait for any of the last two at once. */
function conclusionCard(one: ConclusionView): HTMLElement {
  const all = state.snap?.conclusions ?? [];
  const card = h("div", "concl" + (one.replacedBy ? " stale" : ""));
  const head = h("div", "concl-head");
  head.append(h("b", "", one.replacedBy ? "지난 결론" : "결론"), h("span", "concl-text", "“" + flat(one.text, 90) + "”"));
  card.append(head);
  const newer = all.find((other) => other.id === one.replacedBy);
  if (newer) {
    const row = h("div", "concl-row");
    const go = h("button", "", "새 결론 보기");
    go.onclick = () => act.openChat(newer.sessionId, newer.itemId);
    row.append(h("span", "", "뒤에 표시한 결론 “" + flat(newer.text, 40) + "”이 대신합니다"), go);
    card.append(row);
  } else {
    // the sessions it is set to wait for already, which need it no more
    const waits = new Set((state.snap?.waiting ?? []).filter((piece) => piece.from.itemId === one.itemId && piece.from.start < one.end && piece.from.end > one.start).map((piece) => piece.to.sessionId));
    const picked = new Set<string>();
    const group = (label: string, tip: string, ids: string[], pick: "on" | "off" | null) => {
      const box = h("div", "concl-group");
      const title = h("span", "concl-label", label + " " + ids.length);
      title.title = tip;
      box.append(title);
      for (const id of ids) {
        const who = h("label", "concl-who");
        who.style.setProperty("--c", colorOf(id));
        if (pick && !waits.has(id)) {
          const check = h("input") as HTMLInputElement;
          check.type = "checkbox";
          check.checked = pick === "on";
          if (check.checked) picked.add(id);
          check.onchange = () => { if (check.checked) picked.add(id); else picked.delete(id); };
          who.append(check);
        }
        const open = h("button", "", flat(name(id), 28) + (waits.has(id) ? " · 걸어 둠" : ""));
        open.type = "button";
        open.onclick = () => act.openChat(id);
        open.onpointerenter = () => act.hover(id);
        open.onpointerleave = () => act.hover(null);
        who.append(open);
        box.append(who);
      }
      card.append(box);
    };
    group("받은 세션", "조각이나 붙여넣기로 이 결론을 받았거나, 이 결론이 나온 뒤에 갈라져 나온 세션입니다. 받은 세션이 다시 넘긴 곳까지 셉니다", one.got, null);
    group("지난 결론만 받은 세션", "이 결론이 대신하는 앞 결론만 받고 이 결론은 받지 않은 세션입니다", one.old, "on");
    group("받지 않은 세션", "같은 지도에서 작업 중이거나 답을 기다리는데 이 결론도 앞 결론도 받지 않은 세션입니다", one.none, "off");
    if ([...one.old, ...one.none].some((id) => !waits.has(id))) {
      const send = h("button", "concl-send", "고른 세션에 걸어 두기");
      send.title = "이 결론을 고른 세션마다 걸어 둡니다. 그 세션에 다음 말을 치면 함께 갑니다";
      send.onclick = async () => {
        if (!picked.size) return;
        send.disabled = true;
        try {
          for (const id of picked) await post("/api/queue", { project: state.snap!.project.id, session: id, pieces: [{ sessionId: one.sessionId, itemId: one.itemId, start: one.start, end: one.end }] });
          state.on.add(one.sessionId);
          for (const id of picked) state.on.add(id); // so that the lines of what waits are on the map
          await act.refresh();
        } catch (error) {
          send.disabled = false;
          card.append(h("div", "turn-error", "걸어 두지 못했습니다: " + (error as Error).message));
        }
      };
      card.append(send);
    }
  }
  // what it takes the place of: another conclusion of the same session, or none; and the mark taken off
  const row = h("div", "concl-row");
  const others = all.filter((other) => other.sessionId === one.sessionId && other.id !== one.id);
  if (others.length) {
    const choose = h("select", "concl-replaces") as HTMLSelectElement;
    choose.title = "이 결론이 같은 세션의 어느 결론을 대신하는지 고릅니다. 대신하는 결론을 받은 세션은 지난 결론만 받은 세션이 됩니다";
    choose.append(new Option("대신하는 결론 없음", ""), ...others.map((other) => new Option("“" + flat(other.text, 36) + "”을 대신함", other.id)));
    choose.value = one.replaces ?? "";
    choose.onchange = async () => {
      try {
        await post("/api/conclusions/replace", { id: one.id, replaces: choose.value || null });
        await act.refresh();
      } catch (error) {
        choose.value = one.replaces ?? "";
        card.append(h("div", "turn-error", (error as Error).message));
      }
    };
    row.append(choose);
  }
  const drop = h("button", "", "표시 지우기");
  drop.type = "button";
  drop.onclick = async () => { await post("/api/conclusions/drop", { id: one.id }); await act.refresh(); };
  row.append(drop);
  card.append(row);
  return card;
}

/** Set the attached pieces to wait for this session's next prompt, instead of sending them now. */
async function setToWait(id: string) {
  const along = state.basket.filter((piece) => state.attached.has(piece.id));
  if (!along.length) return;
  const body = part("talk");
  body?.querySelectorAll(":scope > .turn-error").forEach((node) => node.remove());
  try {
    await post("/api/queue", { project: state.snap!.project.id, session: id, pieces: along.map(wire) });
    state.attached.clear();
    for (const piece of along) state.on.add(piece.sessionId); // so that the line of what waits is on the map
    drawBasket();
    tune();
    await act.refresh();
  } catch (error) {
    body?.append(h("div", "turn-error", "걸어 두지 못했습니다: " + (error as Error).message));
    if (body) body.scrollTop = body.scrollHeight;
  }
}

function askCard(turn: string, event: Extract<TurnEvent, { t: "ask" }>): HTMLElement {
  const card = h("div", "ask");
  card.dataset.ask = event.id;
  card.append(h("b", "", event.title));
  if (event.detail) card.append(h("pre", "", event.detail));
  const row = h("div", "ask-row");
  const allow = h("button", "allow", "허용");
  const deny = h("button", "deny", "거절");
  const answer = async (ok: boolean) => {
    allow.disabled = deny.disabled = true;
    try {
      await post("/api/turn/answer", { turn, id: event.id, allow: ok });
    } catch {
      allow.disabled = deny.disabled = false;
    }
  };
  allow.onclick = () => void answer(true);
  deny.onclick = () => void answer(false);
  row.append(allow, deny);
  card.append(row);
  return card;
}

/** What was sent, as it shows before the record is read again. */
function sentBubble(text: string, at = Date.now()): HTMLElement {
  const mine = h("div", "msg user");
  mine.dataset.said = text;
  mine.dataset.at = String(at);
  const typed = typedPart(text);
  if (typed) {
    const words = h("div", "text");
    plainMath(words, typed);
    mine.append(words);
  }
  mine.append(...fileCards(text), ...sentCards(text));
  return mine;
}

/** What was said to a session by way of Orca and is not in the session's record yet: Orca took it, and the turn is
 *  Orca's, so no box of a turn followed here shows it any more. It stays in sight until the record has it. */
const awaited = new Map<string, { text: string; at: number }>();
/** Whether the record holds what was sent (or it was so long ago that it will not come: it was taken back in Orca). */
const inRecord = (items: Said[], { text, at }: { text: string; at: number }) =>
  Date.now() - at > 600_000 || items.some((item) => item.kind === "prompt" && item.at >= at - 2000 && item.text.includes(text.trim().slice(0, 80)));

/** Take out of the talk what the box of the turn followed here tells by itself: its request, when the record holds it
 *  already (the talk was opened, or laid out again, in the middle of the turn), and what came of it. */
function dropSaid(body: HTMLElement, box: HTMLElement) {
  const { said: text, at } = box.querySelector<HTMLElement>(":scope > .msg.user")?.dataset ?? {};
  if (text === undefined) return;
  const said = [...body.querySelectorAll<HTMLElement>(":scope > .msg.user[data-item]")].at(-1);
  const kept = texts.get(said?.dataset.item ?? "");
  // (the same words may have been said before: that request, and its answer, stay)
  if (!said || kept?.text !== text || kept.at < Number(at) - 2000) return;
  while (said.nextSibling && said.nextSibling !== box) said.nextSibling.remove();
  said.remove();
}

/** Show a turn as it happens, from its first event: what was sent, the answer as it is written, what the agent does, what it asks leave for. */
function follow(id: string, turn: string) {
  leave();
  const body = part("talk");
  if (!body) return;
  body.querySelectorAll(":scope > .turn-live, :scope > .none-yet, :scope > .live, :scope > .doing").forEach((node) => node.remove());
  const box = h("div", "turn-live");
  const wait = h("div", "live");
  const waitFor = h("span", "", "답하는 중");
  wait.append(h("i", "pulse"), waitFor);
  box.append(wait);
  body.append(box);
  const put = (node: HTMLElement) => box.insertBefore(node, wait);
  let words: HTMLElement | null = null; // the message being written
  let raw = "";
  let steps: HTMLElement | null = null;
  let asked = { text: "", at: 0 }; // what the turn was begun with
  let byOrca: typeof asked | null = null; // the same, once Orca took it: the turn is then Orca's
  const ours = state.untaken.get(id)?.some((one) => one.turn === turn);
  let taken = false; // the session has said or done something about it
  let frame = 0;
  const paint = () => {
    frame = 0;
    if (words) rich(words, raw);
  };
  const settle = () => { cancelAnimationFrame(frame); paint(); };
  const source = new EventSource("/api/turn/stream?turn=" + encodeURIComponent(turn));
  live = { session: id, turn, source };
  tune();
  source.onmessage = (message) => {
    const event = JSON.parse(message.data) as TurnEvent;
    const stick = body.scrollHeight - body.scrollTop - body.clientHeight < 160;
    if (event.t !== "prompt" && (event.t !== "done" || event.ok) && !taken) {
      taken = true;
      letGo(state.untaken, id, turn);
    }
    if (event.t === "prompt") {
      const mine = sentBubble(event.text, event.at);
      asked = { text: event.text, at: event.at ?? Date.now() };
      const shown = sent.turn === turn ? sentPictures(sent.files) : null; // the pictures just sent from here, while the record does not show them
      if (shown) mine.prepend(shown);
      put(mine);
      dropSaid(body, box);
    } else if (event.t === "break") {
      settle();
      words = null;
      raw = "";
    } else if (event.t === "text") {
      byOrca = null; // (what it answered was heard here after all)
      if (!words) {
        const made = h("div", "msg agent");
        words = h("div", "text");
        made.append(words);
        put(made);
        steps = null;
      }
      raw += event.d;
      if (!frame) frame = requestAnimationFrame(() => { paint(); if (stick) body.scrollTop = body.scrollHeight; });
    } else if (event.t === "step") {
      settle();
      words = null;
      raw = "";
      if (!steps) {
        steps = h("div", "steps");
        put(steps);
      }
      if (event.kind === "orca") byOrca = asked;
      const line = h("div", "step");
      line.append(h("b", "", STEP[event.kind]), h("span", "", event.label));
      steps.append(line);
    } else if (event.t === "ask") {
      settle();
      words = null;
      raw = "";
      steps = null;
      put(askCard(turn, event));
      waitFor.textContent = "허용할지 기다리는 중";
      void act.refresh(); // the map says at once that this session waits to be allowed something
    } else if (event.t === "answered") {
      const card = box.querySelector<HTMLElement>('[data-ask="' + CSS.escape(event.id) + '"]');
      card?.querySelector(".ask-row")?.replaceChildren(event.allow ? "허용했습니다" : "거절했습니다");
      card?.classList.add("closed");
      if (!box.querySelector(".ask:not(.closed)")) waitFor.textContent = "답하는 중";
      void act.refresh();
    } else if (event.t === "done") {
      settle();
      source.close();
      wait.remove();
      if (!event.ok) {
        const text = event.error ?? "끝내지 못했습니다";
        troubles.set(id, { text, at: Date.now() });
        box.append(h("div", "turn-error", text));
        if (!taken && ours) {
          const was = state.untaken.get(id)?.find((one) => one.turn === turn);
          if (was) was.now = event.maybe ? "doubt" : "back";
          offerBack(id);
          if (!event.maybe) box.querySelector(".msg.user")?.remove(); // (they are in the box, or over it)
        }
      }
      if (event.ok && byOrca) awaited.set(id, byOrca);
      if (live?.turn === turn) live = null;
      have = { id: have.id, count: -1 }; // the record has grown: read it again
      tune();
      void rejoin(id);
      void act.refresh();
      window.setTimeout(() => void act.refresh(), 3000); // once more, in case the client was still writing its record
    }
    if (stick) body.scrollTop = body.scrollHeight;
  };
  source.onerror = () => {
    if (live?.turn !== turn) return;
    leave();
    wait.remove();
    box.append(h("div", "turn-error", "화면과 서버 사이가 끊겼습니다. 답은 세션의 기록에 남습니다."));
    tune();
  };
  body.scrollTop = body.scrollHeight;
}

async function submit(id: string) {
  const box = pane().querySelector<HTMLTextAreaElement>(".composer textarea");
  const session = state.sessions.get(id);
  if (!box || box.disabled || !session || state.open !== id || state.bundle || !top(session)) return;
  if (redo?.session === id) return submitRedo(id);
  if (followUps.has(id)) return;
  const reserve = live?.session === id || session.activity === "running";
  const draft = box.value;
  const text = draft.trim();
  const along = state.basket.filter((piece) => state.attached.has(piece.id));
  const going = [...picked];
  const byOrca = throughOrca(session);
  const model = byOrca ? "" : wantModel;
  const effort = byOrca ? "" : effortNow(session.client, model || session.model);
  const project = state.snap!.project.id;
  if (!text && (going.length || !along.length)) return;
  stopDictation(); // (what is in the box goes now: what is said after that is not of it)
  const body = part("talk");
  body?.querySelectorAll(":scope > .turn-error").forEach((node) => node.remove());
  let sending: HTMLElement | undefined;
  if (!reserve) {
    troubles.delete(id);
    // Show the prompt before the server has finished reading the records and starting the turn.
    sending = h("div", "turn-live");
    const mine = sentBubble(text);
    const shown = sentPictures(going);
    if (shown) mine.prepend(shown);
    const others = going.filter((one) => !one.url).length;
    if (along.length || others) mine.append(h("div", "sent-note", [along.length ? "조각 " + along.length + "개" : "", others ? "파일 " + others + "개" : ""].filter(Boolean).join(", ") + "와 함께"));
    const wait = h("div", "live");
    wait.append(h("i", "pulse"), "보내는 중");
    sending.append(mine, wait);
    body?.append(sending);
    if (body) body.scrollTop = body.scrollHeight;
  }
  submitting.add(id);
  checkingTurn.get(id)?.abort();
  checkingTurn.delete(id);
  tune();
  try {
    const pieces = along.map(wire);
    const files = await wireFiles(going);
    const payload = { project, session: id, text, pieces, ...(files.length ? { files } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(session.inOrca && !byOrca ? { via: "own" } : {}) };
    let turn: string | undefined;
    if (reserve) {
      const { followUp } = await post<{ followUp: FollowUp }>("/api/follow-up", payload);
      followUps.set(id, followUp);
    } else {
      ({ turn } = await post<{ turn: string }>("/api/send", payload));
      sent = { turn, text, pieces: along.map((piece) => piece.id), files: going };
      wentOut(state.untaken, id, { turn, text, pieces: sent.pieces });
    }
    const saved = readDraft(id);
    if (saved === draft) saveDraft(id, "");
    for (const piece of along) state.attached.delete(piece.id);
    if (state.open === id) {
      const current = pane().querySelector<HTMLTextAreaElement>(".composer textarea");
      if (current?.value === draft) {
        current.value = saved === draft ? "" : saved;
        current.dispatchEvent(new Event("input"));
      }
      if (box.isConnected) {
        picked = picked.filter((one) => !going.includes(one));
        if (reserve) for (const one of going) if (one.url) URL.revokeObjectURL(one.url);
        if (wantModel === model && keepsModel(session.client)) wantModel = "";
        drawPicked();
        drawBasket();
      }
      if (turn) follow(id, turn);
    }
    for (const piece of along) state.on.add(owner(piece.sessionId)?.id ?? piece.sessionId);
    window.setTimeout(() => void act.refresh(), 2500);
  } catch (error) {
    sending?.remove();
    if (state.open === id) {
      const talk = part("talk");
      talk?.append(h("div", "turn-error", (reserve ? "예약하지 못했습니다. " : "보내지 못했습니다. ") + (error as Error).message));
      if (talk) talk.scrollTop = talk.scrollHeight;
    }
  } finally {
    submitting.delete(id);
    if (state.open === id) {
      tune();
      if (box.isConnected && document.activeElement === document.body) box.focus({ preventScroll: true });
      void rejoin(id);
    }
  }
}

function composerCommands(id: string): ComposerCommand[] {
  const session = state.sessions.get(id);
  if (!session) return [];
  const canFork = forks(session.client) && top(session);
  const lastRequest = [...texts.values()].reverse().find((item) => item.sessionId === id && item.kind === "prompt" && !leftIds.has(item.id));
  const unsupported = "이 세션에서 사용할 수 없습니다";
  return [
    { name: "/fork", label: "마지막 답에서 세션 포크", disabled: canFork ? forkBlocked(session, endAnswer) || undefined : unsupported,
      run: () => pane().querySelector<HTMLButtonElement>(".chat-head .fork-end")?.click() },
    { name: "/summary", label: "대화 요약을 바구니에 담기", disabled: !canFork ? unsupported : summarizing.has(id) ? "요약하는 중입니다" : undefined,
      run: () => pane().querySelector<HTMLButtonElement>(".chat-head .sum-act")?.click() },
    { name: "/terminal", label: "터미널 탭 열기", disabled: state.alone ? unsupported : undefined,
      run: () => {
        if (state.tab !== "terminal") act.toggleTerminalTab();
        else focusTerminal(id);
      } },
    { name: "/redo", label: "마지막 요청 고쳐 보내기", disabled: !canFork ? unsupported : (forking || submitting.has(id)) ? "진행 중인 작업이 끝난 뒤 다시 시도하세요" : lastRequest ? undefined : "고칠 요청이 없습니다",
      run: () => { if (lastRequest) void beginRedo(lastRequest); } },
  ];
}

function drawFollowUp(id: string, queued: FollowUp | undefined) {
  const row = pane().querySelector<HTMLElement>(".composer .reserved");
  if (!row) return;
  row.hidden = !queued;
  if (!queued) {
    delete row.dataset.view;
    row.replaceChildren();
    return;
  }
  const view = JSON.stringify([queued.id, queued.status, queued.text, queued.error]);
  if (row.dataset.view === view) return;
  row.dataset.view = view;
  const label = queued.status === "failed" ? "예약 전송 실패" : queued.status === "sending" ? "예약 메시지 보내는 중" : "턴 종료 후 전송";
  const attachments = [queued.pieces ? "조각 " + queued.pieces + "개" : "", queued.files ? "파일 " + queued.files + "개" : ""].filter(Boolean);
  const details = h("details", "");
  const head = h("summary", "", [label, ...attachments].join(" · "));
  if (queued.text) head.append(" ", h("span", "follow-up-said", flat(queued.text, 80))); // what waits is told while it is folded, too
  details.append(head);
  if (queued.text) details.append(h("div", "follow-up-text", queued.text));
  if (queued.error) details.append(h("p", "turn-error", queued.error));
  if (queued.status === "failed") details.open = true;
  const press = (label: string, to: "cancel" | "again", wrong: string) => {
    const made = h("button", "", label);
    made.type = "button";
    made.onclick = async () => {
      if (cancelling.has(id)) return;
      cancelling.add(id);
      checkingTurn.get(id)?.abort();
      checkingTurn.delete(id);
      made.disabled = true;
      try {
        const { ok } = await post<{ ok: boolean }>("/api/follow-up/" + to, { session: id, id: queued.id });
        if (ok && followUps.get(id)?.id === queued.id) {
          if (to === "cancel") followUps.delete(id);
          else followUps.set(id, { ...queued, status: "waiting", error: undefined });
        }
      } catch (error) {
        if (state.open === id) part("talk")?.append(h("div", "turn-error", wrong + " " + (error as Error).message));
      } finally {
        cancelling.delete(id);
        made.disabled = false;
        if (state.open === id) {
          tune();
          void rejoin(id);
        }
      }
    };
    return made;
  };
  row.replaceChildren(details);
  if (queued.status === "failed") {
    const again = press("다시 보내기", "again", "다시 보내지 못했습니다.");
    again.title = "적은 그대로 다시 보냅니다. 세션이 작업 중이면 그 턴이 끝난 뒤에 갑니다";
    row.append(again);
  }
  if (queued.status !== "sending") row.append(press("예약 취소", "cancel", "예약을 취소하지 못했습니다."));
}

function composer(form: HTMLFormElement, id: string) {
  const redoBar = h("div", "redo-bar");
  redoBar.hidden = true;
  const waitbar = h("button", "waitbar");
  waitbar.type = "button";
  waitbar.hidden = true;
  const basket = h("div", "basket");
  const untaken = h("div", "untaken");
  untaken.hidden = true;
  untaken.setAttribute("aria-live", "polite");
  const reserved = h("div", "follow-up reserved");
  reserved.hidden = true;
  reserved.setAttribute("aria-live", "polite");
  const menu = h("div", "composer-menu");
  menu.hidden = true;
  const row = h("div", "composer-row");
  const box = h("textarea", "");
  box.rows = 1;
  box.setAttribute("aria-label", "세션에 보낼 메시지");
  box.setAttribute("aria-description", "@로 파일 경로를 찾고 /로 명령을 엽니다");
  const savedDraft = readDraft(id);
  if (savedDraft) {
    box.value = savedDraft;
    requestAnimationFrame(() => {
      box.style.height = "auto";
      box.style.height = Math.min(140, box.scrollHeight) + "px";
    });
  }
  const later = h("button", "later", "다음 말에 싣기");
  later.type = "button";
  later.hidden = true;
  later.title = "지금 보내지 않고 걸어 둡니다. 이 세션에 다음 말을 칠 때 붙인 조각이 함께 갑니다. Codex 앱이나 터미널에서 쳐도 됩니다";
  later.onclick = () => void setToWait(id);
  const go = h("button", "go");
  go.type = "submit";
  const stop = h("button", "stop-turn");
  stop.type = "button";
  stop.hidden = true;
  stop.innerHTML = ICON.stop;
  stop.title = "현재 턴 멈추기";
  stop.setAttribute("aria-label", stop.title);
  stop.onclick = () => {
    if (live?.session === id) void post("/api/turn/stop", { turn: live.turn }).catch(() => {});
  };
  const { clip, files, input } = attachParts(box);
  const speak = dictation(box);
  const foot = h("div", "composer-foot");
  const label = h("label", "model");
  const select = h("select", "");
  select.title = "다음 말에 답할 모델. 바꾸면 이 세션은 그 뒤로도 그 모델로 답합니다";
  select.onchange = () => {
    wantModel = select.value;
    const open = state.sessions.get(id);
    if (open) drawModels(open); // (what it can be told to think with goes by the model)
  };
  label.append(h("span", "", "모델"), select);
  const effortLabel = h("label", "model effort");
  const effort = h("select", "");
  effort.title = "얼마나 깊이 생각하고 답할지. 고르면 이 클라이언트의 세션에 보내는 말마다 그대로 씁니다";
  effort.onchange = () => {
    const open = state.sessions.get(id);
    if (!open) return;
    setEffort(open.client, effort.value);
    effort.classList.toggle("set", Boolean(effort.value));
  };
  effortLabel.append(h("span", "", "추론"), effort);
  // Orca holds this session as a chat: by way of Orca, or in a process of this tool's own
  const wayLabel = h("label", "model way");
  wayLabel.hidden = true;
  const way = h("select", "");
  for (const [value, words] of [["orca", "Orca 채팅"], ["own", "여기서 따로"]] as const) {
    const option = h("option", "", words);
    option.value = value;
    way.append(option);
  }
  way.title = "Orca에 열려 있는 세션입니다. ‘Orca 채팅’으로 보내면 Orca 창에도 함께 뜨고, 모델과 추론, 허용은 Orca에서 정한 대로입니다. ‘여기서 따로’는 이 화면이 직접 이어 쓰며 모델과 추론을 고를 수 있지만, 보낸 말이 Orca 창에는 바로 뜨지 않습니다";
  way.onchange = () => {
    if (way.value === "own") sendOwn.add(id);
    else sendOwn.delete(id);
    tune();
  };
  wayLabel.append(h("span", "", "보낼 곳"), way);
  foot.append(wayLabel, label, effortLabel);
  foot.hidden = true;
  // the words have the width of the box to themselves; what goes with them, and the sending, are in the row under
  row.append(box, clip, speak.mic, foot, later, stop, go);
  form.append(redoBar, waitbar, untaken, reserved, basket, files, row, speak.note, input, menu);
  composerMenu(box, menu, {
    async files(query, signal) {
      const params = new URLSearchParams({ project: state.snap!.project.id, session: id, q: query });
      const { paths } = await call<{ paths: string[] }>("/api/session/files?" + params, signal);
      return paths;
    },
    commands: () => composerCommands(id),
  });
  box.oninput = () => {
    if (redo?.session !== id) saveDraft(id, box.value);
    box.style.height = "auto";
    box.style.height = Math.min(140, box.scrollHeight) + "px";
    tune();
  };
  form.onkeydown = (event) => {
    if (event.key === "Escape" && redo?.session === id) {
      event.stopPropagation(); // Escape leaves the talk open
      endRedo();
    }
  };
  box.onkeydown = (event) => {
    // Enter sends, Shift+Enter breaks the line; an Enter that only settles a Hangul syllable does neither
    if (event.defaultPrevented || event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!go.disabled) form.requestSubmit(go);
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    void submit(id);
  };
}

/** Where a session that is not carried on here is spoken to. */
const saidIn = (session: Session) => CLIENT[session.client];

/** The box of a session spoken to only where it was opened (the Gemini app): nothing is sent from here, but
 *  the attached pieces can be set to wait there for its next prompt. */
function waitsBox(form: HTMLFormElement, session: Session) {
  const waitbar = h("button", "waitbar");
  waitbar.type = "button";
  waitbar.hidden = true;
  const later = h("button", "later", "다음 말에 싣기");
  later.type = "button";
  later.hidden = true;
  later.title = "붙인 조각을 걸어 둡니다. " + saidIn(session) + "에서 이 세션에 다음 말을 칠 때 함께 갑니다";
  later.onclick = () => void setToWait(session.id);
  const row = h("div", "composer-row");
  row.append(h("p", "waits-note", "대화는 " + saidIn(session) + "에서 이어서 쓸 수 있습니다. 조각은 걸어 두면 거기서 칠 다음 말과 함께 갑니다."), later);
  form.append(waitbar, h("div", "basket"), row);
  form.onsubmit = (event) => event.preventDefault();
}

/** Drop a reservation that was cancelled from outside this pane (such as the session's right-click menu). */
export function clearFollowUp(id: string, followUpId?: string) {
  const held = followUps.get(id);
  if (!held || (followUpId && held.id !== followUpId)) return;
  followUps.delete(id);
  if (state.open === id) tune();
}

/** Re-read the open session's active turn and reservation when the server says reservations changed. */
export function syncFollowUp(id: string) {
  if (state.open === id) void rejoin(id);
}

/** Learn what this server queued or started for this session, including from another window. */
async function rejoin(id: string) {
  const session = state.sessions.get(id);
  if (state.bundle || !session || !talks(session.client) || !top(session) || checkingTurn.has(id) || submitting.has(id) || cancelling.has(id)) return;
  const check = new AbortController();
  checkingTurn.set(id, check);
  try {
    const { turn, followUp } = await call<{ turn: string | null; followUp?: FollowUp | null }>("/api/turn/active?session=" + encodeURIComponent(id), check.signal);
    if (check.signal.aborted || state.open !== id) return;
    if (followUp) followUps.set(id, followUp);
    else followUps.delete(id);
    if (turn && live?.session !== id) follow(id, turn);
    else tune();
  } catch { /* the next refresh can try again */ }
  finally {
    if (checkingTurn.get(id) === check) checkingTurn.delete(id);
  }
}

// ---------- context: what a session took and gave, and what went along a line ----------

/** Follow the piece a link carried. */
const follow_ = (link: Link) => act.openTrace({ sessionId: link.from.sessionId, itemId: link.from.itemId!, start: link.from.start ?? 0, end: link.from.end ?? 1e9 }, link.excerpt ?? "");

/** One thing that went from a session to another, with the ways to where it was said and where it arrived. */
function linkCard(link: Link, facing: "from" | "to" | "both"): HTMLElement {
  const found = link.grade === "paste"; // not in any record: found by matching text
  const card = h("div", "ctx-card" + (found ? " found" : ""));
  card.style.setProperty("--c", colorOf(link.from.sessionId));
  const other = owner(facing === "to" ? link.to.sessionId : link.from.sessionId)?.id ?? link.from.sessionId;
  const head = h("div", "ctx-meta");
  const kind = LINK[link.kind] + (found ? " 흔적" : "") + (link.summary ? " · 요약" : "");
  head.append(h("span", "", facing === "both" ? kind : (facing === "from" ? "← " : "→ ") + kind));
  if (facing !== "both") head.append(h("b", "", name(other)));
  head.append(h("span", "ctx-when", day(link.to.at) + " " + clock(link.to.at)));
  // a fork made before a request took what was said before that request, and no more
  const before = link.kind === "fork" && link.from.itemId ? state.snap?.items.find((head) => head.id === link.from.itemId) : undefined;
  // a file read: which, from the project's folder on
  const file = link.kind === "read" ? folderName(link.path ?? "") : "";
  const whole = before ? "‘" + flat(before.label, 36) + "’ 요청 앞까지의 대화" : file ? file + " · 고친 다음에 읽었습니다" : STANDS[link.kind] ?? LINK[link.kind];
  const body = h("div", "ctx-text" + (ofText(link) ? "" : " whole"), ofText(link) ? (link.excerpt ?? "") + ((link.chars ?? 0) > (link.excerpt?.length ?? 0) ? "…" : "") : whole);
  const row = h("div", "ctx-row");
  const jump = (label: string, session: string, item?: string, span?: Span) => {
    const made = h("button", "", label);
    made.onclick = () => act.openChat(session, item, span);
    row.append(made);
  };
  jump(before ? "갈라진 자리" : file ? "고친 자리" : "나온 자리", link.from.sessionId, link.from.itemId, fromSpan(link));
  jump(file ? "읽은 턴" : "받은 자리", link.to.sessionId, link.to.itemId, toSpan(link));
  if (ofText(link) && link.from.itemId && !link.summary) { // a summary was written for this, and is no stretch of anything said before
    const trace = h("button", "", "역추적");
    trace.title = "이 글이 처음 나온 곳까지 거슬러 가고, 그 뒤 어디로 퍼졌는지 봅니다";
    trace.onclick = () => follow_(link);
    row.append(trace);
  }
  if (link.chars) row.append(h("span", "", link.chars.toLocaleString() + (found ? "자 같음" : "자")));
  if (found) card.title = "기록에 남은 전달이 아닙니다. 이 요청에 친 글이, 다른 세션이 먼저 한 말이나 변경과 같아서 찾았습니다";
  if (file) card.title = (link.path ?? "") + "\n이 파일을 고친 뒤에 다른 세션이 읽었다고 기록에 있습니다. 읽은 것을 그 세션이 썼는지는 기록만으로 알 수 없습니다";
  card.append(head, body, row);
  card.onpointerenter = () => act.hover(other);
  card.onpointerleave = () => act.hover(null);
  return card;
}

/** A piece set to go and not yet gone, with the way to take it back. */
function waitCard(piece: Waiting, facing: "from" | "to" | "both"): HTMLElement {
  const card = h("div", "ctx-card wait");
  card.style.setProperty("--c", colorOf(piece.from.sessionId));
  const other = facing === "to" ? piece.to.sessionId : piece.from.sessionId;
  const there = state.sessions.has(other) ? undefined : facing === "to" ? piece.to.where : piece.from.where; // the other end, when it is in another project
  const head = h("div", "ctx-meta");
  head.append(h("span", "", (facing === "both" ? "대기" : facing === "from" ? "← 대기" : "→ 대기") + (piece.from.summary ? " · 요약" : "")));
  if (facing !== "both") head.append(h("b", "", there ? there.title : name(other)));
  if (there) head.append(h("span", "ctx-far", "프로젝트 " + there.projectName));
  head.append(h("span", "ctx-when", day(piece.at) + " " + clock(piece.at)));
  const body = h("div", "ctx-text", piece.excerpt + (piece.chars > piece.excerpt.length ? "…" : ""));
  card.append(head, body);
  const to = state.sessions.get(piece.to.sessionId);
  const trouble = to ? hookTrouble(to.client, state.snap!.hooks[to.client], piece.missed) : "";
  if (trouble) card.append(h("div", "ctx-warn", trouble));
  const row = h("div", "ctx-row");
  const back = h("button", "", "대기 취소");
  back.title = "걸어 둔 것을 취소합니다. 다음 말에 실리지 않습니다. 조각은 바구니에 그대로 있습니다";
  back.onclick = async () => {
    back.disabled = true;
    await post("/api/queue/cancel", { session: piece.to.sessionId, id: piece.id }).catch(() => {});
    await act.refresh();
  };
  const see = h("button", "", "나온 자리");
  see.onclick = () => (state.sessions.has(piece.from.sessionId) || !piece.from.where ? act.openChat(piece.from.sessionId, piece.from.itemId, { start: piece.from.start, end: piece.from.end }) : act.openElsewhere(piece.from.where.project, piece.from.sessionId, piece.from.itemId, { start: piece.from.start, end: piece.from.end }));
  row.append(back, see, h("span", "", piece.chars.toLocaleString() + "자"));
  card.append(row);
  card.onpointerenter = () => act.hover(other);
  card.onpointerleave = () => act.hover(null);
  return card;
}

function section(box: HTMLElement, title: string, count: number, none: string, cards: HTMLElement[]) {
  const head = h("div", "ctx-head");
  head.append(title, h("b", "", String(count)));
  box.append(head);
  if (cards.length) box.append(...cards);
  else box.append(h("div", "ctx-none", none));
}

function drawContext(session: Session) {
  const box = part("ctx");
  if (!box) return;
  box.textContent = "";
  const held = state.basket.map((piece) => {
    const card = h("div", "ctx-card");
    card.style.setProperty("--c", colorOf(piece.sessionId));
    const head = h("div", "ctx-meta");
    const far = afar(piece); // from a session of another project: it can be sent from here, and seen there
    head.append(h("span", "", piece.summary ? "요약" : KIND[piece.kind] + "에서"), h("b", "", whose(piece)));
    if (far) head.append(h("span", "ctx-far", "프로젝트 " + (piece.where?.projectName || "다른 곳")));
    const body = h("div", "ctx-text", piece.text);
    const row = h("div", "ctx-row");
    const on = state.attached.has(piece.id);
    const attach = h("button", on ? "on" : "", on ? "붙임" : "이 세션에 보낼 말에 붙이기");
    attach.onclick = () => {
      if (on) state.attached.delete(piece.id);
      else state.attached.add(piece.id);
      drawBasket();
      tune();
      drawContext(session);
    };
    const see = h("button", "", piece.summary ? "요약한 자리" : "나온 자리");
    // a summary is of the talk up to its item: the item is shown, and no stretch of it marked
    const span = piece.summary ? undefined : { start: piece.start, end: piece.end };
    see.onclick = () => (far ? act.openElsewhere(piece.where?.project ?? "", piece.sessionId, piece.itemId, span) : act.openChat(piece.sessionId, piece.itemId, span));
    if (far) see.title = "그 프로젝트를 지도에 함께 올리고 이 조각이 나온 자리를 엽니다";
    const drop = h("button", "", "빼기");
    drop.onclick = () => unhold(piece.id);
    const trace = h("button", "", "역추적");
    trace.title = "이 글이 처음 나온 곳까지 거슬러 가고, 그 뒤 어디로 퍼졌는지 봅니다";
    trace.onclick = () => act.openTrace({ sessionId: piece.sessionId, itemId: piece.itemId, start: piece.start, end: piece.end }, piece.text.slice(0, 600));
    if (!state.bundle) row.append(attach); // nothing is sent from an exported record
    if (far && !piece.where?.project) see.hidden = true; // nothing says which project it is in
    if (far || piece.summary) trace.hidden = true; // followed in its own project, where its lines are; a summary is no stretch of anything said
    row.append(see, trace, drop, h("span", "", piece.text.length.toLocaleString() + "자"));
    card.append(head, body, row);
    carries(card, () => together(piece));
    return card;
  });
  section(box, "담아 둔 조각", held.length, "대화에서 글을 끌어 고르고 ‘담기’를 누르면 여기에 모입니다. 조각은 끌어서 지도의 다른 세션에 놓거나, 그 세션의 입력칸에서 붙여 보낼 수 있습니다.", held);
  // what waits for this session's next prompt, and what this session has waiting for others': shown only while there is some
  // (taken from the snapshot itself, not from the lines of the map: a piece may wait for, or come from, a session of another project)
  const waiting = state.snap?.waiting ?? [];
  const coming = waiting.filter((piece) => piece.to.sessionId === session.id);
  const going = waiting.filter((piece) => home(piece.from.sessionId) === session.id && piece.to.sessionId !== session.id);
  if (coming.length + going.length) section(box, "다음 말을 기다리는 조각", coming.length + going.length, "", [...coming.map((piece) => waitCard(piece, "from")), ...going.map((piece) => waitCard(piece, "to"))]);
  const taken = state.graph.flows.filter((flow) => flow.to === session.id).flatMap((flow) => flow.links);
  const given = state.graph.flows.filter((flow) => flow.from === session.id).flatMap((flow) => flow.links);
  section(box, "이 세션이 받은 것", taken.length, "다른 세션에서 온 것이 없습니다.", taken.map((link) => linkCard(link, "from")));
  section(box, "이 세션이 준 것", given.length, "다른 세션으로 간 것이 없습니다.", given.map((link) => linkCard(link, "to")));
  // a piece of what this session said and then left behind, sent back into it: no line on the map (it is one tile), so it is listed here
  const again = (state.snap?.links ?? []).filter((link) => link.kind === "transfer" && link.from.sessionId === session.id && link.to.sessionId === session.id);
  if (again.length) section(box, "버려진 말에서 되가져온 것", again.length, "", again.map((link) => linkCard(link, "both")));
  // what went between this session and sessions of other projects: no line on this map, since the other end is not on it
  const far = farOf(session.id);
  if (far.length) section(box, "다른 프로젝트와 주고받은 것", far.length, "", far.map(farCard));
}

const farOf = (id: string) => (state.snap?.far ?? []).filter((one) => home(one.sessionId) === id);
/** A piece that came from, or went to, a session of another project: what it was, whose it is there, and the ways to both ends. */
function farCard(link: FarLink): HTMLElement {
  const card = h("div", "ctx-card far");
  card.style.setProperty("--c", colorOf(link.dir === "in" ? link.other.sessionId : home(link.sessionId)));
  const head = h("div", "ctx-meta");
  head.append(h("span", "", link.dir === "in" ? "← 받음" : "→ 보냄"), h("b", "", link.other.title || "다른 프로젝트의 세션"), h("span", "ctx-far", "프로젝트 " + (link.other.projectName || "다른 곳")), h("span", "ctx-when", day(link.at) + " " + clock(link.at)));
  const body = h("div", "ctx-text", link.excerpt + (link.chars > link.excerpt.length ? "…" : ""));
  const row = h("div", "ctx-row");
  const mine = h("button", "", link.dir === "in" ? "받은 자리" : "나온 자리");
  mine.onclick = () => act.openChat(link.sessionId, link.itemId, link.start !== undefined && link.end !== undefined ? { start: link.start, end: link.end } : undefined);
  const theirs = h("button", "", link.dir === "in" ? "그 프로젝트의 나온 자리" : "그 프로젝트의 받은 세션");
  theirs.title = "프로젝트 ‘" + link.other.projectName + "’를 지도에 함께 올리고 그 세션을 엽니다. 그러면 이 조각이 지도에 선으로 보입니다";
  theirs.onclick = () => act.openElsewhere(link.other.project, link.other.sessionId, link.other.itemId, link.other.start !== undefined && link.other.end !== undefined ? { start: link.other.start, end: link.other.end } : undefined);
  const trace = h("button", "", "역추적");
  trace.title = "이 조각이 지나온 길을 따라갑니다. 다른 프로젝트로 넘어가는 곳에서는 그 프로젝트를 함께 올려 이어 따라갈 수 있습니다";
  trace.onclick = () => act.openTrace({ sessionId: link.sessionId, itemId: link.itemId!, start: link.start ?? 0, end: link.end ?? 1e9 }, link.excerpt);
  trace.hidden = !link.itemId;
  row.append(mine, theirs, trace, h("span", "", link.chars.toLocaleString() + "자"));
  if (link.dir === "out") card.title = "이 프로젝트에서 보낸 조각입니다. 도착은 받은 프로젝트의 기록에서 확인됩니다";
  card.append(head, body, row);
  return card;
}

function redrawContext() {
  const session = state.open ? state.sessions.get(state.open) : undefined;
  if (session && state.tab === "context") drawContext(session);
  if (session) drawTabs(session);
}

function attachTerminalOutput(id: string, snippet: string) {
  if (redo) dropRedo();
  const prev = readDraft(id) || pane().querySelector<HTMLTextAreaElement>(".composer textarea")?.value || "";
  const next = prev ? prev.trimEnd() + "\n\n" + snippet : snippet;
  saveDraft(id, next);
  const area = pane().querySelector<HTMLTextAreaElement>(".composer textarea");
  if (area) {
    area.value = next;
    area.dispatchEvent(new Event("input"));
    area.style.height = "auto";
    area.style.height = Math.min(140, area.scrollHeight) + "px";
  }
  state.tab = "talk";
  void drawChat(id).then(() => {
    const box = pane().querySelector<HTMLTextAreaElement>(".composer textarea");
    box?.focus();
    tune();
  });
}

function drawTabs(session: Session) {
  const row = part("tabs");
  if (!row) return;
  row.textContent = "";
  const count = state.graph.flows.filter((flow) => flow.from === session.id || flow.to === session.id).reduce((sum, flow) => sum + flow.links.length + flow.waiting.length, 0) + farOf(session.id).length;
  const list: readonly [typeof state.tab, string][] = !state.bundle && !state.alone
    ? [["talk", "대화"], ["terminal", "터미널"], ["context", "맥락"]]
    : [["talk", "대화"], ["context", "맥락"]];
  for (const [key, label] of list) {
    const tab = h("button", "tab t-" + key + (state.tab === key ? " on" : ""));
    tab.append(label);
    if (key === "terminal" && hasLiveTerminal(session.id)) {
      const dot = h("i", "tab-live");
      dot.setAttribute("aria-label", "실행 중");
      tab.append(dot);
    }
    if (key === "context" && count + state.basket.length) tab.append(h("b", "", String(count + state.basket.length)));
    tab.onclick = () => { state.tab = key; void drawChat(session.id); };
    row.append(tab);
  }
  if (state.trace) {
    // a piece is being followed and the pane has gone to a talk on its way: the way back to the way
    const back = h("button", "tab t-trace", "조각의 길");
    back.title = "따라가던 조각의 길로 돌아갑니다";
    back.onclick = () => drawTrace();
    row.append(back);
  }
}

/** The way of a piece, read downwards: where its text first appeared, the piece itself, and where it went. A stop is
 *  a place in a session's talk and opens it; between two stops is how the text got from the one to the other. */
export function drawTrace() {
  const trace = state.trace;
  if (!trace) return;
  trace.shown = true;
  gone();
  have = { id: "", count: -1 };
  const box = pane();
  box.hidden = false;
  box.classList.add("ctx-on");
  box.classList.remove("no-send", "term-on");
  const mapId = (id: string) => owner(id)?.id ?? id;
  box.style.setProperty("--c", colorOf(mapId(trace.piece.sessionId)));
  box.textContent = "";
  const back = trace.steps.filter((step) => step.dir === "back").reverse(); // the furthest back first
  const onward = trace.steps.filter((step) => step.dir === "onward");
  const head = h("header", "chat-head");
  const title = h("div", "chat-title");
  title.append(h("h2", "", "조각이 지나온 길"), h("p", "", "온 길 " + back.length + " · 간 길 " + onward.length));
  const close = h("button", "icon");
  close.innerHTML = ICON.close;
  close.title = "따라가기 끝내기";
  close.onclick = () => {
    state.trace = null;
    if (state.edge) { act.render(); drawEdge(); }
    else if (state.open) { act.render(); void drawChat(state.open); }
    else closeChat();
  };
  head.append(title, close);
  syncWindowChrome(head);
  const list = h("div", "ctx trace");
  const heads = new Map(state.snap!.items.map((item) => [item.id, item]));
  /** A stop of a project that is not on the map ends the way for now: a press puts that project on the map and
   *  follows the piece again, on through it. */
  const stop = (row: Stop) => {
    const far = row.far;
    const card = h("button", "trace-stop" + (row.self ? " self" : "") + (far ? " far" : ""));
    card.style.setProperty("--c", far ? "var(--tie)" : colorOf(mapId(row.sessionId)));
    card.style.marginLeft = row.depth * 16 + "px";
    const meta = h("span", "trace-meta");
    meta.append(h("span", "sw " + (far?.client ?? state.sessions.get(row.sessionId)?.client ?? "codex")), h("b", "", far ? far.title || "다른 프로젝트의 세션" : name(mapId(row.sessionId))), h("span", "ctx-when", day(row.at) + " " + clock(row.at)));
    card.append(meta);
    if (far) card.append(h("span", "trace-note", farNote(far) + " · 누르면 함께 올려 이어 따라갑니다"));
    else if (row.note) card.append(h("span", "trace-note", row.note));
    if (row.text) card.append(h("span", "trace-text", row.text));
    if (far) {
      card.title = "프로젝트 ‘" + far.projectName + "’를 지도에 함께 올리고, 이 조각의 길을 그 안까지 이어 따라갑니다";
      card.onclick = async () => {
        card.disabled = true;
        if (await act.addProject(far.project)) act.openTrace(trace.piece, trace.text);
        else card.disabled = false;
      };
      return card;
    }
    card.title = "이 대화의 그 자리 열기";
    card.onclick = () => act.openChat(row.sessionId, row.itemId, row.span);
    card.onpointerenter = () => act.hover(mapId(row.sessionId));
    card.onpointerleave = () => act.hover(null);
    return card;
  };
  const hop = (row: Hop) => {
    const made = h("div", "trace-hop" + (row.found ? " found" : "") + (row.onward ? " on" : ""));
    made.style.setProperty("--c", row.from ? colorOf(mapId(row.from)) : "var(--tie)");
    made.style.marginLeft = 16 + row.depth * 16 + "px";
    made.append(row.words);
    return made;
  };
  const self = state.sessions.get(trace.piece.sessionId);
  // each place it went hangs, set in, under the place it went from: several under one are several ways out of it
  for (const row of wayOf(trace, heads, self?.updatedAt ?? 0)) list.append(row.stop ? stop(row) : hop(row));
  if (!trace.steps.length) list.append(h("div", "ctx-none", "이 조각이 다른 세션에서 왔거나 다른 세션으로 간 흔적은 찾지 못했습니다."));
  box.append(head, list);
}

// ---------- a new session ----------

let starting = false;
/** A first session begun from this window (its id): its answer is shown here until the map of its project opens. */
let begunFirst: string | null = null;
/** Choosing a folder from the disk: for a first session, while there is no project to begin it in, or for a session
 *  outside the projects on the map ('다른 폴더…'). The folder looked into (it is the one chosen), the git work trees
 *  found near the home folder, what went wrong when a folder was asked for, and the window it was all for. */
let browsing: Folders | null = null;
let nearHome: Folder[] = [];
let browseError = "";
let browseFor: object | null = null;
/** The last choice of the folder box: a folder of its own, from the disk. */
const OTHER = "…other";
const UP = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M10 15.5v-11M5.5 9 10 4.5 14.5 9"/></svg>';

/** Look into a folder (the home folder when none is named) and make it the one chosen. near: name the git work trees
 *  near the home folder too, as is done when the home folder is looked into. */
async function goFolder(path?: string, near = false) {
  const fresh = state.fresh;
  if (!fresh) return;
  try {
    const query = [path ? "path=" + encodeURIComponent(path) : "", near ? "near=1" : ""].filter(Boolean).join("&");
    const got = await call<Folders & { near?: Folder[] }>("/api/folders" + (query ? "?" + query : ""));
    if (state.fresh !== fresh) return;
    if (got.near) nearHome = got.near;
    browsing = got;
    fresh.cwd = got.path;
    browseError = "";
  } catch (error) {
    browseError = (error as Error).message;
  }
  drawFolders();
  tune();
}

function drawFolders() {
  const box = pane().querySelector<HTMLElement>(".browse");
  if (!box) return;
  const bar = h("div", "browse-bar");
  const up = h("button", "browse-up");
  up.type = "button";
  up.innerHTML = UP;
  up.title = "위 폴더";
  up.disabled = !browsing?.up;
  up.onclick = () => { if (browsing?.up) void goFolder(browsing.up); };
  const path = h("input", "browse-path");
  path.type = "text";
  path.spellcheck = false;
  path.value = browsing?.shown ?? "";
  path.title = "폴더의 경로. 적고 Enter를 누르면 그 폴더로 갑니다(~는 홈 폴더)";
  path.setAttribute("aria-label", "폴더 경로");
  path.onkeydown = (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    void goFolder(path.value);
  };
  bar.append(up, path);
  const parts: HTMLElement[] = [bar];
  if (browseError) parts.push(h("p", "browse-error", browseError));
  // (the projects on the map are not offered again: their folders are in the box above)
  const roots = new Set(projectsOn().flatMap((one) => one.roots));
  const chips = nearHome.filter((one) => !roots.has(one.path));
  if (chips.length) {
    const near = h("div", "browse-near");
    near.append(h("span", "", "가까운 git 저장소"));
    for (const one of chips) {
      const chip = h("button", "browse-chip" + (one.path === browsing?.path ? " on" : ""), one.path.split("/").pop() || one.shown);
      chip.type = "button";
      chip.title = one.shown;
      chip.onclick = () => void goFolder(one.path);
      near.append(chip);
    }
    parts.push(near);
  }
  const list = h("div", "browse-list");
  if (browsing?.shut) list.append(h("p", "browse-none", "이 폴더를 읽지 못했습니다. macOS에서는 서버를 띄운 앱(터미널이나 node)에 이 폴더를 볼 권한이 있어야 합니다."));
  else if (browsing && !browsing.folders.length) list.append(h("p", "browse-none", "안에 폴더가 없습니다."));
  for (const one of browsing?.folders ?? []) {
    const row = h("button", "browse-row");
    row.type = "button";
    row.title = one.shown;
    row.append(h("span", "browse-name", one.path.split("/").pop() || one.shown));
    if (one.git) row.append(h("span", "browse-git", "git"));
    row.onclick = () => void goFolder(one.path);
    list.append(row);
  }
  if (browsing?.more) list.append(h("p", "browse-none", "폴더 " + browsing.more + "개는 목록에 다 싣지 않았습니다. 경로를 적어 가 주세요."));
  parts.push(list);
  if (browsing) {
    // which folder will be the project: a session's project is the git work tree it works in, or its own folder;
    // with a map open, the project there is already that the folder is in, which then comes on the map
    const of = state.snap ? browsing.of : undefined;
    const own = browsing.git ? "git 저장소라 이 폴더가" : browsing.project !== browsing.shown ? "git 저장소 " + browsing.project + " 안이라 그 저장소가" : "git 저장소가 아니어서 이 폴더가 그대로";
    const where = !state.snap ? own + " 프로젝트가 됩니다."
      : of && projectsOn().some((one) => one.id === of.id) ? "지도에 있는 프로젝트 " + of.name + "의 폴더입니다."
      : of ? "프로젝트 " + of.name + "의 폴더라 그 프로젝트를 지도에 함께 올립니다."
      : own + " 새 프로젝트가 되어 지도에 함께 올라갑니다.";
    parts.push(h("p", "browse-here", browsing.shown + "에서 시작합니다. " + where));
  }
  box.replaceChildren(...parts);
  path.scrollLeft = path.scrollWidth; // a long way down shows its end: the folder itself
}
const home = (id: string) => owner(id)?.id ?? id;
/** Where and how the new session would run: worked out the way the server will (fresh.ts), from what was chosen here and the first piece attached. */
function freshWay() {
  const fresh = state.fresh!;
  const first = state.basket.find((piece) => state.attached.has(piece.id));
  const ask = (choice: { cwd?: string; like?: string }) => freshPlan(state.snap!.project, state.snap!.sessions, { client: fresh.client, from: first?.sessionId, anywhere: fresh.away, ...choice });
  let plan = ask({ cwd: fresh.cwd, like: fresh.like });
  if ("error" in plan) {
    // what was chosen no longer holds (the session it named is gone): back to what is worked out
    fresh.cwd = undefined;
    fresh.like = undefined;
    plan = ask({});
  }
  return "error" in plan ? null : plan;
}
/** The folder the project's own folder is in (that of the folder the new session would work in), where the folders
 *  beside it are. */
function besideProject(): string | undefined {
  const roots = projectsOn().flatMap((one) => one.roots);
  const cwd = freshWay()?.cwd ?? "";
  const root = roots.find((one) => cwd === one || cwd.startsWith(one + "/")) ?? roots[0];
  return root ? root.slice(0, root.lastIndexOf("/")) || "/" : undefined;
}
/** A folder as it reads from the project's own: the project's name, then the way down. */
function folderName(path: string): string {
  const root = (state.snap?.project.roots ?? []).find((one) => path === one || path.startsWith(one + "/"));
  const shown = root ? root.split("/").pop() + path.slice(root.length) : path;
  const parts = shown.split("/");
  return parts.length > 3 ? parts[0] + "/…/" + parts.slice(-2).join("/") : shown;
}

function tuneNew() {
  const fresh = state.fresh;
  const box = pane().querySelector<HTMLTextAreaElement>(".composer textarea");
  const go = pane().querySelector<HTMLButtonElement>(".composer .go");
  if (!fresh || !box || !go) return;
  go.innerHTML = ICON.send;
  go.title = "새 세션 시작";
  // with no project yet it is the first session, begun in the folder chosen in this window
  const first = !state.snap;
  const held = starting || Boolean(begunFirst);
  const loginNeeded = fresh.client === "claude" && pane().querySelector(".claude-setup[data-auth=login]") !== null;
  go.disabled = held || loginNeeded || !box.value.trim() || !state.clients[fresh.client] || ((first || Boolean(fresh.away)) && !browsing);
  box.disabled = held;
  if (begunFirst) box.placeholder = "첫 세션을 시작했습니다. 기록이 읽히면 지도와 대화가 열립니다";
  const clip = pane().querySelector<HTMLButtonElement>(".composer .clip");
  if (clip) clip.disabled = held;
  const plan = first ? null : freshWay();
  const where = pane().querySelector<HTMLElement>(".fresh-where");
  if (where && plan && fresh.away && browsing) {
    where.textContent = CLIENT[fresh.client] + " · " + browsing.shown + "에서 시작";
    where.title = browsing.path;
  } else if (where && plan) {
    where.textContent = CLIENT[fresh.client] + " · " + folderName(plan.cwd) + "에서 시작";
    where.title = plan.cwd;
  } else if (where && first && browsing) {
    where.textContent = CLIENT[fresh.client] + " · " + browsing.shown + "에서 시작";
    where.title = browsing.path;
  }
  // the folder and the session run like (what it may do without asking): what was worked out is shown as chosen, and
  // can be changed
  const folder = pane().querySelector<HTMLSelectElement>(".fresh-folder");
  const like = pane().querySelector<HTMLSelectElement>(".fresh-like");
  if (plan && folder && like) {
    const option = (value: string, label: string, tip: string) => { const made = h("option", "", label); made.value = value; made.title = tip; return made; };
    // the project's folders, and last a folder from the disk: one that is in no project is then a project of its own
    const own = [...new Set([...(fresh.away ? [] : [plan.cwd]), ...plan.folders])].sort().map((path) => option(path, folderName(path), path));
    folder.replaceChildren(...own, option(OTHER, "다른 폴더…", "디스크에서 폴더를 골라 그곳에서 시작합니다. 어느 프로젝트에도 없는 폴더(새 저장소 같은)는 새 프로젝트로 지도에 함께 올라갑니다"));
    folder.value = fresh.away ? OTHER : plan.cwd;
    folder.disabled = starting;
    const likes = plan.like && !plan.likes.some((one) => one.id === plan.like!.id) ? [plan.like, ...plan.likes] : plan.likes;
    like.replaceChildren(...likes.map((one) => option(one.id, "‘" + flat(one.title, 22) + "’처럼", "‘" + one.title + "’의 승인과 샌드박스로. 모델을 따로 고르지 않으면 그 세션의 모델" + (one.model ? "(" + one.model + ")" : "") + "도 따릅니다")), option("none", CLIENT[fresh.client] + " 기본 설정", "따르는 세션 없이, 그 클라이언트에 설정된 승인과 샌드박스로"));
    like.value = plan.like?.id ?? "none";
    like.disabled = starting;
  }
  const browse = pane().querySelector<HTMLElement>(".browse");
  if (browse && !first) browse.hidden = !fresh.away;
  // The model, chosen apart from the session run like: by default that session's (or, running like none, the
  // client's own); else one the client offers, or one its sessions on the map were seen to run on.
  const pick = pane().querySelector<HTMLSelectElement>(".fresh-model");
  const own = plan?.like?.model ?? null;
  if (pick && (first || plan)) {
    askModels(fresh.client, () => { if (state.fresh === fresh) tune(); });
    const names = new Map<string, string>();
    for (const one of offered.get(fresh.client) ?? []) names.set(one.id, one.name === one.id ? one.id : one.name + " · " + one.id);
    for (const other of [...state.sessions.values()].sort((a, b) => b.updatedAt - a.updatedAt)) if (other.client === fresh.client && other.model && !names.has(other.model)) names.set(other.model, other.model);
    if (own) names.delete(own);
    if (fresh.model && fresh.model !== own && !names.has(fresh.model)) fresh.model = undefined;
    // (the model's own name first: the session it is taken from is named in the box beside, and in the note below)
    const ownLabel = plan?.like ? (own ? own + " · 따르는 세션의 모델" : "따르는 세션의 모델") : CLIENT[fresh.client] + " 기본 모델";
    const drawn = JSON.stringify([ownLabel, ...names]);
    if (pick.dataset.drawn !== drawn) {
      // (drawn again only when the choices changed, so that a list that is open is not shut under the hand)
      pick.dataset.drawn = drawn;
      const head = h("option", "", ownLabel);
      head.value = "";
      head.title = plan?.like ? "따르는 세션의 모델로 시작합니다" : "그 클라이언트에 설정된 기본 모델로 시작합니다";
      pick.replaceChildren(head, ...[...names].map(([id, name]) => { const made = h("option", "", name); made.value = id; return made; }));
    }
    pick.value = fresh.model && fresh.model !== own ? fresh.model : "";
    pick.disabled = held;
  }
  const effortPick = pane().querySelector<HTMLSelectElement>(".fresh-effort");
  if (effortPick) {
    effortPick.parentElement!.hidden = !drawEfforts(effortPick, fresh.client, fresh.model ?? own, true);
    effortPick.disabled = held;
  }
  const chosen = fresh.model && fresh.model !== own ? fresh.model : null;
  const note = pane().querySelector<HTMLElement>(".fresh-note");
  if (note) {
    // (Gemini CLI and the agy CLI are begun their own way: left to themselves they ask before they change or run anything)
    const rights = runsLike(fresh.client) ? "권한(승인, 샌드박스)" : "권한(고치거나 실행하기 전에 물음)";
    note.textContent = !state.clients[fresh.client] ? "이 컴퓨터에서 " + CLIENT[fresh.client] + "를 찾지 못해 시작할 수 없습니다."
      : plan?.like ? (chosen ? "모델은 " + chosen + ", 권한(승인, 샌드박스)은 ‘" + flat(plan.like.title, 28) + "’ 세션을 따릅니다." : "모델과 권한(승인, 샌드박스)은 ‘" + flat(plan.like.title, 28) + "’ 세션을 따릅니다.")
      : chosen ? chosen + " 모델로, " + rights + "은 " + CLIENT[fresh.client] + "의 기본 설정으로 시작합니다."
      : CLIENT[fresh.client] + "의 기본 모델과 " + rights + "으로 시작합니다.";
  }
  pane().querySelectorAll<HTMLElement>(".client").forEach((one) => one.classList.toggle("on", one.dataset.client === fresh.client));
  // what the new session will be given besides the request: the pieces attached, each in the colour of where it came from
  const list = pane().querySelector<HTMLElement>(".fresh-pieces");
  if (!list) return;
  list.textContent = "";
  const along = state.basket.filter((piece) => state.attached.has(piece.id));
  const head = h("div", "ctx-head");
  head.append("함께 가는 조각", h("b", "", String(along.length)));
  list.append(head);
  if (!along.length) list.append(h("div", "ctx-none", state.basket.length ? "아래 담아 둔 조각을 누르면 붙습니다. 조각 없이 시작해도 됩니다." : "조각 없이 시작합니다. 다른 세션의 대화에서 글을 골라 지도의 빈 곳에 끌어다 놓으면 그 조각과 함께 시작할 수 있습니다."));
  for (const piece of along) {
    const card = h("div", "ctx-card");
    card.style.setProperty("--c", colorOf(home(piece.sessionId)));
    const meta = h("div", "ctx-meta");
    meta.append(h("span", "", KIND[piece.kind] + "에서"), h("b", "", whose(piece)));
    if (afar(piece)) meta.append(h("span", "ctx-far", "프로젝트 " + (piece.where?.projectName || "다른 곳")));
    meta.append(h("span", "ctx-when", piece.text.length.toLocaleString() + "자"));
    card.append(meta, h("div", "ctx-text", piece.text));
    card.onpointerenter = () => act.hover(home(piece.sessionId));
    card.onpointerleave = () => act.hover(null);
    list.append(card);
  }
}

async function startNew() {
  const fresh = state.fresh;
  const box = pane().querySelector<HTMLTextAreaElement>(".composer textarea");
  const body = part("talk");
  if (!fresh || !box || !body || starting || pane().querySelector<HTMLButtonElement>(".composer .go")?.disabled) return;
  const text = box.value.trim();
  if (!text) return;
  stopDictation(); // (what is in the box goes now: what is said after that is not of it)
  const along = state.basket.filter((piece) => state.attached.has(piece.id));
  const going = picked;
  body.querySelectorAll(".turn-error, .turn-live").forEach((node) => node.remove());
  const sending = h("div", "turn-live");
  const mine = h("div", "msg user");
  const shown = sentPictures(going);
  if (shown) mine.append(shown);
  const words = h("div", "text");
  plainMath(words, text);
  mine.append(words);
  const others = going.filter((one) => !one.url).length;
  if (along.length || others) mine.append(h("div", "sent-note", [along.length ? "조각 " + along.length + "개" : "", others ? "파일 " + others + "개" : ""].filter(Boolean).join(", ") + "와 함께"));
  const wait = h("div", "live");
  wait.append(h("i", "pulse"), "새 세션을 시작하는 중");
  sending.append(mine, wait);
  body.append(sending);
  starting = true;
  tune();
  try {
    const pieces = along.map(wire);
    // the folder and the session to run like are sent as shown, so that what begins is what was seen; a first
    // session, with no project yet, is begun in the folder chosen, with its client's own defaults
    const first = !state.snap;
    const plan = first ? null : freshWay();
    const effort = effortNow(fresh.client, fresh.model ?? plan?.like?.model);
    const files = await wireFiles(going);
    const asked = first
      ? { client: fresh.client, text, cwd: fresh.cwd, ...(fresh.model ? { model: fresh.model } : {}), ...(effort ? { effort } : {}), ...(files.length ? { files } : {}) }
      : { project: state.snap!.project.id, client: fresh.client, text, pieces, cwd: plan?.cwd, like: plan ? plan.like?.id ?? "none" : undefined, ...(fresh.model ? { model: fresh.model } : {}), ...(effort ? { effort } : {}), ...(files.length ? { files } : {}) };
    const made = await post<{ turn: string; session: string; cwd: string; project?: Project }>("/api/new", asked);
    box.value = "";
    picked = [];
    sent = { turn: made.turn, text, pieces: [], files: going };
    wentOut(state.untaken, made.session, { turn: made.turn, text, pieces: [] });
    if (first) {
      // there is no map to put it on yet: its answer is shown here as it comes, and the map opens once its record is read
      starting = false;
      begunFirst = made.session;
      sending.remove();
      follow(made.session, made.turn);
      act.began(made.session, made.cwd);
      return;
    }
    state.attached.clear();
    for (const piece of along) state.on.add(home(piece.sessionId)); // so that the line to the new session is on the map
    drawBasket();
    // begun in a folder of a project that is not on the map (another one, or one of its own just made): that project
    // comes on the map beside what is there, so that the session can be seen on it
    if (made.project && !projectsOn().some((one) => one.id === made.project!.id)) await act.addProject(made.project.id);
    // A session can be given its id and its first turn still come to nothing (the client is not let reach its
    // model): its record then holds no request, and there is nothing to wait for but the reason.
    let failed: string | null = null;
    const turn = new EventSource("/api/turn/stream?turn=" + encodeURIComponent(made.turn));
    turn.onmessage = (message) => {
      const event = JSON.parse(message.data) as TurnEvent;
      if (event.t !== "done") return;
      turn.close();
      if (!event.ok) failed = event.error ?? "첫 턴이 끝까지 가지 못했습니다";
    };
    turn.onerror = () => turn.close();
    const found = await seen(made.session, () => failed !== null);
    turn.close();
    starting = false;
    if (found) state.on.add(made.session);
    if (state.fresh !== fresh) return act.render(); // the pane has gone elsewhere meanwhile: the session is on the map all the same
    if (found) return act.openChat(made.session);
    wait.remove();
    if (failed === null) sending.append(h("div", "turn-error", "세션은 시작했지만 기록이 아직 보이지 않습니다. 잠시 뒤 ‘기록 다시 읽기’를 눌러 주세요."));
    else {
      // what was typed and what went with it are put back, to be sent again once the trouble is seen to
      sending.remove();
      body.append(h("div", "turn-error", "시작하지 못했습니다: " + failed));
      box.value = text;
      for (const piece of along) state.attached.add(piece.id);
      picked = going;
      drawBasket();
      drawPicked();
    }
    tune();
  } catch (error) {
    starting = false;
    sending.remove();
    body.append(h("div", "turn-error", "시작하지 못했습니다: " + (error as Error).message));
    tune();
    box.focus();
  }
}

function claudeSetup() {
  const section = h("div", "claude-setup");
  section.hidden = true;
  const status = h("div");
  status.setAttribute("role", "status");
  const command = h("code");
  const actions = h("div", "claude-actions");
  const refresh = h("button", "", "다시 확인");
  const plugin = h("button", "", "Context Flow 플러그인 설치");
  refresh.type = plugin.type = "button";
  actions.append(refresh, plugin);
  section.append(status, command, actions);
  const sources = { override: "직접 지정한 실행 파일", path: "PATH의 Claude Code", desktop: "Claude 앱 내장 실행 파일" };
  let loaded = false;
  const check = async (force = false) => {
    if (refresh.disabled) return;
    refresh.disabled = true;
    plugin.hidden = true;
    command.hidden = true;
    status.textContent = "Claude Code 실행 파일과 로그인 상태를 확인하는 중";
    try {
      const one = await call<ClaudeClientStatus>("/api/claude/status" + (force ? "?fresh=1" : ""));
      if (!section.isConnected) return;
      loaded = true;
      section.dataset.auth = one.auth;
      state.clients.claude = Boolean(one.source);
      status.textContent = one.source
        ? sources[one.source] + (one.version ? " " + one.version : "") + (one.auth === "ready" ? " · 로그인됨" : one.auth === "login" ? " · 로그인 필요" : " · 로그인 상태 확인 결과 없음")
        : "Claude 앱의 Code 탭을 한 번 연 뒤 다시 확인해 주세요.";
      const off = pane().querySelector<HTMLElement>(".client[data-client=claude] .client-off");
      if (off) off.hidden = Boolean(one.source);
      if (one.auth === "login" && one.loginCommand) {
        status.append(". 터미널에서 아래 명령을 실행하고 ‘다시 확인’을 눌러 주세요.");
        command.textContent = one.loginCommand;
        command.hidden = false;
      }
      plugin.hidden = !one.source || one.installed;
      if (one.source && one.installed) status.append(" · 플러그인 설치됨");
    } catch {
      status.textContent = "Claude Code 상태를 읽지 못했습니다. 다시 확인해 주세요.";
    } finally {
      refresh.disabled = false;
      if (section.isConnected) tune();
    }
  };
  refresh.onclick = () => void check(true);
  plugin.onclick = async () => {
    plugin.disabled = true;
    refresh.disabled = true;
    plugin.textContent = "설치 중";
    try {
      await post("/api/claude/plugin", {});
      plugin.hidden = true;
      status.append(" · 플러그인을 설치했습니다. Claude Code에서 새 세션을 열면 걸어 두기를 쓸 수 있습니다.");
    } catch (error) {
      status.append(" · " + (error as Error).message);
    } finally {
      refresh.disabled = plugin.disabled = false;
      plugin.textContent = "Context Flow 플러그인 설치";
    }
  };
  return { section, show(claude: boolean) {
    section.hidden = !claude;
    if (claude && !loaded) void check();
  } };
}

/** Where a new session is begun: by which client, with which pieces, and what is asked of it first. */
export function drawNew() {
  const fresh = state.fresh;
  if (!fresh) return;
  gone();
  have = { id: "", count: -1 };
  const box = pane();
  // drawn again while it is open (another piece landed): what was being written stays
  const written = box.querySelector(":scope > .talk.fresh") ? box.querySelector<HTMLTextAreaElement>(".composer textarea")?.value ?? "" : "";
  // with no project yet it is the first session: its folder is chosen here from the disk
  const first = !state.snap;
  begunFirst = null;
  if (browseFor !== fresh) {
    // another window: what was looked into for the last one is not what this one chose
    browseFor = fresh;
    browsing = null;
    nearHome = [];
    browseError = "";
  }
  box.hidden = false;
  box.classList.remove("ctx-on", "no-send", "term-on");
  box.style.setProperty("--c", "var(--ink)");
  box.textContent = "";
  const head = h("header", "chat-head");
  const title = h("div", "chat-title");
  title.append(h("h2", "", first ? "첫 세션" : "새 세션"), h("p", "fresh-where", ""));
  const close = h("button", "icon");
  close.innerHTML = ICON.close;
  close.title = "닫기";
  close.onclick = closeChat;
  head.append(title, close);
  syncWindowChrome(head);
  const body = h("div", "talk fresh");
  const setup = claudeSetup();
  const pick = h("div", "client-pick");
  for (const client of STARTING) {
    const one = h("button", "client");
    one.type = "button";
    one.dataset.client = client;
    one.append(h("span", "sw " + client), CLIENT[client]);
    if (client === "claude" || !state.clients[client]) {
      // The Claude tab can show setup instructions while its executable is missing.
      one.disabled = client !== "claude";
      if (client === "codex") one.title = "이 컴퓨터에서 Codex를 찾지 못했습니다. 설치돼 있으면 서버를 띄울 때 CONTEXT_FLOW_CODEX로 실행 파일을 알려 줍니다";
      if (client === "agy") one.title = "이 컴퓨터에서 agy CLI를 찾지 못했습니다. Gemini 앱에 들어 있습니다. 다른 곳에 있으면 서버를 띄울 때 CONTEXT_FLOW_AGY로 실행 파일을 알려 줍니다";
      if (client === "gemini") one.title = "이 컴퓨터에서 Gemini CLI를 찾지 못했습니다. 설치돼 있으면 서버를 띄울 때 CONTEXT_FLOW_GEMINI로 실행 파일을 알려 줍니다";
      const off = h("span", "client-off", "찾지 못함");
      off.hidden = state.clients[client];
      one.append(off);
    }
    one.onclick = () => {
      if (fresh.client !== client) {
        fresh.like = undefined; // a session of the other client is nothing to go by
        fresh.model = undefined; // nor a model of the other's
      }
      fresh.client = client;
      setup.show(client === "claude");
      try {
        localStorage.setItem("cf-new-client", client);
      } catch { /* storage may be shut off; the choice then lasts for this page only */ }
      tune();
    };
    pick.append(one);
  }
  const ways = h("div", "fresh-ways");
  const choose = (cls: string, label: string, tip: string, set: (value: string) => void) => {
    const field = h("label", "fresh-way");
    const select = h("select", cls);
    select.title = tip;
    select.onchange = () => { set(select.value); tune(); };
    field.append(h("span", "", label), select);
    return field;
  };
  const model = choose("fresh-model", "모델", "새 세션의 모델. 고르지 않으면 따르는 세션의 모델이고, 따르는 세션이 없으면 그 클라이언트의 기본 모델입니다", (value) => { fresh.model = value || undefined; });
  ways.append(
    choose("fresh-folder", "폴더", "새 세션이 일할 폴더. 고르지 않으면 첫 조각이 나온 세션의 폴더입니다", (value) => {
      fresh.like = undefined;
      if (value !== OTHER) {
        fresh.away = false;
        fresh.cwd = value;
        return;
      }
      // a folder from the disk: where it was looked for last in this window, or else beside the project's own folder
      // (a repository just made is often there), with the git work trees near the home folder
      fresh.away = true;
      void (browsing ? goFolder(browsing.path) : goFolder(besideProject(), true));
    }),
  );
  // the model and what it may do without asking, chosen apart; a first session has no session to run like
  const how = h("div", "fresh-ways");
  how.append(model, choose("fresh-effort", "추론", "얼마나 깊이 생각하고 답할지. 고르면 이 클라이언트의 세션에 보내는 말마다 그대로 씁니다", (value) => setEffort(fresh.client, value)));
  if (!first) how.append(choose("fresh-like", "권한", "새 세션의 승인과 샌드박스: 어느 세션처럼 할지, 또는 그 클라이언트의 기본 설정. 모델을 따로 고르지 않으면 그 세션의 모델도 따릅니다", (value) => { fresh.like = value; }));
  if (first) body.append(pick, setup.section, how, h("div", "browse"), h("p", "fresh-note", ""));
  else body.append(pick, setup.section, ways, h("div", "browse"), how, h("p", "fresh-note", ""), h("div", "fresh-pieces"));
  const form = h("form", "composer");
  const basket = h("div", "basket");
  const row = h("div", "composer-row");
  const input = h("textarea", "");
  input.rows = 2;
  input.value = written;
  input.placeholder = "새 세션에 처음 할 말";
  const go = h("button", "go");
  go.type = "submit";
  const attach = attachParts(input);
  const speak = dictation(input);
  row.append(input, attach.clip, speak.mic, go);
  form.append(basket, attach.files, row, speak.note, attach.input);
  input.oninput = () => {
    input.style.height = "auto";
    input.style.height = Math.min(140, input.scrollHeight) + "px";
    tune();
  };
  input.onkeydown = (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    form.requestSubmit();
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    void startNew();
  };
  box.append(head, body, form);
  setup.show(fresh.client === "claude");
  drawBasket();
  if (first) {
    drawFolders();
    void goFolder(state.fresh?.cwd); // where it was left, or the home folder
  } else if (fresh.away) {
    drawFolders();
    void goFolder(fresh.cwd);
  }
  tune();
  input.focus();
}

/** What went along one line of the map, both ways if context went both ways. */
export function drawEdge() {
  const edge = state.edge;
  if (!edge) return;
  gone();
  have = { id: "", count: -1 };
  const box = pane();
  box.hidden = false;
  box.classList.add("ctx-on"); // the list is all there is to show
  box.classList.remove("term-on");
  box.style.setProperty("--c", colorOf(edge.from));
  box.textContent = "";
  const head = h("header", "chat-head edge-head");
  const title = h("div", "chat-title");
  const across = projectOf(edge.from)?.id !== projectOf(edge.to)?.id; // the line goes from one project into another: each end says which it is in
  for (const [id, sign] of [[edge.from, ""], [edge.to, "→ "]] as const) {
    const line = h("button", "edge-end");
    line.style.setProperty("--c", colorOf(id));
    const said = h("span", "", sign + name(id));
    const of = across ? projectOf(id) : undefined;
    if (of) said.append(" ", h("span", "ctx-far", "프로젝트 " + projName(of)));
    line.append(h("span", "sw " + (state.sessions.get(id)?.client ?? "codex")), said);
    line.title = "이 세션의 대화 열기";
    line.onclick = () => act.openChat(id);
    title.append(line);
  }
  const close = h("button", "icon");
  close.innerHTML = ICON.close;
  close.title = "닫기";
  close.onclick = closeChat;
  head.append(title, close);
  syncWindowChrome(head);
  const list = h("div", "ctx");
  const flow = state.graph.flows.find((one) => one.from === edge.from && one.to === edge.to);
  const there = flow?.links ?? [];
  const back = state.graph.flows.find((one) => one.from === edge.to && one.to === edge.from)?.links ?? [];
  const waiting = flow?.waiting ?? [];
  if (waiting.length) section(list, "다음 말을 기다리는 조각", waiting.length, "", waiting.map((piece) => waitCard(piece, "both")));
  if (there.length || !waiting.length) section(list, "이 선으로 넘어간 것", there.length, "기록에서 찾지 못했습니다.", there.map((link) => linkCard(link, "both")));
  if (back.length) section(list, "반대쪽으로 넘어간 것", back.length, "", back.map((link) => linkCard(link, "both")));
  box.append(head, list);
}

/** Open, or bring up to date, the pane for one session. quiet: called by a refresh, so leave it alone unless something was added. */
export async function drawChat(id: string, focus?: string, quiet = false, span?: Span, atTop = false) {
  const session = state.sessions.get(id);
  if (!session) return closeChat();
  if (!wired) {
    watchSelection();
    watchDrops();
    wired = true;
  }
  const box = pane();
  box.hidden = false;
  box.style.setProperty("--c", colorOf(id));
  const count = session.counts.prompts + session.counts.answers + session.counts.changes;
  const same = have.id === id && Boolean(part("talk"));
  if (!same) {
    gone();
    have = { id: "", count: -1 };
    box.textContent = "";
    dropPicked(); // what was picked was for the talk that was open
    wantModel = "";
    dropRedo();
    endAnswer = undefined;
    readTo = "";
    opening = true;
    wholeOf = "";
    firstOf = { session: "", item: "" };
    unclipped.clear();
    wholes.clear();
    stepLists.clear();
    stepFolds.clear();
    const status = h("div", "comparison-status");
    status.setAttribute("role", "status");
    box.append(h("header", "chat-head"), h("div", "tabs"), h("div", "others"), h("div", "ties"), h("div", "talk"), h("div", "term-pane"), h("div", "ctx"), status);
    watchReading(part("talk")!);
    watchAsk(part("talk")!);
    if (!talks(session.client)) {
      const form = h("form", "composer waits");
      waitsBox(form, session);
      box.append(form);
    } else {
      const form = h("form", "composer");
      composer(form, id);
      box.append(form);
    }
  }
  box.classList.toggle("ctx-on", state.tab === "context");
  box.classList.toggle("term-on", state.tab === "terminal");
  box.classList.toggle("no-send", !top(session) || Boolean(state.bundle)); // a subagent's talk, and an exported record, are read here, not carried on
  const head = part("chat-head")!;
  const body = part("talk")!;
  head.textContent = "";
  head.append(h("span", "sw " + session.client));
  const title = h("div", "chat-title");
  const above = top(session) ? undefined : owner(session.id);
  const of = many() ? projectOf(session.id) : undefined;
  title.append(h("h2", "", session.title), h("p", "", (of ? projName(of) + " · " : "") + (session.orca ? "Orca 작업 ‘" + session.orca.name + "’ · " : "") + (session.worktree ? branchWords(session.worktree) + " · " : "") + CLIENT[session.client] + " · " + stateWord(session) + " · " + day(session.startedAt) + "에 시작" + (above && above.id !== session.id ? " · ‘" + above.title + "’에 딸린 대화" : "")));
  const close = h("button", "icon");
  close.innerHTML = ICON.close;
  close.title = "닫기";
  close.onclick = () => act.closeChat();
  head.append(title, ...(forks(session.client) && top(session) && !state.bundle ? [summaryButton(session)] : []));
  if (forks(session.client) && !state.bundle && state.tab === "talk") head.append(forkButton(session));
  head.append(close);
  syncWindowChrome(head);
  part("ties")!.replaceWith(ties(session));
  drawOthers();
  drawTabs(session);
  drawBasket();
  redrawComparisonButtons();
  drawWaitbar(session);
  drawModels(session);
  tune();
  lookAtFailure(id);
  if (state.tab === "context") drawContext(session);
  if (state.tab === "terminal") {
    const termBox = part("term-pane");
    if (termBox && (!quiet || !termBox.childElementCount || !same || termBox.dataset.session !== session.id)) {
      drawTerminalPane(termBox, session, (snippet) => attachTerminalOutput(session.id, snippet));
    }
  }
  if (same) redrawConclusions(id);
  const doing = session.activity === "running" ? "running " + (session.needs ?? "") : "";
  if (!doing) doings.delete(id);
  watchDoing();
  if (same && (live?.session === id || (have.count === count && have.doing === doing && (talks(session.client) || have.updatedAt === session.updatedAt) && !focus))) {
    void rejoin(id);
    return;
  }
  // Read again while it is being read: the place it is read at is kept, and what was opened in it (keepView). While
  // words of it are being picked it is left as it is, and a button says that there is more.
  const picking = () => {
    const picked = document.getSelection();
    return Boolean(picked && !picked.isCollapsed && picked.anchorNode && body.contains(picked.anchorNode));
  };
  const later = () => {
    have = { ...have, count: -1 }; // (read once the button is pressed, or at the next change)
    moreBelow(body);
    void rejoin(id);
  };
  const reading = same && quiet && !focus;
  if (reading && picking()) return later();
  have = { id, count, updatedAt: session.updatedAt, doing };
  concluded = conclusionsOf(id);
  if (!same) body.replaceChildren(h("div", "stamp", "대화를 불러오는 중"));
  try {
    const { items, gone, steps } = await call<{ items: Said[]; gone?: Left[]; steps?: Record<string, [number, number]> }>("/api/talk?session=" + encodeURIComponent(id));
    if (state.open !== id) return;
    talkSteps = { session: id, turns: steps ?? {} };
    left = gone ?? [];
    // a very long item comes cut short; when the stretch to be marked lies beyond the cut, the whole of it is read
    const wanted = focus && span ? items.find((item) => item.id === focus) ?? left.flatMap((one) => one.items).find((item) => item.id === focus) : undefined;
    if (wanted?.more && Math.max(span!.end, ...(span!.parts ?? []).map((part) => part[1])) > wanted.text.length) {
      const whole = await call<Item>("/api/item?id=" + encodeURIComponent(wanted.id)).catch(() => null);
      if (whole) {
        wanted.text = whole.text;
        delete wanted.more;
        wholes.set(wanted.id, whole);
      }
    }
    // (the place is noted now, not before the talk was asked for: the reader may have moved meanwhile)
    if (reading && picking()) return later();
    const keep = reading ? keepView(body) : null;
    fill(body, session, items, wholeOf === id, focus, span, atTop);
    readTo = id;
    keep?.();
    tune();
    void rejoin(id);
  } catch (error) {
    body.replaceChildren(h("div", "stamp", "대화를 읽지 못했습니다: " + (error as Error).message));
  }
}
