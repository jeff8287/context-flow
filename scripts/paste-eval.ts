// #131: how well the map's dashed paste lines find what a person copied out of one session into another.
//   node --disable-warning=ExperimentalWarning scripts/paste-eval.ts sample [--n 100] [--seed 1] [--out DIR]
//     every paste the map finds in this computer's records, and n of them drawn at random to be judged. DIR/sheet.html
//     is opened in a browser, where each case is judged and the verdicts are exported; DIR/cases.json says what each
//     case is by ids, places and sizes, with no text. DIR is ~/.context-flow/eval/paste-<when> unless given: the sheet
//     holds the text of the records, and stays on this computer.
//   ... scripts/paste-eval.ts score <verdicts-A.json> <verdicts-B.json>
//     two people's verdicts side by side: how many each called copied (the precision), and how far they agree
//     (Cohen's kappa)
//   ... scripts/paste-eval.ts sweep [--cases DIR/cases.json --verdicts A.json,B.json] [--clipboard LOG.jsonl] [--out DIR]
//     the pastes found by other rules (MIN, LONG, the text flattened or as it was), and for each rule how many are
//     found, the precision on the cases both people judged alike, and the recall against a log of the clipboard
//     (scripts/clipboard-log.ts): DIR/sweep.json, DIR/sweep.csv, DIR/sweep.svg
// What is read is what the screen reads: every project it lists, each paste once (a project inside another's folder
// has some sessions of both). Only DIR's files are written.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOME } from "../packages/core/src/home.ts";
import { noLive } from "../packages/core/src/live.ts";
import type { Client, Item, Session } from "../packages/core/src/model.ts";
import { pasteLinks, RULE, type PasteRule } from "../packages/core/src/paste.ts";
import { readProjects } from "../packages/core/src/projects.ts";
import { sessionOwner } from "../packages/core/src/session-colours.ts";
import { buildSnapshot } from "../packages/core/src/snapshot.ts";
import { readTransfers } from "../packages/core/src/store.ts";
import { agreed, compare, copiedPastes, pasteKey, shuffled, VERDICTS, type Copy, type Judged, type Verdict } from "./paste-score.ts";

process.removeAllListeners("warning"); // node:sqlite still announces itself as experimental

const [command, ...rest] = process.argv.slice(2);
const flag = (name: string) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);
const named = rest.filter((value, at) => !value.startsWith("--") && !rest[at - 1]?.startsWith("--"));
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
/** When, as this computer's clock says it, for the names of the folders written. */
const stamp = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16).replace(/[-:T]/g, "");

/** One project as the screen reads it: its items with their text, its sessions, what its forks were made before, and
 *  the session on the map each session is part of (a subagent's is the session it hangs off). */
interface Read { scope: string; items: Item[]; sessions: Session[]; before: Map<string, string>; topOf: (id: string) => string }

/** Every project the screen lists, one after another (each is let go before the next is read). */
async function* everyProject(): AsyncGenerator<Read> {
  const now = Date.now();
  const { projects, assigned } = readProjects(now);
  const transfers = readTransfers();
  for (const project of projects) {
    const made = await buildSnapshot(project, assigned, now, transfers, [], noLive, [], []);
    const byId = new Map(made.snapshot.sessions.map((session) => [session.id, session]));
    yield { scope: made.snapshot.project.id, items: [...made.bodies.values()], sessions: made.snapshot.sessions, before: made.before, topOf: (id) => sessionOwner(byId, id)?.id ?? id };
  }
}

/** How much of a text around the stretches that match is shown to the person judging. */
const AROUND = 400;

/** A stretch of an item's text around the places that match, with those places within it. */
function around(text: string, marks: [number, number][]) {
  const start = Math.max(0, Math.min(...marks.map((mark) => mark[0])) - AROUND);
  const end = Math.min(text.length, Math.max(...marks.map((mark) => mark[1])) + AROUND);
  return { text: text.slice(start, end), before: start > 0, after: end < text.length, marks: marks.map(([from, to]) => [from - start, to - start]) };
}

/** A found paste as it is judged: what it is (key: as rules are compared, pasteKey), where it came from and went, and
 *  the text there (only the sheet has that). */
interface Found {
  key: string;
  link: string;
  chars: number;
  longest: number;
  from: { sessionId: string; itemId: string; client: Client; at: number; kind: string };
  to: { sessionId: string; itemId: string; client: Client; at: number };
  source: ReturnType<typeof around>;
  prompt: ReturnType<typeof around>;
}

