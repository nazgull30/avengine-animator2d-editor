// Tests for the bounded video download path of the agent CLI.
//
//   node --test animator/launcher/export.test.mjs
//
// Every test drives the real CLI process against a real private IPC socket, so
// the transport, its frame cap and the exit codes are exercised for real. The
// encoder is not: the fake launcher serves synthetic bytes through the same
// begin/status/chunk/end protocol, which keeps the payload bounded and the test
// free of a browser, a build or a Cargo target.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  EXPORT_CHUNK_BYTES,
  EXPORT_MAX_BYTES,
  EXPORT_TOOL,
  MAX_BATCH_CLIPS,
  PNG_MAX_BASE64_CHARS,
  PNG_TOOLS,
  batchOutputPaths,
  exportClipsToFiles,
  exportVideoToFile,
  isPngTool,
  parseBatchVideoOptions,
  parseVideoOptions,
  pngFromToolResult,
  pngOutPath,
  writePngToFile,
} from "./export.mjs";
import {
  IPC_MAX_MESSAGE_BYTES,
  IPC_MAX_REPLY_BYTES,
  IPC_MAX_REQUEST_BYTES,
  IPC_REQUEST_OVERHEAD_BYTES,
  listenIpc,
  requestIpc,
} from "./ipc.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CALL_CLI = path.join(HERE, "call.mjs");

const ID = "0123456789abcdef0123456789abcdef";

/** One video options object with every required field explicit. */
function options(overrides = {}) {
  return {
    clip: "orbit",
    skin: null,
    format: "mp4",
    preset: "compact",
    background: "#101418",
    repeats: 1,
    ...overrides,
  };
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

/**
 * A fake launcher that speaks the export protocol over the real IPC socket.
 *
 * `overrides` may patch any step's envelope; every call is recorded so a test
 * can assert the CLI ended the transfer and kept its bounds.
 */
async function startFakeExport(t, { bytes, overrides = {} } = {}) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "avengine-export-"));
  const socketPath = path.join(root, "l.sock");
  const calls = [];
  let ended = false;
  const payload = bytes ?? crypto.randomBytes(EXPORT_CHUNK_BYTES + 1_000);
  const state = {
    payload,
    size: payload.length,
    digest: sha256(payload),
    statusPolls: 0,
  };

  const envelope = (value) =>
    JSON.stringify({ ok: true, ...value });
  // The launcher IPC reply is {ok, result: <MCP tools/call result>}.
  const reply = (text, isError = false) => ({
    result: {
      ...(isError ? { isError: true } : {}),
      content: [{ type: "text", text }],
    },
  });

  const instances = [];
  const instance = await listenIpc({
    socketPath,
    handler: (message) => {
      calls.push(message);
      const args = message?.arguments ?? {};
      if (args.action === "status") state.statusPolls += 1;
      const step = overrides[args.action];
      if (typeof step === "function") {
        const patched = step({ args, state, calls, ended });
        if (patched !== undefined) return patched;
      }
      if (args.action === "begin") {
        instances.push(args.options);
        state.format = args.options?.format ?? "mp4";
        return reply(
          envelope({ id: ID, state: "running", progress: 0 }),
        );
      }
      if (args.action === "status") {
        const ready = state.statusPolls >= (overrides.pollDelay ?? 1);
        const text = ready
          ? envelope({
              id: ID,
              state: "ready",
              size: state.size,
              sha256: state.digest,
              mime: MIME[overrides.mimeFormat ?? state.format],
            })
          : envelope({ id: ID, state: "running", progress: 0.5 });
        return reply(text);
      }
      if (args.action === "chunk") {
        const offset = args.offset;
        const length = Math.min(EXPORT_CHUNK_BYTES, state.size - offset);
        const data = state.payload.subarray(offset, offset + length).toString("base64");
        return reply(
          envelope({ id: ID, state: "chunk", offset, data }),
        );
      }
      if (args.action === "end") {
        ended = true;
        return reply(envelope({ id: ID, state: "ended" }));
      }
      return reply(
        JSON.stringify({
          ok: false,
          error: { code: "invalid_argument", message: "unknown action" },
        }),
        true,
      );
    },
  });
  t.after(async () => {
    await instance.close();
    await fsp.rm(root, { recursive: true, force: true });
  });
  return { root, socketPath, calls, state, isEnded: () => ended, instances };
}

const MIME = {
  mp4: "video/mp4",
  webm: "video/webm",
  gif: "image/gif",
  webp: "image/webp",
};

function toolResult(text, isError = false) {
  return {
    result: {
      ...(isError ? { isError: true } : {}),
      content: [{ type: "text", text }],
    },
  };
}

function runCli(args, { socketPath, stdin = "" } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CALL_CLI, ...args], {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        ...(socketPath ? { AVENGINE_ANIMATOR_LAUNCHER_SOCKET: socketPath } : {}),
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("exit", (code) => resolve({ code, stdout, stderr }));
    // A large stdin write can race a child that already refused its input.
    child.stdin.on("error", () => {});
    child.stdin.end(stdin);
  });
}

/** Read the temp files a failed run may have left next to the output. */
async function leftovers(directory) {
  const names = await fsp.readdir(directory);
  return names.filter((name) => name.endsWith(".part"));
}

test("a complete export writes verified bytes and prints a receipt", async (t) => {
  const fake = await startFakeExport(t);
  const out = path.join(fake.root, "clip.mp4");
  const result = await runCli(
    [EXPORT_TOOL, JSON.stringify(options()), "--out", out],
    { socketPath: fake.socketPath },
  );

  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, "");
  const receipt = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(receipt).sort(), [
    "bytes",
    "format",
    "mime",
    "ok",
    "path",
    "preset",
    "sha256",
  ]);
  assert.equal(receipt.ok, true);
  assert.equal(receipt.path, out);
  assert.equal(receipt.bytes, fake.state.size);
  assert.equal(receipt.sha256, fake.state.digest);
  assert.equal(receipt.mime, "video/mp4");

  const written = await fsp.readFile(out);
  assert.equal(written.length, fake.state.size);
  assert.equal(sha256(written), fake.state.digest);
  assert.deepEqual(await leftovers(fake.root), []);
  assert.equal(fake.isEnded(), true);

  // The CLI sends the exact protocol actions, in order, and the options once.
  const actions = fake.calls.map((call) => call.arguments.action);
  assert.equal(actions[0], "begin");
  assert.equal(actions.at(-1), "end");
  assert.equal(actions.filter((action) => action === "status").length >= 1, true);
  const chunks = fake.calls.filter((call) => call.arguments.action === "chunk");
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].arguments.offset, 0);
  assert.equal(chunks[1].arguments.offset, EXPORT_CHUNK_BYTES);
  assert.deepEqual(fake.instances[0], options());
  // Nothing but the receipt reached stdout: no chunk ever leaks to the model.
  assert.ok(!result.stdout.includes('"data"'));
  assert.ok(!result.stdout.includes(fake.state.payload.toString("base64").slice(0, 32)));
});

