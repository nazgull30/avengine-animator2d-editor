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
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  EXPORT_CHUNK_BYTES,
  EXPORT_MAX_BYTES,
  EXPORT_TOOL,
  exportVideoToFile,
  parseVideoOptions,
} from "./export.mjs";
import { listenIpc } from "./ipc.mjs";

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
