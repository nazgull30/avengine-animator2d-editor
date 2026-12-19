// Native contact sheets for the pose review cases, driven by bounded findings.
//
// The bounded `animator_analyze` pose issues page names stable finding ids and
// their sample times; those times are handed unchanged to the existing
// `animator_native_preview` tool, so one native contact sheet per review case is
// rendered from the same times the runtime measured. No second sheet schema is
// introduced and no PNG pixel is inspected here: the check records numeric
// metrics (finding counts, times, PNG byte size, sheet width and height).
//
// `bend_moderate` and `twist_roll` are healthy controls, so their sheet uses the
// evaluated clip grid; `extreme_pose` uses the times of its bounded findings.
// The sheets and a JSON manifest are written below `runs/pose-diagnostics/`,
// which is gitignored build output, so a reviewer can open them without a
// browser.
//
// The real sidecar is required: set
//   AVENGINE_ANIMATOR_NATIVE_PREVIEW=/abs/path/avengine-animator-native-preview
//   AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT=/abs/path/to/repository
// and run
//   node --test animator/mcp/tests/standalone-pose-sheets.mjs
// Without both variables the check reports the missing configuration and skips.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import {
  NATIVE_PREVIEW_BIN_ENV,
  NATIVE_PREVIEW_ROOT_ENV,
} from "../native-preview.mjs";
import { openMcpServer, repoRoot } from "./stdio-client.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = readFileSync(resolve(here, "fixtures/mesh-defects/defect_mesh.ron"), "utf8");
const FIXTURE_DIR = resolve(here, "fixtures/mesh-defects");
const SKIN = "default";
/** The three review cases, in the order the sheets are produced. */
const CLIPS = ["bend_moderate", "twist_roll", "extreme_pose"];
/** The evaluated grid of a three-sample non-looping clip. */
const GRID_TIMES = [0, 0.5, 1];
const CELL = 128;
const OUT_DIR = resolve(repoRoot, "runs/pose-diagnostics");

const binary = process.env[NATIVE_PREVIEW_BIN_ENV] ?? "";
const root = process.env[NATIVE_PREVIEW_ROOT_ENV] ?? "";
const project = relative(root, FIXTURE_DIR);

/** Why this check cannot render, or `false` when the sidecar is configured. */
function skipReason() {
  if (binary === "") return `${NATIVE_PREVIEW_BIN_ENV} is not set`;
  if (root === "") return `${NATIVE_PREVIEW_ROOT_ENV} is not set`;
  if (!existsSync(binary)) return `native preview binary ${binary} does not exist`;
  if (!existsSync(FIXTURE_DIR)) return "mesh defect fixture is missing";
  if (project === "" || project.startsWith("..")) return "fixture folder is outside the configured root";
  return false;
}

test("bounded pose findings feed native contact sheets", { skip: skipReason() }, async () => {
  mkdirSync(OUT_DIR, { recursive: true });
  const server = await openMcpServer({
    env: {
      [NATIVE_PREVIEW_BIN_ENV]: binary,
      [NATIVE_PREVIEW_ROOT_ENV]: root,
    },
  });
  const sheets = [];
  try {
    await server.call("animator_open", { content: FIXTURE });
    for (const clip of CLIPS) {
      const page = await server.call("animator_analyze", {
        clip,
        skin: SKIN,
        sample_count: 3,
        target: "pose",
        mode: "issues",
        limit: 64,
      });
      assert.ok(page.returned <= 64, "one sheet page stays bounded");
      const times = [...new Set(page.findings.map((finding) => finding.time_s))].sort(
        (left, right) => left - right,
      );
      assert.ok(times.length <= 12, "a sheet plan stays bounded");
      const plan = times.length > 0 ? times : GRID_TIMES;
      for (const time of plan) {
        assert.ok(Number.isFinite(time) && time >= 0, "a sheet time is finite");
      }

      const reply = await server.callRaw("animator_native_preview", {
        project,
        clip,
        skin: SKIN,
        times_s: plan,
        cell_width: CELL,
        cell_height: CELL,
        columns: plan.length,
      });
      assert.equal(reply.isError, false, JSON.stringify(reply));
      const text = JSON.parse(reply.content.find((part) => part.type === "text").text);
      assert.equal(text.ok, true);
      assert.deepEqual(text.times_s, plan);
      const image = reply.content.find((part) => part.type === "image");
      assert.ok(image !== undefined, "a native sheet returns one PNG image");
      const png = Buffer.from(image.data, "base64");
      assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const width = png.readUInt32BE(16);
      const height = png.readUInt32BE(20);
      assert.equal(width, plan.length * CELL);
      assert.equal(height, CELL);

      const file = resolve(OUT_DIR, `${clip}.png`);
      writeFileSync(file, png);
      sheets.push({
        clip,
        healthy: page.healthy,
        finding_count: page.finding_count,
        findings_truncated: page.findings_truncated,
        ids: page.findings.map((finding) => finding.id),
        times_s: plan,
        sheet: relative(repoRoot, file),
        bytes: png.length,
        width,
        height,
      });
    }
    assert.equal(sheets.length, CLIPS.length);
    const extreme = sheets.find((sheet) => sheet.clip === "extreme_pose");
    assert.ok(extreme.finding_count > 0, "the extreme case owns measured findings");
    for (const sheet of sheets) {
      assert.ok(sheet.bytes > 0);
      assert.ok(existsSync(resolve(repoRoot, sheet.sheet)));
    }
    const manifest = resolve(OUT_DIR, "manifest.json");
    writeFileSync(manifest, `${JSON.stringify({ sheets }, null, 2)}\n`);
    console.log(JSON.stringify({ manifest: relative(repoRoot, manifest), sheets }));
  } finally {
    await server.close();
  }
});