test("a WebP export keeps transparency and reports image/webp", async (t) => {
  const fake = await startFakeExport(t);
  const out = path.join(fake.root, "clip.webp");
  const webpOptions = options({ format: "webp", background: "transparent" });
  const result = await runCli(
    [EXPORT_TOOL, JSON.stringify(webpOptions), "--out", out],
    { socketPath: fake.socketPath },
  );

  assert.equal(result.code, 0, result.stderr);
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.format, "webp");
  assert.equal(receipt.mime, "image/webp");
  assert.equal(receipt.bytes, fake.state.size);
  assert.deepEqual(fake.instances[0], webpOptions);
  const written = await fsp.readFile(out);
  assert.equal(sha256(written), fake.state.digest);
  assert.deepEqual(await leftovers(fake.root), []);
  assert.equal(fake.isEnded(), true);
});

test("an animated WebP with a video mime is refused", async (t) => {
  const fake = await startFakeExport(t, { overrides: { mimeFormat: "webm" } });
  const out = path.join(fake.root, "clip.webp");
  const result = await runCli(
    [EXPORT_TOOL, JSON.stringify(options({ format: "webp" })), "--out", out],
    { socketPath: fake.socketPath },
  );

  assert.equal(result.code, 1, result.stderr);
  assert.match(result.stderr, /does not match webp/);
  assert.equal(result.stdout, "");
  await assert.rejects(() => fsp.stat(out), /ENOENT/);
  assert.deepEqual(await leftovers(fake.root), []);
  assert.equal(fake.isEnded(), true);
});

test("an existing output is refused without --force and kept intact", async (t) => {
  const fake = await startFakeExport(t);
  const out = path.join(fake.root, "clip.mp4");
  await fsp.writeFile(out, "previous export\n");

  const refused = await runCli(
    [EXPORT_TOOL, JSON.stringify(options()), "--out", out],
    { socketPath: fake.socketPath },
  );
  assert.equal(refused.code, 2);
  assert.match(refused.stderr, /already exists/);
  assert.equal(refused.stdout, "");
  assert.equal(fake.calls.length, 0);
  assert.equal(await fsp.readFile(out, "utf8"), "previous export\n");

  const replaced = await runCli(
    [EXPORT_TOOL, JSON.stringify(options()), "--out", out, "--force"],
    { socketPath: fake.socketPath },
  );
  assert.equal(replaced.code, 0, replaced.stderr);
  const written = await fsp.readFile(out);
  assert.equal(sha256(written), fake.state.digest);
});

test("a checksum mismatch fails and preserves the previous output", async (t) => {
  const fake = await startFakeExport(t, {
    overrides: {
      status: ({ state, args }) =>
        state.statusPolls >= 1
          ? toolResult(
              JSON.stringify({
                ok: true,
                id: ID,
                state: "ready",
                size: state.size,
                sha256: "0".repeat(64),
                mime: "video/mp4",
              }),
            )
          : undefined,
    },
  });
  const out = path.join(fake.root, "clip.mp4");
  await fsp.writeFile(out, "previous export\n");

  const result = await runCli(
    [EXPORT_TOOL, JSON.stringify(options()), "--out", out, "--force"],
    { socketPath: fake.socketPath },
  );
  assert.equal(result.code, 1);
  assert.match(result.stderr, /checksum_mismatch|does not match/);
  assert.equal(await fsp.readFile(out, "utf8"), "previous export\n");
  assert.deepEqual(await leftovers(fake.root), []);
  assert.equal(fake.isEnded(), true);
});

test("transfer bounds are enforced and the transfer is ended", async (t) => {
  const cases = [
    {
      name: "offset",
      overrides: {
        chunk: ({ args }) =>
          toolResult(
            JSON.stringify({
              ok: true,
              id: ID,
              state: "chunk",
              offset: args.offset + 1,
              data: Buffer.alloc(4).toString("base64"),
            }),
          ),
      },
      match: /offset/,
    },
    {
      name: "length",
      overrides: {
        chunk: () =>
          toolResult(
            JSON.stringify({
              ok: true,
              id: ID,
              state: "chunk",
              offset: 0,
              data: Buffer.alloc(8).toString("base64"),
            }),
          ),
      },
      match: /bytes, expected/,
    },
    {
      name: "base64",
      overrides: {
        chunk: () =>
          toolResult(
            JSON.stringify({
              ok: true,
              id: ID,
              state: "chunk",
              offset: 0,
              data: "not base64!",
            }),
          ),
      },
      match: /base64/,
    },
    {
      name: "mime",
      overrides: {
        mimeFormat: "webm",
      },
      match: /mime/,
    },
    {
      name: "status without an id",
      overrides: {
        status: ({ state }) =>
          toolResult(
            JSON.stringify({
              ok: true,
              state: "ready",
              size: state.size,
              sha256: state.digest,
              mime: "video/mp4",
            }),
          ),
      },
      match: /carries no export id/,
    },
    {
      name: "status for another id",
      overrides: {
        status: ({ state }) =>
          toolResult(
            JSON.stringify({
              ok: true,
              id: "ffffffffffffffffffffffffffffffff",
              state: "ready",
              size: state.size,
              sha256: state.digest,
              mime: "video/mp4",
            }),
          ),
      },
      match: /different export id/,
    },
    {
      name: "chunk without an id",
      overrides: {
        chunk: ({ args }) =>
          toolResult(
            JSON.stringify({
              ok: true,
              state: "chunk",
              offset: args.offset,
              data: Buffer.alloc(EXPORT_CHUNK_BYTES).toString("base64"),
            }),
          ),
      },
      match: /carries no export id/,
    },
    {
      name: "chunk for another id",
      overrides: {
        chunk: ({ args }) =>
          toolResult(
            JSON.stringify({
              ok: true,
              id: "ffffffffffffffffffffffffffffffff",
              state: "chunk",
              offset: args.offset,
              data: Buffer.alloc(EXPORT_CHUNK_BYTES).toString("base64"),
            }),
          ),
      },
      match: /different export id/,
    },
    {
      name: "size",
      overrides: {
        status: ({ state }) =>
          toolResult(
            JSON.stringify({
              ok: true,
              id: ID,
              state: "ready",
              size: EXPORT_MAX_BYTES + 1,
              sha256: state.digest,
              mime: "video/mp4",
            }),
          ),
      },
      match: /size/,
    },
    {
      name: "maxBytes",
      overrides: {
        status: ({ state }) =>
          toolResult(
            JSON.stringify({
              ok: true,
              id: ID,
              state: "ready",
              size: state.size,
              sha256: state.digest,
              mime: "video/mp4",
            }),
          ),
      },
      maxBytes: 1_024,
      match: /maxBytes/,
    },
  ];

  for (const entry of cases) {
    await t.test(entry.name, async (t2) => {
      const fake = await startFakeExport(t2, { overrides: entry.overrides });
      const out = path.join(fake.root, "clip.mp4");
      const result = await runCli(
        [
          EXPORT_TOOL,
          JSON.stringify(options(entry.maxBytes ? { maxBytes: entry.maxBytes } : {})),
          "--out",
          out,
        ],
        { socketPath: fake.socketPath },
      );
      assert.equal(result.code, 1, result.stderr);
      assert.match(result.stderr, entry.match);
      assert.equal(result.stdout, "");
      await assert.rejects(() => fsp.stat(out), /ENOENT/);
      assert.deepEqual(await leftovers(fake.root), []);
      assert.equal(fake.isEnded(), true);
    });
  }
});

