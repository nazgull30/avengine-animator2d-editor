// Simulated browser peer for the loopback bridge tests.
//
// It speaks the reference wire protocol over plain TCP and WebSocket frames so
// the bridge can be exercised in isolation: no browser, no Playwright, no live
// editor session, no service left running.

import net from "node:net";

export const TEST_ORIGIN = "http://127.0.0.1:4173";
export const TEST_SECRET = "0123456789abcdef0123456789abcdef";
export const TEST_KEY = "dGhlIHNhbXBsZSBub25jZQ==";
export const TEST_ACCEPT = "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=";

/** Encode one client frame; client frames are masked by default. */
export function clientFrame(opcode, payload, { fin = true, masked = true } = {}) {
  const body = Buffer.from(payload);
  const mask = Buffer.from([0x21, 0x43, 0x65, 0x87]);
  const header = [];
  header.push((fin ? 0x80 : 0x00) | (opcode & 0x0f));
  const maskBit = masked ? 0x80 : 0x00;
  if (body.length <= 125) {
    header.push(maskBit | body.length);
  } else if (body.length <= 65_535) {
    header.push(maskBit | 126);
    const length = Buffer.alloc(2);
    length.writeUInt16BE(body.length, 0);
    header.push(...length);
  } else {
    header.push(maskBit | 127);
    const length = Buffer.alloc(8);
    length.writeBigUInt64BE(BigInt(body.length), 0);
    header.push(...length);
  }
  const parts = [Buffer.from(header)];
  if (masked) parts.push(mask);
  const masked_body = Buffer.from(body);
  if (masked) {
    for (let index = 0; index < masked_body.length; index += 1) {
      masked_body[index] ^= mask[index % 4];
    }
  }
  parts.push(masked_body);
  return Buffer.concat(parts);
}

/** One simulated browser connection. */
export class Peer {
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.messages = [];
    this.waiters = [];
    this.ended = false;
    this.closed = null;
    // The HTTP upgrade response is not a WebSocket frame stream; framing starts
    // only after it has been consumed.
    this.framing = false;
    socket.on("data", (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.#pump();
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      this.ended = true;
      this.#pump();
    });
  }

  /** @param {number} port */
  static connect(port) {
    return new Promise((resolve, reject) => {
      const socket = net.connect({ host: "127.0.0.1", port }, () => {
        socket.setNoDelay(true);
        resolve(new Peer(socket));
      });
      socket.once("error", reject);
    });
  }

  write(buffer) {
    this.socket.write(buffer);
  }

  /** Write one frame in small pieces to emulate split TCP packets. */
  writeSplit(buffer, chunkSize = 8_192) {
    for (let offset = 0; offset < buffer.length; offset += chunkSize) {
      this.socket.write(buffer.subarray(offset, Math.min(offset + chunkSize, buffer.length)));
    }
  }

  /**
   * Send one HTTP upgrade request.
   * @param {{origin?: string|null, upgrade?: string, version?: string, path?: string, extra?: string}} [options]
   */
  upgrade(options = {}) {
    const origin = options.origin === undefined ? TEST_ORIGIN : options.origin;
    const lines = [
      `GET ${options.path ?? "/mcp"} HTTP/1.1`,
      "Host: 127.0.0.1",
      `Upgrade: ${options.upgrade ?? "websocket"}`,
      "Connection: keep-alive, Upgrade",
      `Sec-WebSocket-Version: ${options.version ?? "13"}`,
      `Sec-WebSocket-Key: ${TEST_KEY}`,
    ];
    if (origin !== null) lines.push(`Origin: ${origin}`);
    if (options.extra) lines.push(options.extra);
    this.write(Buffer.from(`${lines.join("\r\n")}\r\n\r\n`, "utf8"));
  }

  /** Wait for the HTTP response head and return its status code. */
  async readHttpStatus() {
    const text = await this.#readHead();
    const match = /^HTTP\/1\.1 ([0-9]{3}) /.exec(text);
    return match === null ? null : Number(match[1]);
  }

  async #readHead() {
    for (;;) {
      const end = this.buffer.indexOf("\r\n\r\n");
      if (end >= 0) {
        const head = this.buffer.subarray(0, end).toString("utf8");
        this.buffer = this.buffer.subarray(end + 4);
        this.framing = true;
        this.#parse();
        return head;
      }
      if (this.ended) throw new Error("peer closed before the response head");
      await this.#wait();
    }
  }

  /** Send one authenticated text message. */
  sendText(value) {
    this.write(clientFrame(0x1, Buffer.from(JSON.stringify(value), "utf8")));
  }

  /** Send the auth message with sane defaults. */
  authenticate(overrides = {}) {
    this.sendText({
      type: "bridge_auth",
      protocol: "avengine-animator-mcp-bridge-v1",
      secret: TEST_SECRET,
      ...overrides,
    });
  }

  /** Read the next frame, failing once the peer is gone. */
  async next() {
    for (;;) {
      if (this.messages.length > 0) return this.messages.shift();
      if (this.ended) {
        if (this.closed !== null) return { opcode: 0x8, payload: this.closed.payload, text: "" };
        throw new Error("peer closed");
      }
      await this.#wait();
    }
  }

  /** Read the next frame and parse its text payload. */
  async nextJson() {
    const frame = await this.next();
    if (frame.opcode !== 0x1) throw new Error(`expected text, got ${frame.opcode}`);
    return JSON.parse(frame.text);
  }

  /** Wait until the peer has been closed by the bridge. */
  async waitClosed() {
    for (;;) {
      if (this.ended) return this.closed;
      await this.#wait();
    }
  }

  end() {
    this.socket.end();
  }

  destroy() {
    this.socket.destroy();
  }

  #wait() {
    return new Promise((resolve) => {
      this.waiters.push(resolve);
    });
  }

  #pump() {
    this.#parse();
    const waiters = this.waiters;
    this.waiters = [];
    for (const resolve of waiters) resolve();
  }

  #parse() {
    if (!this.framing) return;
    for (;;) {
      const frame = this.#takeFrame();
      if (frame === null) return;
      if (frame.opcode === 0x8) {
        this.closed = {
          code: frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : null,
          reason: frame.payload.subarray(2).toString("utf8"),
          payload: frame.payload,
        };
        this.messages.push(frame);
        this.ended = true;
        return;
      }
      this.messages.push(frame);
    }
  }

  #takeFrame() {
    if (this.buffer.length < 2) return null;
    const first = this.buffer[0];
    const second = this.buffer[1];
    if ((second & 0x80) !== 0) throw new Error("server frames must not be masked");
    let length = second & 0x7f;
    let offset = 2;
    if (length === 126) {
      if (this.buffer.length < 4) return null;
      length = this.buffer.readUInt16BE(2);
      offset = 4;
    } else if (length === 127) {
      if (this.buffer.length < 10) return null;
      length = Number(this.buffer.readBigUInt64BE(2));
      offset = 10;
    }
    if (this.buffer.length < offset + length) return null;
    const payload = this.buffer.subarray(offset, offset + length);
    this.buffer = this.buffer.subarray(offset + length);
    return {
      fin: (first & 0x80) !== 0,
      opcode: first & 0x0f,
      payload,
      text: payload.toString("utf8"),
    };
  }
}

