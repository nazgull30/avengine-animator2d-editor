// Local animator launcher.
//
// `startAnimator` serves a built editor distribution on a loopback HTTP origin.
// The agent-facing MCP session is the separate stdio server in `animator/mcp`,
// so this process owns no document store, no WebSocket transport and no
// private session material. Nothing is served over the network beyond
// 127.0.0.1, there is no CORS and nothing is cached.

import fsp from "node:fs/promises";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

/** Marker meta tag injected into launcher-served HTML, in memory only. */
export const LAUNCHER_META =
  '<meta name="avengine-animator-launcher" content="1">';

/**
 * Marker a GitHub Pages build writes beside its output. The launcher serves a
 * server-root bundle only: a Pages bundle uses a relative base, so every asset
 * URL would resolve differently under the launcher origin.
 */
export const PAGES_MARKER = ".nojekyll";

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

function launcherError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * Start the local animator launcher.
 *
 * @param {{
 *   distDir: string,
 *   port?: number,
 *   host?: string,
 *   logger?: (line: string) => void,
 * }} options
 * @returns {Promise<{
 *   url: string,
 *   origin: string,
 *   close: () => Promise<void>,
 * }>}
 */
export async function startAnimator(options) {
  const {
    distDir,
    port = 0,
    host = "127.0.0.1",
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

  return {
    url,
    origin,
    async close() {
      if (closing) return closing;
      closing = new Promise((resolve) => server.close(() => resolve()));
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

function sendText(res, status, text) {
  res.statusCode = status;
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(text);
}
