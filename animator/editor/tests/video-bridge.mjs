// Focused harness for the bridge-only `animator_export_video` tool and its
// browser-side transfer jobs (src/bridge/video.ts + the client wiring in
// src/bridge/client.ts). The editor encoder is replaced by a mock that produces
// one deterministic byte pattern, so this test asserts the transfer protocol
// only: argument validation, ids, states, progress, chunk offsets and lengths,
// sha256, staleness, cancellation, timeout, the eight-job bound and the tool
// result envelope.
//
//   NODE_PATH=... CHROMIUM_PATH=... node tests/video-bridge.mjs [evidence-dir]
import { createServer } from "vite";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";

const { chromium } = createRequire(import.meta.url)("playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
// An explicit evidence dir is honoured; otherwise a fresh private directory is
// used, so no fixed machine path is ever assumed.
const out =
  process.argv[2] ??
  (await mkdtemp(join(tmpdir(), "animator-videobridge-evidence-")));
await mkdir(out, { recursive: true });

const PAYLOAD_BYTES = 500000;
// Synthetic absolute paths for the page: they look like real paths for the
// rejection and sanitization cases, but no machine-specific location is
// hardcoded and the browser context never touches the filesystem.
const SANDBOX_DIR = join(tmpdir(), `animator-videobridge-${randomUUID()}`);
const SANDBOX_PATH = join(SANDBOX_DIR, "out.webm");
const LEAK_PATH = join(SANDBOX_DIR, "leak", "clip.mp4");
const CHUNK_BYTES = 393216;

function payloadByte(index) {
  return (index * 31 + 7) & 0xff;
}

const server = await createServer({
  root,
  server: { host: "127.0.0.1", port: 0, open: false, hmr: false },
  logLevel: "error",
  plugins: [
    // This harness never samples: it only needs the bridge module graph, whose
    // session types pull the generated WASM package. Stub that package so the
    // protocol test needs no Cargo build and no reference checkout.
    {
      name: "video-bridge-wasm-stub",
      enforce: "pre",
      resolveId(source) {
        if (source.includes("crates/wasm/pkg/")) {
          return `\0video-bridge-wasm-stub:${source}`;
        }
        return null;
      },
      load(id) {
        if (!id.startsWith("\0video-bridge-wasm-stub:")) return null;
        if (id.includes("_bg.wasm")) {
          return 'export default "data:application/wasm;base64,";';
        }
        return [
          'export default async function init() { throw new Error("wasm stub is not used by tests/video-bridge.mjs"); }',
          "export class Animator {}",
        ].join("\n");
      },
    },
  ],
});
let browser;
let summary;
try {
  await server.listen();
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") pageErrors.push(message.text());
  });
  await page.route("**/video-bridge.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><body></body>",
    }),
  );
  await page.goto(server.resolvedUrls.local[0] + "video-bridge.html");

  summary = await page.evaluate(
    async ({ payloadBytes, chunkBytes, sandboxPath, leakPath }) => {
      const video = await import("/src/bridge/video.ts");
      const bridge = await import("/src/bridge/client.ts");

      const results = [];
      function pass(name, detail) {
        results.push({ name, status: "pass", detail: String(detail) });
      }
      function check(name, condition, detail) {
        if (!condition) throw Error(`${name}: ${detail}`);
      }
      async function run(name, body) {
        try {
          const detail = await body();
          pass(name, detail === undefined ? "ok" : detail);
        } catch (error) {
          results.push({
            name,
            status: "fail",
            detail: String(error?.message ?? error),
          });
        }
      }
      function keysOf(value) {
        return Object.keys(value).sort().join(",");
      }
      // The Rust bridge accepts exactly one of the four success shapes with no
      // extra keys, and exactly { ok: false, error: { code, message } } for a
      // failure. These helpers pin both on the wire.
      function expectSuccess(envelope, expected, label) {
        check(
          `${label} has no ok/revision`,
          !("ok" in envelope) && !("revision" in envelope),
          keysOf(envelope),
        );
        check(
          `${label} exact keys`,
          keysOf(envelope) === expected.slice().sort().join(","),
          keysOf(envelope),
        );
        return envelope;
      }
      function expectFailure(envelope, code, label) {
        check(`${label} is a failure`, envelope.ok === false, JSON.stringify(envelope));
        check(`${label} exact top keys`, keysOf(envelope) === "error,ok", keysOf(envelope));
        check(
          `${label} exact error keys`,
          keysOf(envelope.error) === "code,message",
          keysOf(envelope.error),
        );
        check(`${label} code`, envelope.error.code === code, envelope.error.code);
        check(
          `${label} code token`,
          /^[a-z][a-z0-9_]*$/.test(envelope.error.code),
          envelope.error.code,
        );
        check(
          `${label} message`,
          typeof envelope.error.message === "string" && envelope.error.message.length > 0,
          envelope.error.message,
        );
        return envelope;
      }
      async function waitFor(predicate, label) {
        for (let attempt = 0; attempt < 400; attempt += 1) {
          if (predicate()) return;
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        throw Error(`timed out waiting for ${label}`);
      }
      function hex(value) {
        const bytes =
          value instanceof Uint8Array ? value : new Uint8Array(value);
        let text = "";
        for (const byte of bytes) text += byte.toString(16).padStart(2, "0");
        return text;
      }
      function fromBase64(data) {
        const binary = atob(data);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) {
          bytes[index] = binary.charCodeAt(index);
        }
        return bytes;
      }
      function toBase64(bytes) {
        let binary = "";
        const step = 0x8000;
        for (let offset = 0; offset < bytes.length; offset += step) {
          binary += String.fromCharCode(...bytes.subarray(offset, offset + step));
        }
        return btoa(binary);
      }

      const payload = new Uint8Array(payloadBytes);
      for (let index = 0; index < payload.length; index += 1) {
        payload[index] = (index * 31 + 7) & 0xff;
      }
      const payloadSha = hex(
        await crypto.subtle.digest("SHA-256", payload.buffer),
      );
      const defaultOptions = {
        clip: null,
        skin: null,
        format: "webm",
        preset: "compact",
        background: "#101820",
        repeats: 1,
      };
      function optionsWith(patch) {
        return { ...defaultOptions, ...patch };
      }

      function fakeSession() {
        return { loaded: true, disposed: false, revision: 0 };
      }
      function makeJobTable(run, idleTimeoutMs) {
        const session = fakeSession();
        const table = new video.VideoJobTable({
          run,
          live: () => session,
          ...(idleTimeoutMs !== undefined ? { idleTimeoutMs } : {}),
        });
        return { table, session };
      }
      function envFor(table, session, present = true) {
        return { getSession: () => session, video: present ? table : null };
      }

      // A mock export that reports progress and resolves the exact payload.
      function okRunner(record = { progress: [], options: null }) {
        return async (options, signal, progress) => {
          record.options = options;
          progress(0.5);
          progress(0.2);
          record.progress.push(0.5);
          await new Promise((resolve) => setTimeout(resolve, 5));
          if (signal.aborted) throw DOMException("aborted", "AbortError");
          progress(1);
          return new Blob([payload], { type: "video/webm" });
        };
      }

      // ----------------------------------------------------------------
      // Argument validation
      // ----------------------------------------------------------------
      await run("rejects an arbitrary path argument", async () => {
        const { table, session } = makeJobTable(okRunner());
        const result = await video.executeVideoTool(
          envFor(table, session),
          { action: "begin", options: defaultOptions, path: sandboxPath },
        );
        expectFailure(result, "parse_error", "path argument");
        check("message", /unknown field path/.test(result.error.message), result.error.message);
        table.dispose();
        return result.error.message;
      });

      await run("rejects incomplete and out-of-range options", async () => {
        const { table, session } = makeJobTable(okRunner());
        const cases = [
          [{ ...defaultOptions, format: undefined }, "format is required"],
          [optionsWith({ format: "avi" }), "format must be mp4, webm, gif or webp"],
          [optionsWith({ preset: "huge" }), "preset must be compact, standard or high"],
          [optionsWith({ background: "red" }), "background must be #RRGGBB or transparent"],
          [optionsWith({ background: "transparent", format: "mp4" }), "mp4 does not support a transparent background"],
          [optionsWith({ repeats: 0 }), "repeats must be an integer 1..10"],
          [optionsWith({ repeats: 11 }), "repeats must be an integer 1..10"],
          [optionsWith({ repeats: 1.5 }), "repeats must be an integer 1..10"],
          [optionsWith({ maxBytes: 0 }), "maxBytes must be an integer 1..67108864"],
          [optionsWith({ maxBytes: 67108865 }), "maxBytes must be an integer 1..67108864"],
          [optionsWith({ clip: "" }), "clip must be 1..128 characters or null"],
          [optionsWith({ extra: 1 }), "unknown options field extra"],
        ];
        for (const [options, expected] of cases) {
          const result = await video.executeVideoTool(
            envFor(table, session),
            { action: "begin", options },
          );
          expectFailure(result, "parse_error", expected);
          check(
            `${expected} message`,
            result.error.message.includes(expected),
            result.error.message,
          );
        }
        check("no job started", table.activeId === null, table.activeId);
        table.dispose();
        return `${cases.length} rejected`;
      });

      await run("accepts null clip/skin, transparent gif and the byte ceiling", async () => {
        const { table, session } = makeJobTable(() =>
          Promise.resolve(new Blob([payload], { type: "image/gif" })),
        );
        const begin = await video.executeVideoTool(
          envFor(table, session),
          {
            action: "begin",
            options: optionsWith({
              clip: null,
              skin: null,
              format: "gif",
              background: "transparent",
              repeats: 10,
              maxBytes: 67108864,
            }),
          },
        );
        expectSuccess(begin, ["id", "state", "progress"], "begin");
        await waitFor(() => {
          const status = table.status(begin.id);
          return status.state === "ready";
        }, "gif job ready");
        table.dispose();
        return `id ${begin.id}`;
      });

      await run("rejects a malformed action, id and offset", async () => {
        const { table, session } = makeJobTable(okRunner());
        const cases = [
          [{ action: "start" }, "action must be begin, status, chunk or end"],
          [{ action: "status", id: "ABC" }, "id must be 32 lowercase hex characters"],
          [{ action: "status", id: "A".repeat(32) }, "id must be 32 lowercase hex characters"],
          [{ action: "chunk", id: "0".repeat(32), offset: -1 }, "offset must be an integer >= 0"],
          [{ action: "chunk", id: "0".repeat(32), offset: 1.5 }, "offset must be an integer >= 0"],
          [{ action: "end", id: "0".repeat(32), offset: 0 }, "unknown field offset"],
        ];
        for (const [args, expected] of cases) {
          const result = await video.executeVideoTool(envFor(table, session), args);
          expectFailure(result, "parse_error", expected);
          check(
            `${expected} message`,
            result.error.message.includes(expected),
            result.error.message,
          );
        }
        table.dispose();
        return `${cases.length} rejected`;
      });

      await run("fails closed without a session, document or exporter", async () => {
        const { table, session } = makeJobTable(okRunner());
        const noSession = await video.executeVideoTool(
          { getSession: () => null, video: table },
          { action: "begin", options: defaultOptions },
        );
        expectFailure(noSession, "not_loaded", "no session");
        const unloaded = { loaded: false, disposed: false, revision: 0 };
        const notLoaded = await video.executeVideoTool(
          { getSession: () => unloaded, video: table },
          { action: "begin", options: defaultOptions },
        );
        expectFailure(notLoaded, "not_loaded", "no document");
        const noVideo = await video.executeVideoTool(
          envFor(table, session, false),
          { action: "begin", options: defaultOptions },
        );
        expectFailure(noVideo, "invalid_argument", "no callback");
        table.dispose();
        return "not_loaded x2, invalid_argument";
      });

      await run("holds eight jobs, refuses the ninth and frees slots on end", async () => {
        const { table, session } = makeJobTable(() => new Promise(() => {}));
        const env = envFor(table, session);
        const ids = [];
        for (let index = 0; index < video.VIDEO_MAX_JOBS; index += 1) {
          const begin = await video.executeVideoTool(env, {
            action: "begin",
            options: defaultOptions,
          });
          expectSuccess(begin, ["id", "state", "progress"], `begin ${index}`);
          ids.push(begin.id);
        }
        check("eight distinct ids", new Set(ids).size === ids.length, ids.length);
        // One encoder at a time: only the first job owns the encoder slot.
        check("first job runs", table.activeId === ids[0], table.activeId);
        const ninth = await video.executeVideoTool(env, {
          action: "begin",
          options: defaultOptions,
        });
        expectFailure(ninth, "invalid_argument", "ninth job");
        check(
          "cap message",
          ninth.error.message.includes("8 unfinished video exports"),
          ninth.error.message,
        );
        const ended = await video.executeVideoTool(env, { action: "end", id: ids[0] });
        expectSuccess(ended, ["id", "state"], "queued head ended");
        check("next job runs", table.activeId === ids[1], table.activeId);
        const reused = await video.executeVideoTool(env, {
          action: "begin",
          options: defaultOptions,
        });
        expectSuccess(reused, ["id", "state", "progress"], "reuse after end");
        for (const id of [...ids.slice(1), reused.id]) {
          await video.executeVideoTool(env, { action: "end", id });
        }
        check("all slots free", table.activeId === null, table.activeId);
        table.dispose();
        return `${ids.length} jobs, ninth refused, slots released`;
      });

      await run("rejects a clip or skin the document does not have", async () => {
        const { table, session } = makeJobTable(okRunner());
        session.snapshot = () => ({
          revision: session.revision,
          document: {
            clips: [{ id: "walk" }, { id: "run" }],
            skins: [{ id: "default" }],
            default_skin: "default",
          },
        });
        const env = envFor(table, session);
        const unknownClip = await video.executeVideoTool(env, {
          action: "begin",
          options: optionsWith({ clip: "missing" }),
        });
        expectFailure(unknownClip, "unknown_clip", "unknown clip");
        const unknownSkin = await video.executeVideoTool(env, {
          action: "begin",
          options: optionsWith({ clip: "walk", skin: "nope" }),
        });
        expectFailure(unknownSkin, "unknown_skin", "unknown skin");
        check("no job for a refusal", table.activeId === null, table.activeId);
        const known = await video.executeVideoTool(env, {
          action: "begin",
          options: optionsWith({ clip: "walk", skin: "default" }),
        });
        expectSuccess(known, ["id", "state", "progress"], "known selection");
        table.dispose();
        return "unknown_clip, unknown_skin";
      });

      // ----------------------------------------------------------------
      // One job lifecycle: begin -> status -> chunk -> end
      // ----------------------------------------------------------------
      let assembled = null;
      let reported = null;
      await run("runs one bounded begin/status/chunk/end transfer", async () => {
        const record = { progress: [], options: null };
        const { table, session } = makeJobTable(okRunner(record));
        const env = envFor(table, session);
        const begin = await video.executeVideoTool(env, {
          action: "begin",
          options: defaultOptions,
        });
        expectSuccess(begin, ["id", "state", "progress"], "begin");
        check("begin running", begin.state === "running", begin.state);
        check("begin id", /^[0-9a-f]{32}$/.test(begin.id), begin.id);
        check("begin progress", begin.progress === 0, begin.progress);

        const second = await video.executeVideoTool(env, {
          action: "begin",
          options: defaultOptions,
        });
        expectSuccess(second, ["id", "progress", "state"], "second begin");
        check("distinct id", second.id !== begin.id, second.id);
        const secondEnded = await video.executeVideoTool(env, {
          action: "end",
          id: second.id,
        });
        expectSuccess(secondEnded, ["id", "state"], "second ended");

        const running = await video.executeVideoTool(env, {
          action: "status",
          id: begin.id,
        });
        expectSuccess(running, ["id", "progress", "state"], "running");
        check("progress bounded", running.progress >= 0 && running.progress <= 1, running.progress);

        await waitFor(() => {
          const status = table.status(begin.id);
          return status.state === "ready";
        }, "ready");
        const ready = await video.executeVideoTool(env, {
          action: "status",
          id: begin.id,
        });
        expectSuccess(ready, ["id", "mime", "sha256", "size", "state"], "ready");
        check("size", ready.size === payloadBytes, ready.size);
        check("mime", ready.mime === "video/webm", ready.mime);
        check("sha256", ready.sha256 === payloadSha, ready.sha256);
        check("options passed", record.options.format === "webm", record.options.format);
        check("progress reported", record.progress.length === 1, record.progress.length);
        reported = { size: ready.size, sha256: ready.sha256, mime: ready.mime, id: begin.id };

        const first = await video.executeVideoTool(env, {
          action: "chunk",
          id: begin.id,
          offset: 0,
        });
        expectSuccess(first, ["data", "id", "offset", "state"], "chunk");
        check("chunk state", first.state === "chunk", first.state);
        check("chunk offset", first.offset === 0, first.offset);
        check("chunk base64", /^[A-Za-z0-9+/]*={0,2}$/.test(first.data), "not base64");
        const firstBytes = fromBase64(first.data);
        check("chunk length", firstBytes.length === chunkBytes, firstBytes.length);

        const tailOffset = payloadBytes - 196608;
        const tail = await video.executeVideoTool(env, {
          action: "chunk",
          id: begin.id,
          offset: tailOffset,
        });
        expectSuccess(tail, ["data", "id", "offset", "state"], "tail");
        check("tail offset", tail.offset === tailOffset, tail.offset);
        const tailBytes = fromBase64(tail.data);
        check("tail length", tailBytes.length === 196608, tailBytes.length);
        check(
          "tail capped",
          tail.data.length <= Math.ceil(chunkBytes / 3) * 4,
          tail.data.length,
        );

        const over = await video.executeVideoTool(env, {
          action: "chunk",
          id: begin.id,
          offset: payloadBytes,
        });
        expectFailure(over, "invalid_argument", "offset beyond size");

        const parts = [];
        let offset = 0;
        while (offset < payloadBytes) {
          const chunk = await video.executeVideoTool(env, {
            action: "chunk",
            id: begin.id,
            offset,
          });
          expectSuccess(chunk, ["data", "id", "offset", "state"], "loop chunk");
          const bytes = fromBase64(chunk.data);
          check(
            "chunk expected length",
            bytes.length === Math.min(chunkBytes, payloadBytes - offset),
            `${offset}: ${bytes.length}`,
          );
          parts.push(bytes);
          offset += bytes.length;
        }
        const merged = new Uint8Array(payloadBytes);
        let cursor = 0;
        for (const part of parts) {
          merged.set(part, cursor);
          cursor += part.length;
        }
        check("byte count", cursor === payloadBytes, cursor);
        let mismatch = -1;
        for (let index = 0; index < payloadBytes; index += 1) {
          if (merged[index] !== payload[index]) {
            mismatch = index;
            break;
          }
        }
        check("bytes identical", mismatch === -1, `mismatch at ${mismatch}`);
        assembled = toBase64(merged);

        const ended = await video.executeVideoTool(env, {
          action: "end",
          id: begin.id,
        });
        expectSuccess(ended, ["id", "state"], "ended");
        check("slot free", table.activeId === null, table.activeId);
        const after = await video.executeVideoTool(env, {
          action: "status",
          id: begin.id,
        });
        expectFailure(after, "unknown_id", "unknown after end");
        const reuse = await video.executeVideoTool(env, {
          action: "begin",
          options: optionsWith({ format: "mp4" }),
        });
        expectSuccess(reuse, ["id", "state", "progress"], "reuse");
        check("fresh id", reuse.id !== begin.id, reuse.id);
        table.dispose();
        return `${parts.length} chunks, ${payloadBytes} bytes, sha256 ${payloadSha}`;
      });

      // ----------------------------------------------------------------
      // Staleness, cancellation, timeout, wrong format, sanitized error
      // ----------------------------------------------------------------
      await run("cancels a running job when the document changes", async () => {
        let aborted = false;
        const { table, session } = makeJobTable((options, signal) => {
          signal.addEventListener("abort", () => {
            aborted = true;
          });
          return new Promise(() => {});
        });
        const env = envFor(table, session);
        const begin = await video.executeVideoTool(env, {
          action: "begin",
          options: defaultOptions,
        });
        expectSuccess(begin, ["id", "state", "progress"], "begin");
        await waitFor(() => table.activeId !== null, "job registered");
        session.revision = 1;
        const status = await video.executeVideoTool(env, {
          action: "status",
          id: begin.id,
        });
        expectFailure(status, "stale_document", "stale document");
        check("export aborted", aborted === true, aborted);
        session.revision = 0;
        table.dispose();
        return "stale_document + abort";
      });

      await run("cancels on end, disconnect and inactivity", async () => {
        // end while running
        {
          let aborted = false;
          const { table, session } = makeJobTable((options, signal) => {
            signal.addEventListener("abort", () => {
              aborted = true;
            });
            return new Promise(() => {});
          });
          const env = envFor(table, session);
          const begin = await video.executeVideoTool(env, { action: "begin", options: defaultOptions });
          expectSuccess(begin, ["id", "state", "progress"], "begin");
          const ended = await video.executeVideoTool(env, { action: "end", id: begin.id });
          expectSuccess(ended, ["id", "state"], "ended");
          check("aborted on end", aborted === true, aborted);
          table.dispose();
        }
        // dispose (disconnect/unmount) while running
        {
          let aborted = false;
          const { table, session } = makeJobTable((options, signal) => {
            signal.addEventListener("abort", () => {
              aborted = true;
            });
            return new Promise(() => {});
          });
          const env = envFor(table, session);
          const begin = await video.executeVideoTool(env, { action: "begin", options: defaultOptions });
          expectSuccess(begin, ["id", "state", "progress"], "begin");
          table.dispose();
          check("aborted on dispose", aborted === true, aborted);
          const after = await video.executeVideoTool(env, { action: "status", id: begin.id });
          expectFailure(after, "unknown_id", "unknown after dispose");
        }
        // inactivity
        {
          let aborted = false;
          const { table, session } = makeJobTable(
            (options, signal) => {
              signal.addEventListener("abort", () => {
                aborted = true;
              });
              return new Promise(() => {});
            },
            40,
          );
          const env = envFor(table, session);
          const begin = await video.executeVideoTool(env, { action: "begin", options: defaultOptions });
          expectSuccess(begin, ["id", "state", "progress"], "begin");
          await new Promise((resolve) => setTimeout(resolve, 120));
          const status = await video.executeVideoTool(env, { action: "status", id: begin.id });
          expectFailure(status, "timeout", "timeout");
          check("aborted on timeout", aborted === true, aborted);
          table.dispose();
        }
        return "end, dispose, timeout";
      });

      await run("rejects a wrong container format", async () => {
        const { table, session } = makeJobTable(() =>
          Promise.resolve(new Blob([payload], { type: "image/gif" })),
        );
        const env = envFor(table, session);
        const begin = await video.executeVideoTool(env, { action: "begin", options: defaultOptions });
        await waitFor(() => table.status(begin.id).ok === false, "wrong_format");
        const status = table.status(begin.id);
        expectFailure(status, "wrong_format", "wrong_format");
        table.dispose();
        return status.error.message;
      });

      await run("sanitizes and bounds an encoder error", async () => {
        // A synthetic absolute path with a random leaf: the sanitizer must drop
        // the whole path, so neither the leaf token nor any other path-shaped
        // fragment may survive in the agent-facing message.
        const { table, session } = makeJobTable(() =>
          Promise.reject(
            Error(`cannot open ${leakPath}\nexport failed: 1/2 frames`),
          ),
        );
        const env = envFor(table, session);
        const begin = await video.executeVideoTool(env, { action: "begin", options: defaultOptions });
        await waitFor(() => table.status(begin.id).ok === false, "export failure");
        const status = table.status(begin.id);
        expectFailure(status, "export_failed", "export_failed");
        const message = status.error.message;
        check("no absolute path", !message.includes(leakPath), message);
        check("no path-shaped token", !/\/[^\s]*\/[^\s]*/.test(message), message);
        check("path replaced", message.includes("<path>"), message);
        check("kept the useful tail", message.includes("export failed"), message);
        check("no control characters", !/[\u0000-\u001f]/.test(message), message);
        check("bounded", message.length <= 200, message.length);
        table.dispose();
        return message;
      });

      // ----------------------------------------------------------------
      // Client wiring over a fake WebSocket (no live MCP, no launcher)
      // ----------------------------------------------------------------
      await run("exposes one bridge-only tool over the wire", async () => {
        class FakeSocket {
          constructor() {
            this.readyState = 0;
            this.sent = [];
            this.closed = null;
          }
          send(data) {
            this.sent.push(data);
          }
          close(code, reason) {
            this.readyState = 3;
            this.closed = { code, reason };
            if (this.onclose) this.onclose({ code, reason });
          }
          open() {
            this.readyState = 1;
            if (this.onopen) this.onopen();
          }
          receive(message) {
            if (this.onmessage) this.onmessage({ data: JSON.stringify(message) });
          }
        }
        const socket = new FakeSocket();
        const session = fakeSession();
        const client = new bridge.BrowserMcpBridgeClient({
          port: 47431,
          secret: "s".repeat(20),
          getSession: () => session,
          onVideoExport: okRunner(),
          createWebSocket: () => socket,
        });
        const connecting = client.connect();
        socket.open();
        socket.receive({
          type: "bridge_auth_ok",
          protocol: bridge.BRIDGE_PROTOCOL,
        });
        await connecting;

        const toolResults = () =>
          socket.sent
            .map((data) => JSON.parse(data))
            .filter((message) => message.type === "tool_result");
        function toolText(message) {
          const result = message.result;
          check("text item", result.content.length === 1 && result.content[0].type === "text", JSON.stringify(result.content.length));
          return { envelope: JSON.parse(result.content[0].text), isError: result.isError };
        }
        async function call(id, args) {
          const before = toolResults().length;
          socket.receive({
            type: "tool_request",
            id,
            name: "animator_export_video",
            arguments: args,
          });
          await waitFor(() => toolResults().length > before, `tool result ${id}`);
          const message = toolResults()[toolResults().length - 1];
          check("tool id echoed", message.id === id, message.id);
          return toolText(message);
        }

        const begin = await call("call-1", { action: "begin", options: defaultOptions });
        expectSuccess(begin.envelope, ["id", "state", "progress"], "wire begin");
        check("begin envelope", begin.envelope.state === "running", begin.envelope.state);
        check("begin not an error", begin.isError === false, begin.isError);
        check("begin id", /^[0-9a-f]{32}$/.test(begin.envelope.id), begin.envelope.id);

        const bad = await call("call-2", {
          action: "begin",
          options: defaultOptions,
          output: sandboxPath,
        });
        check("bad is an error", bad.isError === true, bad.isError);
        expectFailure(bad.envelope, "parse_error", "wire parse error");

        await waitFor(() => {
          const status = toolResults();
          return status.length >= 2;
        }, "first results");
        let readyEnvelope = null;
        for (let attempt = 0; attempt < 100; attempt += 1) {
          const status = await call(`poll-${attempt}`, {
            action: "status",
            id: begin.envelope.id,
          });
          check("status is not an error", status.isError === false, JSON.stringify(status));
          if (status.envelope.state === "running") {
            expectSuccess(status.envelope, ["id", "progress", "state"], "wire running");
          }
          if (status.envelope.state === "ready") {
            readyEnvelope = status.envelope;
            break;
          }
          check("running envelope", status.envelope.state === "running", status.envelope.state);
          check(
            "progress bounded",
            status.envelope.progress >= 0 && status.envelope.progress <= 1,
            status.envelope.progress,
          );
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        check("reached ready", readyEnvelope !== null, "never ready");
        expectSuccess(readyEnvelope, ["id", "mime", "sha256", "size", "state"], "wire ready");
        check("ready size", readyEnvelope.size === payloadBytes, readyEnvelope.size);
        check("ready sha256", readyEnvelope.sha256 === payloadSha, readyEnvelope.sha256);
        check("ready mime", readyEnvelope.mime === "video/webm", readyEnvelope.mime);

        const chunk = await call("call-4", {
          action: "chunk",
          id: begin.envelope.id,
          offset: 0,
        });
        expectSuccess(chunk.envelope, ["data", "id", "offset", "state"], "wire chunk");
        check("chunk envelope", chunk.envelope.state === "chunk", chunk.envelope.state);
        check("chunk is not an error", chunk.isError === false, chunk.isError);
        check("chunk offset", chunk.envelope.offset === 0, chunk.envelope.offset);
        const wireBytes = fromBase64(chunk.envelope.data);
        check(
          "wire chunk length",
          wireBytes.length === Math.min(chunkBytes, payloadBytes),
          wireBytes.length,
        );
        check(
          "wire chunk is capped",
          chunk.envelope.data.length <= Math.ceil(chunkBytes / 3) * 4,
          chunk.envelope.data.length,
        );

        const ended = await call("call-5", { action: "end", id: begin.envelope.id });
        expectSuccess(ended.envelope, ["id", "state"], "wire end");
        check("end is not an error", ended.isError === false, ended.isError);
        await client.close();
        check("socket closed", socket.readyState === 3, socket.readyState);
        return `tools ${toolResults().length}, keys ${bridge.TOOL_NAMES.join(",")}`;
      });

      await run("cancels a running job when the bridge closes", async () => {
        class FakeSocket {
          constructor() {
            this.readyState = 0;
            this.sent = [];
          }
          send(data) {
            this.sent.push(data);
          }
          close(code, reason) {
            this.readyState = 3;
            if (this.onclose) this.onclose({ code, reason });
          }
          open() {
            this.readyState = 1;
            if (this.onopen) this.onopen();
          }
          receive(message) {
            if (this.onmessage) this.onmessage({ data: JSON.stringify(message) });
          }
        }
        let aborted = false;
        const socket = new FakeSocket();
        const session = fakeSession();
        const client = new bridge.BrowserMcpBridgeClient({
          port: 47432,
          secret: "t".repeat(20),
          getSession: () => session,
          onVideoExport: (options, signal) => {
            signal.addEventListener("abort", () => {
              aborted = true;
            });
            return new Promise(() => {});
          },
          createWebSocket: () => socket,
        });
        const connecting = client.connect();
        socket.open();
        socket.receive({ type: "bridge_auth_ok", protocol: bridge.BRIDGE_PROTOCOL });
        await connecting;
        socket.receive({
          type: "tool_request",
          id: "close-1",
          name: "animator_export_video",
          arguments: { action: "begin", options: defaultOptions },
        });
        await waitFor(
          () => socket.sent.some((data) => JSON.parse(data).type === "tool_result"),
          "begin result",
        );
        await client.close();
        check("aborted on close", aborted === true, aborted);
        return "aborted on close";
      });

      return { results, assembled, reported, payloadSha };
    },
    { payloadBytes: PAYLOAD_BYTES, chunkBytes: CHUNK_BYTES, sandboxPath: SANDBOX_PATH, leakPath: LEAK_PATH },
  );

  if (pageErrors.length) throw Error(pageErrors.join("; "));

  const failures = summary.results.filter((entry) => entry.status === "fail");
  for (const entry of summary.results) {
    console.log(`${entry.status.toUpperCase()} ${entry.name}: ${entry.detail}`);
  }
  if (failures.length) {
    throw Error(`${failures.length} case(s) failed: ${failures.map((entry) => entry.name).join(", ")}`);
  }

  // Independent node-side byte and digest check of the assembled transfer.
  if (summary.assembled === null || summary.reported === null) {
    throw Error("transfer bytes were not produced");
  }
  const bytes = Buffer.from(summary.assembled, "base64");
  const expected = Buffer.alloc(PAYLOAD_BYTES);
  for (let index = 0; index < PAYLOAD_BYTES; index += 1) {
    expected[index] = payloadByte(index);
  }
  if (!bytes.equals(expected)) throw Error("assembled bytes differ from the payload");
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== summary.reported.sha256) {
    throw Error(`node sha256 ${digest} != reported ${summary.reported.sha256}`);
  }
  if (summary.payloadSha !== digest) throw Error("page sha256 mismatch");
  if (summary.reported.size !== bytes.length) {
    throw Error(`reported size ${summary.reported.size} != ${bytes.length}`);
  }
  console.log(
    `PASS bytes: ${bytes.length} raw, sha256 ${digest}, mime ${summary.reported.mime}`,
  );

  await writeFile(
    join(out, "transfer.json"),
    JSON.stringify(
      {
        cases: summary.results,
        bytes: bytes.length,
        sha256: digest,
        mime: summary.reported.mime,
        chunkBytes: CHUNK_BYTES,
      },
      null,
      2,
    ),
  );
  console.log(`PASS all ${summary.results.length} bridge video cases`);
} finally {
  await browser?.close();
  await server.close();
}
