// npm run study:analyze -- <study-p1.json> <study-p2.json> … [--out FILE]
// The results the evaluation's page exported (study/pages.ts), compared between the two conditions person by person
// (#132, docs/EVALUATION.md): for each measure, every person's figure in each condition, the paired difference (list
// less map), Wilcoxon's signed-rank test, Cohen's dz, and how many people would be needed to find an effect that
// large. Then, by question, how many answered right and how long it took in each condition (descriptive only).
import { readFileSync, writeFileSync } from "node:fs";
import { cohenDz, mean, peopleFor, wilcoxon } from "./stats.ts";
import { KINDS } from "./tasks.ts";

interface Answer { condition: "map" | "list"; kind: string; correct: boolean; overlap: number; ms: number; confidence: number }
interface Result { participant: number; answers: Answer[]; tlx: Partial<Record<"map" | "list", Record<string, number>>> }

const args = process.argv.slice(2);
const outFile = args.includes("--out") ? args[args.indexOf("--out") + 1] : null;
const results = args.filter((value, at) => !value.startsWith("--") && args[at - 1] !== "--out").map((path) => JSON.parse(readFileSync(path, "utf8")) as Result);
if (!results.length) {
  console.error("usage: study/analyze.ts <study-p1.json> <study-p2.json> … [--out FILE]");
  process.exit(1);
}

/** The measures, each as one number for a person in a condition (null: nothing to count it from). Lower is better for
 *  time and load, higher for the rest. */
const MEASURES: [string, (answers: Answer[], tlx?: Record<string, number>) => number | null][] = [
  ["정답률", (answers) => (answers.length ? answers.filter((one) => one.correct).length / answers.length : null)],
  ["겹친 정도(자카드)", (answers) => (answers.length ? mean(answers.map((one) => one.overlap)) : null)],
  ["걸린 시간(초)", (answers) => (answers.length ? mean(answers.map((one) => one.ms / 1000)) : null)],
  ["맞힌 질문에 걸린 시간(초)", (answers) => { const right = answers.filter((one) => one.correct); return right.length ? mean(right.map((one) => one.ms / 1000)) : null; }],
  ["확신(1~7)", (answers) => (answers.length ? mean(answers.map((one) => one.confidence)) : null)],
  ["작업 부하(NASA-TLX, 0~100)", (_answers, tlx) => (tlx ? mean(Object.values(tlx)) : null)],
];

const round = (value: number, digits = 2) => (Number.isFinite(value) ? value.toFixed(digits) : "-");
const rows = MEASURES.map(([name, measure]) => {
  const pairs = results.map((one) => [measure(one.answers.filter((answer) => answer.condition === "map"), one.tlx.map), measure(one.answers.filter((answer) => answer.condition === "list"), one.tlx.list)]).filter((pair): pair is [number, number] => pair[0] !== null && pair[1] !== null);
  const differences = pairs.map(([map, list]) => list - map);
  const test = wilcoxon(differences);
  const dz = differences.length > 1 ? cohenDz(differences) : NaN;
  return { measure: name, people: pairs.length, map: pairs.length ? mean(pairs.map((pair) => pair[0])) : NaN, list: pairs.length ? mean(pairs.map((pair) => pair[1])) : NaN, difference: differences.length ? mean(differences) : NaN, w: test.w, p: test.p, dz, needed: Number.isFinite(dz) && dz !== 0 ? peopleFor(dz) : null };
});
const byKind = KINDS.map((kind) => {
  const of = (condition: string) => results.flatMap((one) => one.answers).filter((answer) => answer.kind === kind && answer.condition === condition);
  const cell = (list: Answer[]) => (list.length ? { right: list.filter((one) => one.correct).length / list.length, seconds: mean(list.map((one) => one.ms / 1000)), n: list.length } : null);
  return { kind, map: cell(of("map")), list: cell(of("list")) };
});

const lines = [
  "참가자 " + results.length + "명",
  "",
  "| 측정 | 짝지은 사람 | 지도 | 목록 | 차이(목록-지도) | W | p (윌콕슨, 양측) | dz | 이 효과에 필요한 인원 |",
  "|---|---|---|---|---|---|---|---|---|",
  ...rows.map((row) => "| " + [row.measure, row.people, round(row.map), round(row.list), round(row.difference), round(row.w, 1), round(row.p, 3), round(row.dz), row.needed ?? "-"].join(" | ") + " |"),
  "",
  "| 질문 | 지도 정답률 | 지도 시간(초) | 목록 정답률 | 목록 시간(초) |",
  "|---|---|---|---|---|",
  ...byKind.map((row) => "| " + [row.kind, row.map ? round(row.map.right) : "-", row.map ? round(row.map.seconds, 1) : "-", row.list ? round(row.list.right) : "-", row.list ? round(row.list.seconds, 1) : "-"].join(" | ") + " |"),
];
console.log(lines.join("\n"));
if (outFile) writeFileSync(outFile, JSON.stringify({ people: results.length, measures: rows, byKind }, null, 1) + "\n");
