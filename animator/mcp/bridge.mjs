// Opt-in loopback WebSocket bridge to one browser peer.
//
// The browser owns the sole authoritative animator document store. This module
// only authenticates the single browser peer, forwards MCP `tools/call`
// requests as correlated `tool_request`/`tool_result` messages and reports
// transport failures. It never holds a local document and never falls back to
// one: a missing or lost peer is an error, not a quiet local session.
//
// Factory used by the MCP server:
//
//   const bridge = await createBridge();
//   const result = await bridge.call(name, args); // MCP CallToolResult
//   await bridge.close();
//
// A transport failure throws an Error with `rpcCode === -32603` and a message
// equal to the reference transport's text, so the session reports the same
// JSON-RPC internal error. A returned value is always the peer's validated
// `{content, isError}` CallToolResult.
//
// The bridge secret is compared, never printed, and no diagnostic here includes
// it or the accepted origin value.

import net from "node:net";

import {
  CHECKPOINT_TOOL_NAME,
  ASSETS_TOOL_NAME,
  BRIDGE_AUTH_TIMEOUT_MS,
  BRIDGE_HANDSHAKE_TIMEOUT_MS,
  BRIDGE_PROTOCOL,
  BRIDGE_TOOL_TIMEOUT_MS,
  BRIDGE_WRITE_TIMEOUT_MS,
  BridgeError,
  EXPORT_VIDEO_TOOL_NAME,
  LIBRARY_TOOL_NAME,
  MAX_BRIDGE_MESSAGE_BYTES,
  MAX_VIDEO_BATCH_CLIPS,
  MAX_VIDEO_TRANSFERS,
  PREVIEW_TOOL_NAME,
  READ_FAIL,
  SCREENSHOT_TOOL_NAME,
  SocketSource,
  VIEW_TOOL_NAME,
  bridgeConfigFromEnv,
  constantTimeEqual,
  encodeCloseFrame,
  encodeFrame,
  httpErrorResponse,
  readFailStatusCode,
  readMessage,
  validateHandshake,
  websocketAccept,
} from "./bridge-protocol.mjs";
import {
  isObject,
  isVideoBatchRequest,
  previewTextItem,
  previewTimesIfValid,
  validAssetsToolResult,
  validCheckpointToolResult,
  validEnvelopeToolResult,
  validPreviewToolResult,
  validScreenshotToolResult,
  validToolResult,
  validVideoChunkText,
  validVideoEndedText,
  validVideoFailureText,
  validVideoReadyText,
  validVideoRunningText,
  videoExportCallIfValid,
} from "./bridge-validators.mjs";

/** One locally refused batch `begin`, in the tool's own failure envelope. */
function videoBatchFailure(code, message) {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({ ok: false, error: { code, message } }),
      },
    ],
    isError: true,
  };
}

/** Refusal text for a batch `begin` whose options the bridge cannot validate. */
function videoBatchArgumentFailure() {
  return videoBatchFailure(
    "invalid_argument",
    `clips takes 1..${MAX_VIDEO_BATCH_CLIPS} unique clip ids instead of clip, with the same skin, format, preset, background and repeats for each`,
  );
}

/** Whether the environment explicitly enables bridge mode. */
export function bridgeEnabled(env = process.env) {
  return env.AVENGINE_ANIMATOR_MCP_BRIDGE === "1";
}

/**
 * Start the bridge and wait for the first browser peer. The bound port is
 * reported on stderr without the secret or origin.
 *
 * @param {{
 *   env?: Record<string, string|undefined>,
 *   config?: {origin: string, secret: string, port: number},
 *   timeouts?: {handshakeMs?: number, authMs?: number, toolMs?: number, writeMs?: number},
 *   stderr?: (line: string) => void,
 * }} [options] `timeouts`/`stderr` exist for tests only; defaults match the
 *   reference transport.
 */
export async function createBridge(options = {}) {
  const config = options.config ?? bridgeConfigFromEnv(options.env ?? process.env);
  if (!config) {
    const error = new Error("bridge mode is not enabled");
    error.code = "bridge_disabled";
    throw error;
  }
  const runtime = new BridgeRuntime(config, {
    handshakeMs: options.timeouts?.handshakeMs ?? BRIDGE_HANDSHAKE_TIMEOUT_MS,
    authMs: options.timeouts?.authMs ?? BRIDGE_AUTH_TIMEOUT_MS,
    toolMs: options.timeouts?.toolMs ?? BRIDGE_TOOL_TIMEOUT_MS,
    writeMs: options.timeouts?.writeMs ?? BRIDGE_WRITE_TIMEOUT_MS,
    stderr: options.stderr ?? ((line) => process.stderr.write(`${line}\n`)),
  });
  await runtime.start();
  return runtime;
}

