// Render parametric preview sheets for review.
//
//   AVENGINE_ANIMATOR_NATIVE_PREVIEW=/abs/path/storyboard_sheet_bin \
//   node reference/parametric-previews.mjs [--out runs/parametric-motion/previews]
//
// The script builds every parametric jump, action and gesture on the humanoid
// reference rig through the parametric layer, renders one six-cell sheet per
// template plus one sheet per expressive pose preset, and writes an index with
// the frames, the byte count and the SHA-256 of every capture. It never edits a
// committed document: the rig is opened, the clips are generated, the sheets are
// written under the run directory, and the process exits.
//
// The renderer is the native preview sidecar, so no browser is involved and the
// captures are the production draw list. Without the sidecar environment the
// script reports the missing configuration and writes nothing.

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { MOTION_TEMPLATES, POSE_PRESETS } from "../animator/mcp/parametric-motion.mjs";
import { openMcpServer, repoRoot } from "../animator/mcp/tests/stdio-client.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const RIG_PATH = join(HERE, "humanoid/animator.ron");
const PREVIEW_BIN = process.env.AVENGINE_ANIMATOR_NATIVE_PREVIEW;
const PREVIEW_ROOT = process.env.AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT ?? repoRoot;

/** Pose presets worth one sheet each; the rest are covered by the clip sheets. */
const POSE_SHEETS = [
  "neutral",
  "anticipation",
  "apex",
  "strike_deep",
  "shrug_lift",
  "point_aim",
  "nod_down",
];

/** Six evenly spaced cells inside the clip. */
const CELL_TIMES = (duration) => [0, 0.2, 0.4, 0.6, 0.8, 1].map((fraction) => Number((duration * fraction).toFixed(3)));

const outArg = process.argv.indexOf("--out");
const OUT_DIR = resolve(process.env.PWD ?? process.cwd(), outArg > 0 ? process.argv[outArg + 1] : "runs/parametric-motion/previews");

if (!PREVIEW_BIN) {
  console.error(
    "AVENGINE_ANIMATOR_NATIVE_PREVIEW must name the absolute prebuilt sidecar path (see consumers/native-preview/README.md)",
  );
  process.exit(2);
}

await mkdir(OUT_DIR, { recursive: true });

const rigText = await readFile(RIG_PATH, "utf8");
const server = await openMcpServer({
  env: {
    AVENGINE_ANIMATOR_NATIVE_PREVIEW: PREVIEW_BIN,
    AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT: PREVIEW_ROOT,
  },
});

/** Call one tool and keep both the text envelope and any image block. */
async function capture(name, args) {
  const reply = await server.callRaw(name, args);
  const text = (reply.content ?? []).find((part) => part.type === "text");
  const image = (reply.content ?? []).find((part) => part.type === "image");
  if (reply.isError) throw new Error(`${name}: ${text?.text ?? "failed"}`);
  return { body: JSON.parse(text.text), png: image ? Buffer.from(image.data, "base64") : undefined };
}

const entries = [];

try {
  const opened = await server.call("animator_open", { content: rigText });
  if (!opened.ok) throw new Error(`animator_open failed: ${JSON.stringify(opened)}`);
  const document = (await server.call("animator_inspect", { mode: "snapshot" })).document;

  for (const template of Object.keys(MOTION_TEMPLATES)) {
    // One `replace_document` through the advertised motion tool: the clip and
    // its keys commit as one revision, which is the same operation an agent
    // calls, so a sheet cannot show a clip nothing else could produce.
    const applied = await server.call("animator_motion", {
      operation: "apply",
      base_revision: (await server.call("animator_inspect", {})).revision,
      template,
      controls: { clip: template },
    });
    if (!applied.ok) throw new Error(`${template} apply: ${JSON.stringify(applied.error)}`);
    const preview = await server.call("animator_motion", {
      operation: "preview",
      template,
      controls: { clip: template },
    });
    if (!preview.ok) throw new Error(`${template} preview: ${JSON.stringify(preview.error)}`);

    const times = CELL_TIMES(applied.duration_s);
    const { body, png } = await capture("animator_native_preview", {
      project: "reference/humanoid",
      clip: applied.clip,
      skin: "humanoid",
      times_s: times,
      cell_width: 256,
      cell_height: 256,
      columns: 3,
    });
    const path = join(OUT_DIR, `${template}.png`);
    await writeFile(path, png);
    entries.push({
      kind: "clip",
      template,
      clip_kind: applied.kind,
      clip: applied.clip,
      duration_s: applied.duration_s,
      controls: preview.controls,
      // The authored key times, so a reviewer can name the impact or the
      // landing without deriving it from a phase fraction.
      key_times_s: applied.key_times,
      phases: preview.phases.map((phase) => ({ preset: phase.preset, time_s: phase.time_s })),
      revision: applied.revision,
      times_s: body.times_s,
      path: path.slice(repoRoot.length + 1),
      bytes: png.length,
      sha256: createHash("sha256").update(png).digest("hex"),
    });
  }

  // Pose sheets need the clip-free document: a native preview request that
  // omits `clip` falls back to the first clip in the document, whose keys would
  // override the pose channels, so reopen the rig before posing it.
  const reopened = await server.call("animator_open", { content: rigText });
  if (!reopened.ok) throw new Error(`reopen before poses failed: ${JSON.stringify(reopened)}`);

  for (const preset of POSE_SHEETS) {
    const posed = await server.call("animator_motion", {
      operation: "apply",
      base_revision: (await server.call("animator_inspect", {})).revision,
      preset,
    });
    if (!posed.ok) throw new Error(`${preset} apply: ${JSON.stringify(posed.error)}`);

    const { png } = await capture("animator_native_preview", {
      project: "reference/humanoid",
      skin: "humanoid",
      times_s: [0],
      cell_width: 320,
      cell_height: 320,
      columns: 1,
      framing: "document",
    });
    const path = join(OUT_DIR, `pose-${preset}.png`);
    await writeFile(path, png);
    entries.push({
      kind: "pose",
      preset,
      summary: POSE_PRESETS[preset].summary,
      nodes: posed.nodes,
      skipped: posed.skipped,
      revision: posed.revision,
      path: path.slice(repoRoot.length + 1),
      bytes: png.length,
      sha256: createHash("sha256").update(png).digest("hex"),
    });

    const undone = await server.call("animator_undo", { base_revision: posed.revision });
    if (!undone.ok) throw new Error(`${preset} undo: ${JSON.stringify(undone.error)}`);
  }

  const index = {
    format: 1,
    note: "Parametric motion and pose-preset preview sheets for review. Generated by reference/parametric-previews.mjs.",
    rig: "reference/humanoid/animator.ron",
    renderer: "native preview sidecar (animator_native_preview)",
    reviewer: "Astra",
    entries,
  };
  const indexPath = join(OUT_DIR, "index.json");
  await writeFile(indexPath, `${JSON.stringify(index, null, 2)}\n`, "utf8");
  console.log(`wrote ${entries.length} sheets and ${indexPath}`);
} finally {
  await server.close();
}
