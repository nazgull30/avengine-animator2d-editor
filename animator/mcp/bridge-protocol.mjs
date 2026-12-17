// Wire constants, configuration parsing and framing for the opt-in loopback
// browser bridge. This module mirrors the reference transport that the Rust MCP
// server exposes: the same environment names, the same limits, the same HTTP
// upgrade checks, the same WebSocket frame rules and the same error text.
//
// Nothing here logs. A secret is only ever compared, never formatted.

import { createHash } from "node:crypto";

/** Wire protocol identifier exchanged by authentication and auth acknowledgement. */
export const BRIDGE_PROTOCOL = "avengine-animator-mcp-bridge-v1";
/** Maximum WebSocket message, HTTP header block and request frame payload size. */
export const MAX_BRIDGE_MESSAGE_BYTES = 8 * 1024 * 1024;
/** Maximum HTTP upgrade header block size. */
export const MAX_BRIDGE_HANDSHAKE_BYTES = 8 * 1024;
/** Time allowed for the HTTP upgrade request. */
export const BRIDGE_HANDSHAKE_TIMEOUT_MS = 5_000;
/** Time allowed for the first authenticated WebSocket message. */
export const BRIDGE_AUTH_TIMEOUT_MS = 5_000;
/** Time allowed for a correlated browser `tool_result`. */
export const BRIDGE_TOOL_TIMEOUT_MS = 30_000;
/** Time allowed for one outbound WebSocket write. */
export const BRIDGE_WRITE_TIMEOUT_MS = 5_000;

const MIN_SECRET_BYTES = 16;

/** Maximum raw bytes carried by one `animator_export_video` chunk payload. */
export const MAX_VIDEO_CHUNK_BYTES = 393_216;
/** Hard upper bound on one exported video file. */
export const MAX_VIDEO_EXPORT_BYTES = 67_108_864;
/** Maximum exported-video transfers tracked by one bridge connection. */
export const MAX_VIDEO_TRANSFERS = 8;

/**
 * Clips one batch `begin` may start. A batch registers one transfer per clip,
 * so it can never exceed the tracked-transfer bound above.
 */
export const MAX_VIDEO_BATCH_CLIPS = MAX_VIDEO_TRANSFERS;

/** Bridge-only preview tool name; standalone stdio never advertises it. */
export const PREVIEW_TOOL_NAME = "animator_preview";
/** Bridge-only video export tool name; standalone stdio never advertises it. */
export const EXPORT_VIDEO_TOOL_NAME = "animator_export_video";
/** Bridge-only stage screenshot tool name; standalone stdio never advertises it. */
export const SCREENSHOT_TOOL_NAME = "animator_screenshot";
/** Bridge-only browser asset transfer tool name; standalone stdio never advertises it. */
export const ASSETS_TOOL_NAME = "animator_assets";
/** Bridge-only motion library tool name; standalone stdio never advertises it. */
export const LIBRARY_TOOL_NAME = "animator_library";
/** Bridge-only live editor view tool name; standalone stdio never advertises it. */
export const VIEW_TOOL_NAME = "animator_view";

export const CHECKPOINT_TOOL_NAME = "animator_checkpoint";

/** Checkpoint namespace bounds shared with the advertised schema. */
export const MAX_CHECKPOINTS = 8;
export const MAX_CHECKPOINT_NAME_CHARS = 64;
export const MAX_CHECKPOINT_BYTES = 4 * 1024 * 1024;

/** Maximum decoded-side length of one stage screenshot, in pixels. */
export const MAX_SCREENSHOT_SIDE_PX = 1024;
/**
 * Maximum base64 characters accepted for one stage screenshot PNG.
 *
 * The editor refuses to send more than 6 MiB of base64 and the bridge frame
 * bound is 8 MiB; this cap keeps the accepted result inside both.
 */
export const MAX_SCREENSHOT_BASE64_CHARS = 6 * 1024 * 1024;
/** Maximum raw bytes in one `animator_assets` chunk (1 MiB of base64). */
export const MAX_ASSETS_CHUNK_BASE64_CHARS = 1024 * 1024;

const WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/** Bridge transport failure surfaced as an MCP JSON-RPC internal error. */
export class BridgeError extends Error {
  /**
   * @param {"unavailable"|"disconnected"|"timeout"|"message_too_large"|"shutdown"|"protocol"} kind
   * @param {string} [detail] protocol detail, never a secret
   */
  constructor(kind, detail) {
    super(bridgeErrorMessage(kind, detail));
    this.name = "BridgeError";
    this.kind = kind;
    /** JSON-RPC code the session uses, matching the reference server. */
    this.rpcCode = -32603;
  }
}

/** Reference error text for one bridge failure. */
export function bridgeErrorMessage(kind, detail) {
  switch (kind) {
    case "unavailable":
      return "bridge unavailable: no browser peer connected";
    case "disconnected":
      return "bridge unavailable: browser peer disconnected";
    case "timeout":
      return `bridge timeout: no tool result within ${BRIDGE_TOOL_TIMEOUT_MS / 1000}s`;
    case "message_too_large":
      return `bridge error: message exceeds ${MAX_BRIDGE_MESSAGE_BYTES} bytes`;
    case "shutdown":
      return "bridge unavailable: server is shutting down";
    default:
      return `bridge protocol error: ${detail}`;
  }
}

/** Read failures shared by the handshake, auth and reader phases. */
export const READ_FAIL = Object.freeze({
  stopped: "stopped",
  closed: "closed",
  timeout: "timeout",
  io: "io",
  tooLarge: "too_large",
  unsupportedBinary: "unsupported_binary",
  protocol: "protocol",
});

/** HTTP status reported for one read failure during the upgrade. */
export function readFailStatusCode(kind) {
  return kind === READ_FAIL.tooLarge ? 431 : 400;
}

/**
 * Parse `BridgeConfig` from the process environment.
 *
 * `AVENGINE_ANIMATOR_MCP_BRIDGE` must be `1` to enable bridge mode; unset,
 * empty or `0` keeps standalone stdio. An explicit non-empty invalid value,
 * missing origin/secret or invalid local origin throws instead of silently
 * falling back.
 *
 * @param {Record<string, string|undefined>} [env]
 * @returns {{origin: string, secret: string, port: number}|null}
 */
export function bridgeConfigFromEnv(env = process.env) {
  const enabled = env.AVENGINE_ANIMATOR_MCP_BRIDGE;
  if (enabled === undefined) return null;
  if (enabled === "1") {
    // enabled
  } else if (enabled === "" || enabled === "0") {
    return null;
  } else {
    throw new Error(
      "AVENGINE_ANIMATOR_MCP_BRIDGE must be 1 to enable WebSocket bridge mode",
    );
  }

  const origin = env.AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN;
  if (origin === undefined) {
    throw new Error("AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN is required");
  }
  validateLocalOrigin(origin);

  const secret = env.AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET;
  if (secret === undefined) {
    throw new Error("AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET is required");
  }
  if (Buffer.byteLength(secret, "utf8") < MIN_SECRET_BYTES) {
    throw new Error(
      `AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET must be at least ${MIN_SECRET_BYTES} bytes`,
    );
  }
  if (/[\u0000-\u001f\u007f-\u009f]/.test(secret)) {
    throw new Error(
      "AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET contains control characters",
    );
  }

  const rawPort = env.AVENGINE_ANIMATOR_MCP_BRIDGE_PORT;
  let port = 0;
  if (rawPort !== undefined) {
    if (!/^[0-9]+$/.test(rawPort) || Number(rawPort) > 65_535) {
      throw new Error(
        "AVENGINE_ANIMATOR_MCP_BRIDGE_PORT must be 0..=65535",
      );
    }
    port = Number(rawPort);
  }
  return { origin, secret, port };
}