test("an encode failure surfaces as a tool error without payload bytes", async (t) => {
  const fake = await startFakeExport(t, {
    overrides: {
      begin: () =>
        toolResult(
          JSON.stringify({
            ok: false,
            error: {
              code: "unsupported_environment",
              message: "no WebCodecs VideoEncoder in this browser",
            },
          }),
          true,
        ),
    },
  });
  const out = path.join(fake.root, "clip.mp4");
  const result = await runCli(
    [EXPORT_TOOL, JSON.stringify(options()), "--out", out],
    { socketPath: fake.socketPath },
  );
  assert.equal(result.code, 1);
  assert.match(result.stderr, /unsupported_environment/);
  assert.equal(result.stdout, "");
  await assert.rejects(() => fsp.stat(out), /ENOENT/);
});

test("the CLI polls status with backoff before chunking", async (t) => {
  const fake = await startFakeExport(t, { overrides: { pollDelay: 3 } });
  const out = path.join(fake.root, "clip.webm");
  const result = await runCli(
    [
      EXPORT_TOOL,
      JSON.stringify(options({ format: "webm", preset: "high" })),
      "--out",
      out,
    ],
    { socketPath: fake.socketPath },
  );
  assert.equal(result.code, 0, result.stderr);
  assert.equal(fake.state.statusPolls, 3);
  assert.equal(JSON.parse(result.stdout).mime, "video/webm");
});

test("usage errors never reach the transport and never print bytes", async (t) => {
  const fake = await startFakeExport(t);

  const noOut = await runCli([EXPORT_TOOL, JSON.stringify(options())], {
    socketPath: fake.socketPath,
  });
  assert.equal(noOut.code, 2);
  assert.match(noOut.stderr, /--out/);
  assert.equal(noOut.stdout, "");

  const transparentMp4 = await runCli(
    [
      EXPORT_TOOL,
      JSON.stringify(options({ background: "transparent" })),
      "--out",
      path.join(fake.root, "t.mp4"),
    ],
    { socketPath: fake.socketPath },
  );
  assert.equal(transparentMp4.code, 2);
  assert.match(transparentMp4.stderr, /transparent/);

  const action = await runCli(
    [EXPORT_TOOL, JSON.stringify({ action: "begin", options: options() }), "--out", path.join(fake.root, "a.mp4")],
    { socketPath: fake.socketPath },
  );
  assert.equal(action.code, 2);
  assert.match(action.stderr, /unknown video option: action/);

  const forceOnly = await runCli(["animator_inspect", "{}", "--force"], {
    socketPath: fake.socketPath,
  });
  assert.equal(forceOnly.code, 2);
  assert.match(forceOnly.stderr, /only apply to/);

  assert.equal(fake.calls.length, 0);
  assert.equal(fake.isEnded(), false);
});

test("a missing output directory fails before any transfer", async (t) => {
  const fake = await startFakeExport(t);
  const out = path.join(fake.root, "missing", "clip.mp4");
  const result = await runCli(
    [EXPORT_TOOL, JSON.stringify(options()), "--out", out],
    { socketPath: fake.socketPath },
  );
  assert.equal(result.code, 2);
  assert.match(result.stderr, /output directory does not exist/);
  assert.equal(fake.calls.length, 0);
});

test("a stalled encode times out, ends the transfer and writes nothing", async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "avengine-export-timeout-"));
  t.after(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });
  const out = path.join(root, "clip.mp4");
  const actions = [];
  let ended = false;
  const text = (value) =>
    JSON.stringify({ ok: true, ...value });
  const call = async (args) => {
    actions.push(args.action);
    if (args.action === "begin") {
      return text({ id: ID, state: "running", progress: 0 });
    }
    if (args.action === "status") {
      return text({ id: ID, state: "running", progress: 0.5 });
    }
    if (args.action === "end") {
      ended = true;
      return text({ id: ID, state: "ended" });
    }
    throw new Error(`unexpected ${args.action}`);
  };

  let clock = 0;
  await assert.rejects(
    () =>
      exportVideoToFile({
        call,
        options: parseVideoOptions(options()),
        outPath: out,
        deadlineMs: 60_000,
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
      }),
    (error) => error.code === "export_timeout",
  );
  assert.equal(ended, true);
  assert.equal(actions.at(-1), "end");
  assert.equal(actions.includes("chunk"), false);
  await assert.rejects(() => fsp.stat(out), /ENOENT/);
});

test("a begin reply that is already ready skips polling", async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "avengine-export-ready-"));
  t.after(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });
  const payload = Buffer.from("tiny container bytes");
  const out = path.join(root, "clip.gif");
  const actions = [];
  const call = async (args) => {
    actions.push(args.action);
    if (args.action === "begin") {
      return JSON.stringify({
        ok: true,
        id: ID,
        state: "ready",
        size: payload.length,
        sha256: sha256(payload),
        mime: "image/gif",
      });
    }
    if (args.action === "chunk") {
      return JSON.stringify({
        ok: true,
        id: ID,
        state: "chunk",
        offset: args.offset,
        data: payload.toString("base64"),
      });
    }
    if (args.action === "end") {
      // A failed teardown must not fail a fully verified download.
      throw Object.assign(new Error("gone"), { code: "launcher_unavailable" });
    }
    throw new Error(`unexpected ${args.action}`);
  };
  const receipt = await exportVideoToFile({
    call,
    options: parseVideoOptions(options({ format: "gif" })),
    outPath: out,
  });
  assert.equal(receipt.mime, "image/gif");
  assert.equal(receipt.bytes, payload.length);
  assert.equal(actions.includes("status"), false);
  assert.deepEqual(await fsp.readFile(out), payload);
});

test("a pre-existing temp path is never written or removed", async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "avengine-export-temp-"));
  t.after(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });
  const out = path.join(root, "clip.mp4");
  const temp = path.join(root, "pinned.part");
  await fsp.writeFile(temp, "someone else's bytes\n");
  const payload = Buffer.from("container");
  const actions = [];
  const call = async (args) => {
    actions.push(args.action);
    if (args.action === "begin") {
      return JSON.stringify({
        ok: true,
        id: ID,
        state: "ready",
        size: payload.length,
        sha256: sha256(payload),
        mime: "video/mp4",
      });
    }
    if (args.action === "end") {
      return JSON.stringify({ ok: true, id: ID, state: "ended" });
    }
    throw new Error(`unexpected ${args.action}`);
  };

  await assert.rejects(
    () =>
      exportVideoToFile({
        call,
        options: parseVideoOptions(options()),
        outPath: out,
        tempPath: temp,
      }),
    (error) => error.code === "EEXIST",
  );
  // The run owned nothing at that path, so it must leave it exactly as it was.
  assert.equal(await fsp.readFile(temp, "utf8"), "someone else's bytes\n");
  await assert.rejects(() => fsp.stat(out), /ENOENT/);
  assert.equal(actions.includes("chunk"), false);
  assert.equal(actions.at(-1), "end");
});

