// Minimal newline-delimited JSON-RPC client for `animator/mcp/server.mjs`.
//
//   const server = await openMcpServer();
//   const body = await server.call("animator_inspect", {});
//   await server.close();
//
// The parametric-motion checks and the humanoid reference rig author use the
// real stdio server instead of importing
// `createStandalone` because the composed tools they exercise
// (`animator_patch`, `animator_select`, `animator_storyboard`) exist only in
// the server layer. Every request and reply here is the same envelope an MCP
// client receives, so the authoring script and the checks exercise the shipped
// surface rather than an internal shortcut.

import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const TESTS_DIR = dirname(fileURLToPath(import.meta.url));
const SERVER = resolve(TESTS_DIR, "../server.mjs");

/** Open one server process; `env` overrides are merged over the parent's. */
export async function openMcpServer({ env = {} } = {}) {
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let nextId = 1;
  let buffer = "";
  const pending = new Map();
  const rawReplies = new Map();
  const stderr = [];
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => stderr.push(chunk));
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let cut = buffer.indexOf("\n");
    while (cut >= 0) {
      const line = buffer.slice(0, cut).trim();
      buffer = buffer.slice(cut + 1);
      if (line) {
        const message = JSON.parse(line);
        const entry = pending.get(message.id);
        if (entry) {
          pending.delete(message.id);
          rawReplies.set(message.id, line);
          if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
          else entry.resolve(message.result);
        }
      }
      cut = buffer.indexOf("\n");
    }
  });
  const failure = new Promise((_, reject) => {
    child.on("exit", (code) => reject(new Error(`server exited ${code}: ${stderr.join("")}`)));
  });
  failure.catch(() => {});
  const send = (message) =>
    new Promise((resolveSend, rejectSend) => {
      pending.set(message.id, { resolve: resolveSend, reject: rejectSend });
      child.stdin.write(`${JSON.stringify(message)}\n`);
    });

  await send({
    jsonrpc: "2.0",
    id: nextId++,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "motion-library", version: "1.0.0" },
    },
  });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);

  /** Call one tool and return its raw MCP result, image blocks included. */
  async function callRaw(name, args = {}) {
    return send({ jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } });
  }

  /**
   * Call one tool and return the exact wire lines the server shipped.
   *
   * `request` is the newline-terminated JSON-RPC line written to stdin and
   * `response` is the matched stdout line, byte for byte, so a tokenizer can
   * count what the transport serialized rather than a rebuilt object.
   */
  async function callWire(name, args = {}) {
    const message = {
      jsonrpc: "2.0",
      id: nextId++,
      method: "tools/call",
      params: { name, arguments: args },
    };
    const request = `${JSON.stringify(message)}\n`;
    const reply = await send(message);
    const line = rawReplies.get(message.id) ?? "";
    rawReplies.delete(message.id);
    return { request, response: `${line}\n`, reply };
  }

  /** Call one tool and return the parsed JSON envelope of its text content. */
  async function call(name, args = {}) {
    const reply = await send({
      jsonrpc: "2.0",
      id: nextId++,
      method: "tools/call",
      params: { name, arguments: args },
    });
    const text = (reply.content ?? []).map((part) => part.text ?? "").join("\n");
    const parsed = JSON.parse(text);
    if (reply.isError) throw new Error(`${name}: ${text}`);
    return parsed;
  }

  async function close() {
    child.stdin.end();
    await new Promise((resolveClose) => child.on("exit", resolveClose));
  }

  return { call, callRaw, callWire, close };
}

/** Repository root, resolved from this file. */
export const repoRoot = resolve(TESTS_DIR, "../../..");

/** Directory of the humanoid reference rig. */
export const humanoidDir = join(repoRoot, "reference/humanoid");