/** Reject any origin that is not one exact loopback http(s) origin. */
export function validateLocalOrigin(origin) {
  if (origin === "" || /[\p{Cc}\p{Cf}\s]/u.test(origin)) {
    throw new Error(
      "AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN must be one exact local origin such as http://127.0.0.1:5173",
    );
  }
  let rest;
  if (origin.startsWith("http://")) rest = origin.slice("http://".length);
  else if (origin.startsWith("https://")) rest = origin.slice("https://".length);
  else {
    throw new Error(
      "AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN must start with http:// or https://",
    );
  }
  if (/[/?#@]/.test(rest)) {
    throw new Error(
      "AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN must not contain a path, query, fragment or user info",
    );
  }
  let host;
  let port;
  if (rest.startsWith("[")) {
    const end = rest.indexOf("]");
    if (end < 0) throw new Error("invalid IPv6 origin host");
    host = rest.slice(1, end);
    const tail = rest.slice(end + 1);
    if (tail !== "") {
      if (!tail.startsWith(":")) throw new Error("invalid origin port");
      port = tail.slice(1);
    }
  } else {
    const colon = rest.indexOf(":");
    if (colon < 0) {
      host = rest;
    } else {
      host = rest.slice(0, colon);
      port = rest.slice(colon + 1);
    }
  }
  if (port !== undefined) {
    if (port === "" || !/^[0-9]+$/.test(port)) {
      throw new Error("AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN has an invalid port");
    }
  }
  const local =
    host.toLowerCase() === "localhost" || host === "127.0.0.1" || host === "::1";
  if (!local) {
    throw new Error(
      "AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN host must be localhost, 127.0.0.1 or [::1]",
    );
  }
}

/**
 * Validate one buffered HTTP upgrade head and return its `Sec-WebSocket-Key`.
 * Throws an HTTP status number, matching the reference checks exactly.
 *
 * @param {string} head
 * @param {string} allowedOrigin
 * @returns {string}
 */
export function validateHandshake(head, allowedOrigin) {
  const lines = head.split("\r\n");
  const request = lines.shift() ?? "";
  const parts = request.split(" ");
  if (
    parts[0] !== "GET" ||
    parts[1] !== "/mcp" ||
    parts[2] !== "HTTP/1.1" ||
    parts.length !== 3
  ) {
    throw 400;
  }
  /** @type {Map<string, string>} */
  const headers = new Map();
  for (const line of lines) {
    if (line === "") break;
    const colon = line.indexOf(":");
    if (colon < 0) throw 400;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (name === "" || headers.has(name)) throw 400;
    headers.set(name, value);
  }
  const origin = headers.get("origin");
  if (origin === undefined) throw 403;
  if (origin !== allowedOrigin) throw 403;
  if (headers.get("upgrade")?.toLowerCase() !== "websocket") throw 400;
  const connection = headers.get("connection");
  const upgrades = (connection ?? "")
    .split(",")
    .some((token) => token.trim().toLowerCase() === "upgrade");
  if (!upgrades) throw 400;
  if (headers.get("sec-websocket-version") !== "13") throw 400;
  const key = headers.get("sec-websocket-key")?.trim();
  if (key === undefined || key === "" || key.length > 128) throw 400;
  if (/\s/.test(key)) throw 400;
  return key;
}

/** RFC 6455 `Sec-WebSocket-Accept` value for one client key. */
export function websocketAccept(key) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(key, "utf8"), Buffer.from(WEBSOCKET_GUID, "utf8")]))
    .digest("base64");
}

/** HTTP response used when the upgrade is refused. */
export function httpErrorResponse(status) {
  const reason =
    status === 403
      ? "Forbidden"
      : status === 404
        ? "Not Found"
        : status === 426
          ? "Upgrade Required"
          : "Bad Request";
  return `HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`;
}

/** Length-independent secret comparison. */
export function constantTimeEqual(left, right) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left[index] ^ right[index];
  }
  return difference === 0;
}

/**
 * Encode one unmasked server frame. Payloads above the message bound are
 * refused rather than truncated.
 *
 * @param {number} opcode
 * @param {Buffer|Uint8Array} payload
 * @returns {Buffer}
 */
