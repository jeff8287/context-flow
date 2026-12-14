// Exact-offset syntax highlighter and unified diff parser for chat code blocks and file changes.
// Every token preserves exact character offsets into `source` so Context Flow's text selection and CSS Highlight
// ranges keep working identically inside highlighted blocks.

export type TokenKind =
  | "plain"
  | "kw"
  | "str"
  | "num"
  | "com"
  | "type"
  | "fn"
  | "op"
  | "attr"
  | "tag"
  | "var"
  | "add"
  | "del"
  | "hunk"
  | "meta";

export interface CodeToken {
  text: string;
  offset: number;
  kind: TokenKind;
}

export interface DiffLine {
  kind: "meta" | "hunk" | "add" | "del" | "ctx";
  text: string;
  offset: number;
  hasNewline: boolean;
}

const LANG_ALIASES: Record<string, string> = {
  js: "javascript",
  javascript: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascript",
  ts: "typescript",
  typescript: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "typescript",
  py: "python",
  python: "python",
  py3: "python",
  sh: "bash",
  shell: "bash",
  bash: "bash",
  zsh: "bash",
  console: "bash",
  json: "json",
  jsonc: "json",
  html: "html",
  htm: "html",
  xml: "html",
  svg: "html",
  css: "css",
  scss: "css",
  sql: "sql",
  sqlite: "sql",
  postgres: "sql",
  postgresql: "sql",
  rs: "rust",
  rust: "rust",
  go: "go",
  golang: "go",
  c: "cpp",
  h: "cpp",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  "c++": "cpp",
  java: "java",
  kt: "java",
  kotlin: "java",
  swift: "java",
  yml: "yaml",
  yaml: "yaml",
  toml: "yaml",
  diff: "diff",
  patch: "diff",
  mermaid: "mermaid",
  mmd: "mermaid",
};

const EXT_TO_LANG: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  json: "json",
  jsonc: "json",
  html: "html",
  htm: "html",
  xml: "html",
  svg: "html",
  css: "css",
  scss: "css",
  sql: "sql",
  rs: "rust",
  go: "go",
  c: "cpp",
  h: "cpp",
  cc: "cpp",
  cpp: "cpp",
  hpp: "cpp",
  java: "java",
  kt: "java",
  swift: "java",
  yml: "yaml",
  yaml: "yaml",
  toml: "yaml",
  diff: "diff",
  patch: "diff",
  mmd: "mermaid",
};

const KW_TS = new Set([
  "as", "async", "await", "break", "case", "catch", "class", "const", "continue", "debugger", "default",
  "delete", "do", "else", "enum", "export", "extends", "false", "finally", "for", "from", "function",
  "if", "implements", "import", "in", "instanceof", "interface", "let", "new", "null", "of", "package",
  "private", "protected", "public", "readonly", "return", "satisfies", "static", "super", "switch",
  "this", "throw", "true", "try", "type", "typeof", "undefined", "var", "void", "while", "with", "yield",
]);

const KW_PY = new Set([
  "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif", "else",
  "except", "False", "finally", "for", "from", "global", "if", "import", "in", "is", "lambda", "match",
  "None", "nonlocal", "not", "or", "pass", "raise", "return", "True", "try", "while", "with", "yield",
]);

const KW_RUST = new Set([
  "as", "async", "await", "break", "const", "continue", "crate", "dyn", "else", "enum", "extern",
  "false", "fn", "for", "if", "impl", "in", "let", "loop", "match", "mod", "move", "mut", "pub",
  "ref", "return", "self", "Self", "static", "struct", "super", "trait", "true", "type", "unsafe",
  "use", "where", "while",
]);

const KW_GO = new Set([
  "break", "case", "chan", "const", "continue", "default", "defer", "else", "fallthrough", "false",
  "for", "func", "go", "goto", "if", "import", "interface", "map", "nil", "package", "range",
  "return", "select", "struct", "switch", "true", "type", "var",
]);