class BridgeRuntime {
  /**
   * @param {{origin: string, secret: string, port: number}} config
   * @param {{handshakeMs: number, authMs: number, toolMs: number, writeMs: number, stderr: (line: string) => void}} limits
   */
  constructor(config, limits) {
    this.config = config;
    this.limits = limits;
    /** @type {"waiting"|"ready"|"disconnected"|"shutdown"} */
    this.state = "waiting";
    /** @type {null|{id: string, kind: object, resolve: Function, reject: Function, timer: any}} */
    this.pending = null;
    /** @type {import("node:net").Socket|null} */
    this.socket = null;
    /** @type {SocketSource|null} */
    this.source = null;
    this.nextId = 1;
    /** @type {Array<{id: string, size: number|null}>} */
    this.video = [];
    this.stopped = false;
    /** @type {Promise<void>|null} */
    this.reader = null;
    this.server = null;
    this.port = 0;
  }

  async start() {
    this.server = net.createServer({ allowHalfOpen: false });
    this.server.on("connection", (socket) => {
      void this.#accept(socket);
    });
    await new Promise((resolve, reject) => {
      const failed = (error) => reject(error);
      this.server.once("error", failed);
      this.server.listen(this.config.port, "127.0.0.1", () => {
        this.server.off("error", failed);
        resolve();
      });
    });
    const address = this.server.address();
    this.port = typeof address === "object" && address !== null ? address.port : 0;
    this.limits.stderr(
      `avengine-animator-mcp: bridge listening on ws://127.0.0.1:${this.port}/mcp`,
    );
  }

  /** Bound loopback address, including the selected ephemeral port. */
  localAddress() {
    return { address: "127.0.0.1", port: this.port };
  }

