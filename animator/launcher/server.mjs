// Local animator launcher.
//
// `startAnimator` serves a built editor distribution on a loopback HTTP origin
// and owns one private stdio MCP bridge process. The bridge is the bundled Node
// ESM server at `animator/mcp/server.mjs`, started with `process.execPath`; an
// external custom binary can still be supplied for tests and for an operator
// with their own bridge. The browser tab that wins the exclusive
// `avengine-animator-mcp` Web Lock asks for a fresh bridge session over a
// same-origin POST; the launcher answers with the loopback port and per-session
// secret in memory only. The agent CLI reaches the same bridge through a
// private per-install Unix socket: one checkout root or extracted portable
// folder, resolved from this module's own directory (see `ipc.mjs`).
//
// Nothing here is served over the network beyond 127.0.0.1, there is no CORS,
// no caching of session material, and the bridge secret is never placed in a
// URL, a cookie, web storage or a log line.

import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import fsp from "node:fs/promises";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { launcherSocketPath, listenIpc } from "./ipc.mjs";

/**
 * Directory this module lives in. The IPC identity is resolved from here, not
 * from the working directory, so a launcher started from any directory and the
 * CLI in the same folder agree on one private socket.
 */
const LAUNCHER_DIR = path.dirname(fileURLToPath(import.meta.url));

/** Marker meta tag injected into launcher-served HTML, in memory only. */
export const LAUNCHER_META =
  '<meta name="avengine-animator-launcher" content="1">';

/** Same-origin session endpoint. */
export const SESSION_PATH = "/__animator/session";

/**
 * Marker a GitHub Pages build writes beside its output. The launcher serves a
 * server-root bundle only: a Pages bundle uses a relative base, so every asset
 * URL would resolve differently under the launcher origin.
 */
export const PAGES_MARKER = ".nojekyll";

/** Header that proves the request came from launcher JavaScript, not a form. */
export const SESSION_HEADER = "x-animator-session";

/** Complete JSON-RPC frame bound, including base64 animation images (8 MiB). */
export const DEFAULT_MAX_FRAME_BYTES = 8 * 1024 * 1024 + 64 * 1024;

const BRIDGE_DISCOVERY =
  /^avengine-animator-mcp: bridge listening on ws:\/\/127\.0\.0\.1:(\d+)\/mcp$/;

const DEFAULT_STARTUP_TIMEOUT_MS = 15_000;
const DEFAULT_TOOL_TIMEOUT_MS = 45_000;

const STATIC_TYPES = new Map(
  Object.entries({
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".map": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".webp": "image/webp",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".wasm": "application/wasm",
    ".txt": "text/plain; charset=utf-8",
    ".webmanifest": "application/manifest+json",
  }),
);

/**
 * Bounded newline framer for the bridge's stdout. Throws `frame_too_large`
 * before buffering more than `maxBytes`, so one oversized reply fails the
 * running bridge instead of growing memory without bound.
 *
 * @param {number} [maxBytes]
 */
export function createLineFramer(maxBytes = DEFAULT_MAX_FRAME_BYTES) {
  let buffer = Buffer.alloc(0);
  return {
    push(chunk) {
      buffer = Buffer.concat([buffer, chunk]);
      const lines = [];
      for (;;) {
        const index = buffer.indexOf(10);
        if (index === -1) break;
        const line = buffer.subarray(0, index);
        buffer = buffer.subarray(index + 1);
        if (line.length > maxBytes) {
          throw launcherError("frame_too_large", "MCP frame exceeds bound");
        }
        if (line.length > 0) lines.push(line.toString("utf8"));
      }
      if (buffer.length > maxBytes) {
        throw launcherError("frame_too_large", "MCP frame exceeds bound");
      }
      return lines;
    },
  };
}

function launcherError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * Resolve how the MCP bridge child is started.
 *
 * An external custom binary wins and runs directly. Otherwise the bundled Node
 * bridge entry point runs through the current Node executable, so an install
 * with no compiled artifact still has a working bridge and no native
 * dependency is required.
 *
 * @param {{ mcpServer?: string | null, mcpBin?: string | null }} options
 * @returns {{ command: string, args: string[] }}
 */