const KW_CPP = new Set([
  "alignas", "alignof", "auto", "bool", "break", "case", "catch", "char", "class", "const", "constexpr",
  "continue", "default", "delete", "do", "double", "else", "enum", "explicit", "export", "extern",
  "false", "float", "for", "friend", "goto", "if", "inline", "int", "long", "namespace", "new",
  "noexcept", "nullptr", "operator", "private", "protected", "public", "return", "short", "signed",
  "sizeof", "static", "static_cast", "struct", "switch", "template", "this", "throw", "true", "try",
  "typedef", "typename", "union", "unsigned", "using", "virtual", "void", "volatile", "while",
]);

const KW_JAVA = new Set([
  "abstract", "as", "assert", "boolean", "break", "byte", "case", "catch", "char", "class", "const",
  "continue", "data", "default", "do", "double", "else", "enum", "extends", "false", "final", "finally",
  "float", "for", "fun", "guard", "if", "implements", "import", "in", "instanceof", "int", "interface",
  "internal", "is", "let", "long", "new", "nil", "null", "object", "open", "override", "package",
  "private", "protected", "public", "return", "sealed", "self", "short", "static", "struct", "super",
  "suspend", "switch", "this", "throw", "throws", "true", "try", "typealias", "val", "var", "void",
  "when", "while",
]);

const KW_BASH = new Set([
  "if", "then", "else", "elif", "fi", "case", "esac", "for", "select", "while", "until", "do", "done",
  "in", "function", "time", "export", "local", "readonly", "unset", "return", "exit", "break", "continue",
  "source", "true", "false",
]);

const KW_SQL = new Set([
  "SELECT", "FROM", "WHERE", "JOIN", "LEFT", "RIGHT", "INNER", "OUTER", "FULL", "CROSS", "ON", "USING",
  "GROUP", "ORDER", "BY", "HAVING", "LIMIT", "OFFSET", "INSERT", "INTO", "VALUES", "UPDATE", "SET",
  "DELETE", "CREATE", "ALTER", "DROP", "TABLE", "INDEX", "VIEW", "TRIGGER", "AS", "AND", "OR", "NOT",
  "NULL", "IS", "IN", "EXISTS", "BETWEEN", "LIKE", "GLOB", "CASE", "WHEN", "THEN", "ELSE", "END",
  "WITH", "RECURSIVE", "UNION", "ALL", "DISTINCT", "ASC", "DESC", "PRIMARY", "KEY", "FOREIGN",
  "REFERENCES", "UNIQUE", "DEFAULT", "AUTOINCREMENT", "IF", "PRAGMA", "EXPLAIN",
]);

const KW_MERMAID = new Set([
  "flowchart", "graph", "sequenceDiagram", "stateDiagram", "stateDiagram-v2", "pie", "subgraph", "end",
  "participant", "actor", "Note", "note", "over", "left", "right", "of", "as", "alt", "else", "opt",
  "loop", "par", "and", "state", "title", "showData", "classDef", "class", "style", "linkStyle",
  "click", "direction", "TD", "TB", "BT", "RL", "LR",
]);

export function normalizeLang(raw: string): string {
  const clean = raw.trim().toLowerCase();
  return LANG_ALIASES[clean] ?? clean;
}