/** A canonical base64 PNG prefix accepted by the preview validator. */
export const TEST_PNG_BASE64 = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]).toString("base64");

/** One valid preview success result for the given times. */
export function previewResult(times, revision = 3) {
  return {
    content: [
      { type: "text", text: JSON.stringify({ ok: true, revision, times_s: times }) },
      { type: "image", data: TEST_PNG_BASE64, mimeType: "image/png" },
    ],
    isError: false,
  };
}

/** Valid PNG base64 of roughly `bytes` raw length, for bounded-size results. */
export function pngBase64(bytes) {
  const prefix = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const filler = Buffer.alloc(Math.max(0, bytes - prefix.length), 0x41);
  return Buffer.concat([prefix, filler]).toString("base64");
}

/** One valid `animator_screenshot` success: compact text plus bounded PNG. */
export function screenshotResult({ revision = 3, width = 1024, height = 768, bytes = 96 } = {}) {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({ ok: true, revision, mode: "stage", width, height }),
      },
      { type: "image", data: pngBase64(bytes), mimeType: "image/png" },
    ],
    isError: false,
  };
}

/** One failing screenshot or preview text-only result, as the editor sends it. */
export function failureResult(code, message, revision = 0) {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({ ok: false, revision, error: { code, message } }),
      },
    ],
    isError: true,
  };
}

/** One single-JSON-text result for the browser-only asset tool. */
export function textResult(value, isError = false) {
  return { content: [{ type: "text", text: JSON.stringify(value) }], isError };
}

/** The live editor state a successful `animator_view` returns. */
export function viewState(overrides = {}) {
  return {
    mode: "Animate",
    clip: "walk",
    joint: null,
    skin: "default",
    duration_s: 1.5,
    time_s: 0.25,
    playing: false,
    loop: true,
    zoom: 1,
    pan: { x: 0, y: 0 },
    fit_pending: false,
    ...overrides,
  };
}