test("video options are validated before the transfer", () => {
  assert.deepEqual(parseVideoOptions(options()), options());
  assert.deepEqual(
    parseVideoOptions(options({ maxBytes: 2048 })),
    options({ maxBytes: 2048 }),
  );
  assert.throws(() => parseVideoOptions({}), /"clip" is required/);
  assert.throws(() => parseVideoOptions(options({ clip: 4 })), /"clip"/);
  assert.throws(() => parseVideoOptions(options({ format: "avi" })), /format/);
  assert.throws(() => parseVideoOptions(options({ preset: "ultra" })), /preset/);
  assert.throws(() => parseVideoOptions(options({ background: "red" })), /background/);
  assert.throws(() => parseVideoOptions(options({ repeats: 0 })), /repeats/);
  assert.throws(() => parseVideoOptions(options({ repeats: 11 })), /repeats/);
  assert.throws(() => parseVideoOptions(options({ repeats: 1.5 })), /repeats/);
  assert.throws(() => parseVideoOptions(options({ maxBytes: 0 })), /maxBytes/);
  assert.throws(
    () => parseVideoOptions(options({ maxBytes: EXPORT_MAX_BYTES + 1 })),
    /maxBytes/,
  );
  assert.throws(
    () => parseVideoOptions(options({ background: "transparent" })),
    /transparent/,
  );
  assert.throws(() => parseVideoOptions(options({ repeat: 2 })), /unknown video option/);
  assert.throws(() => parseVideoOptions([]), /JSON object/);
});

/** One batch options object: shared settings plus one clip per output file. */
function batchOptions(overrides = {}) {
  return {
    clips: ["orbit", "wave"],
    skin: null,
    format: "mp4",
    preset: "compact",
    background: "#101418",
    repeats: 1,
    ...overrides,
  };
}

test("a batch export writes one distinct verified file per clip", async (t) => {
  const fake = await startFakeExport(t);
  const out = path.join(fake.root, "reel.mp4");
  const result = await runCli(
    [EXPORT_TOOL, JSON.stringify(batchOptions()), "--out", out],
    { socketPath: fake.socketPath },
  );
  assert.equal(result.code, 0, result.stderr);
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.ok, true);
  assert.equal(receipt.failures, undefined);
  assert.deepEqual(
    receipt.clips.map((entry) => [entry.clip, entry.path]),
    [
      ["orbit", path.join(fake.root, "reel.orbit.mp4")],
      ["wave", path.join(fake.root, "reel.wave.mp4")],
    ],
  );
  // One settings object is reused; only the clip id differs per transfer.
  assert.deepEqual(fake.instances, [
    {
      clip: "orbit",
      skin: null,
      format: "mp4",
      preset: "compact",
      background: "#101418",
      repeats: 1,
    },
    {
      clip: "wave",
      skin: null,
      format: "mp4",
      preset: "compact",
      background: "#101418",
      repeats: 1,
    },
  ]);
  for (const entry of receipt.clips) {
    const bytes = await fsp.readFile(entry.path);
    assert.equal(entry.mime, "video/mp4");
    assert.equal(entry.format, "mp4");
    assert.equal(entry.preset, "compact");
    assert.equal(sha256(bytes), fake.state.digest);
    assert.equal(entry.sha256, fake.state.digest);
    assert.equal(entry.bytes, bytes.length);
  }
  assert.deepEqual(await leftovers(fake.root), []);
  assert.equal(fake.isEnded(), true);
});

test("a batch keeps going after one clip fails and reports it", async (t) => {
  const fake = await startFakeExport(t, {
    overrides: {
      begin: ({ args }) =>
        args.options?.clip === "orbit"
          ? toolResult(
              JSON.stringify({
                ok: false,
                error: { code: "encode_failed", message: "the encoder refused orbit" },
              }),
              true,
            )
          : undefined,
    },
  });
  const out = path.join(fake.root, "reel.webm");
  const result = await runCli(
    [
      EXPORT_TOOL,
      JSON.stringify(batchOptions({ format: "webm" })),
      "--out",
      out,
    ],
    { socketPath: fake.socketPath },
  );
  assert.equal(result.code, 1);
  assert.equal(result.stderr, "");
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.ok, false);
  assert.deepEqual(receipt.clips.map((entry) => entry.clip), ["wave"]);
  assert.equal(receipt.failures.length, 1);
  assert.equal(receipt.failures[0].clip, "orbit");
  assert.equal(receipt.failures[0].code, "export_failed");
  assert.match(receipt.failures[0].message, /encode_failed|refused orbit/);
  await assert.rejects(() => fsp.stat(path.join(fake.root, "reel.orbit.webm")), /ENOENT/);
  const written = path.join(fake.root, "reel.wave.webm");
  assert.equal(sha256(await fsp.readFile(written)), fake.state.digest);
  assert.deepEqual(await leftovers(fake.root), []);
});

test("the batch helper reports a failed clip and keeps the rest", async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "avengine-batch-"));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const payload = crypto.randomBytes(1_000);
  const digest = sha256(payload);
  const begun = [];
  const call = async (args) => {
    if (args.action === "begin") {
      begun.push(args.options);
      if (args.options.clip === "broken") {
        const error = new Error("the encoder refused broken");
        error.code = "encode_failed";
        throw error;
      }
      return JSON.stringify({
        id: ID,
        state: "ready",
        size: payload.length,
        sha256: digest,
        mime: "video/webm",
      });
    }
    if (args.action === "chunk") {
      const length = Math.min(EXPORT_CHUNK_BYTES, payload.length - args.offset);
      return JSON.stringify({
        id: ID,
        state: "chunk",
        offset: args.offset,
        data: payload
          .subarray(args.offset, args.offset + length)
          .toString("base64"),
      });
    }
    if (args.action === "end") {
      return JSON.stringify({ id: ID, state: "ended" });
    }
    throw new Error(`unexpected action ${String(args.action)}`);
  };
  const summary = await exportClipsToFiles({
    call,
    clips: ["orbit", "broken", "wave"],
    options: {
      skin: null,
      format: "webm",
      preset: "compact",
      background: "#101418",
      repeats: 1,
    },
    outPath: path.join(root, "reel.webm"),
  });
  assert.deepEqual(summary.clips.map((entry) => entry.clip), ["orbit", "wave"]);
  assert.equal(summary.failures.length, 1);
  assert.equal(summary.failures[0].clip, "broken");
  assert.equal(summary.failures[0].code, "encode_failed");
  assert.match(summary.failures[0].message, /refused broken/);
  assert.equal(begun.length, 3);
  assert.deepEqual(
    summary.clips.map((entry) => entry.sha256),
    [digest, digest],
  );
  await assert.rejects(() => fsp.stat(path.join(root, "reel.broken.webm")), /ENOENT/);
  assert.deepEqual(await leftovers(root), []);
});