export function langFromPath(path: string): string {
  const clean = path.trim();
  const base = clean.slice(clean.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  if (dot < 0) return "";
  return EXT_TO_LANG[base.slice(dot + 1).toLowerCase()] ?? "";
}

/** Parse unified or patch diff lines while preserving exact offsets and newline flags into `source`. */
export function parseDiff(source: string): { isDiff: boolean; adds: number; dels: number; lines: DiffLine[] } {
  const lines: DiffLine[] = [];
  let adds = 0;
  let dels = 0;
  let hasHunk = false;
  let at = 0;

  while (at < source.length) {
    const nl = source.indexOf("\n", at);
    const end = nl >= 0 ? nl : source.length;
    const text = source.slice(at, end);
    const trimmed = text.endsWith("\r") ? text.slice(0, -1) : text;
    let kind: DiffLine["kind"] = "ctx";

    if (
      trimmed.startsWith("diff --git ") ||
      trimmed.startsWith("index ") ||
      trimmed.startsWith("--- ") ||
      trimmed.startsWith("+++ ") ||
      trimmed.startsWith("*** ") ||
      trimmed === "---" ||
      trimmed === "+++"
    ) {
      kind = "meta";
    } else if (trimmed.startsWith("@@")) {
      kind = "hunk";
      hasHunk = true;
    } else if (trimmed.startsWith("+")) {
      kind = "add";
      adds += 1;
    } else if (trimmed.startsWith("-")) {
      kind = "del";
      dels += 1;
    }

    lines.push({ kind, text, offset: at, hasNewline: nl >= 0 });
    at = nl >= 0 ? nl + 1 : source.length;
  }

  return {
    isDiff: adds > 0 || dels > 0 || hasHunk,
    adds,
    dels,
    lines,
  };
}

class TokenBuilder {
  readonly source: string;
  readonly tokens: CodeToken[] = [];
  pos = 0;

  constructor(source: string) {
    this.source = source;
  }

  push(end: number, kind: TokenKind) {
    if (end <= this.pos) return;
    const text = this.source.slice(this.pos, end);
    const prev = this.tokens[this.tokens.length - 1];
    if (kind === "plain" && prev && prev.kind === "plain" && prev.offset + prev.text.length === this.pos) {
      prev.text += text;
    } else {
      this.tokens.push({ text, offset: this.pos, kind });
    }
    this.pos = end;
  }

  done(): CodeToken[] {
    if (this.pos < this.source.length) this.push(this.source.length, "plain");
    return this.tokens;
  }
}

function quotedEnd(source: string, start: number, quote: string, multiline: boolean): number {
  let i = start + 1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    if (!multiline && ch === "\n") return i;
    i += 1;
  }
  return source.length;
}

function blockCommentEnd(source: string, start: number, openLen: number, closeMark: string): number {
  const close = source.indexOf(closeMark, start + openLen);
  return close >= 0 ? close + closeMark.length : source.length;
}

function lineCommentEnd(source: string, start: number): number {
  const nl = source.indexOf("\n", start);
  return nl >= 0 ? nl : source.length;
}

function identEnd(source: string, start: number, allowDash = false): number {
  let i = start + 1;
  while (i < source.length) {
    const code = source.charCodeAt(i);
    const isWord =
      (code >= 48 && code <= 57) ||
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      code === 95 ||
      (allowDash && code === 45);
    if (!isWord) break;
    i += 1;
  }
  return i;
}