async function sample() {
  const n = Number(flag("--n") ?? 100);
  const seed = Number(flag("--seed") ?? 1);
  const out = flag("--out") ?? join(HOME, ".context-flow", "eval", "paste-" + stamp());
  const found = new Map<string, Found>();
  for await (const read of everyProject()) {
    const bodies = new Map(read.items.map((item) => [item.id, item]));
    const clientOf = (id: string) => read.sessions.find((session) => session.id === id)?.client ?? "codex";
    for (const link of pasteLinks(read.items, read.sessions, read.scope, read.before)) {
      const source = bodies.get(link.from.itemId ?? "");
      const prompt = bodies.get(link.to.itemId ?? "");
      if (!source || !prompt || found.has(link.id) || !link.parts?.length) continue;
      found.set(link.id, {
        key: pasteKey(link, read.topOf), link: link.id, chars: link.chars ?? 0,
        longest: Math.max(...link.parts.map((part) => part.to[1] - part.to[0])),
        from: { sessionId: source.sessionId, itemId: source.id, client: clientOf(source.sessionId), at: source.at, kind: source.kind },
        to: { sessionId: prompt.sessionId, itemId: prompt.id, client: clientOf(prompt.sessionId), at: prompt.at },
        source: around(source.text, link.parts.map((part) => part.from)),
        prompt: around(prompt.text, link.parts.map((part) => part.to)),
      });
    }
  }
  const drawn = shuffled([...found.values()].sort((one, other) => (one.link < other.link ? -1 : 1)), seed).slice(0, n);
  const id = "paste-" + stamp() + "-s" + seed;
  const cases = drawn.map((one, at) => ({ id: "c" + String(at + 1).padStart(3, "0"), ...one }));
  mkdirSync(out, { recursive: true });
  // what each case is, without its text: this is what may be kept beside the verdicts and shared
  const told = cases.map(({ source, prompt, ...rest }) => rest);
  writeFileSync(join(out, "cases.json"), JSON.stringify({ sample: id, madeAt: Date.now(), seed, rule: RULE, found: found.size, cases: told }, null, 1) + "\n");
  writeFileSync(join(out, "sheet.html"), sheet(id, cases));
  console.log(JSON.stringify({ sample: id, found: found.size, drawn: cases.length, sheet: join(out, "sheet.html"), cases: join(out, "cases.json") }, null, 1));
}

async function score() {
  if (named.length !== 2) throw new Error("usage: paste-eval.ts score <verdicts-A.json> <verdicts-B.json>");
  const [one, other] = named.map((path) => json(path) as Judged);
  if (one.sample !== other.sample) console.error("두 판정의 표본이 다릅니다: " + one.sample + ", " + other.sample + ". 둘 다 판정한 사례만 견줍니다.");
  const result = compare(one, other);
  console.log(JSON.stringify(result, null, 1));
  const percent = (value: number) => (Number.isNaN(value) ? "-" : (value * 100).toFixed(1) + "%");
  console.error(["견준 사례 " + result.cases + "건", ...result.each.map((each) => each.annotator + ": 옮김 " + percent(each.precision)), "둘 다 옮김 " + percent(result.bothCopied) + ", 한 사람 이상 옮김 " + percent(result.eitherCopied), "카파(세 갈래) " + result.kappa.toFixed(3) + ", 카파(옮김인지) " + result.kappaCopied.toFixed(3)].join("\n"));
}

/** The rules tried: every MIN and LONG here (LONG no longer than MIN), on the text flattened and as it was. */
const MINS = [40, 60, 80, 100, 120, 160, 200];
const LONGS = [32, 48, 64, 80, 96];
const RULES: PasteRule[] = [true, false].flatMap((flatten) => MINS.flatMap((min) => LONGS.filter((long) => long <= min).map((long) => ({ min, long, flatten }))));
const ruleName = (rule: PasteRule) => rule.min + "/" + rule.long + (rule.flatten ? "" : "/as-is");

/** A rule's line of the sweep. precision: on the judged pastes it finds (null: none). recall: of the pastes the
 *  clipboard says happened (null: no log, or nothing in it). */
interface Row extends PasteRule { found: number; judged: number; precision: number | null; copied: number | null; recall: number | null }