test("batch output names are distinct and derived from the clip id", () => {
  const base = path.join(os.tmpdir(), "reel.webm");
  assert.deepEqual(
    batchOutputPaths(base, ["walk", "run"]).map((entry) => entry.path),
    [path.join(os.tmpdir(), "reel.walk.webm"), path.join(os.tmpdir(), "reel.run.webm")],
  );
  // Ids that sanitize to the same fragment keep their order with a suffix.
  const collided = batchOutputPaths(base, ["walk/cycle", "walk_cycle", "walk cycle"]);
  assert.deepEqual(
    collided.map((entry) => path.basename(entry.path)),
    ["reel.walk_cycle.webm", "reel.walk_cycle-2.webm", "reel.walk_cycle-3.webm"],
  );
  assert.equal(new Set(collided.map((entry) => entry.path)).size, 3);
  // A traversal-looking id stays one file name inside the output directory.
  const traversal = batchOutputPaths(base, ["../../escape"]);
  assert.equal(path.dirname(traversal[0].path), os.tmpdir());
  assert.equal(traversal[0].path, path.join(os.tmpdir(), "reel.______escape.webm"));
});

test("batch video options stay closed, bounded and explicit", () => {
  const parsed = parseBatchVideoOptions(batchOptions());
  assert.deepEqual(parsed.clips, ["orbit", "wave"]);
  assert.deepEqual(Object.keys(parsed.options).sort(), [
    "background",
    "format",
    "preset",
    "repeats",
    "skin",
  ]);
  assert.throws(() => parseBatchVideoOptions(batchOptions({ clip: "orbit" })), /not both/);
  assert.throws(() => parseBatchVideoOptions(batchOptions({ clips: [] })), /1\.\.16/);
  assert.throws(
    () =>
      parseBatchVideoOptions(
        batchOptions({
          clips: Array.from(
            { length: MAX_BATCH_CLIPS + 1 },
            (_, index) => `c${index}`,
          ),
        }),
      ),
    /1\.\.16/,
  );
  assert.throws(() => parseBatchVideoOptions(batchOptions({ clips: ["orbit", "orbit"] })), /repeats/);
  assert.throws(() => parseBatchVideoOptions(batchOptions({ clips: [""] })), /non-empty/);
  assert.throws(() => parseBatchVideoOptions(batchOptions({ clips: [null] })), /non-empty/);
  assert.throws(
    () => parseBatchVideoOptions(batchOptions({ clips: [`${"a".repeat(257)}`] })),
    /longer than 256/,
  );
  assert.throws(() => parseBatchVideoOptions(batchOptions({ action: "begin" })), /unknown video option/);
  assert.throws(() => parseBatchVideoOptions(batchOptions({ format: "avi" })), /video format/);
  assert.throws(() => parseBatchVideoOptions(batchOptions({ maxBytes: 0 })), /maxBytes/);
  assert.throws(
    () => parseBatchVideoOptions(batchOptions({ background: "transparent", format: "mp4" })),
    /transparent/,
  );
});

test("batch usage errors never reach the transport", async (t) => {
  const fake = await startFakeExport(t);
  const cases = [
    [batchOptions({ clip: "orbit" }), /not both/],
    [batchOptions({ clips: [] }), /1\.\.16/],
    [batchOptions({ action: "begin" }), /unknown video option/],
    [batchOptions({ background: "transparent" }), /transparent/],
  ];
  for (const [args, pattern] of cases) {
    const result = await runCli(
      [EXPORT_TOOL, JSON.stringify(args), "--out", path.join(fake.root, "reel.mp4")],
      { socketPath: fake.socketPath },
    );
    assert.equal(result.code, 2, `${JSON.stringify(args)}: ${result.stderr}`);
    assert.match(result.stderr, pattern);
    assert.equal(result.stdout, "");
  }
  const noOut = await runCli([EXPORT_TOOL, JSON.stringify(batchOptions())], {
    socketPath: fake.socketPath,
  });
  assert.equal(noOut.code, 2);
  assert.match(noOut.stderr, /--out/);
  assert.equal(fake.calls.length, 0);
  assert.equal(fake.isEnded(), false);
});

test("a batch refuses a pre-existing file before any transfer", async (t) => {
  const fake = await startFakeExport(t);
  const out = path.join(fake.root, "reel.mp4");
  const existing = path.join(fake.root, "reel.wave.mp4");
  await fsp.writeFile(existing, "previous export\n");
  const refused = await runCli(
    [EXPORT_TOOL, JSON.stringify(batchOptions()), "--out", out],
    { socketPath: fake.socketPath },
  );
  assert.equal(refused.code, 2);
  assert.match(refused.stderr, /already exists/);
  assert.equal(fake.calls.length, 0);
  await assert.rejects(() => fsp.stat(path.join(fake.root, "reel.orbit.mp4")), /ENOENT/);
  assert.equal(await fsp.readFile(existing, "utf8"), "previous export\n");
  const replaced = await runCli(
    [EXPORT_TOOL, JSON.stringify(batchOptions()), "--out", out, "--force"],
    { socketPath: fake.socketPath },
  );
  assert.equal(replaced.code, 0, replaced.stderr);
  assert.equal(sha256(await fsp.readFile(existing)), fake.state.digest);
});

test("a single clip export keeps its flat receipt", async (t) => {
  const fake = await startFakeExport(t);
  const out = path.join(fake.root, "clip.mp4");
  const result = await runCli(
    [EXPORT_TOOL, JSON.stringify(options()), "--out", out],
    { socketPath: fake.socketPath },
  );
  assert.equal(result.code, 0, result.stderr);
  const receipt = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(receipt).sort(), [
    "bytes",
    "format",
    "mime",
    "ok",
    "path",
    "preset",
    "sha256",
  ]);
  assert.equal(receipt.path, out);
});

// ---------------------------------------------------------------------------
// PNG captures: animator_preview and animator_screenshot
// ---------------------------------------------------------------------------

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Synthetic PNG bytes: a real signature, filler behind it. */
function pngBytes(size = 512) {
  const bytes = crypto.randomBytes(Math.max(PNG_SIGNATURE.length, size));
  PNG_SIGNATURE.copy(bytes, 0);
  return bytes;
}

const SCREENSHOT_TEXT = {
  ok: true,
  revision: 3,
  mode: "stage",
  width: 512,
  height: 256,
};
const PREVIEW_TEXT = { ok: true, revision: 3, times_s: [0, 0.5, 1] };

