// Zero-dependency RFC 6455 WebSocket server connection helper for Context Flow's interactive PTY stream.
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;

export interface WebSocketConn {
  readonly closed: boolean;
  sendText(text: string): void;
  sendBinary(data: Buffer): void;
  ping(): void;
  close(code?: number, reason?: string): void;
  onMessage(fn: (data: string | Buffer, isBinary: boolean) => void): void;
  onClose(fn: () => void): void;
}

function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return len === 0 ? header : Buffer.concat([header, payload]);
}

function closePayload(code?: number, reason?: string): Buffer {
  if (code === undefined) return Buffer.alloc(0);
  const text = reason ? Buffer.from(reason, "utf8").subarray(0, 123) : Buffer.alloc(0);
  const out = Buffer.allocUnsafe(2 + text.length);
  out.writeUInt16BE(code, 0);
  if (text.length) text.copy(out, 2);
  return out;
}

/** Upgrade an HTTP request into a WebSocket connection implementing RFC 6455 masked/unmasked framing. */
export function acceptWebSocket(request: IncomingMessage, socket: Duplex, head: Buffer): WebSocketConn | null {
  const upgrade = String(request.headers.upgrade ?? "").toLowerCase();
  const version = String(request.headers["sec-websocket-version"] ?? "");
  const key = typeof request.headers["sec-websocket-key"] === "string" ? request.headers["sec-websocket-key"].trim() : "";
  if (upgrade !== "websocket" || version !== "13" || !key) return null;
  if (Buffer.from(key, "base64").length !== 16) return null;

  const accept = createHash("sha1").update(key + WS_GUID).digest("base64");
  const rawSocket = socket as Duplex & { setNoDelay?: (noDelay?: boolean) => void };
  rawSocket.setNoDelay?.(true);

  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
    "Upgrade: websocket\r\n" +
    "Connection: Upgrade\r\n" +
    "Sec-WebSocket-Accept: " + accept + "\r\n\r\n",
  );

  let closed = false;
  let closeSent = false;
  let rx = Buffer.alloc(0);
  let fragOpcode: number | null = null;
  let fragChunks: Buffer[] = [];
  let fragBytes = 0;

  const msgListeners = new Set<(data: string | Buffer, isBinary: boolean) => void>();
  const closeListeners = new Set<() => void>();
  const pendingMessages: { data: string | Buffer; isBinary: boolean }[] = [];

  const emitClose = () => {
    if (closed) return;
    closed = true;
    rx = Buffer.alloc(0);
    fragChunks = [];
    for (const fn of [...closeListeners]) fn();
  };

  const emitMessage = (data: string | Buffer, isBinary: boolean) => {
    if (!msgListeners.size) {
      pendingMessages.push({ data, isBinary });
      return;
    }
    for (const fn of [...msgListeners]) fn(data, isBinary);
  };

  const rawWrite = (frame: Buffer) => {
    if (closed || socket.destroyed || !socket.writable) return;
    try {
      socket.write(frame);
    } catch {
      emitClose();
    }
  };

  const fail = (code: number, reason: string) => {
    if (!closeSent && !closed) {
      closeSent = true;
      rawWrite(encodeFrame(0x8, closePayload(code, reason)));
    }
    emitClose();
    try { socket.destroy(); } catch { /* ignore */ }
  };

  const finishSocket = () => {
    try { if (!socket.destroyed) socket.end(); } catch { /* ignore */ }
    const t = setTimeout(() => {
      try { if (!socket.destroyed) socket.destroy(); } catch { /* ignore */ }
    }, 25);
    t.unref();
  };

  const handleDrop = () => {
    emitClose();
    try { if (!socket.destroyed) socket.destroy(); } catch { /* ignore */ }
  };

  const handleChunk = (chunk: Buffer) => {
    if (closed || !chunk.length) return;
    rx = rx.length ? Buffer.concat([rx, chunk]) : Buffer.from(chunk);

    while (rx.length >= 2 && !closed) {
      const b0 = rx[0];
      const b1 = rx[1];
      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;

      if (rsv !== 0) {
        fail(1002, "reserved bits");
        return;
      }
      if (!masked) {
        fail(1002, "unmasked frame");
        return;
      }
      if (len === 126) {
        if (rx.length < 4) break;
        len = rx.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (rx.length < 10) break;
        const big = rx.readBigUInt64BE(2);
        if (big > BigInt(MAX_PAYLOAD_BYTES)) {
          fail(1009, "payload too large");
          return;
        }
        len = Number(big);
        offset = 10;
      }
      if (len > MAX_PAYLOAD_BYTES) {
        fail(1009, "payload too large");
        return;
      }
      if (opcode >= 0x8 && (!fin || len > 125)) {
        fail(1002, "invalid control frame");
        return;
      }
      const need = offset + 4 + len;
      if (rx.length < need) break;

      const m0 = rx[offset];
      const m1 = rx[offset + 1];
      const m2 = rx[offset + 2];
      const m3 = rx[offset + 3];
      const bodyStart = offset + 4;
      const payload = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i += 1) {
        const m = (i & 3) === 0 ? m0 : (i & 3) === 1 ? m1 : (i & 3) === 2 ? m2 : m3;
        payload[i] = rx[bodyStart + i] ^ m;
      }
      rx = need === rx.length ? Buffer.alloc(0) : rx.subarray(need);

      if (opcode === 0x8) {
        const peerCode = payload.length >= 2 ? payload.readUInt16BE(0) : undefined;
        if (!closeSent) {
          closeSent = true;
          rawWrite(encodeFrame(0x8, closePayload(peerCode ?? 1000)));
        }
        emitClose();
        finishSocket();
        return;
      }
      if (opcode === 0x9) {
        rawWrite(encodeFrame(0xA, payload));
        continue;
      }
      if (opcode === 0xA) {
        continue;
      }
      if (opcode === 0x1 || opcode === 0x2) {
        if (fragOpcode !== null) {
          fail(1002, "interleaved frame");
          return;
        }
        if (fin) {
          emitMessage(opcode === 0x1 ? payload.toString("utf8") : payload, opcode === 0x2);
        } else {
          fragOpcode = opcode;
          fragChunks = [payload];
          fragBytes = payload.length;
        }
        continue;
      }
      if (opcode === 0x0) {
        if (fragOpcode === null) {
          fail(1002, "unexpected continuation");
          return;
        }
        if (fragBytes + payload.length > MAX_PAYLOAD_BYTES) {
          fail(1009, "fragmented message too large");
          return;
        }
        fragChunks.push(payload);
        fragBytes += payload.length;
        if (fin) {
          const full = Buffer.concat(fragChunks);
          const kind = fragOpcode;
          fragOpcode = null;
          fragChunks = [];
          fragBytes = 0;
          emitMessage(kind === 0x1 ? full.toString("utf8") : full, kind === 0x2);
        }
        continue;
      }
      fail(1002, "unsupported opcode");
      return;
    }
  };

  socket.on("data", handleChunk);
  socket.on("error", handleDrop);
  socket.on("end", handleDrop);
  socket.on("close", emitClose);
  if (head.length) queueMicrotask(() => handleChunk(head));

  return {
    get closed() { return closed; },
    sendText(text: string) {
      rawWrite(encodeFrame(0x1, Buffer.from(text, "utf8")));
    },
    sendBinary(data: Buffer) {
      rawWrite(encodeFrame(0x2, data));
    },
    ping() {
      rawWrite(encodeFrame(0x9, Buffer.alloc(0)));
    },
    close(code = 1000, reason?: string) {
      if (closed) return;
      if (!closeSent) {
        closeSent = true;
        rawWrite(encodeFrame(0x8, closePayload(code, reason)));
      }
      emitClose();
      finishSocket();
    },
    onMessage(fn) {
      msgListeners.add(fn);
      while (pendingMessages.length && msgListeners.size) {
        const next = pendingMessages.shift()!;
        for (const listener of [...msgListeners]) listener(next.data, next.isBinary);
      }
    },
    onClose(fn) {
      if (closed) {
        queueMicrotask(fn);
        return;
      }
      closeListeners.add(fn);
    },
  };
}