async function sweep() {
  const out = flag("--out") ?? join(HOME, ".context-flow", "eval", "paste-sweep-" + stamp());
  // what both people judged alike, by paste: a rule's precision is counted on the judged pastes it finds
  const judged = new Map<string, Verdict>();
  const casesFile = flag("--cases");
  const verdicts = flag("--verdicts")?.split(",");
  if (casesFile && verdicts?.length === 2) {
    const keyOf = new Map((json(casesFile).cases as { id: string; key: string }[]).map((one) => [one.id, one.key]));
    const [one, other] = verdicts.map((path) => json(path) as Judged);
    for (const [id, verdict] of agreed(one, other)) if (keyOf.has(id)) judged.set(keyOf.get(id)!, verdict);
  }
  const log = flag("--clipboard");
  const copies: Copy[] | null = log ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : null;
  const found = new Map(RULES.map((rule) => [ruleName(rule), new Set<string>()]));
  const truth = new Set<string>();
  for await (const read of everyProject()) {
    for (const rule of RULES) for (const link of pasteLinks(read.items, read.sessions, read.scope + "#sweep", read.before, rule)) found.get(ruleName(rule))!.add(pasteKey(link, read.topOf));
    if (copies) for (const key of copiedPastes(copies, read.items, read.topOf)) truth.add(key);
  }
  const rows: Row[] = RULES.map((rule) => {
    const keys = found.get(ruleName(rule))!;
    const sure = [...keys].filter((key) => judged.has(key));
    const caught = [...truth].filter((key) => keys.has(key)).length;
    return {
      ...rule, found: keys.size, judged: sure.length,
      precision: sure.length ? sure.filter((key) => judged.get(key) === "copied").length / sure.length : null,
      copied: copies ? truth.size : null,
      recall: copies && truth.size ? caught / truth.size : null,
    };
  });
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "sweep.json"), JSON.stringify({ madeAt: Date.now(), map: RULE, judged: judged.size, rows }, null, 1) + "\n");
  writeFileSync(join(out, "sweep.csv"), ["min,long,flatten,found,judged,precision,copied,recall", ...rows.map((row) => [row.min, row.long, row.flatten, row.found, row.judged, row.precision ?? "", row.copied ?? "", row.recall ?? ""].join(","))].join("\n") + "\n");
  writeFileSync(join(out, "sweep.svg"), chart(rows));
  console.log(JSON.stringify({ out, judged: judged.size, copied: copies ? truth.size : null, rules: rows.length }, null, 1));
}

/** Three panels side by side with MIN along the bottom: how many pastes are found, the precision, the recall. A line
 *  for each LONG (the map's own in the accent), solid on the flattened text and dashed on the text as it was. A panel
 *  with nothing to show says why. */
function chart(rows: Row[]): string {
  const WIDTH = 300, HEIGHT = 210, LEFT = 46, TOP = 30, PLOT_W = 230, PLOT_H = 140;
  const shades = ["#1f2937", "#4b5563", "#2563eb", "#6b7280", "#9ca3af"];
  const x = (min: number) => LEFT + ((min - MINS[0]) / (MINS.at(-1)! - MINS[0])) * PLOT_W;
  const panels: [string, (row: Row) => number | null, number, string][] = [
    ["찾은 붙여넣기 수", (row) => row.found, Math.max(1, ...rows.map((row) => row.found)), ""],
    ["정밀도", (row) => row.precision, 1, "판정한 자료가 없습니다"],
    ["재현율", (row) => row.recall, 1, "클립보드 기록이 없습니다"],
  ];
  const parts: string[] = [];
  panels.forEach(([title, value, top, none], at) => {
    const y = (v: number) => TOP + PLOT_H - (v / top) * PLOT_H;
    parts.push('<g transform="translate(' + at * WIDTH + ',0)">', '<text x="' + LEFT + '" y="18" font-size="13" font-weight="600">' + title + "</text>");
    parts.push('<line x1="' + LEFT + '" y1="' + (TOP + PLOT_H) + '" x2="' + (LEFT + PLOT_W) + '" y2="' + (TOP + PLOT_H) + '" stroke="#9ca3af"/>', '<line x1="' + LEFT + '" y1="' + TOP + '" x2="' + LEFT + '" y2="' + (TOP + PLOT_H) + '" stroke="#9ca3af"/>');
    for (const min of MINS) parts.push('<text x="' + x(min) + '" y="' + (TOP + PLOT_H + 14) + '" font-size="10" text-anchor="middle">' + min + "</text>");
    parts.push('<text x="' + (LEFT - 6) + '" y="' + (TOP + 4) + '" font-size="10" text-anchor="end">' + top + '</text><text x="' + (LEFT - 6) + '" y="' + (TOP + PLOT_H) + '" font-size="10" text-anchor="end">0</text>');
    let lines = 0;
    for (const flatten of [true, false]) {
      LONGS.forEach((long, shade) => {
        const points = rows.filter((row) => row.flatten === flatten && row.long === long).map((row) => [row.min, value(row)] as const).filter((point): point is readonly [number, number] => point[1] !== null);
        if (!points.length) return;
        lines += 1;
        parts.push('<polyline fill="none" stroke="' + shades[shade] + '" stroke-width="' + (long === RULE.long ? 2.2 : 1.3) + '"' + (flatten ? "" : ' stroke-dasharray="4 3"') + ' points="' + points.map(([min, v]) => x(min).toFixed(1) + "," + y(v).toFixed(1)).join(" ") + '"/>');
      });
    }
    if (!lines) parts.push('<text x="' + (LEFT + PLOT_W / 2) + '" y="' + (TOP + PLOT_H / 2) + '" font-size="11" text-anchor="middle" fill="#6b7280">' + none + "</text>");
    parts.push('<text x="' + (LEFT + PLOT_W / 2) + '" y="' + (TOP + PLOT_H + 30) + '" font-size="10" text-anchor="middle" fill="#4b5563">MIN (글자)</text>', "</g>");
  });
  LONGS.forEach((long, shade) => parts.push('<g transform="translate(' + (LEFT + shade * 108) + "," + (HEIGHT + 6) + ')"><line x1="0" y1="0" x2="18" y2="0" stroke="' + shades[shade] + '" stroke-width="' + (long === RULE.long ? 2.2 : 1.3) + '"/><text x="22" y="4" font-size="10">LONG ' + long + (long === RULE.long ? " (지도)" : "") + "</text></g>"));
  parts.push('<g transform="translate(' + (LEFT + 5 * 108) + "," + (HEIGHT + 6) + ')"><line x1="0" y1="0" x2="18" y2="0" stroke="#1f2937"/><text x="22" y="4" font-size="10">화면 꼴로 편 글</text><line x1="110" y1="0" x2="128" y2="0" stroke="#1f2937" stroke-dasharray="4 3"/><text x="132" y="4" font-size="10">글 그대로</text></g>');
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + 3 * WIDTH + '" height="' + (HEIGHT + 20) + '" font-family="Apple SD Gothic Neo, sans-serif" fill="#111827">' + parts.join("") + "</svg>\n";
}

