// Tests for exact-offset syntax highlighting, unified diff parsing, and offline Mermaid SVG generation.
import assert from "node:assert/strict";
import { test } from "node:test";
import { langFromPath, normalizeLang, parseDiff, tokenizeCode } from "../src/highlight.ts";
import { renderMermaidSvg } from "../src/mermaid.ts";

function assertRoundTrip(source: string, lang: string) {
  const tokens = tokenizeCode(source, lang);
  assert.equal(tokens.map((t) => t.text).join(""), source, `round-trip mismatch for ${lang}`);
  for (const tok of tokens) {
    assert.equal(source.slice(tok.offset, tok.offset + tok.text.length), tok.text, `offset mismatch for ${lang}`);
  }
  return tokens;
}

test("tokenizeCode preserves exact character offsets and highlights multiple languages", () => {
  const ts = "export async function run(x: number): Promise<MyType> {\n  // note\n  const s = `hi ${x}`;\n  return 42;\n}";
  const tsToks = assertRoundTrip(ts, "ts");
  assert.ok(tsToks.some((t) => t.kind === "kw" && t.text === "async"));
  assert.ok(tsToks.some((t) => t.kind === "fn" && t.text === "run"));
  assert.ok(tsToks.some((t) => t.kind === "type" && t.text === "MyType"));
  assert.ok(tsToks.some((t) => t.kind === "com" && t.text === "// note"));
  assert.ok(tsToks.some((t) => t.kind === "str" && t.text === "`hi ${x}`"));
  assert.ok(tsToks.some((t) => t.kind === "num" && t.text === "42"));

  const py = "@cache\ndef solve(n: int) -> None:\n    \"\"\"doc\"\"\"\n    # comment\n    return f\"ok {n}\"\n";
  const pyToks = assertRoundTrip(py, "python");
  assert.ok(pyToks.some((t) => t.kind === "var" && t.text === "@cache"));
  assert.ok(pyToks.some((t) => t.kind === "kw" && t.text === "def"));
  assert.ok(pyToks.some((t) => t.kind === "com" && t.text === "# comment"));
  assert.ok(pyToks.some((t) => t.kind === "str" && t.text.includes("doc")));

  const sh = "export PATH=\"/opt/bin:$PATH\"\nif [ -n \"$HOME\" ]; then echo --flag 123; fi # tail\n";
  const shToks = assertRoundTrip(sh, "bash");
  assert.ok(shToks.some((t) => t.kind === "kw" && t.text === "export"));
  assert.ok(shToks.some((t) => t.kind === "var" && t.text === "PATH"));
  assert.ok(shToks.some((t) => t.kind === "attr" && t.text === "--flag"));
  assert.ok(shToks.some((t) => t.kind === "com" && t.text === "# tail"));

  const json = '{ "name": "app", "ok": true, "n": 3.5 }';
  const jsonToks = assertRoundTrip(json, "json");
  assert.ok(jsonToks.some((t) => t.kind === "attr" && t.text === '"name"'));
  assert.ok(jsonToks.some((t) => t.kind === "str" && t.text === '"app"'));
  assert.ok(jsonToks.some((t) => t.kind === "kw" && t.text === "true"));
  assert.ok(jsonToks.some((t) => t.kind === "num" && t.text === "3.5"));

  const html = "<" + "!-- header --" + ">\n<div class=\"card\" data-id=\"1\">hi</div>";
  const htmlToks = assertRoundTrip(html, "html");
  assert.ok(htmlToks.some((t) => t.kind === "com" && t.text.includes("header")));
  assert.ok(htmlToks.some((t) => t.kind === "tag" && t.text === "<div"));
  assert.ok(htmlToks.some((t) => t.kind === "attr" && t.text === "class"));
  assert.ok(htmlToks.some((t) => t.kind === "str" && t.text === '"card"'));

  const css = "/* theme */\n@media (min-width: 600px) { .card { color: #ff5500; padding: 12px; } }";
  const cssToks = assertRoundTrip(css, "css");
  assert.ok(cssToks.some((t) => t.kind === "kw" && t.text === "@media"));
  assert.ok(cssToks.some((t) => t.kind === "attr" && t.text === "color"));
  assert.ok(cssToks.some((t) => t.kind === "num" && t.text === "#ff5500"));

  const sql = "-- find\nSELECT id, count(*) FROM sessions WHERE activity = 'running' LIMIT 10;";
  const sqlToks = assertRoundTrip(sql, "sql");
  assert.ok(sqlToks.some((t) => t.kind === "kw" && t.text === "SELECT"));
  assert.ok(sqlToks.some((t) => t.kind === "str" && t.text === "'running'"));

  const rust = "#[derive(Debug)]\npub fn main() { let x = Some(1); println!(\"{:?}\", x); }";
  const rustToks = assertRoundTrip(rust, "rust");
  assert.ok(rustToks.some((t) => t.kind === "var" && t.text === "#[derive(Debug)]"));
  assert.ok(rustToks.some((t) => t.kind === "kw" && t.text === "pub"));
  assert.ok(rustToks.some((t) => t.kind === "fn" && t.text === "println!"));

  const yaml = "name: context-flow\nport: 8801 # server\nenabled: true\n";
  const yamlToks = assertRoundTrip(yaml, "yaml");
  assert.ok(yamlToks.some((t) => t.kind === "attr" && t.text === "port"));
  assert.ok(yamlToks.some((t) => t.kind === "num" && t.text === "8801"));

  const mmd = "flowchart LR\n  %% step\n  A --> B\n";
  const mmdToks = assertRoundTrip(mmd, "mermaid");
  assert.ok(mmdToks.some((t) => t.kind === "kw" && t.text === "flowchart"));
  assert.ok(mmdToks.some((t) => t.kind === "op" && t.text === "-->"));
  assert.ok(mmdToks.some((t) => t.kind === "com" && t.text === "%% step"));

  assert.equal(normalizeLang("TSX"), "typescript");
  assert.equal(langFromPath("/tmp/app/server.ts"), "typescript");
  assert.equal(langFromPath("schema.sql"), "sql");
});