export function encodeFrame(opcode, payload) {
  const body = Buffer.from(payload);
  if (body.length > MAX_BRIDGE_MESSAGE_BYTES) {
    throw new Error("websocket payload too large");
  }
  let header;
  if (body.length <= 125) {
    header = Buffer.from([0x80 | (opcode & 0x0f), body.length]);
  } else if (body.length <= 65_535) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(body.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(body.length), 2);
  }
  return Buffer.concat([header, body]);
}

/** Encode one close frame with a truncated reason, code first. */
export function encodeCloseFrame(code, reason) {
  const reasonBytes = Buffer.from(reason, "utf8").subarray(0, 123);
  const payload = Buffer.alloc(2 + reasonBytes.length);
  payload.writeUInt16BE(code, 0);
  reasonBytes.copy(payload, 2);
  return encodeFrame(0x8, payload);
}

/**
 * A single-consumer byte source over one socket. Every read is bounded by an
 * explicit deadline so the handshake, auth and message phases can time out
 * exactly like the reference transport.
 */
export class SocketSource {
  /** @param {import("node:net").Socket} socket */
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.ended = false;
    this.failed = false;
    /** @type {null|(() => void)} */
    this.wake = null;
    socket.on("data", (chunk) => {
      this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
      this.#wake();
    });
    socket.on("end", () => {
      this.ended = true;
      this.#wake();
    });
    socket.on("error", () => {
      this.failed = true;
      this.#wake();
    });
    socket.on("close", () => {
      this.ended = true;
      this.#wake();
    });
  }

  #wake() {
    const wake = this.wake;
    this.wake = null;
    if (wake) wake();
  }

  /**
   * Wait for more bytes, the peer ending or a failure.
   *
   * A byte count already present in the buffer is not a reason to return: the
   * caller needs `count` bytes, and returning on a partial buffer would spin
   * without ever yielding to the event loop (the defect that stalled every
   * browser result above one TCP packet).
   *
   * @param {number|null} deadline epoch milliseconds
   */
  async #awaitData(deadline) {
    if (this.ended || this.failed) return;
    await new Promise((resolve, reject) => {
      let timer = null;
      const settle = () => {
        this.wake = null;
        if (timer !== null) clearTimeout(timer);
      };
      this.wake = () => {
        settle();
        resolve();
      };
      if (deadline !== null) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          settle();
          reject(new Error(READ_FAIL.timeout));
          return;
        }
        timer = setTimeout(() => {
          settle();
          reject(new Error(READ_FAIL.timeout));
        }, remaining);
      }
    });
  }

  /**
   * Read exactly `count` bytes.
   * @param {number} count
   * @param {number|null} deadline
   * @returns {Promise<Buffer>}
   */
  async readExactly(count, deadline = null) {
    while (this.buffer.length < count) {
      if (this.failed) throw new Error(READ_FAIL.io);
      if (this.ended) throw new Error(READ_FAIL.closed);
      await this.#awaitData(deadline);
      if (this.failed) throw new Error(READ_FAIL.io);
      if (this.buffer.length < count && this.ended) throw new Error(READ_FAIL.closed);
    }
    const out = this.buffer.subarray(0, count);
    this.buffer = this.buffer.subarray(count);
    return out;
  }

  /**
   * Read one upgrade head, byte-bounded by `MAX_BRIDGE_HANDSHAKE_BYTES`.
   * @param {number} deadline
   * @returns {Promise<Buffer>}
   */
  async readHttpHead(deadline) {
    for (;;) {
      const terminator = this.buffer.indexOf("\r\n\r\n");
      if (terminator >= 0) {
        const end = terminator + 4;
        const head = this.buffer.subarray(0, end);
        this.buffer = this.buffer.subarray(end);
        return head;
      }
      if (this.buffer.length >= MAX_BRIDGE_HANDSHAKE_BYTES) {
        throw new Error(READ_FAIL.tooLarge);
      }
      if (this.failed) throw new Error(READ_FAIL.io);
      if (this.ended) throw new Error(READ_FAIL.closed);
      await this.#awaitData(deadline);
    }
  }
}

