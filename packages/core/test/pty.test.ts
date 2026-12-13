// Tests for zero-dependency RFC 6455 WebSocket framing and Python-bridged real-time PTY sessions.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { forgetProjects } from "../src/projects.ts";
import { findPython3 } from "../src/pty.ts";
import { serve } from "../src/server.ts";

interface WsMsg {
  opcode: number;
  text?: string;
  binary?: Buffer;
}

interface RawWsClient {
  messages: WsMsg[];
  outputText(): string;
  sendText(text: string): void;
  sendBinary(buf: Buffer): void;
  waitForOutput(needle: string, timeoutMs?: number): Promise<void>;
  waitForExit(timeoutMs?: number): Promise<{ code: number | null; signal: string | null }>;
  close(): void;
}

function maskFrame(opcode: number, payload: Buffer): Buffer {
  const mask = randomBytes(4);
  const len = payload.length;
  let head: Buffer;
  if (len < 126) {
    head = Buffer.allocUnsafe(2);
    head[0] = 0x80 | opcode;
    head[1] = 0x80 | len;
  } else if (len < 65536) {
    head = Buffer.allocUnsafe(4);
    head[0] = 0x80 | opcode;
    head[1] = 0x80 | 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.allocUnsafe(10);
    head[0] = 0x80 | opcode;
    head[1] = 0x80 | 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i += 1) masked[i] = payload[i] ^ mask[i & 3];
  return Buffer.concat([head, mask, masked]);
}