export function resolveMcpCommand({ mcpServer = null, mcpBin = null } = {}) {
  if (typeof mcpBin === "string" && mcpBin !== "") return { command: mcpBin, args: [] };
  if (typeof mcpServer === "string" && mcpServer !== "") {
    return { command: process.execPath, args: [mcpServer] };
  }
  throw launcherError(
    "invalid_argument",
    "either an external MCP bridge binary (mcpBin) or the bundled Node bridge (mcpServer) is required",
  );
}

/**
 * One stdio MCP bridge child, plus its JSON-RPC plumbing.
 *
 * Only one `tools/call` is in flight at a time because the bridge transports a
 * single pending browser request. Requests are matched by id and each is bound
 * to the epoch it was issued in: once the child is replaced or dies, older
 * pending calls are failed and never replayed.
 */
class AnimatorBridge {
  /** @type {import("node:child_process").ChildProcess | null} */
  #child = null;
  #pending = new Map();
  #sequence = 0;
  #epoch = 0;
  #ready = null;
  #queue = Promise.resolve();
  #stopping = null;
  #framer = createLineFramer();

  constructor({ mcp, origin, startupTimeoutMs, toolTimeoutMs }) {
    this.mcp = mcp;
    this.origin = origin;
    this.startupTimeoutMs = startupTimeoutMs;
    this.toolTimeoutMs = toolTimeoutMs;
  }