/** One successful MCP result: text envelope plus one base64 PNG item. */
function pngSuccess(tool, bytes, envelope) {
  const text = envelope ?? (tool === "animator_screenshot" ? SCREENSHOT_TEXT : PREVIEW_TEXT);
  return {
    result: {
      isError: false,
      content: [
        { type: "text", text: JSON.stringify(text) },
        { type: "image", mimeType: "image/png", data: bytes.toString("base64") },
      ],
    },
  };
}

/** One failed MCP result: a single bounded text item, no image. */
function pngFailure(text) {
  return { result: { isError: true, content: [{ type: "text", text }] } };
}

/**
 * A fake launcher that answers any tool call through `replyFor`, over the real
 * private IPC socket, so the transport and its reply bound are exercised.
 */
async function startFakePng(t, replyFor) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "avengine-png-"));
  const socketPath = path.join(root, "l.sock");
  const calls = [];
  const instance = await listenIpc({
    socketPath,
    handler: (message) => {
      calls.push(message);
      return replyFor(message);
    },
  });
  t.after(async () => {
    await instance.close();
    await fsp.rm(root, { recursive: true, force: true });
  });
  return { root, socketPath, calls };
}

test("a screenshot with --out writes the PNG and prints only a compact receipt", async (t) => {
  const bytes = pngBytes(4096);
  const fake = await startFakePng(t, () => pngSuccess("animator_screenshot", bytes));
  const out = path.join(fake.root, "stage.png");
  const result = await runCli(["animator_screenshot", "{}", "--out", out], {
    socketPath: fake.socketPath,
  });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, "");
  const receipt = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(receipt).sort(), [
    "bytes",
    "height",
    "mime",
    "ok",
    "path",
    "revision",
    "sha256",
    "tool",
    "width",
  ]);
  assert.equal(receipt.ok, true);
  assert.equal(receipt.tool, "animator_screenshot");
  assert.equal(receipt.path, out);
  assert.equal(receipt.bytes, bytes.length);
  assert.equal(receipt.sha256, sha256(bytes));
  assert.equal(receipt.mime, "image/png");
  assert.equal(receipt.revision, 3);
  assert.equal(receipt.width, 512);
  assert.equal(receipt.height, 256);

  // The image bytes reach the file only: stdout never carries base64.
  assert.equal(result.stdout.includes(bytes.toString("base64")), false);
  assert.deepEqual(await fsp.readFile(out), bytes);
  assert.deepEqual(await leftovers(fake.root), []);
  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0].tool, "animator_screenshot");
  assert.equal(fake.calls[0].op, "call");
  assert.deepEqual(fake.calls[0].arguments, {});
});

test("a preview with --out writes a sheet PNG and keeps its arguments", async (t) => {
  const bytes = pngBytes(2048);
  const fake = await startFakePng(t, () => pngSuccess("animator_preview", bytes));
  const out = path.join(fake.root, "sheet.png");
  const args = { clip: "orbit", times_s: [0, 0.5, 1], cell_width: 128, cell_height: 128 };
  const result = await runCli(["animator_preview", JSON.stringify(args), "--out", out], {
    socketPath: fake.socketPath,
  });

  assert.equal(result.code, 0, result.stderr);
  const receipt = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(receipt).sort(), [
    "bytes",
    "mime",
    "ok",
    "path",
    "revision",
    "sha256",
    "tool",
  ]);
  assert.equal(receipt.tool, "animator_preview");
  assert.deepEqual(await fsp.readFile(out), bytes);
  // The preview arguments are forwarded unchanged to the launcher.
  assert.deepEqual(fake.calls[0].arguments, args);

test("a storyboard --out receipt names the fitted sheet size", async (t) => {
  const bytes = pngBytes(3072);
  const envelope = {
    ok: true,
    revision: 4,
    clip: "wave",
    layout: { columns: 2, rows: 2, cell_width: 128, cell_height: 96, width: 256, height: 192 },
  };
  const fake = await startFakePng(t, () => pngSuccess("animator_storyboard", bytes, envelope));
  const out = path.join(fake.root, "board.png");
  const args = { project: "orbit", clip: "wave", sample_count: 4 };
  const result = await runCli(["animator_storyboard", JSON.stringify(args), "--out", out], {
    socketPath: fake.socketPath,
  });

  assert.equal(result.code, 0, result.stderr);
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.tool, "animator_storyboard");
  assert.equal(receipt.revision, 4);
  assert.equal(receipt.width, 256);
  assert.equal(receipt.height, 192);
  assert.deepEqual(await fsp.readFile(out), bytes);
  assert.equal(result.stdout.includes(bytes.toString("base64")), false);
});
});

test("without --out the text envelope is printed and the image is not", async (t) => {
  const bytes = pngBytes(1024);
  const fake = await startFakePng(t, () => pngSuccess("animator_screenshot", bytes));
  const result = await runCli(["animator_screenshot", "{}"], {
    socketPath: fake.socketPath,
  });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, `${JSON.stringify(SCREENSHOT_TEXT)}\n`);
  assert.equal(result.stdout.includes(bytes.toString("base64")), false);
  // Nothing was written anywhere: the invocation is unchanged from before.
  assert.deepEqual(await fsp.readdir(fake.root), ["l.sock"]);
});

test("an existing output is refused without --force and kept intact", async (t) => {
  const bytes = pngBytes(1024);
  const fake = await startFakePng(t, () => pngSuccess("animator_screenshot", bytes));
  const out = path.join(fake.root, "stage.png");
  await fsp.writeFile(out, "an older capture\n");
  const result = await runCli(["animator_screenshot", "{}", "--out", out], {
    socketPath: fake.socketPath,
  });

  assert.equal(result.code, 2);
  assert.match(result.stderr, /already exists/);
  assert.equal(result.stdout, "");
  assert.equal(await fsp.readFile(out, "utf8"), "an older capture\n");
  assert.deepEqual(await leftovers(fake.root), []);
});

test("--force replaces an existing output", async (t) => {
  const bytes = pngBytes(1024);
  const fake = await startFakePng(t, () => pngSuccess("animator_screenshot", bytes));
  const out = path.join(fake.root, "stage.png");
  await fsp.writeFile(out, "an older capture\n");
  const result = await runCli(["animator_screenshot", "{}", "--out", out, "--force"], {
    socketPath: fake.socketPath,
  });

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(await fsp.readFile(out), bytes);
  assert.deepEqual(await leftovers(fake.root), []);
});

test("a denied capture fails without writing a file", async (t) => {
  const fake = await startFakePng(t, () =>
    pngFailure(
      JSON.stringify({
        ok: false,
        revision: 3,
        error: { code: "denied", message: "the browser denied the capture" },
      }),
    ),
  );
  const out = path.join(fake.root, "stage.png");
  const result = await runCli(["animator_screenshot", "{}", "--out", out], {
    socketPath: fake.socketPath,
  });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /animator_screenshot failed/);
  assert.match(result.stderr, /denied/);
  assert.equal(result.stdout, "");
  await assert.rejects(() => fsp.stat(out), /ENOENT/);
  assert.deepEqual(await leftovers(fake.root), []);
});