  /**
   * Send one correlated `tool_request` and wait for its `tool_result`.
   * @param {string} name
   * @param {unknown} arguments_
   * @returns {Promise<{content: Array<{type: string, text: string}>, isError?: boolean}>}
   */
  async call(name, arguments_) {
    if (this.stopped || this.state === "shutdown") throw new BridgeError("shutdown");
    const id = String(this.nextId);
    this.nextId += 1;
    let kind;
    if (name === PREVIEW_TOOL_NAME) {
      kind = { kind: "preview", times: previewTimesIfValid(arguments_) };
    } else if (name === EXPORT_VIDEO_TOOL_NAME) {
      const parsed = videoExportCallIfValid(arguments_);
      if (parsed !== null && parsed.call.kind === "begin_batch") {
        return await this.#beginVideoBatch(parsed.call);
      }
      if (parsed === null && isVideoBatchRequest(arguments_)) {
        return videoBatchArgumentFailure();
      }
      kind = { kind: "video_export", call: parsed === null ? null : parsed.call };
    } else if (name === SCREENSHOT_TOOL_NAME) {
      kind = { kind: "screenshot", empty_arguments: emptyArguments(arguments_) };
    } else if (name === ASSETS_TOOL_NAME) {
      kind = { kind: "assets" };
    } else if (name === LIBRARY_TOOL_NAME) {
      kind = { kind: "library" };
    } else if (name === VIEW_TOOL_NAME) {
      kind = { kind: "view" };
    } else if (name === CHECKPOINT_TOOL_NAME) {
      kind = { kind: "checkpoint" };
    } else {
      kind = { kind: "generic" };
    }

    const text = JSON.stringify({
      type: "tool_request",
      id,
      name,
      arguments: arguments_,
    });
    if (Buffer.byteLength(text, "utf8") > MAX_BRIDGE_MESSAGE_BYTES) {
      throw new BridgeError("message_too_large");
    }

    if (this.state === "waiting") throw new BridgeError("unavailable");
    if (this.state === "disconnected") throw new BridgeError("disconnected");
    if (this.state !== "ready") throw new BridgeError("shutdown");
    if (this.pending !== null) {
      throw new BridgeError("protocol", "only one tool request may be pending");
    }

    const result = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#clearPending(id);
        reject(new BridgeError("timeout"));
      }, this.limits.toolMs);
      this.pending = { id, kind, resolve, reject, timer };
    });

    try {
      await this.#writeText(text);
    } catch {
      this.#markDisconnected(new BridgeError("disconnected"));
      throw new BridgeError("disconnected");
    }
    return await result;
  }

  /** Close the peer, stop the listener and settle every waiter. */
  async close() {
    if (this.stopped) {
      await this.reader;
      return;
    }
    this.stopped = true;
    const pending = this.pending;
    this.pending = null;
    this.state = "shutdown";
    if (this.socket !== null) {
      this.#writeFrame(0x8, encodeClosePayload(1000, "shutdown"));
      this.#endSocket();
    }
    this.video = [];
    if (this.server !== null) {
      const server = this.server;
      this.server = null;
      server.close();
    }
    if (pending !== null) {
      clearTimeout(pending.timer);
      pending.reject(new BridgeError("shutdown"));
    }
    await this.reader;
  }

  async #accept(socket) {
    socket.setNoDelay(true);
    const source = new SocketSource(socket);
    let authenticated = false;
    try {
      authenticated = await this.#handshakeAndAuth(socket, source);
    } catch {
      authenticated = false;
    }
    if (!authenticated) {
      socket.destroy();
      return;
    }
    if (this.state !== "waiting") {
      socket.destroy();
      return;
    }
    this.socket = socket;
    this.source = source;
    this.state = "ready";
    if (this.server !== null) {
      const server = this.server;
      this.server = null;
      server.close();
    }
    this.reader = this.#readerLoop();
  }

  async #handshakeAndAuth(socket, source) {
    const deadline = Date.now() + this.limits.handshakeMs;
    let head;
    try {
      head = await source.readHttpHead(deadline);
    } catch (error) {
      this.#sendHttpError(socket, readFailStatusCode(error?.message));
      return false;
    }
    const text = head.toString("utf8");
    let key;
    try {
      key = validateHandshake(text, this.config.origin);
    } catch (status) {
      this.#sendHttpError(socket, typeof status === "number" ? status : 400);
      return false;
    }
    const accept = websocketAccept(key);
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );

    const authDeadline = Date.now() + this.limits.authMs;
    const fragments = { fragments: Buffer.alloc(0), inFragment: false };
    let authText = null;
    for (;;) {
      if (this.stopped) return false;
      let message;
      try {
        message = await readMessage(source, authDeadline, fragments);
      } catch (error) {
        const kind = error?.message;
        if (kind === READ_FAIL.unsupportedBinary) {
          socket.end(encodeCloseFrame(1003, "text required"));
        } else if (kind === READ_FAIL.tooLarge) {
          socket.end(encodeCloseFrame(1009, "message too large"));
        } else {
          socket.destroy();
        }
        return false;
      }
      if (message.kind === "text") {
        authText = message.payload.toString("utf8");
        break;
      }
      if (message.kind === "ping") {
        socket.write(encodeFrame(0xa, message.payload));
        continue;
      }
      if (message.kind === "pong") continue;
      socket.destroy();
      return false;
    }
    let auth;
    try {
      auth = JSON.parse(authText);
    } catch {
      socket.end(encodeCloseFrame(1008, "unauthorized"));
      return false;
    }
    const authorized =
      isObject(auth) &&
      Object.keys(auth).length === 3 &&
      auth.type === "bridge_auth" &&
      auth.protocol === BRIDGE_PROTOCOL &&
      typeof auth.secret === "string" &&
      constantTimeEqual(
        Buffer.from(auth.secret, "utf8"),
        Buffer.from(this.config.secret, "utf8"),
      );
    if (!authorized) {
      socket.end(encodeCloseFrame(1008, "unauthorized"));
      return false;
    }
    socket.write(
      encodeFrame(
        0x1,
        Buffer.from(
          JSON.stringify({ type: "bridge_auth_ok", protocol: BRIDGE_PROTOCOL }),
          "utf8",
        ),
      ),
    );
    return true;
  }

  #sendHttpError(socket, status) {
    try {
      socket.end(httpErrorResponse(status));
    } catch {
      socket.destroy();
    }
  }

  async #readerLoop() {
    const source = this.source;
    const fragments = { fragments: Buffer.alloc(0), inFragment: false };
    /** @type {null|{code: number, reason: string}} */
    let fatal = null;
    while (!this.stopped && source !== null) {
      let message;
      try {
        message = await readMessage(source, null, fragments);
      } catch (error) {
        const kind = error?.message;
        if (kind === READ_FAIL.unsupportedBinary) {
          this.#writeFrame(0x8, encodeClosePayload(1003, "text required"));
        } else if (kind === READ_FAIL.tooLarge) {
          this.#writeFrame(0x8, encodeClosePayload(1009, "message too large"));
        } else if (kind === READ_FAIL.protocol) {
          this.#writeFrame(0x8, encodeClosePayload(1002, "protocol error"));
        }
        break;
      }
      if (message.kind === "text") {
        const outcome = this.#acceptToolResult(message.payload);
        if (outcome !== null) {
          fatal = outcome;
          break;
        }
        continue;
      }
      if (message.kind === "ping") {
        this.#writeFrame(0xa, message.payload);
        continue;
      }
      if (message.kind === "pong") continue;
      if (message.kind === "close") {
        this.#writeFrame(0x8, encodeClosePayload(1000, "bye"));
        break;
      }
    }
    if (fatal !== null) {
      this.#writeFrame(0x8, encodeClosePayload(fatal.code, fatal.reason));
    }
    if (!this.stopped) {
      this.#markDisconnected(
        fatal !== null
          ? new BridgeError("protocol", fatal.reason)
          : new BridgeError("disconnected"),
      );
    }
  }

  /**
   * Validate and deliver one `tool_result` frame.
   * @returns {null|{code: number, reason: string}} fatal close when set
   */
  #acceptToolResult(payload) {
    let text;
    let message;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(payload);
    } catch {
      return { code: 1002, reason: "invalid utf-8" };
    }
    try {
      message = JSON.parse(text);
    } catch {
      return { code: 1002, reason: "invalid tool result message" };
    }
    if (
      !isObject(message) ||
      Object.keys(message).length !== 3 ||
      message.type !== "tool_result" ||
      typeof message.id !== "string" ||
      !("result" in message)
    ) {
      return { code: 1002, reason: "invalid tool result message" };
    }
    const pending = this.pending;
    if (pending === null || pending.id !== message.id) {
      return { code: 1002, reason: "unexpected tool result id" };
    }
    if (!this.#validFor(pending.kind, message.result)) {
      return { code: 1002, reason: "invalid tool result" };
    }
    this.pending = null;
    clearTimeout(pending.timer);
    pending.resolve(message.result);
    return null;
  }

  #validFor(kind, result) {
    if (kind.kind === "generic") return validToolResult(result);
    if (kind.kind === "preview") {
      return validPreviewToolResult(kind.times === null ? null : kind.times.times_s, result);
    }
    if (kind.kind === "screenshot") {
      // A success image is only accepted for an empty argument object; the
      // editor restricts the tool to `{}` and reports every other shape as an
      // error result.
      if (isObject(result) && result.isError === false && !kind.empty_arguments) return false;
      return validScreenshotToolResult(result);
    }
    if (kind.kind === "assets") return validAssetsToolResult(result);
    if (kind.kind === "checkpoint") return validCheckpointToolResult(result);
    if (kind.kind === "library" || kind.kind === "view") {
      return validEnvelopeToolResult(result, kind.kind);
    }
    return this.#validVideoResult(kind.call, result);
  }

  /**
   * Start one single-clip transfer per clip and return their separate results.
   *
   * Every clip reuses the ordinary single-clip `begin` request, so the editor
   * contract, the closed option schema and the per-transfer bounds stay exactly
   * as they are. A clip the peer refuses is reported in `failures` while the
   * remaining clips still start, and each started clip keeps its own id for the
   * usual status/chunk/end steps.
   */
  async #beginVideoBatch(call) {
    if (this.stopped || this.state === "shutdown") throw new BridgeError("shutdown");
    if (this.state === "waiting") throw new BridgeError("unavailable");
    if (this.state === "disconnected") throw new BridgeError("disconnected");
    if (this.state !== "ready") throw new BridgeError("shutdown");
    if (this.video.length + call.clips.length > MAX_VIDEO_TRANSFERS) {
      return videoBatchFailure(
        "invalid_argument",
        `the bridge tracks at most ${MAX_VIDEO_TRANSFERS} unfinished video transfers; end the started clips before starting another batch`,
      );
    }

    const clips = [];
    const failures = [];
    for (const clip of call.clips) {
      const result = await this.call(EXPORT_VIDEO_TOOL_NAME, {
        action: "begin",
        options: { ...call.options, clip },
      });
      const text = previewTextItem(result.content[0]);
      if (result.isError) {
        let error = null;
        try {
          const value = JSON.parse(text);
          if (isObject(value.error)) error = value.error;
        } catch {
          error = null;
        }
        failures.push({
          clip,
          error: isObject(error) ? error : { code: "invalid_argument", message: "the editor reported an unreadable failure" },
        });
        continue;
      }
      const value = JSON.parse(text);
      clips.push({ clip, ...value });
    }

    const envelope = { state: "batch", started: clips.length, clips };
    if (failures.length > 0) envelope.failures = failures;
    return {
      content: [{ type: "text", text: JSON.stringify(envelope) }],
      isError: false,
    };
  }

  /**
   * Validate one `animator_export_video` result and keep the transfer table in
   * step with the bytes the peer declared. A success text is only accepted for
   * a fully validated request; invalid arguments arrive as an error result.
   */
  #validVideoResult(call, result) {
    if (!isObject(result)) return false;
    if (Object.keys(result).length !== 2) return false;
    if (!("content" in result) || !("isError" in result)) return false;
    if (typeof result.isError !== "boolean") return false;
    if (!Array.isArray(result.content) || result.content.length !== 1) return false;
    const text = previewTextItem(result.content[0]);
    if (text === null) return false;
    if (result.isError) return validVideoFailureText(text);
    if (call === null || call === undefined) return false;
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      return false;
    }
    if (call.kind === "begin") {
      const id = validVideoRunningText(value, null);
      if (id === null) return false;
      this.beginVideoTransfer(id);
      return true;
    }
    if (call.kind === "status") {
      if (validVideoRunningText(value, call.id) !== null) return true;
      const size = validVideoReadyText(value, call.id);
      if (size === null) return false;
      this.readyVideoTransfer(call.id, size);
      return true;
    }
    if (call.kind === "chunk") {
      const size = this.videoTransferSize(call.id);
      if (size === null || size === undefined) return false;
      if (call.offset >= size) return false;
      return validVideoChunkText(value, call.id, call.offset, size);
    }
    if (!validVideoEndedText(value, call.id)) return false;
    return this.endVideoTransfer(call.id);
  }

  #clearPending(id) {
    if (this.pending !== null && this.pending.id === id) {
      clearTimeout(this.pending.timer);
      this.pending = null;
    }
  }

  #markDisconnected(error) {
    if (this.state === "shutdown") return;
    const pending = this.pending;
    this.pending = null;
    this.state = "disconnected";
    if (this.socket !== null) this.#endSocket();
    this.source = null;
    this.video = [];
    if (pending !== null) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
  }

  /** Flush any queued frames, then close the socket; never drop a close frame. */
  #endSocket() {
    const socket = this.socket;
    if (socket === null) return;
    this.socket = null;
    socket.end();
    const timer = setTimeout(() => socket.destroy(), 1_000);
    timer.unref();
  }

  #writeFrame(opcode, payload) {
    if (this.socket === null) return false;
    try {
      this.socket.write(encodeFrame(opcode, payload));
      return true;
    } catch {
      return false;
    }
  }

  async #writeText(text) {
    if (this.socket === null) throw new Error("no socket");
    const socket = this.socket;
    const frame = encodeFrame(0x1, Buffer.from(text, "utf8"));
    await new Promise((resolve, reject) => {
      let timer = null;
      const settle = () => {
        if (timer !== null) clearTimeout(timer);
      };
      timer = setTimeout(() => {
        settle();
        socket.destroy();
        reject(new Error("write timeout"));
      }, this.limits.writeMs);
      socket.write(frame, (error) => {
        settle();
        if (error) reject(error);
        else resolve();
      });
    });
  }

  // ---- bounded exported-video transfer table -------------------------------

  videoTransferSize(id) {
    const transfer = this.video.find((current) => current.id === id);
    return transfer === undefined ? null : transfer.size;
  }

  beginVideoTransfer(id) {
    if (this.video.some((current) => current.id === id)) return;
    if (this.video.length === MAX_VIDEO_TRANSFERS) this.video.shift();
    this.video.push({ id, size: null });
  }

  readyVideoTransfer(id, size) {
    this.beginVideoTransfer(id);
    const transfer = this.video.find((current) => current.id === id);
    if (transfer !== undefined) transfer.size = size;
  }

  endVideoTransfer(id) {
    const index = this.video.findIndex((current) => current.id === id);
    if (index < 0) return false;
    this.video.splice(index, 1);
    return true;
  }
}

/** `animator_screenshot` accepts only an absent or empty argument object. */
function emptyArguments(arguments_) {
  if (arguments_ === undefined) return true;
  return isObject(arguments_) && Object.keys(arguments_).length === 0;
}

function encodeClosePayload(code, reason) {
  const reasonBytes = Buffer.from(reason, "utf8").subarray(0, 123);
  const payload = Buffer.alloc(2 + reasonBytes.length);
  payload.writeUInt16BE(code, 0);
  reasonBytes.copy(payload, 2);
  return payload;
}