test("parseDiff classifies Claude structuredPatch, Codex diffs, Orca patch heads, and plain creates with exact offsets", () => {
  const claudePatch = [
    "--- /repo/src/a.ts",
    "+++ /repo/src/a.ts",
    "@@ -1,3 +1,4 @@",
    " export const x = 1;",
    "-export const y = 2;",
    "+export const y = 3;",
    "+export const z = 4;",
  ].join("\n");
  const parsed = parseDiff(claudePatch);
  assert.equal(parsed.isDiff, true);
  assert.equal(parsed.adds, 2);
  assert.equal(parsed.dels, 1);
  assert.equal(parsed.lines.map((l) => l.text + (l.hasNewline ? "\n" : "")).join(""), claudePatch);
  for (const l of parsed.lines) {
    assert.equal(claudePatch.slice(l.offset, l.offset + l.text.length), l.text);
  }
  assert.equal(parsed.lines[0].kind, "meta");
  assert.equal(parsed.lines[2].kind, "hunk");
  assert.equal(parsed.lines[4].kind, "del");
  assert.equal(parsed.lines[5].kind, "add");

  const plainFile = "export function hello() {\n  return 'world';\n}\n";
  const notDiff = parseDiff(plainFile);
  assert.equal(notDiff.isDiff, false);
  assert.equal(notDiff.adds, 0);
  assert.equal(notDiff.dels, 0);
  assert.equal(notDiff.lines.map((l) => l.text + (l.hasNewline ? "\n" : "")).join(""), plainFile);
});

test("renderMermaidSvg renders flowchart, sequence, state, and pie safely offline and rejects invalid blocks cleanly", () => {
  const flow = renderMermaidSvg([
    "flowchart LR",
    "  subgraph 서버",
    '    A["요청<br/>수신"] -->|검증| B{성공?}',
    "  end",
    "  B -->|예| C([완료])",
    "  B -.->|재시도| A",
  ].join("\n"));
  assert.equal(flow.ok, true);
  if (flow.ok) {
    assert.equal(flow.kind, "flowchart");
    assert.ok(flow.svg.includes("class=\"cf-mmd\""));
    assert.ok(flow.svg.includes("요청"));
    assert.ok(flow.svg.includes("완료"));
    assert.ok(flow.svg.includes("재시도"));
  }

  const seq = renderMermaidSvg([
    "sequenceDiagram",
    "  participant U as 사용자",
    "  participant S as 서버",
    "  U->>S: 질문 보내기",
    "  Note over U,S: 실시간 대기",
    "  alt 성공",
    "    S-->>U: 답변 스트림",
    "  else 실패",
    "    S--xU: 오류 알림",
    "  end",
  ].join("\n"));
  assert.equal(seq.ok, true);
  if (seq.ok) {
    assert.equal(seq.kind, "sequence");
    assert.equal((seq.svg.match(/class="m-life"/g) ?? []).length, 2);
    assert.ok(!seq.svg.includes(">S-<"));
    assert.ok(seq.svg.includes('class="m-edge dotted"'));
    assert.ok(seq.svg.includes("-cross)"));
    assert.ok(seq.svg.includes("사용자"));
    assert.ok(seq.svg.includes("답변 스트림"));
    assert.ok(seq.svg.includes("실시간 대기"));
  }

  const hyphenSeq = renderMermaidSvg("sequenceDiagram\n  web-app-->>api-server: ok");
  assert.equal(hyphenSeq.ok, true);
  if (hyphenSeq.ok) {
    assert.equal((hyphenSeq.svg.match(/class="m-life"/g) ?? []).length, 2);
    assert.ok(hyphenSeq.svg.includes('class="m-edge dotted"'));
  }

  const stateD = renderMermaidSvg([
    "stateDiagram-v2",
    "  [*] --> Idle",
    "  Idle --> Running : 프롬프트",
    "  Running --> [*]",
  ].join("\n"));
  assert.equal(stateD.ok, true);
  if (stateD.ok) {
    assert.equal(stateD.kind, "state");
    assert.ok(stateD.svg.includes("Running"));
    assert.ok(stateD.svg.includes("프롬프트"));
  }

  const pieD = renderMermaidSvg([
    "pie",
    "  title 세션 비중",
    '  "Codex" : 60',
    '  "Claude" : 40',
  ].join("\n"));
  assert.equal(pieD.ok, true);
  if (pieD.ok) {
    assert.equal(pieD.kind, "pie");
    assert.ok(pieD.svg.includes("Codex (60.0%)"));
  }

  const xss = renderMermaidSvg('flowchart TD\n  A["<script>alert(1)</script>"] --> B');
  assert.equal(xss.ok, true);
  if (xss.ok) {
    assert.ok(!xss.svg.includes("<script>"));
    assert.ok(xss.svg.includes("&lt;script&gt;"));
  }

  const bad = renderMermaidSvg("gitGraph\n  commit");
  assert.equal(bad.ok, false);
});