test("a result without an image item is a protocol failure, not a text dump", async (t) => {
  const fake = await startFakePng(t, () => ({
    result: {
      isError: false,
      content: [{ type: "text", text: JSON.stringify(SCREENSHOT_TEXT) }],
    },
  }));
  const out = path.join(fake.root, "stage.png");
  const result = await runCli(["animator_screenshot", "{}", "--out", out], {
    socketPath: fake.socketPath,
  });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /expected one text and one image/);
  await assert.rejects(() => fsp.stat(out), /ENOENT/);
});

test("an image that is not a bounded PNG is refused before anything is written", async (t) => {
  const good = pngBytes(512);
  const notPng = Buffer.from("not a png at all, definitely");
  const cases = [
    {
      name: "wrong mime",
      result: {
        result: {
          isError: false,
          content: [
            { type: "text", text: JSON.stringify(SCREENSHOT_TEXT) },
            { type: "image", mimeType: "image/jpeg", data: good.toString("base64") },
          ],
        },
      },
      pattern: /image\/png/,
    },
    {
      name: "no png signature",
      result: pngSuccess("animator_screenshot", notPng),
      pattern: /not a PNG file/,
    },
    {
      name: "non-canonical base64",
      result: {
        result: {
          isError: false,
          content: [
            { type: "text", text: JSON.stringify(SCREENSHOT_TEXT) },
            { type: "image", mimeType: "image/png", data: `${good.toString("base64")}AAAA` },
          ],
        },
      },
      pattern: /base64/,
    },
    {
      name: "envelope without a revision",
      result: pngSuccess("animator_screenshot", good, { ok: true, mode: "stage", width: 1, height: 1 }),
      pattern: /revision/,
    },
    {
      name: "envelope reporting failure",
      result: pngSuccess("animator_screenshot", good, { ok: false, revision: 3 }),
      pattern: /ok=/,
    },
  ];

  for (const item of cases) {
    const fake = await startFakePng(t, () => item.result);
    const out = path.join(fake.root, "stage.png");
    const result = await runCli(["animator_screenshot", "{}", "--out", out], {
      socketPath: fake.socketPath,
    });
    assert.equal(result.code, 1, `${item.name}: ${result.stderr}`);
    assert.match(result.stderr, item.pattern, item.name);
    assert.equal(result.stdout, "", item.name);
    await assert.rejects(() => fsp.stat(out), /ENOENT/, item.name);
    assert.deepEqual(await leftovers(fake.root), [], item.name);
  }
});

test("a PNG above the request frame bound still reaches the file", async (t) => {
  // 1.4 MiB of bytes is about 1.9 MiB of base64: larger than the 1 MiB request
  // bound, so this only works because replies have their own bounded frame.
  const bytes = pngBytes(1_400_000);
  assert.ok(bytes.toString("base64").length > 1024 * 1024);
  const fake = await startFakePng(t, () => pngSuccess("animator_screenshot", bytes));
  const out = path.join(fake.root, "stage.png");
  const result = await runCli(["animator_screenshot", "{}", "--out", out], {
    socketPath: fake.socketPath,
  });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).bytes, bytes.length);
  assert.deepEqual(await fsp.readFile(out), bytes);
});

test("the PNG target is validated before the transport is touched", async (t) => {
  const fake = await startFakePng(t, () => {
    throw new Error("the transport must not be reached");
  });
  for (const args of [
    ["animator_screenshot", "{}", "--out", path.join(fake.root, "stage.mp4")],
    ["animator_screenshot", "{}", "--out", ""],
    ["animator_screenshot", "{}", "--force"],
    ["animator_screenshot", "{}", "--out", path.join(fake.root, "stage.png"), "--force", "--out", `${"a".repeat(1100)}.png`],
    ["animator_inspect", "{}", "--out", path.join(fake.root, "stage.png")],
  ]) {
    const result = await runCli(args, { socketPath: fake.socketPath });
    assert.equal(result.code, 2, `${args.join(" ")}: ${result.stderr}`);
    assert.equal(result.stdout, "");
  }
  assert.deepEqual(fake.calls, []);
});

test("a missing output directory fails without writing anything", async (t) => {
  const bytes = pngBytes(512);
  const fake = await startFakePng(t, () => pngSuccess("animator_screenshot", bytes));
  const out = path.join(fake.root, "missing", "stage.png");
  const result = await runCli(["animator_screenshot", "{}", "--out", out], {
    socketPath: fake.socketPath,
  });

  assert.equal(result.code, 2);
  assert.match(result.stderr, /output directory does not exist/);
  await assert.rejects(() => fsp.stat(out), /ENOENT/);
});

test("a pre-existing temp path is never written or removed for a PNG", async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "avengine-png-"));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const out = path.join(root, "stage.png");
  const temp = path.join(root, "pinned.part");
  await fsp.writeFile(temp, "someone else's bytes\n");
  const bytes = pngBytes(256);

  await assert.rejects(
    () =>
      writePngToFile({
        result: pngSuccess("animator_screenshot", bytes).result,
        tool: "animator_screenshot",
        outPath: out,
        tempPath: temp,
      }),
    (error) => error.code === "EEXIST",
  );
  assert.equal(await fsp.readFile(temp, "utf8"), "someone else's bytes\n");
  await assert.rejects(() => fsp.stat(out), /ENOENT/);
});

test("PNG tool names and out paths are validated", () => {
  assert.equal(isPngTool("animator_preview"), true);
  assert.equal(isPngTool("animator_screenshot"), true);
  assert.equal(isPngTool("animator_storyboard"), true);
  assert.equal(isPngTool("animator_compare"), true);
  assert.equal(isPngTool(EXPORT_TOOL), false);
  assert.deepEqual([...PNG_TOOLS], [
    "animator_preview",
    "animator_screenshot",
    "animator_storyboard",
    "animator_compare",
  ]);
  assert.equal(PNG_MAX_BASE64_CHARS, 6 * 1024 * 1024);

  assert.equal(pngOutPath("stage.png"), path.resolve("stage.png"));
  assert.equal(pngOutPath("STAGE.PNG"), path.resolve("STAGE.PNG"));
  assert.throws(() => pngOutPath("stage.mp4"), /\.png/);
  assert.throws(() => pngOutPath(""), /needs a file path/);
  assert.throws(() => pngOutPath(null), /needs a file path/);
  assert.throws(() => pngOutPath(`a${"\0"}b.png`), /needs a file path/);
  assert.throws(() => pngOutPath(`${"a".repeat(1100)}.png`), /longer than/);

  const bytes = pngBytes(64);
  const parsed = pngFromToolResult(pngSuccess("animator_preview", bytes).result, "animator_preview");
  assert.deepEqual(parsed.bytes, bytes);
  assert.deepEqual(parsed.envelope, PREVIEW_TEXT);
  // The bridge accepts the text and the image in either order.
  const reversed = pngSuccess("animator_preview", bytes).result;
  reversed.content.reverse();
  assert.deepEqual(pngFromToolResult(reversed, "animator_preview").bytes, bytes);
  assert.throws(
    () => pngFromToolResult({ isError: false, content: [] }, "animator_preview"),
    /without content items/,
  );
  assert.throws(
    () => pngFromToolResult({ isError: true, content: [{ type: "text", text: "nope" }] }, "animator_screenshot"),
    (error) => error.code === "tool_failed" && /nope/.test(error.message),
  );
});

