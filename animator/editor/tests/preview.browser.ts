import { ImageAssets } from "../src/imageAssets";
import { renderPreview, type PreviewOptions } from "../src/preview";
import { createAnimatorSession } from "../src/session";

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason);
}

export async function test([orbit, ik]: string[]) {
  const session = await createAnimatorSession();
  const images = new ImageAssets();
  const captures: Record<string, string> = {};
  const active = document.body.appendChild(document.createElement("canvas"));
  const live = active.getContext("2d")!;
  live.fillRect(0, 0, 10, 10);
  const untouched = active.toDataURL();
  const current = Object.freeze({ clip: "wave", skin: "orbit" });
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
    const data = await renderPreview(session, images, current, options);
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
  try {
    session.loadJson(orbit);
    await capture("single", {});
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
    return captures;
  } finally {
    session.dispose();
    images.dispose();
    active.remove();
  }
}