  get state() {
    if (this.#stopping) return "stopping";
    if (this.#ready) return "ready";
    if (this.#child) return "starting";
    return "idle";
  }

  /**
   * Start a fresh bridge child and complete the MCP handshake.
   *
   * @returns {Promise<{ port: number, secret: string }>}
   */
  async start() {
    await this.stop();
    const epoch = ++this.#epoch;
    const secret = randomBytes(32).toString("hex");
    const child = spawn(this.mcp.command, this.mcp.args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        AVENGINE_ANIMATOR_MCP_BRIDGE: "1",
        AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN: this.origin,
        AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET: secret,
        AVENGINE_ANIMATOR_MCP_BRIDGE_PORT: "0",
      },
    });
    this.#child = child;
    this.#framer = createLineFramer();

    let stderrTail = "";
    const discovery = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(launcherError("bridge_start_timeout", "bridge did not start"));
      }, this.startupTimeoutMs);
      const done = (handler, value) => {
        clearTimeout(timer);
        handler(value);
      };
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => {
        stderrTail = (stderrTail + chunk).slice(-4096);
        for (const line of stderrTail.split("\n")) {
          const match = BRIDGE_DISCOVERY.exec(line.trim());
          if (match) {
            done(resolve, Number(match[1]));
            return;
          }
        }
      });
      child.once("error", (error) => done(reject, error));
      child.once("exit", (code, signal) => {
        done(
          reject,
          launcherError(
            "bridge_exit",
            `bridge exited during startup (code ${code}, signal ${signal})`,
          ),
        );
      });
    });

    let port;
    try {
      port = await discovery;
    } catch (error) {
      await this.stop();
      const detail = stderrTail.trim().replaceAll(secret, "[redacted]");
      const message = detail
        ? `${error.message}: ${detail}`
        : String(error.message ?? error);
      throw launcherError("bridge_start_failed", message);
    }

    child.stdout.on("data", (chunk) => this.#onStdout(chunk, epoch));
    child.stdin.on("error", () => {});
    child.once("exit", () => this.#onExit(epoch));
    child.once("error", () => this.#onExit(epoch));
    child.stderr.on("data", (chunk) => {
      // Keep the process pipe drained; bridge stderr carries no secrets after
      // discovery and is never forwarded to a client.
      stderrTail = (stderrTail + chunk).slice(-4096);
    });

    try {
      await this.#request(
        {
          jsonrpc: "2.0",
          id: this.#nextId(),
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "avengine-animator-launcher", version: "0.1.0" },
          },
        },
        { timeoutMs: this.startupTimeoutMs, epoch },
      );
      this.#send({ jsonrpc: "2.0", method: "notifications/initialized" });
    } catch (error) {
      await this.stop();
      throw launcherError(
        "bridge_start_failed",
        `MCP initialize failed: ${error.message ?? error}`,
      );
    }

    this.#ready = { port, secret, epoch };
    return { port, secret };
  }

  /**
   * Call one MCP tool, serialized behind any in-flight call.
   *
   * @param {string} name
   * @param {Record<string, unknown>} args
   * @returns {Promise<any>} the raw MCP `tools/call` result
   */
  callTool(name, args) {
    const run = () => this.#callToolNow(name, args);
    const next = this.#queue.then(run, run);
    this.#queue = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  async #callToolNow(name, args) {
    const ready = this.#ready;
    if (!ready || ready.epoch !== this.#epoch) {
      throw launcherError(
        "bridge_unavailable",
        "no animator bridge session is running",
      );
    }
    const response = await this.#request(
      {
        jsonrpc: "2.0",
        id: this.#nextId(),
        method: "tools/call",
        params: { name, arguments: args },
      },
      { timeoutMs: this.toolTimeoutMs, epoch: ready.epoch },
    );
    if (response.error) {
      const error = launcherError(
        `mcp_${response.error.code ?? "error"}`,
        String(response.error.message ?? "MCP error"),
      );
      throw error;
    }
    return response.result;
  }

  #nextId() {
    this.#sequence += 1;
    return `launcher-${this.#sequence}`;
  }

  #request(message, { timeoutMs, epoch }) {
    return new Promise((resolve, reject) => {
      if (epoch !== this.#epoch || !this.#child) {
        reject(
          launcherError("bridge_unavailable", "animator bridge is not running"),
        );
        return;
      }
      const timer = setTimeout(() => {
        this.#pending.delete(message.id);
        reject(launcherError("bridge_timeout", "MCP request timed out"));
      }, timeoutMs);
      this.#pending.set(message.id, { resolve, reject, timer, epoch });
      if (!this.#send(message)) {
        clearTimeout(timer);
        this.#pending.delete(message.id);
        reject(
          launcherError("bridge_closed", "MCP stdin is not writable"),
        );
      }
    });
  }

  #send(message) {
    const child = this.#child;
    if (!child?.stdin?.writable) return false;
    child.stdin.write(`${JSON.stringify(message)}\n`);
    return true;
  }

  #onStdout(chunk, epoch) {
    if (epoch !== this.#epoch) return;
    let lines;
    try {
      lines = this.#framer.push(chunk);
    } catch (error) {
      this.#failAll(error.code ?? "bridge_protocol_error", error.message);
      void this.stop();
      return;
    }
    for (const line of lines) {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        this.#failAll("bridge_protocol_error", "MCP stdout is not JSON");
        void this.stop();
        return;
      }
      const pending = message?.id === undefined
        ? undefined
        : this.#pending.get(message.id);
      if (!pending) continue;
      clearTimeout(pending.timer);
      this.#pending.delete(message.id);
      pending.resolve(message);
    }
  }

  #onExit(epoch) {
    if (epoch !== this.#epoch) return;
    this.#ready = null;
    this.#child = null;
    this.#failAll("bridge_closed", "the animator bridge process exited");
  }

  #failAll(code, message) {
    for (const [, pending] of this.#pending) {
      clearTimeout(pending.timer);
      pending.reject(launcherError(code, message));
    }
    this.#pending.clear();
  }

  /**
   * Terminate the child and fail every pending call. A later `start()` creates
   * a new epoch, so a reply from the old child can never satisfy a new call.
   */
  stop() {
    if (this.#stopping) return this.#stopping;
    this.#stopping = this.#stopNow().finally(() => {
      this.#stopping = null;
    });
    return this.#stopping;
  }

  async #stopNow() {
    this.#epoch += 1;
    this.#ready = null;
    this.#failAll("bridge_closed", "the animator bridge session was replaced");
    const child = this.#child;
    this.#child = null;
    if (!child || child.exitCode !== null) return;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.stdin.end();
    await Promise.race([exited, delay(1_500)]);
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await Promise.race([exited, delay(1_500)]);
    }
    if (child.exitCode === null) child.kill("SIGKILL");
  }
}

