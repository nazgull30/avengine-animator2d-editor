import { ImageAssets } from "../src/imageAssets";
import {
  previewDeviceStats,
  renderComparisonPreview,
  renderPreview,
  type PreviewOptions,
} from "../src/preview";
import { createAnimatorSession } from "../src/session";

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason);
}

const rest = (x: number, y: number) => ({
  translation: { x, y },
  rotation_rad: 0,
  scale: { x: 1, y: 1 },
});

function comparisonDoc(withTail: boolean) {
  const nodes = [
    { id: "root", name: "Root", parent: null, rest: rest(0, 0), local: rest(0, 0), length: null },
    { id: "body", name: "Body", parent: "root", rest: rest(0, 0), local: rest(0, 0), length: null },
    ...(withTail
      ? [{ id: "tail", name: "Tail", parent: "root", rest: rest(5, 0), local: rest(5, 0), length: null }]
      : []),
  ];
  const slots = [
    { id: "box_slot", name: "Box Slot", bone: "body", layer: "base", default_attachment: "box", draw_order: 0 },
    ...(withTail
      ? [{ id: "tail_slot", name: "Tail Slot", bone: "tail", layer: "base", default_attachment: "tail", draw_order: 1 }]
      : []),
  ];
  const skinSlots = [
    {
      slot: "box_slot",
      attachments: [{
        id: "box", name: "Box", pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
        kind: { kind: "rect", size: { x: 2, y: 2 } },
      }],
    },
    ...(withTail
      ? [{
          slot: "tail_slot",
          attachments: [{
            id: "tail", name: "Tail", pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
            kind: { kind: "rect", size: { x: 0.5, y: 0.5 } },
          }],
        }]
      : []),
  ];
  return {
    schema_version: 3,
    name: "comparison",
    units: { pixels_per_unit: 1 },
    skeleton: { nodes },
    slots,
    skins: [{ id: "default", name: "Default", slots: skinSlots }],
    default_skin: "default",
    layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
    clips: [{
      id: "hold", name: "Hold", duration_s: 1, looping: false, mask: null,
      transform_tracks: [], attachment_tracks: [], draw_order_tracks: [], events: [],
    }],
  };
}