// ---------------------------------------------------------------------------
// Request frame bounds: one full assets chunk plus its envelope
// ---------------------------------------------------------------------------

/** 768 KiB of raw bytes, the `animator_assets` write chunk. */
const ASSETS_CHUNK_RAW_BYTES = 768 * 1024;

/** A payload whose complete request frame is exactly `frameBytes` long. */
function payloadForFrame(tool, frameBytes) {
  const skeleton = {
    op: "call",
    tool,
    arguments: { action: "write", transfer: "0".repeat(32), offset: 0, data: "" },
  };
  const base = JSON.stringify(skeleton).length;
  // frame = JSON text + the newline terminator.
  const dataLength = frameBytes - 1 - base;
  assert.ok(dataLength > 0, "the requested frame is too small for its skeleton");
  skeleton.arguments.data = "A".repeat(dataLength);
  const text = JSON.stringify(skeleton);
  assert.equal(Buffer.byteLength(text) + 1, frameBytes);
  return skeleton;
}

test("the request frame allows one full assets chunk plus its envelope", () => {
  // 768 KiB of raw bytes is exactly 1 MiB of base64, the payload budget.
  assert.equal(
    Buffer.alloc(ASSETS_CHUNK_RAW_BYTES).toString("base64").length,
    IPC_MAX_MESSAGE_BYTES,
  );
  assert.equal(IPC_REQUEST_OVERHEAD_BYTES, 64 * 1024);
  assert.equal(IPC_MAX_REQUEST_BYTES, IPC_MAX_MESSAGE_BYTES + IPC_REQUEST_OVERHEAD_BYTES);
  // The reply bound is unrelated and stays as the bridge frame bound.
  assert.equal(IPC_MAX_REPLY_BYTES, 8 * 1024 * 1024 + 64 * 1024);
  assert.ok(IPC_MAX_REQUEST_BYTES > IPC_MAX_MESSAGE_BYTES);
});

test("a full assets write chunk travels from stdin to a simulated launcher", async (t) => {
  const raw = crypto.randomBytes(ASSETS_CHUNK_RAW_BYTES);
  const data = raw.toString("base64");
  assert.equal(data.length, IPC_MAX_MESSAGE_BYTES);
  const args = {
    action: "write",
    transfer: "0123456789abcdef0123456789abcdef",
    offset: 0,
    data,
  };
  const fake = await startFakePng(t, () => ({
    result: {
      isError: false,
      content: [
        { type: "text", text: JSON.stringify({ ok: true, revision: 1, offset: data.length }) },
      ],
    },
  }));

  // The whole argument object comes through stdin, which is the case that used
  // to be dropped: the payload fills the 1 MiB budget on its own.
  const result = await runCli(["animator_assets", "-"], {
    socketPath: fake.socketPath,
    stdin: JSON.stringify(args),
  });

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { ok: true, revision: 1, offset: data.length });
  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0].tool, "animator_assets");
  assert.equal(fake.calls[0].arguments.data.length, IPC_MAX_MESSAGE_BYTES);
  assert.equal(fake.calls[0].arguments.data, data);
  // Proves this request needed the envelope allowance, not just the budget.
  assert.ok(Buffer.byteLength(JSON.stringify(fake.calls[0])) + 1 > IPC_MAX_MESSAGE_BYTES);
});

test("a request exactly at the frame bound is accepted, one byte more is refused", async (t) => {
  const seen = [];
  const fake = await startFakePng(t, (message) => {
    seen.push(message);
    return {
      result: {
        isError: false,
        content: [{ type: "text", text: JSON.stringify({ ok: true, revision: 1 }) }],
      },
    };
  });

  const atBound = payloadForFrame("animator_assets", IPC_MAX_REQUEST_BYTES);
  const reply = await requestIpc(fake.socketPath, atBound, { timeoutMs: 10_000 });
  assert.equal(reply.ok, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].arguments.data.length, atBound.arguments.data.length);

  const overBound = payloadForFrame("animator_assets", IPC_MAX_REQUEST_BYTES + 1);
  await assert.rejects(
    () => requestIpc(fake.socketPath, overBound, { timeoutMs: 10_000 }),
    (error) =>
      error.code === "request_too_large" &&
      /bounded at/.test(error.message) &&
      error.message.includes(String(IPC_MAX_REQUEST_BYTES)),
  );
  // The refused request never reached the launcher.
  assert.equal(seen.length, 1);
});

test("the launcher still drops an oversized request frame", async (t) => {
  const seen = [];
  const fake = await startFakePng(t, (message) => {
    seen.push(message);
    return {
      result: {
        isError: false,
        content: [{ type: "text", text: JSON.stringify({ ok: true }) }],
      },
    };
  });

  // Bypass the CLI's own check: write the oversized frame on a raw socket.
  const frame = `${JSON.stringify(payloadForFrame("animator_assets", IPC_MAX_REQUEST_BYTES + 100))}\n`;
  const outcome = await new Promise((resolve) => {
    const socket = net.createConnection({ path: fake.socketPath });
    let reply = "";
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(frame));
    socket.on("data", (chunk) => {
      reply += chunk;
    });
    socket.on("close", () => resolve({ closed: true, reply }));
    socket.on("error", () => resolve({ closed: true, reply }));
    const timer = setTimeout(() => {
      socket.destroy();
      resolve({ closed: false, reply });
    }, 5_000);
    socket.on("close", () => clearTimeout(timer));
  });

  assert.equal(outcome.closed, true);
  assert.equal(outcome.reply, "");
  assert.deepEqual(seen, []);
});

test("stdin above the frame bound is refused as a usage error", async (t) => {
  const fake = await startFakePng(t, () => {
    throw new Error("the transport must not be reached");
  });
  const oversized = JSON.stringify({ data: "A".repeat(IPC_MAX_REQUEST_BYTES) });
  assert.ok(Buffer.byteLength(oversized) > IPC_MAX_REQUEST_BYTES);
  const result = await runCli(["animator_assets", "-"], {
    socketPath: fake.socketPath,
    stdin: oversized,
  });

  assert.equal(result.code, 2);
  assert.match(result.stderr, /stdin are longer than/);
  assert.match(result.stderr, new RegExp(String(IPC_MAX_REQUEST_BYTES)));
  assert.equal(result.stdout, "");
  assert.deepEqual(fake.calls, []);
});
