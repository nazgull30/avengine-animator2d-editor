// Numeric harness for the animator video adapter: option validation, preset
// geometry, the reel/frame map, framing math and the adapter's module
// boundaries. No pixels, no browser, no image inspection, no uploads.
//
//   node tests/video-render.mjs [evidence-dir]
//
// The modules under test are pure TypeScript: they load through native Node
// type stripping where it is available (Node >= 22.18) and through Vite's SSR
// module loader otherwise, so no browser and no WebGL are needed.
import { readFile, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import assert from "node:assert/strict";

// An explicit evidence dir is honoured; otherwise every run gets a fresh
// private directory so the harness never writes to a fixed machine path.
const outDir =
  process.argv[2] ??
  (await mkdtemp(join(tmpdir(), "animator-videorender-evidence-")));
const src = fileURLToPath(new URL("../src/video/", import.meta.url));
const root = fileURLToPath(new URL("../", import.meta.url));
await mkdir(outDir, { recursive: true });

let viteServer = null;
const STRIPPING = new Set(["ERR_UNKNOWN_FILE_EXTENSION", "ERR_NO_TYPESCRIPT", "ERR_INVALID_TYPESCRIPT_SYNTAX"]);

/** Import a module of `src/video` (path relative to it) without a browser. */
async function load(relative) {
  const url = new URL(`../src/video/${relative}`, import.meta.url);
  try {
    return await import(url.href);
  } catch (error) {
    if (!STRIPPING.has(error?.code)) throw error;
    if (!viteServer) {
      const { createServer } = await import("vite");
      viteServer = await createServer({
        root,
        server: { middlewareMode: true, hmr: false },
        logLevel: "error",
      });
    }
    return viteServer.ssrLoadModule(`/src/video/${relative}`);
  }
}

// The suite runs inside try/finally so a failed check still closes Vite.
try {
  const plan = await load("render/plan.ts");
  const fit = await load("render/fit.ts");

const results = [];
function pass(name, detail) {
  results.push({ name, status: "pass", detail });
  console.log(`PASS ${name}: ${detail}`);
}
function check(name, detail, body) {
  try {
    body();
    pass(name, detail());
  } catch (error) {
    results.push({ name, status: "fail", detail: String(error?.message ?? error) });
    console.log(`FAIL ${name}: ${error?.message ?? error}`);
    throw error;
  }
}
function rejects(name, code, body) {
  check(
    name,
    () => `rejected with ${code}`,
    () => {
      let thrown = null;
      try {
        body();
      } catch (error) {
        thrown = error;
      }
      assert.ok(thrown, `${name}: expected a rejection`);
      assert.ok(thrown instanceof plan.VideoExportError, `${name}: wrong error type`);
      assert.equal(thrown.code, code, `${name}: code ${thrown.code}`);
    },
  );
}

const base = {
  clip: null,
  skin: null,
  format: "mp4",
  preset: "standard",
  background: "#101418",
  repeats: 1,
};

// ---------------------------------------------------------------------------
// Presets
// ---------------------------------------------------------------------------

check(
  "presets",
  () => JSON.stringify(plan.PRESETS),
  () => {
    assert.deepEqual({ ...plan.PRESETS.compact }, { size: 360, fps: 24 });
    assert.deepEqual({ ...plan.PRESETS.standard }, { size: 512, fps: 30 });
    assert.deepEqual({ ...plan.PRESETS.high }, { size: 720, fps: 60 });
  },
);

check(
  "preset-geometry",
  () => "validateOptions carries the preset size and fps",
  () => {
    for (const [preset, expected] of Object.entries(plan.PRESETS)) {
      const settings = plan.validateOptions({ ...base, preset });
      assert.equal(settings.size, expected.size);
      assert.equal(settings.fps, expected.fps);
      assert.equal(settings.preset, preset);
    }
  },
);

// ---------------------------------------------------------------------------
// Option validation
// ---------------------------------------------------------------------------

check(
  "options-accepted",
  () => "opaque mp4 and transparent webm/gif/png settings normalized",
  () => {
    assert.deepEqual(plan.validateOptions(base), {
      format: "mp4",
      preset: "standard",
      size: 512,
      fps: 30,
      background: "#101418",
      transparent: false,
      repeats: 1,
      maxBytes: undefined,
    });
    const webm = plan.validateOptions({ ...base, format: "webm", background: "transparent" });
    assert.equal(webm.transparent, true);
    assert.equal(webm.background, "transparent");
    const png = plan.validateOptions({ ...base, format: "png", background: "transparent" });
    assert.equal(png.transparent, true);
    assert.equal(png.background, "transparent");
    assert.equal(plan.FORMATS.includes("png"), true);
    assert.equal(plan.validateOptions({ ...base, format: "gif", background: "#0aB12c" }).background, "#0aB12c");
    assert.equal(plan.validateOptions({ ...base, repeats: 10 }).repeats, 10);
    assert.equal(plan.validateOptions({ ...base, maxBytes: 1 }).maxBytes, 1);
    assert.equal(
      plan.validateOptions({ ...base, maxBytes: plan.MAX_BYTES_CEILING }).maxBytes,
      67_108_864,
    );
  },
);

rejects("options-format", "invalid_input", () =>
  plan.validateOptions({ ...base, format: "avi" }),
);
rejects("options-preset", "invalid_input", () =>
  plan.validateOptions({ ...base, preset: "ultra" }),
);
rejects("options-background-name", "invalid_input", () =>
  plan.validateOptions({ ...base, background: "red" }),
);
rejects("options-background-short", "invalid_input", () =>
  plan.validateOptions({ ...base, background: "#12345" }),
);
rejects("options-background-alpha", "invalid_input", () =>
  plan.validateOptions({ ...base, background: "#10141880" }),
);
rejects("options-background-hex", "invalid_input", () =>
  plan.validateOptions({ ...base, background: "#GGGGGG" }),
);
rejects("options-background-missing", "invalid_input", () =>
  plan.validateOptions({ ...base, background: undefined }),
);
rejects("options-mp4-transparent", "transparent_unsupported", () =>
  plan.validateOptions({ ...base, format: "mp4", background: "transparent" }),
);
rejects("options-repeats-zero", "invalid_input", () =>
  plan.validateOptions({ ...base, repeats: 0 }),
);
rejects("options-repeats-eleven", "invalid_input", () =>
  plan.validateOptions({ ...base, repeats: 11 }),
);
rejects("options-repeats-fraction", "invalid_input", () =>
  plan.validateOptions({ ...base, repeats: 1.5 }),
);
rejects("options-repeats-string", "invalid_input", () =>
  plan.validateOptions({ ...base, repeats: "2" }),
);
rejects("options-maxbytes-zero", "invalid_input", () =>
  plan.validateOptions({ ...base, maxBytes: 0 }),
);
rejects("options-maxbytes-ceiling", "invalid_input", () =>
  plan.validateOptions({ ...base, maxBytes: plan.MAX_BYTES_CEILING + 1 }),
);
rejects("options-maxbytes-fraction", "invalid_input", () =>
  plan.validateOptions({ ...base, maxBytes: 1024.5 }),
);
rejects("options-clip-type", "invalid_input", () =>
  plan.validateOptions({ ...base, clip: 7 }),
);

// ---------------------------------------------------------------------------
// Reel planning
// ---------------------------------------------------------------------------

const document = {
  clips: [
    { id: "idle", duration_s: 1 },
    { id: "walk", duration_s: 0.5 },
    { id: "attack", duration_s: 2 },
  ],
  skins: [{ id: "hero" }, { id: "alt" }],
  default_skin: "hero",
};

check(
  "reel-document-order",
  () => "all clips in document order at 24 fps",
  () => {
    const reel = plan.planReel(document, null, 24, 1);
    assert.deepEqual(
      reel.segments.map((segment) => [segment.clip, segment.frames, segment.startFrame, segment.count]),
      [
        ["idle", 24, 0, 24],
        ["walk", 12, 24, 12],
        ["attack", 48, 36, 48],
      ],
    );
    assert.equal(reel.frameCount, 84);
    assert.equal(reel.sampleCount, 84);
    assert.equal(reel.fps, 24);
  },
);

check(
  "reel-repeats",
  () => "repeats multiply output frames, not measured samples",
  () => {
    const reel = plan.planReel(document, null, 24, 3);
    assert.deepEqual(
      reel.segments.map((segment) => segment.count),
      [72, 36, 144],
    );
    assert.equal(reel.frameCount, 252);
    assert.equal(reel.sampleCount, 84);
    assert.deepEqual(
      reel.segments.map((segment) => segment.startFrame),
      [0, 72, 108],
    );
  },
);

check(
  "reel-explicit-clip",
  () => "single clip reel",
  () => {
    const reel = plan.planReel(document, "walk", 30, 2);
    assert.equal(reel.segments.length, 1);
    assert.deepEqual(
      { ...reel.segments[0] },
      { clip: "walk", frames: 15, repeats: 2, duration_s: 0.5, startFrame: 0, count: 30 },
    );
    assert.equal(reel.frameCount, 30);
    assert.equal(reel.sampleCount, 15);
  },
);

check(
  "reel-fps-scaling",
  () => "frames follow fps and cover [0, duration)",
  () => {
    assert.equal(plan.framesForClip(1, 24), 24);
    assert.equal(plan.framesForClip(1, 30), 30);
    assert.equal(plan.framesForClip(0.5, 60), 30);
    assert.equal(plan.framesForClip(0.01, 60), 1);
    assert.equal(plan.framesForClip(0, 60), 1);
    assert.equal(plan.framesForClip(-1, 60), 1);
    assert.equal(plan.framesForClip(Number.NaN, 60), 1);
    assert.equal(plan.framesForClip(1.001, 24), 25);
  },
);

rejects("reel-unknown-clip", "invalid_input", () =>
  plan.planReel(document, "missing", 24, 1),
);
rejects("reel-empty-document", "invalid_input", () =>
  plan.planReel({ clips: [], skins: [], default_skin: "hero" }, null, 24, 1),
);
rejects("reel-workload", "workload_exceeded", () =>
  plan.planReel(
    {
      clips: [
        { id: "a", duration_s: 60 },
        { id: "b", duration_s: 60 },
      ],
      skins: [],
      default_skin: "hero",
    },
    null,
    60,
    5,
  ),
);

check(
  "reel-workload-bound",
  () => `exactly ${plan.MAX_OUTPUT_FRAMES} frames is accepted`,
  () => {
    const reel = plan.planReel({ clips: [{ id: "a", duration_s: 60 }], skins: [], default_skin: "s" }, null, 60, 5);
    assert.equal(reel.frameCount, 18_000);
    assert.equal(reel.sampleCount, 3_600);
    assert.throws(
      () =>
        plan.planReel(
          { clips: [{ id: "a", duration_s: 60 }], skins: [], default_skin: "s" },
          null,
          60,
          5.0001,
        ),
      (error) => error.code === "invalid_input",
      "a fractional repeat is not a workload error",
    );
  },
);

check(
  "skin-resolution",
  () => "explicit skin wins, null falls back to the document default",
  () => {
    assert.equal(plan.resolveSkin(document, null), "hero");
    assert.equal(plan.resolveSkin(document, "alt"), "alt");
    assert.throws(
      () => plan.resolveSkin(document, "ghost"),
      (error) => error.code === "invalid_input",
    );
    assert.throws(
      () => plan.resolveSkin({ ...document, default_skin: "" }, null),
      (error) => error.code === "invalid_input",
    );
  },
);

check(
  "clip-resolution",
  () => "null returns every clip id in document order",
  () => {
    assert.deepEqual(plan.resolveClips(document, null), ["idle", "walk", "attack"]);
    assert.deepEqual(plan.resolveClips(document, "walk"), ["walk"]);
  },
);

// ---------------------------------------------------------------------------
// Frame map
// ---------------------------------------------------------------------------

check(
  "frame-map-boundaries",
  () => "frame index maps to clip, pass and time",
  () => {
    const reel = plan.planReel(document, null, 24, 2);
    assert.deepEqual({ ...plan.frameAt(reel, 0) }, { clip: "idle", time_s: 0, pass: 0 });
    const lastIdle = plan.frameAt(reel, 23);
    assert.equal(lastIdle.clip, "idle");
    assert.equal(lastIdle.time_s, 23 / 24);
    assert.equal(lastIdle.pass, 0);
    const secondPass = plan.frameAt(reel, 24);
    assert.equal(secondPass.clip, "idle");
    assert.equal(secondPass.time_s, 0);
    assert.equal(secondPass.pass, 1);
    const transition = plan.frameAt(reel, 48);
    assert.equal(transition.clip, "walk");
    assert.equal(transition.time_s, 0);
    assert.equal(transition.pass, 0);
    const walkLast = plan.frameAt(reel, 71);
    assert.equal(walkLast.clip, "walk");
    assert.equal(walkLast.time_s, 11 / 24);
    assert.equal(walkLast.pass, 1);
    assert.equal(plan.frameAt(reel, 72).clip, "attack");
    const final = plan.frameAt(reel, reel.frameCount - 1);
    assert.equal(final.clip, "attack");
    assert.equal(final.pass, 1);
    assert.ok(final.time_s <= 2);
  },
);

check(
  "frame-map-bounds",
  () => "out-of-range and non-integer indexes return null",
  () => {
    const reel = plan.planReel(document, null, 24, 1);
    assert.equal(plan.frameAt(reel, -1), null);
    assert.equal(plan.frameAt(reel, reel.frameCount), null);
    assert.equal(plan.frameAt(reel, 1.5), null);
    assert.equal(plan.frameAt(reel, Number.NaN), null);
  },
);

check(
  "reel-samples",
  () => "one measured sample per clip frame, independent of repeats",
  () => {
    const reel = plan.planReel(document, null, 24, 4);
    const samples = plan.reelSamples(reel);
    assert.equal(samples.length, reel.sampleCount);
    assert.equal(samples.length, 84);
    assert.deepEqual({ ...samples[0] }, { clip: "idle", time_s: 0, pass: 0 });
    assert.equal(samples[24].clip, "walk");
    assert.equal(samples[36].clip, "attack");
    for (const sample of samples) {
      assert.ok(Number.isFinite(sample.time_s) && sample.time_s >= 0);
      assert.equal(sample.pass, 0);
    }
  },
);

// ---------------------------------------------------------------------------
// Framing
// ---------------------------------------------------------------------------

check(
  "framing-padding",
  () => "padding scales with the frame edge and never collapses",
  () => {
    assert.equal(fit.padding(360), 11);
    assert.equal(fit.padding(512), 16);
    assert.equal(fit.padding(720), 23);
    assert.equal(fit.padding(32), 8);
    assert.equal(fit.padding(1024), 32);
  },
);

check(
  "framing-union",
  () => "rect unions and joint points grow the measured bounds",
  () => {
    assert.equal(fit.unionBounds(null, null), null);
    assert.deepEqual(fit.unionBounds(null, { x: 1, y: 2, width: 3, height: 4 }), {
      x: 1,
      y: 2,
      width: 3,
      height: 4,
    });
    assert.deepEqual(
      fit.unionBounds({ x: 0, y: 0, width: 10, height: 10 }, { x: -5, y: 4, width: 5, height: 8 }),
      { x: -5, y: 0, width: 15, height: 12 },
    );
    assert.deepEqual(fit.unionPoint(null, 3, -4), { x: 3, y: -4, width: 0, height: 0 });
    assert.deepEqual(fit.unionPoint({ x: 0, y: 0, width: 2, height: 2 }, 5, 5), {
      x: 0,
      y: 0,
      width: 5,
      height: 5,
    });
    assert.equal(fit.unionPoint(null, Number.NaN, 0), null);
    assert.equal(fit.unionBounds(null, { x: Number.NaN, y: 0, width: 1, height: 1 }), null);
  },
);

check(
  "framing-camera",
  () => "one fixed camera fits the union into the frame with padding",
  () => {
    assert.deepEqual(fit.fitCamera(null, 360), { center: { x: 0, y: 0 }, zoom: 1 });
    assert.deepEqual(fit.fitCamera({ x: 4, y: 4, width: 0, height: 0 }, 360), {
      center: { x: 4, y: 4 },
      zoom: 1,
    });
    const wide = fit.fitCamera({ x: -100, y: 0, width: 200, height: 50 }, 360);
    assert.equal(wide.center.x, 0);
    assert.equal(wide.center.y, 25);
    assert.deepEqual(wide.zoom, (360 - 22) / 200);
    const tall = fit.fitCamera({ x: 0, y: 0, width: 50, height: 200 }, 512);
    assert.equal(tall.zoom, (512 - 32) / 200);
    // The fitted union exactly fills the usable square on its limiting axis.
    const rect = { x: -20, y: -160, width: 40, height: 300 };
    const camera = fit.fitCamera(rect, 720);
    const scaledW = rect.width * camera.zoom;
    const scaledH = rect.height * camera.zoom;
    assert.equal(Math.round(Math.max(scaledW, scaledH)), 720 - 2 * fit.padding(720));
    assert.ok(fit.padding(720) * 2 < 720);
  },
);

// ---------------------------------------------------------------------------
// Module boundaries: lazy encoder/stage imports, pure planning modules
// ---------------------------------------------------------------------------

const adapter = await readFile(join(src, "exportVideo.ts"), "utf8");
const planSource = await readFile(join(src, "render/plan.ts"), "utf8");
const fitSource = await readFile(join(src, "render/fit.ts"), "utf8");

check(
  "adapter-contract",
  () => "VideoOptions and exportVideo keep the agreed shape",
  () => {
    assert.match(adapter, /export type VideoOptions = \{/);
    for (const field of [
      "clip: string | null",
      "skin: string | null",
      'format: "mp4" | "webm" | "gif" | "webp" | "png"',
      'preset: "compact" | "standard" | "high"',
      "background: string",
      "repeats: number",
      "maxBytes?: number",
    ]) {
      assert.ok(adapter.includes(field), `VideoOptions is missing ${field}`);
    }
    assert.match(adapter, /PreviewPose/);
    for (const staticallyImported of [
      'from "../Stage"',
      'from "./render/stage"',
      'from "./encode"',
      'from "../capture/export"',
      'from "../capture/editor"',
      'from "./capture/source"',
    ]) {
      const statement = new RegExp(`^import(?! type )[^;]*${staticallyImported.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "m");
      assert.equal(statement.test(adapter), false, `${staticallyImported} must be a lazy import`);
    }
    assert.match(adapter, /await import\("\.\/encode"\)/);
    assert.match(adapter, /await import\("\.\/capture\/source"\)/);
    assert.match(adapter, /await import\("\.\.\/capture\/editor"\)/);
    assert.match(adapter, /await import\("\.\.\/capture\/export"\)/);
  },
);

check(
  "planning-is-pure",
  () => "plan and fit never touch the DOM, Pixi or the session",
  () => {
    for (const [name, source] of [
      ["plan.ts", planSource],
      ["fit.ts", fitSource],
    ]) {
      for (const forbidden of ["pixi.js", "../session", "../Stage", "window.", "getContext("]) {
        assert.equal(source.includes(forbidden), false, `${name} must not use ${forbidden}`);
      }
    }
    assert.match(planSource, /MAX_BYTES_CEILING = 67_108_864/);
    assert.match(planSource, /MAX_OUTPUT_FRAMES = 18_000/);
  },
);

check(
  "adapter-no-side-channels",
  () => "the adapter has no upload, recorder, audio or document edit path",
  () => {
    for (const forbidden of ["fetch(", "XMLHttpRequest", "MediaRecorder", "AudioContext", "session.apply(", "session.batch("]) {
      assert.equal(adapter.includes(forbidden), false, `adapter must not use ${forbidden}`);
    }
    assert.ok(adapter.includes("editorCaptureSource({"), "adapter must sample the real session through the shared capture source");
  },
);

// ---------------------------------------------------------------------------

const report = {
  suite: "video-render",
  base: execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  counts: {
    pass: results.filter((entry) => entry.status === "pass").length,
    fail: results.filter((entry) => entry.status === "fail").length,
  },
  results,
};
await writeFile(join(outDir, "video-render.json"), JSON.stringify(report, null, 2));
console.log(
  `\nvideo-render: ${report.counts.pass} passed, ${report.counts.fail} failed -> ${outDir}/video-render.json`,
);
} finally {
  await viteServer?.close();
}