/** The page the cases are judged on: one at a time, the item the text came from beside the request it went into, the
 *  stretches that match marked. Verdicts are kept in the browser as they are given, and exported as a file. */
function sheet(id: string, cases: ({ id: string } & Found)[]): string {
  const data = JSON.stringify({ id, verdicts: VERDICTS, cases: cases.map(({ id, from, to, chars, longest, source, prompt }) => ({ id, from, to, chars, longest, source, prompt }))}).replace(/</g, "\\u003c");
  return '<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>붙여넣기 판정</title><style>' + SHEET_STYLE + "</style></head><body>" +
    '<header><b>붙여넣기 판정</b><span id="sample"></span><label>판정한 사람 <input id="who" placeholder="이름"></label><nav><button id="prev">← 앞</button><span id="where"></span><button id="next">뒤 →</button></nav><span id="done"></span><button id="export">판정 내보내기</button></header><main id="case"></main>' +
    '<script id="data" type="application/json">' + data + "</script><script>" + SHEET_SCRIPT + "</script></body></html>\n";
}

const SHEET_STYLE = "body{margin:0;font:14px/1.55 -apple-system,'Apple SD Gothic Neo',sans-serif;color:#111827;background:#f9fafb}" +
  "header{position:sticky;top:0;display:flex;flex-wrap:wrap;gap:12px;align-items:center;padding:10px 18px;background:#fff;border-bottom:1px solid #e5e7eb}header input{padding:4px 8px}nav{display:flex;gap:8px;align-items:center}" +
  "main{max-width:1200px;margin:0 auto;padding:16px 18px}.pair{display:grid;grid-template-columns:1fr 1fr;gap:14px}.pair section{background:#fff;border:1px solid #e5e7eb;border-radius:8px;padding:10px 12px}" +
  ".pair h3{margin:0 0 6px;font-size:12px;color:#4b5563;font-weight:600}pre{margin:0;white-space:pre-wrap;word-break:break-word;font:12.5px/1.55 ui-monospace,Menlo,monospace}mark{background:#fde68a}" +
  ".choose{display:flex;gap:10px;margin:14px 0}.choose label{flex:1;padding:8px 10px;border:1px solid #d1d5db;border-radius:8px;background:#fff;cursor:pointer}.choose input{margin-right:6px}.choose small{display:block;color:#6b7280}";

/** What runs in the sheet: one case at a time, a verdict by a press or by 1, 2, 3 (which goes on to the next), kept
 *  in the browser under the sample's id, and exported with the name of the person who gave them. */
