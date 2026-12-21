import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// The editor adapter is TypeScript with extensionless modules; resolve those
// relative imports so Node's built-in type stripping can load it directly.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith(".") && context.parentURL) {
        for (const extension of [".ts", ".tsx", ".mjs", ".js"]) {
          try {
            return nextResolve(`${specifier}${extension}`, context);
          } catch {
            /* try the next extension */
          }
        }
      }
      throw error;
    }
  },
});

const { collectEditorReviewFacts } = await import("../../editor/src/review/source.ts");
const { composeReviewExport } = await import("../../mcp/review-export.mjs");

const TRACK_KEYS = [
  "transform_tracks",
  "attachment_tracks",
  "draw_order_tracks",
  "influence_tracks",
  "mesh_deform_tracks",
  "color_tracks",
  "path_tracks",
  "events",
];

function classificationDocument() {
  const clips = [
    { id: "static-duration", duration_s: 2, looping: true },
    { id: "static-zero", duration_s: 0 },
    { id: "empty-arrays", duration_s: 2, transform_tracks: [], events: [] },
    { id: "null-time-map", duration_s: 2, time_map: null },
  ];
  for (const key of TRACK_KEYS) {
    clips.push({ id: `track-${key}`, duration_s: 2, [key]: [{ id: "entry" }] });
    clips.push({ id: `empty-${key}`, duration_s: 2, [key]: [] });
  }
  clips.push(
    { id: "zero-duration-transform", duration_s: 0, transform_tracks: [{ node: "root" }] },
    { id: "time-map", duration_s: 2, time_map: { entries: [] } },
  );
  return {
    schema_version: 6,
    name: "Classification Rig",
    textures: {},
    clips,
  };
}

function expectedStill() {
  const expected = {
    "static-duration": true,
    "static-zero": true,
    "empty-arrays": true,
    "null-time-map": true,
    "zero-duration-transform": false,
    "time-map": false,
  };
  for (const key of TRACK_KEYS) {
    expected[`track-${key}`] = false;
    expected[`empty-${key}`] = true;
  }
  return expected;
}

async function editorClips(document) {
  const revision = 3;
  const session = {
    disposed: false,
    loaded: true,
    revision,
    snapshot() {
      return { revision, document };
    },
    exportRon() {
      return { revision, document: JSON.stringify(document) };
    },
  };
  const images = {
    file() {
      return undefined;
    },
  };
  const facts = await collectEditorReviewFacts(session, images);
  return facts.projects[0].clips.map((clip) => ({ id: clip.id, still: clip.still }));
}

async function mcpClips(document) {
  const root = await mkdtemp(join(tmpdir(), "review-still-classification-"));
  const text = JSON.stringify(document);
  let captured = null;
  const composed = composeReviewExport(
    {
      async call(name) {
        if (name === "animator_inspect") {
          return { content: [{ type: "text", text: JSON.stringify({ ok: true, revision: 3, document }) }], isError: false };
        }
        if (name === "animator_project") {
          return { content: [{ type: "text", text: JSON.stringify({ ok: true, path: null }) }], isError: false };
        }
        if (name === "animator_export") {
          return {
            content: [{ type: "text", text: JSON.stringify({ ok: true, revision: 3, format: "json", document: text }) }],
            isError: false,
          };
        }
        throw new Error(`unexpected owner call ${name}`);
      },
    },
    {
      env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root },
      assemble: async (input) => {
        captured = input.facts.projects[0].clips.map((clip) => ({ id: clip.id, still: clip.still }));
        return {
          bytes: new TextEncoder().encode("<!doctype html><html><body>review</body></html>"),
          summary: {
            format: "avengine.animator.review",
            version: 1,
            mode: "interactive",
            title: "Classification",
            language: "en",
            background: "#f1eee6",
            capture: input.plan.capture,
            counts: { projects: 1, clips: captured.length, frames: 0, textures: 0, payloads: 0, payloadBytes: 0 },
            projects: [{
              id: "p0",
              name: "Classification Rig",
              source: input.facts.projects[0].source,
              clipCount: captured.length,
              clips: [],
              textureCount: 0,
            }],
            durations: captured.map((clip) => ({
              projectId: "p0",
              clipId: clip.id,
              label: clip.id,
              durationMs: 0,
              holdMs: 0,
              looping: false,
              still: clip.still,
              camera: { scale: 1, originPx: [0, 0] },
            })),
            runtime: { profile: "webgpu-then-webgl2", jsonAdapter: "committed-pkg", packages: [] },
            warnings: [],
            payloads: [],
          },
        };
      },
    },
  );
  try {
    const response = await composed.call("animator_export_html", {
      operation: "export",
      source: "current",
      base_revision: 3,
      output: "review.html",
      wait_ms: 5000,
    });
    const body = JSON.parse(response.content[0].text);
    assert.equal(response.isError, false, JSON.stringify(body));
    assert.ok(captured, "MCP assembler should receive the classified clips");
    return captured;
  } finally {
    await composed.close();
    await rm(root, { recursive: true, force: true });
  }
}

test("editor and MCP still classification agree on track arrays and time_map", async () => {
  const document = classificationDocument();
  const expected = expectedStill();
  const editor = await editorClips(document);
  const mcp = await mcpClips(document);
  const editorMap = Object.fromEntries(editor.map((clip) => [clip.id, clip.still]));
  const mcpMap = Object.fromEntries(mcp.map((clip) => [clip.id, clip.still]));
  assert.deepEqual(editorMap, expected);
  assert.deepEqual(mcpMap, expected);
  assert.deepEqual(editorMap, mcpMap);
});