function delay(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/**
 * Start the local animator launcher.
 *
 * @param {{
 *   distDir: string,
 *   mcpServer?: string,
 *   mcpBin?: string,
 *   port?: number,
 *   host?: string,
 *   checkoutRoot?: string,
 *   identityRoot?: string,
 *   ipc?: boolean,
 *   ipcSocket?: string,
 *   startupTimeoutMs?: number,
 *   toolTimeoutMs?: number,
 *   logger?: (line: string) => void,
 * }} options
 * @returns {Promise<{
 *   url: string,
 *   close: () => Promise<void>,
 *   origin: string,
 *   ipcSocket: string | null,
 *   bridgeState: () => "idle" | "starting" | "ready" | "stopping",
 * }>}
 */
export async function startAnimator(options) {
  const {
    distDir,
    mcpServer = null,
    mcpBin = null,
    port = 0,
    host = "127.0.0.1",
    ipc = true,
    startupTimeoutMs = DEFAULT_STARTUP_TIMEOUT_MS,
    toolTimeoutMs = DEFAULT_TOOL_TIMEOUT_MS,
    logger,
  } = options ?? {};
  if (typeof distDir !== "string" || distDir === "") {
    throw launcherError("invalid_argument", "distDir is required");
  }
  if (host !== "127.0.0.1") {
    throw launcherError(
      "invalid_argument",
      "the animator launcher only binds 127.0.0.1",
    );
  }
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw launcherError("invalid_argument", "port must be 0..65535");
  }

  const distRoot = await fsp.realpath(distDir).catch(() => null);
  if (!distRoot) {
    throw launcherError("invalid_argument", `distDir does not exist: ${distDir}`);
  }
  const distStat = await fsp.stat(distRoot);
  if (!distStat.isDirectory()) {
    throw launcherError("invalid_argument", "distDir is not a directory");
  }
  if (fs.existsSync(path.join(distRoot, PAGES_MARKER))) {
    throw launcherError(
      "pages_bundle",
      `the build at ${distRoot} is a GitHub Pages bundle (${PAGES_MARKER}); ` +
        "the local launcher serves a server-root bundle, so rebuild the editor without `--mode pages`",
    );
  }

  const mcp = resolveMcpCommand({ mcpServer, mcpBin });
  if (mcp.args.length === 0) {
    // An external custom bridge is executed directly, so it must exist and be
    // executable. The bundled Node bridge only has to exist: `node` runs it.
    const binStat = await fsp.stat(mcp.command).catch(() => null);
    if (!binStat?.isFile()) {
      throw launcherError("invalid_argument", `mcpBin does not exist: ${mcp.command}`);
    }
    fs.accessSync(mcp.command, fs.constants.X_OK);
  } else {
    const serverStat = await fsp.stat(mcp.args[0]).catch(() => null);
    if (!serverStat?.isFile()) {
      throw launcherError("invalid_argument", `mcpServer does not exist: ${mcp.args[0]}`);
    }
  }

  // Explicit identity for the IPC socket: a checkout root or a portable
  // install folder. Without it the identity comes from this module's own
  // folder, and a location that is neither is refused instead of keyed on the
  // working directory.
  const identityRoot = options.identityRoot ?? options.checkoutRoot ?? null;
  let bridge = null;
  let sessionChain = Promise.resolve();
  let origin = null;
  let closing = null;

  const server = http.createServer((req, res) => {
    void handleRequest(req, res);
  });

  async function handleRequest(req, res) {
    try {
      const requestUrl = parseRequestUrl(req);
      if (!requestUrl) {
        sendText(res, 400, "bad request");
        return;
      }
      if (!hostMatches(req, portOf(server))) {
        sendText(res, 421, "misdirected request");
        return;
      }
      if (requestUrl.pathname === SESSION_PATH) {
        await handleSession(req, res);
        return;
      }
      await serveStatic(req, res, requestUrl);
    } catch (error) {
      logger?.(`animator launcher: request failed: ${error?.message ?? error}`);
      if (!res.headersSent) sendText(res, 500, "internal error");
      else res.destroy();
    }
  }

  function portOf(instance) {
    const address = instance.address();
    return address && typeof address === "object" ? address.port : null;
  }

  async function handleSession(req, res) {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      sendText(res, 405, "method not allowed");
      return;
    }
    if (!originMatches(req, origin)) {
      sendText(res, 403, "forbidden");
      return;
    }
    if (req.headers[SESSION_HEADER] !== "1") {
      sendText(res, 403, "forbidden");
      return;
    }
    const fetchSite = req.headers["sec-fetch-site"];
    if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
      sendText(res, 403, "forbidden");
      return;
    }
    if (req.headers["transfer-encoding"]) {
      sendText(res, 400, "session requests must have no body");
      return;
    }
    const length = req.headers["content-length"];
    if (length !== undefined && length !== "0") {
      sendText(res, 400, "session requests must have no body");
      return;
    }

    // Serialize session starts so two racing tabs cannot spawn two children.
    const run = () => startSession();
    const next = sessionChain.then(run, run);
    sessionChain = next.then(
      () => {},
      () => {},
    );

    let session;
    try {
      session = await next;
    } catch (error) {
      logger?.(`animator launcher: session failed: ${error?.message ?? error}`);
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.statusCode = 500;
      res.end(
        JSON.stringify({
          error: { code: error?.code ?? "session_failed" },
        }),
      );
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.statusCode = 200;
    res.end(JSON.stringify({ port: session.port, secret: session.secret }));
  }

  async function startSession() {
    bridge ??= new AnimatorBridge({
      mcp,
      origin,
      startupTimeoutMs,
      toolTimeoutMs,
    });
    // The bridge replaces its previous child; that child's pending calls fail
    // and are never replayed against the new one.
    return bridge.start();
  }

  async function serveStatic(req, res, requestUrl) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.setHeader("Allow", "GET, HEAD");
      sendText(res, 405, "method not allowed");
      return;
    }
    const originHeader = req.headers.origin;
    if (originHeader !== undefined && originHeader !== origin) {
      sendText(res, 403, "forbidden");
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(requestUrl.pathname);
    } catch {
      sendText(res, 400, "bad request");
      return;
    }
    pathname = pathname === "" ? "/" : pathname;
    if (
      pathname.includes("\0") ||
      pathname.includes("\\") ||
      pathname.includes("//")
    ) {
      sendText(res, 400, "bad request");
      return;
    }
    const segments = pathname.split("/").filter((segment) => segment !== "");
    if (segments.some((segment) => segment === ".." || segment === ".")) {
      sendText(res, 400, "bad request");
      return;
    }
    if (segments.some((segment) => segment.startsWith("."))) {
      sendText(res, 404, "not found");
      return;
    }
    const relative = segments.join("/");
    const trailingSlash = pathname.endsWith("/");
    let target = path.join(distRoot, relative);
    if (relative === "" || trailingSlash) {
      target = path.join(target, "index.html");
    } else {
      const stat = await fsp.lstat(target).catch(() => null);
      if (stat?.isDirectory()) {
        res.statusCode = 301;
        res.setHeader("Location", `${requestUrl.pathname}/`);
        res.end();
        return;
      }
    }

    const type = STATIC_TYPES.get(path.extname(target).toLowerCase());
    if (!type) {
      sendText(res, 404, "not found");
      return;
    }

    const real = await fsp.realpath(target).catch(() => null);
    if (!real || (real !== distRoot && !real.startsWith(`${distRoot}${path.sep}`))) {
      sendText(res, 404, "not found");
      return;
    }
    const stat = await fsp.stat(real).catch(() => null);
    if (!stat?.isFile()) {
      sendText(res, 404, "not found");
      return;
    }

    res.setHeader("Content-Type", type);
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");

    if (type.startsWith("text/html")) {
      const html = await fsp.readFile(real, "utf8");
      const injected = injectLauncherMeta(html);
      const body = Buffer.from(injected, "utf8");
      res.setHeader("Content-Length", String(body.length));
      res.statusCode = 200;
      res.end(req.method === "HEAD" ? undefined : body);
      return;
    }

    res.setHeader("Content-Length", String(stat.size));
    res.statusCode = 200;
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    const stream = fs.createReadStream(real);
    stream.on("error", () => res.destroy());
    stream.pipe(res);
  }

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  server.on("clientError", (_error, socket) => {
    socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
  });

  const boundPort = portOf(server);
  origin = `http://127.0.0.1:${boundPort}`;
  const url = `${origin}/`;

  let ipcHandle = null;
  if (ipc) {
    const socketPath =
      options.ipcSocket ??
      launcherSocketPath({ root: identityRoot, startDir: LAUNCHER_DIR });
    try {
      ipcHandle = await listenIpc({
        socketPath,
        handler: (message) => handleIpc(message),
        onError: (error) =>
          logger?.(`animator launcher: ipc error: ${error?.message ?? error}`),
      });
    } catch (error) {
      await new Promise((resolve) => server.close(() => resolve()));
      throw error;
    }
  }

  async function handleIpc(message) {
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      throw launcherError("bad_request", "IPC message must be an object");
    }
    const op = message.op ?? "call";
    if (op === "ping") {
      return { pid: process.pid, url, bridge: bridge?.state ?? "idle" };
    }
    if (op === "call") {
      const tool = message.tool;
      if (typeof tool !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(tool)) {
        throw launcherError("invalid_argument", "tool must be a tool name");
      }
      const args = message.arguments ?? {};
      if (
        args === null ||
        typeof args !== "object" ||
        Array.isArray(args)
      ) {
        throw launcherError(
          "invalid_argument",
          "arguments must be a JSON object",
        );
      }
      if (!bridge || bridge.state !== "ready") {
        throw launcherError(
          "bridge_unavailable",
          "no animator bridge session is running",
        );
      }
      return { result: await bridge.callTool(tool, args) };
    }
    throw launcherError("invalid_argument", `unknown IPC op: ${String(op)}`);
  }

  return {
    url,
    origin,
    ipcSocket: ipcHandle?.path ?? null,
    bridgeState: () => bridge?.state ?? "idle",
    async close() {
      if (closing) return closing;
      closing = (async () => {
        await bridge?.stop();
        await ipcHandle?.close();
        await new Promise((resolve) => server.close(() => resolve()));
      })();
      return closing;
    },
  };
}