/** One parsed incoming frame. */
export class Frame {
  /** @param {boolean} fin @param {number} opcode @param {Buffer} payload */
  constructor(fin, opcode, payload) {
    this.fin = fin;
    this.opcode = opcode;
    this.payload = payload;
  }
}

/**
 * Read one client frame, enforcing the reference frame rules: no reserved
 * bits, masking mandatory, control frames final and short, length bounded.
 *
 * @param {SocketSource} source
 * @param {number|null} deadline
 * @returns {Promise<Frame>}
 */
export async function readFrame(source, deadline = null) {
  const header = await source.readExactly(2, deadline);
  if ((header[0] & 0x70) !== 0) throw new Error(READ_FAIL.protocol);
  const fin = (header[0] & 0x80) !== 0;
  const opcode = header[0] & 0x0f;
  const masked = (header[1] & 0x80) !== 0;
  if (!masked) throw new Error(READ_FAIL.protocol);
  const lengthCode = header[1] & 0x7f;
  let length;
  if (lengthCode <= 125) {
    length = lengthCode;
  } else if (lengthCode === 126) {
    length = (await source.readExactly(2, deadline)).readUInt16BE(0);
  } else {
    const raw = await source.readExactly(8, deadline);
    if ((raw[0] & 0x80) !== 0) throw new Error(READ_FAIL.protocol);
    const big = raw.readBigUInt64BE(0);
    length = big > BigInt(MAX_BRIDGE_MESSAGE_BYTES) ? MAX_BRIDGE_MESSAGE_BYTES + 1 : Number(big);
  }
  const isControl = (opcode & 0x08) !== 0;
  if (isControl && (!fin || length > 125)) throw new Error(READ_FAIL.protocol);
  if (length > MAX_BRIDGE_MESSAGE_BYTES) throw new Error(READ_FAIL.tooLarge);
  const mask = await source.readExactly(4, deadline);
  const payload = Buffer.from(await source.readExactly(length, deadline));
  for (let index = 0; index < payload.length; index += 1) {
    payload[index] ^= mask[index % 4];
  }
  return new Frame(fin, opcode, payload);
}

/** One logical incoming message. */
export class Message {
  /**
   * @param {"text"|"ping"|"pong"|"close"|"binary"} kind
   * @param {Buffer} payload
   */
  constructor(kind, payload) {
    this.kind = kind;
    this.payload = payload;
  }
}

/**
 * Read one logical message, reassembling fragments under the message bound.
 *
 * @param {SocketSource} source
 * @param {number|null} deadline
 * @param {{fragments: Buffer, inFragment: boolean}} fragments reused across calls
 * @returns {Promise<Message>}
 */
export async function readMessage(source, deadline, fragments) {
  for (;;) {
    const frame = await readFrame(source, deadline);
    switch (frame.opcode) {
      case 0x9:
        return new Message("ping", frame.payload);
      case 0xa:
        return new Message("pong", Buffer.alloc(0));
      case 0x8:
        if (frame.payload.length === 1) throw new Error(READ_FAIL.protocol);
        return new Message("close", frame.payload);
      case 0x2:
        throw new Error(READ_FAIL.unsupportedBinary);
      case 0x1: {
        if (fragments.inFragment) throw new Error(READ_FAIL.protocol);
        if (frame.fin) return new Message("text", frame.payload);
        fragments.inFragment = true;
        fragments.fragments = frame.payload;
        break;
      }
      case 0x0: {
        if (!fragments.inFragment) throw new Error(READ_FAIL.protocol);
        if (fragments.fragments.length + frame.payload.length > MAX_BRIDGE_MESSAGE_BYTES) {
          throw new Error(READ_FAIL.tooLarge);
        }
        fragments.fragments = Buffer.concat([fragments.fragments, frame.payload]);
        if (frame.fin) {
          fragments.inFragment = false;
          const payload = fragments.fragments;
          fragments.fragments = Buffer.alloc(0);
          return new Message("text", payload);
        }
        break;
      }
      default:
        throw new Error(READ_FAIL.protocol);
    }
  }
}