const SHEET_SCRIPT = String.raw`
const data = JSON.parse(document.getElementById("data").textContent);
const store = "paste-verdicts:" + data.id;
const kept = JSON.parse(localStorage.getItem(store) || "{}");
kept.verdicts ||= {};
const words = { copied: ["옮김", "앞 세션의 글을 복사해 이 요청에 붙였다"], quoted: ["따로 인용", "두 세션이 같은 파일이나 같은 출처의 글을 저마다 가져왔다"], chance: ["우연", "흔한 문구나 틀이 겹쳤을 뿐이다"] };
let at = Math.max(0, data.cases.findIndex((one) => !kept.verdicts[one.id]));
const save = () => localStorage.setItem(store, JSON.stringify(kept));
const who = document.getElementById("who");
who.value = kept.annotator || "";
who.oninput = () => { kept.annotator = who.value.trim(); save(); };
document.getElementById("sample").textContent = data.id;
const when = (ms) => new Date(ms).toLocaleString("ko-KR");
function marked(part) {
  const pre = document.createElement("pre");
  let from = 0;
  if (part.before) pre.append("… ");
  for (const [start, end] of [...part.marks].sort((a, b) => a[0] - b[0])) {
    if (start < from) continue;
    pre.append(part.text.slice(from, start));
    const mark = document.createElement("mark");
    mark.textContent = part.text.slice(start, end);
    pre.append(mark);
    from = end;
  }
  pre.append(part.text.slice(from) + (part.after ? " …" : ""));
  return pre;
}
function count() {
  document.getElementById("done").textContent = "판정 " + Object.keys(kept.verdicts).length + " / " + data.cases.length;
}
function give(verdict) {
  kept.verdicts[data.cases[at].id] = verdict;
  save();
}
function show() {
  const one = data.cases[at];
  const box = document.getElementById("case");
  box.textContent = "";
  const head = document.createElement("p");
  head.textContent = one.id + " · 겹친 글자 " + one.chars + " · 가장 긴 구간 " + one.longest;
  const choose = document.createElement("div");
  choose.className = "choose";
  data.verdicts.forEach((verdict, number) => {
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "verdict";
    input.checked = kept.verdicts[one.id] === verdict;
    input.onchange = () => { give(verdict); count(); };
    const small = document.createElement("small");
    small.textContent = words[verdict][1];
    label.append(input, (number + 1) + ". " + words[verdict][0], small);
    choose.append(label);
  });
  const pair = document.createElement("div");
  pair.className = "pair";
  const sides = [["앞 세션 · " + one.from.client + " · " + (one.from.kind === "change" ? "파일 변경" : "답변") + " · " + when(one.from.at), one.source], ["요청 · " + one.to.client + " · " + when(one.to.at), one.prompt]];
  for (const [title, part] of sides) {
    const section = document.createElement("section");
    const name = document.createElement("h3");
    name.textContent = title;
    section.append(name, marked(part));
    pair.append(section);
  }
  box.append(head, choose, pair);
  document.getElementById("where").textContent = (at + 1) + " / " + data.cases.length;
  count();
}
document.getElementById("prev").onclick = () => { at = Math.max(0, at - 1); show(); };
document.getElementById("next").onclick = () => { at = Math.min(data.cases.length - 1, at + 1); show(); };
document.addEventListener("keydown", (event) => {
  if (event.target === who) return;
  const verdict = data.verdicts[Number(event.key) - 1];
  if (verdict) {
    give(verdict);
    at = Math.min(data.cases.length - 1, at + 1);
    show();
  }
  if (event.key === "ArrowRight") document.getElementById("next").click();
  if (event.key === "ArrowLeft") document.getElementById("prev").click();
});
document.getElementById("export").onclick = () => {
  if (!kept.annotator) { alert("판정한 사람의 이름을 적어 주세요"); who.focus(); return; }
  const file = new Blob([JSON.stringify({ annotator: kept.annotator, sample: data.id, verdicts: kept.verdicts }, null, 1)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = "verdicts-" + kept.annotator + ".json";
  link.click();
};
show();
`;

const commands: Record<string, () => Promise<void>> = { sample, score, sweep };
const run = commands[command ?? ""];
if (!run) {
  console.error("usage: paste-eval.ts sample [--n 100] [--seed 1] [--out DIR] | score <verdicts-A.json> <verdicts-B.json> | sweep [--cases FILE --verdicts A.json,B.json] [--clipboard LOG.jsonl] [--out DIR]");
  process.exit(1);
}
await run();