function openRawWs(port: number, pathWithQuery: string, origin: string, customKey?: string): Promise<{ status: number; accept?: string; client?: RawWsClient }> {
  return new Promise((resolve, reject) => {
    const sock: Socket = connect(port, "127.0.0.1");
    const key = customKey ?? randomBytes(16).toString("base64");
    const messages: WsMsg[] = [];
    const outputChunks: Buffer[] = [];
    const waiters: (() => void)[] = [];
    let upgraded = false;
    let buf = Buffer.alloc(0);

    const notify = () => {
      for (const fn of [...waiters]) fn();
    };

    const parseFrames = () => {
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f;
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) break;
          len = buf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (buf.length < 10) break;
          len = Number(buf.readBigUInt64BE(2));
          off = 10;
        }
        if (buf.length < off + len) break;
        const payload = Buffer.from(buf.subarray(off, off + len));
        buf = buf.subarray(off + len);
        if (opcode === 0x1) {
          messages.push({ opcode, text: payload.toString("utf8") });
        } else if (opcode === 0x2) {
          outputChunks.push(payload);
          messages.push({ opcode, binary: payload });
        } else if (opcode === 0x8) {
          sock.destroy();
          break;
        }
      }
      notify();
    };

    const client: RawWsClient = {
      messages,
      outputText: () => Buffer.concat(outputChunks).toString("utf8"),
      sendText: (text: string) => sock.write(maskFrame(0x1, Buffer.from(text, "utf8"))),
      sendBinary: (data: Buffer) => sock.write(maskFrame(0x2, data)),
      waitForOutput: (needle: string, timeoutMs = 8000) => new Promise((res, rej) => {
        if (client.outputText().includes(needle)) return res();
        const check = () => {
          if (client.outputText().includes(needle)) {
            clearTimeout(timer);
            const idx = waiters.indexOf(check);
            if (idx >= 0) waiters.splice(idx, 1);
            res();
          }
        };
        const timer = setTimeout(() => {
          const idx = waiters.indexOf(check);
          if (idx >= 0) waiters.splice(idx, 1);
          rej(new Error("timed out waiting for " + JSON.stringify(needle) + "; got: " + JSON.stringify(client.outputText().slice(-400))));
        }, timeoutMs);
        waiters.push(check);
      }),
      waitForExit: (timeoutMs = 6000) => new Promise((res, rej) => {
        const findExit = () => {
          for (const msg of messages) {
            if (msg.opcode === 0x1 && msg.text) {
              try {
                const parsed = JSON.parse(msg.text);
                if (parsed?.t === "exit") return { code: parsed.code ?? null, signal: parsed.signal ?? null };
              } catch { /* ignore */ }
            }
          }
          return null;
        };
        const hit = findExit();
        if (hit) return res(hit);
        const check = () => {
          const found = findExit();
          if (found) {
            clearTimeout(timer);
            const idx = waiters.indexOf(check);
            if (idx >= 0) waiters.splice(idx, 1);
            res(found);
          }
        };
        const timer = setTimeout(() => {
          const idx = waiters.indexOf(check);
          if (idx >= 0) waiters.splice(idx, 1);
          rej(new Error("timed out waiting for PTY exit"));
        }, timeoutMs);
        waiters.push(check);
      }),
      close: () => sock.destroy(),
    };

    sock.on("connect", () => {
      sock.write(
        `GET ${pathWithQuery} HTTP/1.1\r\n` +
        `Host: 127.0.0.1:${port}\r\n` +
        `Origin: ${origin}\r\n` +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Key: ${key}\r\n` +
        "Sec-WebSocket-Version: 13\r\n\r\n",
      );
    });

    sock.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const end = buf.indexOf("\r\n\r\n");
        if (end < 0) return;
        const head = buf.subarray(0, end).toString("utf8");
        const statusLine = head.split("\r\n")[0] ?? "";
        const status = Number(statusLine.split(" ")[1] ?? 0);
        buf = buf.subarray(end + 4);
        upgraded = true;
        if (status !== 101) {
          sock.destroy();
          resolve({ status });
          return;
        }
        const acceptLine = head.split("\r\n").find((line) => line.toLowerCase().startsWith("sec-websocket-accept:"));
        const accept = acceptLine ? acceptLine.slice(acceptLine.indexOf(":") + 1).trim() : "";
        const expectedAccept = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
        if (accept !== expectedAccept) {
          sock.destroy();
          reject(new Error(`Sec-WebSocket-Accept mismatch: expected ${expectedAccept}, got ${accept}`));
          return;
        }
        resolve({ status, accept, client });
        parseFrames();
        return;
      }
      parseFrames();
    });

    sock.on("error", (err) => {
      if (!upgraded) reject(err);
    });
  });
}

function withIsolatedEnv() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "cf-pty-test-")));
  const repo = join(dir, "repo");
  const outside = join(dir, "outside");
  const codex = join(dir, "codex");
  const claude = join(dir, "claude");
  const gemini = join(dir, "gemini");
  const ag = join(dir, "antigravity");
  const agy = join(dir, "agy");
  const orca = join(dir, "orca");
  const flow = join(dir, "flow");
  const zdot = join(dir, "zdot");
  for (const p of [repo, outside, codex, claude, gemini, ag, agy, orca, flow, zdot]) mkdirSync(p, { recursive: true });
  writeFileSync(join(codex, ".codex-global-state.json"), JSON.stringify({
    "local-projects": { p1: { name: "PtyRepo", rootPaths: [repo] } },
  }));

  const keys = [
    "CONTEXT_FLOW_CODEX_HOME",
    "CONTEXT_FLOW_CLAUDE_HOME",
    "CONTEXT_FLOW_GEMINI_HOME",
    "CONTEXT_FLOW_ANTIGRAVITY_HOME",
    "CONTEXT_FLOW_AGY_HOME",
    "CONTEXT_FLOW_ORCA_HOME",
    "CONTEXT_FLOW_HOME",
    "CONTEXT_FLOW_ORCA",
    "CONTEXT_FLOW_PYTHON",
    "SHELL",
    "ZDOTDIR",
    "DISABLE_AUTO_UPDATE",
  ] as const;
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));

  process.env.CONTEXT_FLOW_CODEX_HOME = codex;
  process.env.CONTEXT_FLOW_CLAUDE_HOME = claude;
  process.env.CONTEXT_FLOW_GEMINI_HOME = gemini;
  process.env.CONTEXT_FLOW_ANTIGRAVITY_HOME = ag;
  process.env.CONTEXT_FLOW_AGY_HOME = agy;
  process.env.CONTEXT_FLOW_ORCA_HOME = orca;
  process.env.CONTEXT_FLOW_HOME = flow;
  process.env.CONTEXT_FLOW_ORCA = "off";
  delete process.env.CONTEXT_FLOW_PYTHON;
  process.env.SHELL = existsSync("/bin/zsh") ? "/bin/zsh" : "/bin/sh";
  process.env.ZDOTDIR = zdot;
  process.env.DISABLE_AUTO_UPDATE = "true";
  forgetProjects();

  return {
    dir,
    repo,
    outside,
    restore() {
      for (const k of keys) {
        if (prev[k] === undefined) delete process.env[k];
        else process.env[k] = prev[k];
      }
      forgetProjects();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("PTY HTTP/WebSocket lifecycle: auth, stty size, SIGWINCH resize, Ctrl+C interrupt, scrollback replay, and pipe fallback", async () => {
  const env = withIsolatedEnv();
  const webPublic = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "public");
  const served = serve(0, webPublic);
  const openClients: RawWsClient[] = [];

  try {
    const port = await served.ready;
    const base = "http://127.0.0.1:" + port;

    // 1. Rejects outside-project cwd
    const badCwd = await fetch(base + "/api/pty", {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ cwd: env.outside }),
    });
    assert.equal(badCwd.status, 400);

    // 2. Starts interactive PTY (if Python 3 is available on host)
    assert.ok(findPython3(), "expected python3 on host for PTY bridge");
    const started = await fetch(base + "/api/pty", {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ session: "sess-pty-1", cwd: env.repo, cols: 90, rows: 24 }),
    });
    assert.equal(started.status, 200);
    const ptyInfo = (await started.json()) as { id: string; mode: string; alive: boolean; cols: number; rows: number; reused: boolean };
    assert.equal(ptyInfo.mode, "pty");
    assert.equal(ptyInfo.alive, true);
    assert.equal(ptyInfo.cols, 90);
    assert.equal(ptyInfo.rows, 24);
    assert.equal(ptyInfo.reused, false);

    // 3. Rejects cross-origin WebSocket upgrade
    const evil = await openRawWs(port, "/api/pty/ws?id=" + ptyInfo.id, "http://evil.example");
    assert.equal(evil.status, 403);

    // 4. Connects valid WebSocket (checking RFC 6455 Sec. 1.3 test vector), verifies ready + stty size + resize + Ctrl+C
    const conn1 = await openRawWs(port, "/api/pty/ws?id=" + ptyInfo.id, base, "dGhlIHNhbXBsZSBub25jZQ==");
    assert.equal(conn1.status, 101);
    assert.equal(conn1.accept, "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
    const ws1 = conn1.client!;
    openClients.push(ws1);

    await new Promise((r) => setTimeout(r, 250));
    const readyMsg = ws1.messages.find((m) => m.opcode === 0x1 && m.text?.includes('"ready"'));
    assert.ok(readyMsg, "expected ready JSON text frame");

    ws1.sendText(JSON.stringify({ t: "in", d: "stty size | tr ' ' 'x'\r" }));
    await ws1.waitForOutput("24x90");

    ws1.sendText(JSON.stringify({ t: "resize", c: 115, r: 32 }));
    await new Promise((r) => setTimeout(r, 150));
    ws1.sendText(JSON.stringify({ t: "in", d: "stty size | tr ' ' 'x'\r" }));
    await ws1.waitForOutput("32x115");

    ws1.sendText(JSON.stringify({ t: "in", d: "sleep 30\r" }));
    await new Promise((r) => setTimeout(r, 150));
    ws1.sendText(JSON.stringify({ t: "in", d: "\x03" }));
    await new Promise((r) => setTimeout(r, 120));
    ws1.sendText(JSON.stringify({ t: "in", d: 'printf "AFTER_%s\\n" SIGINT\r' }));
    await ws1.waitForOutput("AFTER_SIGINT");

    // 5. Close WS, keep PTY alive, reuse and replay scrollback
    ws1.close();
    await new Promise((r) => setTimeout(r, 80));

    const reusedRes = await fetch(base + "/api/pty", {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ session: "sess-pty-1", cwd: env.repo, cols: 115, rows: 32, reuse: true }),
    });
    assert.equal(reusedRes.status, 200);
    const reused = (await reusedRes.json()) as { id: string; reused: boolean };
    assert.equal(reused.id, ptyInfo.id);
    assert.equal(reused.reused, true);

    const conn2 = await openRawWs(port, "/api/pty/ws?id=" + ptyInfo.id, base);
    assert.equal(conn2.status, 101);
    const ws2 = conn2.client!;
    openClients.push(ws2);
    await ws2.waitForOutput("AFTER_SIGINT");

    // 6. Explicitly close PTY and verify exit event
    const closeRes = await fetch(base + "/api/pty/close", {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ id: ptyInfo.id }),
    });
    assert.equal(closeRes.status, 200);
    assert.deepEqual(await closeRes.json(), { ok: true });
    await ws2.waitForExit();

    // 7. Fallback pipe mode when Python is turned off
    process.env.CONTEXT_FLOW_PYTHON = "off";
    const pipeRes = await fetch(base + "/api/pty", {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ session: "sess-pipe-1", cwd: env.repo, cols: 80, rows: 24, reuse: false }),
    });
    assert.equal(pipeRes.status, 200);
    const pipeInfo = (await pipeRes.json()) as { id: string; mode: string; alive: boolean };
    assert.equal(pipeInfo.mode, "pipe");
    assert.equal(pipeInfo.alive, true);

    const conn3 = await openRawWs(port, "/api/pty/ws?id=" + pipeInfo.id, base);
    assert.equal(conn3.status, 101);
    const ws3 = conn3.client!;
    openClients.push(ws3);
    ws3.sendText(JSON.stringify({ t: "in", d: 'printf "PIPE_%s\\n" OK_159\n' }));
    await ws3.waitForOutput("PIPE_OK_159");
    await fetch(base + "/api/pty/close", {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ id: pipeInfo.id }),
    });
    await ws3.waitForExit();
  } finally {
    for (const c of openClients) c.close();
    await served.close();
    env.restore();
  }
});