/**
 * Inject the launcher marker meta tag into an HTML document in memory.
 *
 * @param {string} html
 * @returns {string}
 */
export function injectLauncherMeta(html) {
  if (html.includes('name="avengine-animator-launcher"')) return html;
  // Append at the end of `head` so an existing charset declaration stays
  // first, then fall back to just after `head`, then to the document start.
  const closingHead = html.search(/<\/head\s*>/i);
  if (closingHead !== -1) {
    return `${html.slice(0, closingHead)}${LAUNCHER_META}${html.slice(closingHead)}`;
  }
  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (head) {
    const end = head.index + head[0].length;
    return `${html.slice(0, end)}${LAUNCHER_META}${html.slice(end)}`;
  }
  return `${LAUNCHER_META}${html}`;
}

function parseRequestUrl(req) {
  const raw = req.url ?? "";
  if (typeof raw !== "string" || !raw.startsWith("/")) return null;
  if (raw.includes("#")) return null;
  try {
    return new URL(raw, "http://127.0.0.1");
  } catch {
    return null;
  }
}

function hostMatches(req, port) {
  if (!port) return false;
  return req.headers.host === `127.0.0.1:${port}`;
}

function originMatches(req, origin) {
  const value = req.headers.origin;
  if (!origin || typeof value !== "string") return false;
  return value === origin;
}

function sendText(res, status, text) {
  res.statusCode = status;
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(text);
}