function numberEnd(source: string, start: number, unitSuffix = false): number {
  const tail = source.slice(start);
  const re = unitSuffix
    ? /^(?:0[xXbBoO][0-9a-fA-F_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?(?:px|rem|em|vh|vw|vmin|vmax|ch|ex|pt|pc|in|cm|mm|%|ms|s|deg|rad|turn|fr)?)/
    : /^(?:0[xXbBoO][0-9a-fA-F_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?[uUiIfFlLnN]?)/;
  const match = re.exec(tail);
  return start + (match ? match[0].length : 1);
}

const isIdentStart = (ch: string) => /[A-Za-z_]/.test(ch);
const isDigit = (ch: string) => ch >= "0" && ch <= "9";

function tokenizeJson(source: string): CodeToken[] {
  const out = new TokenBuilder(source);
  while (out.pos < source.length) {
    const ch = source[out.pos];
    if (ch === "/" && source[out.pos + 1] === "/") {
      out.push(lineCommentEnd(source, out.pos), "com");
    } else if (ch === "/" && source[out.pos + 1] === "*") {
      out.push(blockCommentEnd(source, out.pos, 2, "*/"), "com");
    } else if (ch === '"') {
      const end = quotedEnd(source, out.pos, '"', false);
      const isKey = /^[ \t]*:/.test(source.slice(end, end + 32));
      out.push(end, isKey ? "attr" : "str");
    } else if ((ch === "-" && isDigit(source[out.pos + 1] ?? "")) || isDigit(ch)) {
      const len = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(source.slice(out.pos))?.[0].length ?? 1;
      out.push(out.pos + len, "num");
    } else if (isIdentStart(ch)) {
      const end = identEnd(source, out.pos);
      const word = source.slice(out.pos, end);
      out.push(end, word === "true" || word === "false" || word === "null" ? "kw" : "plain");
    } else {
      out.push(out.pos + 1, "plain");
    }
  }
  return out.done();
}

function tokenizeHtml(source: string): CodeToken[] {
  const out = new TokenBuilder(source);
  while (out.pos < source.length) {
    if (source[out.pos] === "<" && source.startsWith("!--", out.pos + 1)) {
      out.push(blockCommentEnd(source, out.pos, 4, "-->"), "com");
    } else if (source.startsWith("<!DOCTYPE", out.pos) || source.startsWith("<!doctype", out.pos)) {
      const gt = source.indexOf(">", out.pos);
      out.push(gt >= 0 ? gt + 1 : source.length, "meta");
    } else if (source[out.pos] === "<") {
      const m = /^<\/?[A-Za-z][\w:-]*/.exec(source.slice(out.pos, out.pos + 64));
      if (!m) {
        out.push(out.pos + 1, "plain");
        continue;
      }
      out.push(out.pos + m[0].length, "tag");
      while (out.pos < source.length) {
        const ch = source[out.pos];
        if (ch === ">") {
          out.push(out.pos + 1, "tag");
          break;
        }
        if (ch === "/" && source[out.pos + 1] === ">") {
          out.push(out.pos + 2, "tag");
          break;
        }
        if (ch === '"' || ch === "'") {
          out.push(quotedEnd(source, out.pos, ch, true), "str");
        } else if (/[A-Za-z_:@-]/.test(ch)) {
          const end = identEnd(source, out.pos, true);
          const rest = source.slice(end, end + 16);
          out.push(end, /^\s*=/.test(rest) ? "attr" : "plain");
        } else {
          out.push(out.pos + 1, "plain");
        }
      }
    } else {
      const next = source.indexOf("<", out.pos);
      out.push(next >= 0 ? next : source.length, "plain");
    }
  }
  return out.done();
}

function tokenizeCss(source: string): CodeToken[] {
  const out = new TokenBuilder(source);
  while (out.pos < source.length) {
    const ch = source[out.pos];
    if (ch === "/" && source[out.pos + 1] === "*") {
      out.push(blockCommentEnd(source, out.pos, 2, "*/"), "com");
    } else if (ch === '"' || ch === "'") {
      out.push(quotedEnd(source, out.pos, ch, false), "str");
    } else if (ch === "@" && isIdentStart(source[out.pos + 1] ?? "")) {
      out.push(identEnd(source, out.pos + 1, true), "kw");
    } else if (ch === "#" && /^[0-9a-fA-F]{3,8}\b/.test(source.slice(out.pos + 1, out.pos + 12))) {
      const m = /^#[0-9a-fA-F]{3,8}/.exec(source.slice(out.pos))!;
      out.push(out.pos + m[0].length, "num");
    } else if (ch === "!" && source.startsWith("!important", out.pos)) {
      out.push(out.pos + 10, "kw");
    } else if (isDigit(ch) || (ch === "." && isDigit(source[out.pos + 1] ?? ""))) {
      out.push(numberEnd(source, out.pos, true), "num");
    } else if (ch === "-" && source[out.pos + 1] === "-") {
      out.push(identEnd(source, out.pos + 1, true), "var");
    } else if (isIdentStart(ch)) {
      const end = identEnd(source, out.pos, true);
      const after = source.slice(end, end + 24);
      if (/^[ \t]*:[^:]/.test(after) || /^[ \t]*:$/.test(after)) out.push(end, "attr");
      else if (after.startsWith("(")) out.push(end, "fn");
      else out.push(end, "plain");
    } else {
      out.push(out.pos + 1, "plain");
    }
  }
  return out.done();
}

function tokenizeYaml(source: string): CodeToken[] {
  const out = new TokenBuilder(source);
  while (out.pos < source.length) {
    const ch = source[out.pos];
    if (ch === "#") {
      out.push(lineCommentEnd(source, out.pos), "com");
    } else if (ch === '"' || ch === "'") {
      out.push(quotedEnd(source, out.pos, ch, false), "str");
    } else if (ch === "[" && (out.pos === 0 || source[out.pos - 1] === "\n")) {
      const close = source.indexOf("]", out.pos);
      const nl = source.indexOf("\n", out.pos);
      if (close >= 0 && (nl < 0 || close < nl)) out.push(close + 1, "tag");
      else out.push(out.pos + 1, "plain");
    } else if ((out.pos === 0 || source[out.pos - 1] === "\n" || source[out.pos - 1] === " ") && /[A-Za-z0-9_-]/.test(ch)) {
      const keyMatch = /^[A-Za-z0-9_.-]+(?=[ \t]*[:=](?:\s|$))/.exec(source.slice(out.pos, out.pos + 80));
      if (keyMatch) {
        out.push(out.pos + keyMatch[0].length, "attr");
        continue;
      }
      if (isDigit(ch)) {
        out.push(numberEnd(source, out.pos), "num");
        continue;
      }
      const end = identEnd(source, out.pos, true);
      const word = source.slice(out.pos, end);
      out.push(end, word === "true" || word === "false" || word === "null" ? "kw" : "plain");
    } else if (isDigit(ch)) {
      out.push(numberEnd(source, out.pos), "num");
    } else {
      out.push(out.pos + 1, "plain");
    }
  }
  return out.done();
}

function tokenizeBash(source: string): CodeToken[] {
  const out = new TokenBuilder(source);
  while (out.pos < source.length) {
    const ch = source[out.pos];
    if (ch === "#" && (out.pos === 0 || /\s/.test(source[out.pos - 1]))) {
      out.push(lineCommentEnd(source, out.pos), "com");
    } else if (ch === '"' || ch === "'" || ch === "`") {
      out.push(quotedEnd(source, out.pos, ch, true), "str");
    } else if (ch === "$") {
      const m = /^\$(?:\{[^}\n]+\}|[A-Za-z_]\w*|[@*#?$!0-9])/.exec(source.slice(out.pos, out.pos + 80));
      out.push(out.pos + (m ? m[0].length : 1), m ? "var" : "plain");
    } else if (ch === "-" && (out.pos === 0 || /\s/.test(source[out.pos - 1]))) {
      const m = /^--?[A-Za-z0-9_-]+/.exec(source.slice(out.pos, out.pos + 64));
      out.push(out.pos + (m ? m[0].length : 1), m ? "attr" : "plain");
    } else if (isDigit(ch) && (out.pos === 0 || /[\s=:(,]/.test(source[out.pos - 1]))) {
      out.push(numberEnd(source, out.pos), "num");
    } else if (isIdentStart(ch)) {
      const end = identEnd(source, out.pos);
      const word = source.slice(out.pos, end);
      const next = source.slice(end, end + 4);
      if (next.startsWith("=")) out.push(end, "var");
      else if (KW_BASH.has(word)) out.push(end, "kw");
      else out.push(end, "plain");
    } else {
      out.push(out.pos + 1, "plain");
    }
  }
  return out.done();
}

function tokenizeSql(source: string): CodeToken[] {
  const out = new TokenBuilder(source);
  while (out.pos < source.length) {
    const ch = source[out.pos];
    if (ch === "-" && source[out.pos + 1] === "-") {
      out.push(lineCommentEnd(source, out.pos), "com");
    } else if (ch === "/" && source[out.pos + 1] === "*") {
      out.push(blockCommentEnd(source, out.pos, 2, "*/"), "com");
    } else if (ch === "'" || ch === '"') {
      out.push(quotedEnd(source, out.pos, ch, true), "str");
    } else if (isDigit(ch)) {
      out.push(numberEnd(source, out.pos), "num");
    } else if (isIdentStart(ch)) {
      const end = identEnd(source, out.pos);
      const word = source.slice(out.pos, end);
      if (KW_SQL.has(word.toUpperCase())) out.push(end, "kw");
      else if (/^[ \t]*\(/.test(source.slice(end, end + 8))) out.push(end, "fn");
      else out.push(end, "plain");
    } else {
      out.push(out.pos + 1, "plain");
    }
  }
  return out.done();
}

function tokenizePython(source: string): CodeToken[] {
  const out = new TokenBuilder(source);
  while (out.pos < source.length) {
    const ch = source[out.pos];
    if (ch === "#") {
      out.push(lineCommentEnd(source, out.pos), "com");
    } else if (/^[fFbBrRuU]{1,2}(?:"""|'''|"|')/.test(source.slice(out.pos, out.pos + 6))) {
      const prefix = /^[fFbBrRuU]{1,2}/.exec(source.slice(out.pos, out.pos + 4))![0].length;
      const start = out.pos + prefix;
      const triple = source.startsWith('"""', start) || source.startsWith("'''", start);
      if (triple) {
        const mark = source.slice(start, start + 3);
        const close = source.indexOf(mark, start + 3);
        out.push(close >= 0 ? close + 3 : source.length, "str");
      } else {
        out.push(quotedEnd(source, start, source[start], false), "str");
      }
    } else if (source.startsWith('"""', out.pos) || source.startsWith("'''", out.pos)) {
      const mark = source.slice(out.pos, out.pos + 3);
      const close = source.indexOf(mark, out.pos + 3);
      out.push(close >= 0 ? close + 3 : source.length, "str");
    } else if (ch === '"' || ch === "'") {
      out.push(quotedEnd(source, out.pos, ch, false), "str");
    } else if (ch === "@") {
      const m = /^@[A-Za-z_][\w.]*/.exec(source.slice(out.pos, out.pos + 64));
      out.push(out.pos + (m ? m[0].length : 1), m ? "var" : "plain");
    } else if (isDigit(ch)) {
      out.push(numberEnd(source, out.pos), "num");
    } else if (isIdentStart(ch)) {
      const end = identEnd(source, out.pos);
      const word = source.slice(out.pos, end);
      if (KW_PY.has(word)) out.push(end, "kw");
      else if (/^[ \t]*\(/.test(source.slice(end, end + 8))) out.push(end, "fn");
      else if (/^[A-Z][A-Za-z0-9_]+$/.test(word)) out.push(end, "type");
      else out.push(end, "plain");
    } else {
      out.push(out.pos + 1, "plain");
    }
  }
  return out.done();
}

function tokenizeMermaid(source: string): CodeToken[] {
  const out = new TokenBuilder(source);
  while (out.pos < source.length) {
    const ch = source[out.pos];
    if (ch === "%" && source[out.pos + 1] === "%") {
      out.push(lineCommentEnd(source, out.pos), "com");
    } else if (ch === '"' || ch === "'") {
      out.push(quotedEnd(source, out.pos, ch, false), "str");
    } else {
      const arrow = /^(?:-\.->|-->|--->|==>|---|-->>|->>|--x|-x|<-->|->)/.exec(source.slice(out.pos, out.pos + 8));
      if (arrow) {
        out.push(out.pos + arrow[0].length, "op");
      } else if (isDigit(ch)) {
        out.push(numberEnd(source, out.pos), "num");
      } else if (isIdentStart(ch)) {
        const end = identEnd(source, out.pos, true);
        const word = source.slice(out.pos, end);
        out.push(end, KW_MERMAID.has(word) ? "kw" : "plain");
      } else {
        out.push(out.pos + 1, "plain");
      }
    }
  }
  return out.done();
}

function tokenizeCFamily(source: string, keywords: Set<string>, lang: string): CodeToken[] {
  const out = new TokenBuilder(source);
  while (out.pos < source.length) {
    const ch = source[out.pos];
    if (ch === "/" && source[out.pos + 1] === "/") {
      out.push(lineCommentEnd(source, out.pos), "com");
    } else if (ch === "/" && source[out.pos + 1] === "*") {
      out.push(blockCommentEnd(source, out.pos, 2, "*/"), "com");
    } else if (ch === '"' || ch === "'" || (ch === "`" && (lang === "typescript" || lang === "javascript" || lang === "go"))) {
      out.push(quotedEnd(source, out.pos, ch, ch === "`"), "str");
    } else if (ch === "@" && (lang === "typescript" || lang === "javascript" || lang === "java")) {
      const m = /^@[A-Za-z_][\w.]*/.exec(source.slice(out.pos, out.pos + 64));
      out.push(out.pos + (m ? m[0].length : 1), m ? "var" : "plain");
    } else if (ch === "#" && lang === "rust" && source[out.pos + 1] === "[") {
      const close = source.indexOf("]", out.pos + 2);
      const nl = source.indexOf("\n", out.pos + 2);
      out.push(close >= 0 && (nl < 0 || close < nl) ? close + 1 : out.pos + 1, close >= 0 ? "var" : "plain");
    } else if (ch === "#" && lang === "cpp" && (out.pos === 0 || source[out.pos - 1] === "\n")) {
      const m = /^#[ \t]*[A-Za-z]+/.exec(source.slice(out.pos, out.pos + 32));
      out.push(out.pos + (m ? m[0].length : 1), m ? "kw" : "plain");
    } else if (isDigit(ch)) {
      out.push(numberEnd(source, out.pos), "num");
    } else if (isIdentStart(ch)) {
      const end = identEnd(source, out.pos);
      const word = source.slice(out.pos, end);
      if (keywords.has(word)) out.push(end, "kw");
      else if (/^[ \t]*[(<]/.test(source.slice(end, end + 8)) && /^[a-z_]/.test(word)) out.push(end, "fn");
      else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1) out.push(end, "type");
      else if (lang === "rust" && source[end] === "!") out.push(end + 1, "fn");
      else out.push(end, "plain");
    } else {
      out.push(out.pos + 1, "plain");
    }
  }
  return out.done();
}

/** Tokenize source code into offset-preserving syntax tokens. */
export function tokenizeCode(source: string, rawLang: string): CodeToken[] {
  if (!source) return [];
  const lang = normalizeLang(rawLang);
  if (lang === "diff") {
    const { lines } = parseDiff(source);
    return lines.map((line) => ({
      text: line.text + (line.hasNewline ? "\n" : ""),
      offset: line.offset,
      kind: line.kind === "ctx" ? "plain" : line.kind,
    }));
  }
  if (lang === "json") return tokenizeJson(source);
  if (lang === "html") return tokenizeHtml(source);
  if (lang === "css") return tokenizeCss(source);
  if (lang === "yaml") return tokenizeYaml(source);
  if (lang === "bash") return tokenizeBash(source);
  if (lang === "sql") return tokenizeSql(source);
  if (lang === "python") return tokenizePython(source);
  if (lang === "mermaid") return tokenizeMermaid(source);
  if (lang === "typescript" || lang === "javascript") return tokenizeCFamily(source, KW_TS, lang);
  if (lang === "rust") return tokenizeCFamily(source, KW_RUST, lang);
  if (lang === "go") return tokenizeCFamily(source, KW_GO, lang);
  if (lang === "cpp") return tokenizeCFamily(source, KW_CPP, lang);
  if (lang === "java") return tokenizeCFamily(source, KW_JAVA, lang);
  return [{ text: source, offset: 0, kind: "plain" }];
}