export async function test([orbit, ik]: string[], backend = "webgpu") {
  const session = await createAnimatorSession();
  const images = new ImageAssets();
  const captures: Record<string, string> = {};
  const active = document.body.appendChild(document.createElement("canvas"));
  const live = active.getContext("2d")!;
  live.fillRect(0, 0, 10, 10);
  const untouched = active.toDataURL();
  const current = Object.freeze({ clip: "wave", skin: "orbit" });
  // One sheet is one offscreen device: the checks assert that every render opens
  // exactly one and releases it again, so a preview never accumulates devices.
  function oneDevice(
    before: ReturnType<typeof previewDeviceStats>,
    after: ReturnType<typeof previewDeviceStats>,
  ) {
    check(after.opened - before.opened === 1, "a sheet did not use exactly one device");
    check(after.closed === after.opened, "an offscreen device was not released");
    check(after.backend === backend, `preview used ${after.backend}, expected ${backend}`);
  }
  async function capture(name: string, overrides: Partial<PreviewOptions>) {
    const options = {
      times_s: [0.75],
      cell_width: 216,
      cell_height: 240,
      columns: 3,
      bones: false,
      ...overrides,
    };
    const before = JSON.stringify(session.snapshot());
    const devices = previewDeviceStats();
    const data = await renderPreview(session, images, current, options);
    oneDevice(devices, previewDeviceStats());
    check(data.startsWith("iVBORw0KGgo"), "not raw PNG base64");
    check(before === JSON.stringify(session.snapshot()), "session changed");
    check(
      document.querySelectorAll("canvas").length === 1 &&
        active.toDataURL() === untouched,
      "live canvas changed",
    );
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const { cell_width: w, cell_height: h, columns, times_s } = options;
    const cols = Math.min(columns, times_s.length);
    check(
      image.width === w * cols &&
        image.height === h * Math.ceil(times_s.length / cols),
      "PNG dimensions",
    );
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(image, 0, 0);
    const frames = times_s.map((_, i) => {
      const x = (i % cols) * w,
        y = Math.floor(i / cols) * h;
      const label = ctx.getImageData(
        x,
        times_s.length > 1 ? y + h - 18 : y + h - 24,
        w,
        18,
      ).data;
      check(
        label.some((v, j) => j % 4 === 0 && v > 200),
        "missing timestamp",
      );
      const pixels = ctx.getImageData(x, y, w, h - 18).data;
      check(
        pixels.some((v, j) => j % 4 === 0 && v > 80),
        "empty pose",
      );
      return pixels;
    });
    captures[name] = data;
    return frames;
  }
  let second: Awaited<ReturnType<typeof createAnimatorSession>> | null = null;
  try {
    session.loadJson(orbit);
    await capture("single", {});
    // The same request renders the same bytes: the sheet depends only on the
    // document, the poses and the fitted camera, never on device state.
    const repeated = await renderPreview(session, images, current, {
      times_s: [0.75],
      cell_width: 216,
      cell_height: 240,
      columns: 3,
      bones: false,
    });
    check(repeated === captures.single, "repeated preview differs");
    await capture("bones", { bones: true });
    check(captures.single !== captures.bones, "bones invisible");
    const frames = await capture("wave", {
      times_s: [0, 0.25, 0.75, 1, 1.5, 0],
    });
    check(
      frames[0].some((v, i) => frames[2][i] !== v),
      "wave poses identical",
    );
    check(
      frames[0].every((v, i) => frames[5][i] === v),
      "repeat pose drift",
    );
    await capture("small", {
      times_s: Array.from({ length: 12 }, (_, i) => i / 12),
      columns: 6,
      cell_width: 64,
      cell_height: 64,
    });
    const cleanOverlay = await capture("overlays-clean", {});
    check(
      captures["overlays-clean"] === captures.single,
      "default preview changed when overlays were not requested",
    );
    const motionPathFrames = await capture("motion-path-overlay", {
      overlays: ["motion_path"],
      node: "forearm.R",
    });
    check(
      motionPathFrames.length > 0 &&
        JSON.stringify(motionPathFrames) !== JSON.stringify(cleanOverlay),
      "motion path overlay invisible",
    );
    const balanceFrames = await capture("balance-overlay", {
      overlays: ["silhouette_balance"],
    });
    check(
      balanceFrames.length > 0 &&
        JSON.stringify(balanceFrames) !== JSON.stringify(cleanOverlay) &&
        JSON.stringify(balanceFrames) !== JSON.stringify(motionPathFrames),
      "balance overlay invisible or identical to motion path",
    );
    let missingNodeFailed = false;
    try {
      await renderPreview(session, images, current, {
        times_s: [0.75],
        cell_width: 128,
        cell_height: 128,
        columns: 1,
        bones: false,
        overlays: ["motion_path"],
        node: "missing-node",
      });
    } catch {
      missingNodeFailed = true;
    }
    check(missingNodeFailed, "missing motion path node was not rejected");
    // Reference frames come from read-only motion diagnostics: error issues
    // first, then the other issue peaks and per-node acceleration peaks.
    const report = session.diagnoseMotion({
      clip: "wave",
      pose: null,
      skin: "orbit",
      sample_count: 33,
      thresholds: {
        ground_y_units: 1e6,
        ground_nodes: ["head"],
        speed_units_per_s: 0,
      },
    }).report;
    const errors = report.issues
      .filter((issue) => issue.severity === "error")
      .map((issue) => issue.time_s);
    check(errors.length > 0, "missing diagnostic error peak");
    const peakTimes = [
      ...new Set([
        ...errors,
        ...report.issues
          .filter((issue) => issue.severity !== "error")
          .map((issue) => issue.time_s),
        ...report.nodes.map((node) => node.acceleration_peak_time_s),
      ]),
    ]
      .slice(0, 12)
      .sort((left, right) => left - right);
    check(peakTimes.includes(errors[0]), "error peak dropped");
    await capture("diagnostic-peaks", {
      times_s: peakTimes,
      columns: Math.min(4, peakTimes.length),
    });
    session.loadJson(ik);
    const rig = { clip: "idle", skin: "default", bones: true };
    await capture("ik", { ...rig, times_s: [0, 0.5, 0.9] });
    const doc = JSON.parse(ik);
    doc.skins[0].slots[0].attachments[0].kind = {
      kind: "image",
      asset: "test",
      size: { x: 1.2, y: 1.5 },
    };
    session.loadJson(JSON.stringify(doc));
    await capture("missing", rig);
    const blob = await (
      await fetch(`data:image/png;base64,${captures.single}`)
    ).blob();
    await images.load(
      "test",
      new File([blob], "test.png", { type: "image/png" }),
    );
    await capture("bound", rig);
    const texture = images.resolve("test");
    check(
      typeof texture !== "string" &&
        !texture.destroyed &&
        !texture.source.destroyed,
      "shared texture destroyed",
    );
    check(captures.bound !== captures.missing, "image ignored");

    // Two document versions in one synchronized sheet: shared union scale,
    // matching time labels, and unchanged live document and undo/redo history.
    session.loadJson(orbit);
    const originalDoc = JSON.stringify(session.snapshot().document);
    const editedRevision = session.setKeyframe(session.revision, {
      clip: "wave",
      node: "root",
      channel: "rotation",
      time_s: 0.25,
      value: 0.1,
      interpolation: { mode: "linear" },
    });
    check(editedRevision === 1, "expected one undoable edit");
    second = await createAnimatorSession();
    second.loadJson(orbit);
    const liveBefore = JSON.stringify(session.snapshot());
    const otherBefore = JSON.stringify(second.snapshot());
    const comparisonDevices = previewDeviceStats();
    const editedPng = await renderComparisonPreview(
      [{ session, label: "edited" }, { session: second, label: "original" }],
      images,
      { clip: "wave", skin: "orbit" },
      { times_s: [0.25, 0.75], cell_width: 192, cell_height: 192, columns: 2, bones: false },
    );
    oneDevice(comparisonDevices, previewDeviceStats());
    check(editedPng.startsWith("iVBORw0KGgo"), "comparison not PNG");
    captures["comparison-orbit"] = editedPng;
    check(JSON.stringify(session.snapshot()) === liveBefore, "live document changed");
    check(JSON.stringify(second.snapshot()) === otherBefore, "second version changed");
    const undone = session.undo(session.revision);
    check(undone === editedRevision + 1, "undo revision");
    check(JSON.stringify(session.snapshot().document) === originalDoc, "undo did not restore original document");
    const redone = session.redo(session.revision);
    check(redone === editedRevision + 2, "redo revision");
    check(JSON.stringify(session.snapshot().document) === JSON.stringify(JSON.parse(liveBefore).document), "redo did not restore edited document");

    session.loadJson(JSON.stringify(comparisonDoc(false)));
    second.loadJson(JSON.stringify(comparisonDoc(true)));
    const syntheticBefore = JSON.stringify(session.snapshot());
    const otherSyntheticBefore = JSON.stringify(second.snapshot());
    const syntheticDevices = previewDeviceStats();
    const comparison = await renderComparisonPreview(
      [{ session, label: "before" }, { session: second, label: "after" }],
      images,
      { clip: "hold", skin: "default" },
      { times_s: [0, 0.5], cell_width: 256, cell_height: 256, columns: 2, bones: false },
    );
    check(JSON.stringify(session.snapshot()) === syntheticBefore, "synthetic live document changed");
    check(JSON.stringify(second.snapshot()) === otherSyntheticBefore, "synthetic second version changed");
    oneDevice(syntheticDevices, previewDeviceStats());
    const standaloneDevices = previewDeviceStats();
    const standalone = await renderPreview(
      session,
      images,
      { clip: "hold", skin: "default" },
      { times_s: [0], cell_width: 256, cell_height: 256, columns: 1, bones: false },
    );
    oneDevice(standaloneDevices, previewDeviceStats());
    async function decodePng(data: string) {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
      ctx.drawImage(image, 0, 0);
      return {
        width: image.width,
        height: image.height,
        data: ctx.getImageData(0, 0, image.width, image.height).data,
      };
    }
    type Decoded = Awaited<ReturnType<typeof decodePng>>;
    function region(img: Decoded, x: number, y: number, w: number, h: number) {
      const out = new Uint8Array(w * h * 4);
      for (let row = 0; row < h; row++) {
        const start = ((y + row) * img.width + x) * 4;
        out.set(img.data.subarray(start, start + w * 4), row * w * 4);
      }
      return out;
    }
    const sameBytes = (a: Uint8Array, b: Uint8Array) =>
      a.length === b.length && a.every((value, index) => value === b[index]);
    // Artwork against the sheet backdrop: the Rust renderer draws an
    // untextured attachment with the slot tint, so the check measures any
    // pixel that is not the sheet colour instead of one placeholder blue.
    // The comparison chip occupies the top rows on the left, so the scan
    // starts below it.
    function measureCell(img: Decoded, x0: number, y0: number, viewport: number) {
      let minX = 256, maxX = -1, minY = viewport, maxY = -1, count = 0, maxRun = 0;
      for (let y = 24; y < viewport; y++) {
        let run = 0;
        for (let x = 0; x < 256; x++) {
          const at = ((y0 + y) * img.width + x0 + x) * 4;
          const r = img.data[at], g = img.data[at + 1], b = img.data[at + 2];
          const distance = Math.abs(r - 32) + Math.abs(g - 36) + Math.abs(b - 44);
          if (distance > 24) {
            count++;
            run++;
            if (run > maxRun) maxRun = run;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          } else {
            run = 0;
          }
        }
      }
      return {
        count,
        maxRun,
        width: maxX >= minX ? maxX - minX + 1 : 0,
        height: maxY >= minY ? maxY - minY + 1 : 0,
      };
    }
    captures.comparison = comparison;
    const compared = await decodePng(comparison);
    check(compared.width === 512 && compared.height === 512, "comparison dimensions");
    // Keep the footer matching for both versions and distinct across times.
    const footerA0 = region(compared, 0, 238, 256, 18);
    const footerB0 = region(compared, 0, 494, 256, 18);
    const footerA1 = region(compared, 256, 238, 256, 18);
    const footerB1 = region(compared, 256, 494, 256, 18);
    check(sameBytes(footerA0, footerB0), "time labels differ between versions at 0s");
    check(sameBytes(footerA1, footerB1), "time labels differ between versions at 0.5s");
    check(!sameBytes(footerA0, footerA1), "distinct times share a label");
    check(footerA0.some((value, index) => index % 4 === 0 && value > 200), "missing comparison timestamp");
    check(!sameBytes(region(compared, 0, 0, 256, 24), region(compared, 0, 256, 256, 24)), "version labels missing");
    const a0 = measureCell(compared, 0, 0, 238);
    const a1 = measureCell(compared, 256, 0, 238);
    const b0 = measureCell(compared, 0, 256, 238);
    const b1 = measureCell(compared, 256, 256, 238);
    check(a0.count > 0 && b0.count > 0, "empty comparison cell");
    check(b0.width > a0.width + 60, "versions did not have differing bounds");
    check(Math.abs(a0.maxRun - b0.maxRun) <= 1, "common pixel scale differs across versions");
    check(Math.abs(a0.maxRun - a1.maxRun) <= 1 && Math.abs(b0.maxRun - b1.maxRun) <= 1, "pixel scale differs across times");
    const soloImg = await decodePng(standalone);
    const solo = measureCell(soloImg, 0, 0, 256);
    // A lone version fits its own artwork, while the comparison shares the
    // union scale of both versions. The renderer caps a camera scale at 64, so
    // the check compares the two fitted widths instead of an absolute gain.
    check(solo.maxRun > a0.maxRun * 1.4, "comparison ignored the common union scale");
    return captures;
  } finally {
    second?.dispose();
    session.dispose();
    images.dispose();
    active.remove();
  }
}
