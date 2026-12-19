// Review cost harness: what one review pass costs through existing MCP tools.
//
// The same rig, the same brief and the same arguments are driven through four
// review workflows:
//
//   1. `per_frame`         one preview per frame at the brief's frame rate;
//   2. `storyboard`        one `animator_storyboard` sheet over the clip;
//   3. `storyboard_replay` the same sheet re-read from its revision-bound handle;
//   4. `focused_inspection` summary, one bounded clip-key page and the issue list;
//
// plus two book-keeping workflows:
//
//   5. `revision_summary`  one read-only `animator_apply { preview: true }` diff;
//   6. `retry_probe`       one refused write followed by the corrected retry;
//   7. `reviewer_signal`   the read-only diagnostics a reviewer sees for seeded
//                          timing, silhouette and contact defects and for an
//                          intentional accent.
//
// Every byte is measured from the real tool envelopes. Provider usage is not
// measured here because no model and no paid API is started; token counts are
// labelled estimates from text bytes only and images are never converted to
// tokens. Image bytes are synthetic, so the harness measures the accounting a
// workflow causes, not the artwork a renderer would compress.
//
// The harness reads the committed motion-quality fixtures and the committed
// `tools.json`; it invents no fixture, opens no browser and needs no GPU.

import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { deflateSync } from "node:zlib";

import { composeScope } from "../scope.mjs";
import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";
import { composeStoryboard, STORYBOARD_TOOL } from "../storyboard.mjs";

const HERE = new URL("./", import.meta.url);

/** Fixed brief every workflow shares: one rig, one clip, one frame rate. */
export const BRIEF = Object.freeze({
  document: "flawed",
  clip: "limb_collapse",
  skin: "bench",
  fps: 24,
  first_frame: 0,
  last_frame: 24,
  cell_px: 256,
  storyboard: Object.freeze({
    mode: "representative",
    sample_count: 8,
    layout: Object.freeze({ columns: 4, cell_width: 256, cell_height: 256 }),
  }),
  inspection: Object.freeze({ key_page_limit: 12, issue_sample_count: 33 }),
  revision: Object.freeze({
    node: "arm",
    channel: "rotation",
    time_s: 0.5,
    value_rad: 0.35,
  }),
  reviewer: Object.freeze({
    timing: Object.freeze({
      document: "flawed",
      clip: "broken_loop",
      thresholds: Object.freeze({
        joint_break_units: 0.5,
        loop_gap_units: 0.5,
        loop_velocity_units_per_s: 10.0,
      }),
      expect: Object.freeze(["loop_gap", "loop_velocity"]),
    }),
    silhouette: Object.freeze({
      document: "flawed",
      clip: "limb_collapse",
      thresholds: Object.freeze({
        joint_break_units: 1.0,
        speed_units_per_s: 300.0,
        ground_y_units: 0.0,
        ground_nodes: Object.freeze(["tip"]),
      }),
      expect: Object.freeze(["joint_break", "ground_penetration"]),
    }),
    contact: Object.freeze({
      document: "flawed",
      clip: "sliding_plant",
      contact_windows: Object.freeze([
        Object.freeze({ node: "tip", start_s: 0.3, end_s: 0.9, max_slide_units: 1.0 }),
      ]),
      thresholds: Object.freeze({ joint_break_units: 0.5, speed_units_per_s: 500.0 }),
      expect: Object.freeze(["foot_slide"]),
    }),
    accent: Object.freeze({
      document: "stylized",
      clip: "stylized_snap",
      defect: Object.freeze({
        joint_break_units: 0.5,
        loop_gap_units: 0.5,
      }),
      polish: Object.freeze({
        loop_gap_units: 0.5,
        loop_velocity_units_per_s: 0.5,
        speed_units_per_s: 100.0,
        rotation_rad_per_s: 3.0,
        jerk_units_per_s3: 500.0,
      }),
      exceptions: Object.freeze([
        Object.freeze({
          check: "smoothness",
          from_s: 0,
          to_s: 2,
          reason: "authored snap accent",
          stylization: true,
        }),
        Object.freeze({
          check: "loop",
          from_s: 0,
          to_s: 0.05,
          reason: "the pop enters faster than it leaves",
          stylization: true,
        }),
      ]),
    }),
  }),
});

const BYTES_PER_TOKEN = 4;

// ---------------------------------------------------------------------------
// Deterministic synthetic artwork
// ---------------------------------------------------------------------------

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let value = n;
  for (let bit = 0; bit < 8; bit += 1)
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunkOf(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/**
 * One deterministic RGBA PNG: smooth ramps plus a fixed diagonal stripe, so the
 * bytes are stable across hosts and still hold more entropy than a flat fill.
 *
 * @param {{ width: number, height: number, seed?: number }} options
 * @returns {Buffer}
 */
function pngOf({ width, height, seed = 0 }) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const stride = 1 + width * 4;
  const rows = Buffer.alloc(stride * height, 0);
  for (let y = 0; y < height; y += 1) {
    const row = y * stride;
    rows[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const at = row + 1 + x * 4;
      const stripe = (x + y + seed * 7) % 24 < 3 ? 40 : 0;
      rows[at] = (x * 255) / Math.max(1, width - 1);
      rows[at + 1] = (y * 255) / Math.max(1, height - 1);
      rows[at + 2] = (seed * 53 + stripe) % 256;
      rows[at + 3] = 255;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunkOf("IHDR", header),
    chunkOf("IDAT", deflateSync(rows)),
    chunkOf("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Stub preview owner: answers one preview request with one deterministic PNG of
 * the exact artwork grid the planner asked for, and records every request.
 *
 * @returns {{ calls: object[], call: (name: string, args: object) => Promise<object> }}
 */
export function createStubRenderer() {
  const calls = [];
  return {
    calls,
    async call(name, args) {
      calls.push({ name, args });
      const columns = Number(args.columns);
      const rows = Math.ceil(args.times_s.length / columns);
      const width = columns * Number(args.cell_width);
      const height = rows * Number(args.cell_height);
      const image = pngOf({ width, height, seed: calls.length });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ ok: true, revision: 0, times_s: args.times_s }),
          },
          { type: "image", data: image.toString("base64"), mimeType: "image/png" },
        ],
        isError: false,
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Measurement
// ---------------------------------------------------------------------------

function textOf(result) {
  const content = Array.isArray(result?.content) ? result.content : [];
  return content
    .filter((item) => item?.type === "text" && typeof item.text === "string")
    .map((item) => item.text)
    .join("");
}

function imagesOf(result) {
  const content = Array.isArray(result?.content) ? result.content : [];
  return content.filter((item) => item?.type === "image" && typeof item.data === "string");
}

function envelopeOf(result) {
  try {
    const parsed = JSON.parse(textOf(result));
    return parsed !== null && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * One session ledger: every request that crosses the tool surface, with its
 * measured bytes. Nested entries are the reads a composed tool makes on its own
 * behalf; they count as calls but never as client bytes.
 */
function createLedger() {
  const entries = [];
  let workflow = "setup";

  return {
    entries,
    begin(label) {
      workflow = label;
    },
    record(name, args, result, started_at, nested) {
      const request = JSON.stringify({
        jsonrpc: "2.0",
        id: entries.length + 1,
        method: "tools/call",
        params: { name, arguments: args },
      });
      const images = imagesOf(result);
      const text = textOf(result);
      let cached = false;
      const envelope = envelopeOf(result);
      if (envelope?.cached === true) cached = true;
      entries.push({
        workflow,
        tool: name,
        nested: nested === true,
        ok: result?.isError !== true,
        request_bytes: Buffer.byteLength(request),
        args_bytes: Buffer.byteLength(JSON.stringify(args ?? {})),
        text_out_bytes: Buffer.byteLength(text),
        image_count: images.length,
        image_wire_bytes: images.reduce((total, image) => total + image.data.length, 0),
        image_png_bytes: images.reduce(
          (total, image) => total + Buffer.from(image.data, "base64").length,
          0,
        ),
        cached,
        duration_ms: Math.round(performance.now() - started_at),
      });
      return result;
    },
  };
}

function summarize(entries) {
  const top = entries.filter((entry) => !entry.nested);
  const nested = entries.filter((entry) => entry.nested);
  let retries = 0;
  for (let index = 1; index < top.length; index += 1) {
    const previous = top[index - 1];
    if (!previous.ok && previous.tool === top[index].tool) retries += 1;
  }
  const total = (rows, key) => rows.reduce((sum, row) => sum + (row[key] ?? 0), 0);
  return {
    client_calls: top.length,
    internal_calls: nested.length,
    calls_total: entries.length,
    retries,
    cached_calls: top.filter((entry) => entry.cached).length,
    failed_calls: top.filter((entry) => !entry.ok).length,
    args_bytes: total(top, "args_bytes"),
    request_bytes: total(top, "request_bytes"),
    text_in_bytes: total(top, "args_bytes"),
    text_out_bytes: total(top, "text_out_bytes"),
    image_count: total(top, "image_count"),
    image_wire_bytes: total(top, "image_wire_bytes"),
    image_png_bytes: total(top, "image_png_bytes"),
    internal_text_bytes: total(nested, "request_bytes") + total(nested, "text_out_bytes"),
    tools: [...new Set(entries.map((entry) => entry.tool))].sort(),
  };
}

/** Budget headroom: a byte may grow by a tenth plus a fixed slack, a call not at all. */
export const REGRESSION_RULES = Object.freeze({ bytes_headroom: 0.1, bytes_slack: 256 });

/**
 * Turn one measured summary into the ceiling a later run must stay under.
 * Calls, images and retries are structural, so their budget equals the
 * measurement. Text and image bytes allow a tenth plus 256 B of envelope
 * formatting headroom; the measured floor each budget came from stays in the
 * committed baseline next to it.
 *
 * @param {object} summary One measured workflow summary.
 * @returns {object} The workflow's regression budget.
 */
export function budgetOf(summary) {
  const bytes = (value) =>
    Math.ceil(value * (1 + REGRESSION_RULES.bytes_headroom)) + REGRESSION_RULES.bytes_slack;
  return {
    client_calls: summary.client_calls,
    internal_calls: summary.internal_calls,
    retries: summary.retries,
    failed_calls: summary.failed_calls,
    image_count: summary.image_count,
    text_in_bytes: bytes(summary.text_in_bytes),
    text_out_bytes: bytes(summary.text_out_bytes),
    internal_text_bytes: bytes(summary.internal_text_bytes),
    image_wire_bytes: summary.image_wire_bytes === 0 ? 0 : bytes(summary.image_wire_bytes),
    image_png_bytes: summary.image_png_bytes === 0 ? 0 : bytes(summary.image_png_bytes),
  };
}

function estimateOf(summary) {
  return {
    text_tokens: Math.ceil((summary.text_in_bytes + summary.text_out_bytes) / BYTES_PER_TOKEN),
    image_tokens: null,
    note:
      "Text tokens are a bytes/4 estimate, not provider usage. Image tokens are not " +
      "estimated because the conversion belongs to a provider and no provider is called.",
  };
}

// ---------------------------------------------------------------------------
// Workflows
// ---------------------------------------------------------------------------

function frameTimes() {
  const frames = [];
  for (let frame = BRIEF.first_frame; frame <= BRIEF.last_frame; frame += 1) {
    frames.push(frame / BRIEF.fps);
  }
  return frames;
}

async function perFrame(send, renderer) {
  for (const time_s of frameTimes()) {
    await send("animator_native_preview", {
      project: BRIEF.document,
      clip: BRIEF.clip,
      skin: BRIEF.skin,
      times_s: [time_s],
      cell_width: BRIEF.cell_px,
      cell_height: BRIEF.cell_px,
      columns: 1,
    });
  }
  return renderer.calls.length;
}

async function storyboardThenReplay(send, ledger) {
  const planned = await send(STORYBOARD_TOOL, {
    project: BRIEF.document,
    clip: BRIEF.clip,
    skin: BRIEF.skin,
    mode: BRIEF.storyboard.mode,
    sample_count: BRIEF.storyboard.sample_count,
    layout: { ...BRIEF.storyboard.layout },
  });
  const body = envelopeOf(planned);
  if (body?.ok !== true || typeof body.handle !== "string") {
    throw new Error(`storyboard did not return a handle: ${textOf(planned).slice(0, 200)}`);
  }
  const handle = body.handle;

  ledger.begin("storyboard_replay");
  const replayed = await send(STORYBOARD_TOOL, { handle });
  const replayBody = envelopeOf(replayed);
  if (replayBody?.ok !== true || replayBody.cached !== true) {
    throw new Error(`storyboard replay was not cached: ${textOf(replayed).slice(0, 200)}`);
  }
  return { planned: body, replay: replayBody };
}

async function focusedInspection(send) {
  await send("animator_inspect", { mode: "summary" });
  await send("animator_inspect", {
    mode: "clip_keys",
    clip: BRIEF.clip,
    limit: BRIEF.inspection.key_page_limit,
  });
  await send("animator_analyze", {
    clip: BRIEF.clip,
    skin: BRIEF.skin,
    sample_count: BRIEF.inspection.issue_sample_count,
    // The issues page is a scoped read over one target, so it is named here
    // rather than left to the advertised default.
    target: "motion",
    mode: "issues",
  });
}

async function revisionSummary(send, base_revision) {
  await send("animator_inspect", { mode: "summary" });
  const previewed = await send("animator_apply", {
    base_revision,
    preview: true,
    command: {
      type: "set_keyframe",
      clip: BRIEF.clip,
      node: BRIEF.revision.node,
      channel: BRIEF.revision.channel,
      time_s: BRIEF.revision.time_s,
      value: BRIEF.revision.value_rad,
      interpolation: { mode: "linear" },
    },
  });
  const body = envelopeOf(previewed);
  if (body?.ok !== true) throw new Error(`revision preview refused: ${textOf(previewed).slice(0, 200)}`);
  return body;
}

async function retryProbe(send, base_revision) {
  const command = {
    type: "set_keyframe",
    clip: BRIEF.clip,
    node: BRIEF.revision.node,
    channel: BRIEF.revision.channel,
    time_s: BRIEF.revision.time_s,
    value: BRIEF.revision.value_rad,
    interpolation: { mode: "linear" },
  };
  const refused = await send("animator_apply", {
    base_revision: base_revision + 5,
    preview: true,
    command,
  });
  if (envelopeOf(refused)?.error?.code !== "stale_revision") {
    throw new Error(`expected a stale_revision refusal, got ${textOf(refused).slice(0, 200)}`);
  }
  const corrected = await send("animator_apply", { base_revision, preview: true, command });
  if (envelopeOf(corrected)?.ok !== true) {
    throw new Error(`corrected retry refused: ${textOf(corrected).slice(0, 200)}`);
  }
}

async function reviewerSignal(send, ledger, documents) {
  const signal = { timing: null, silhouette: null, contact: null, accent: null };
  const reportFor = async (brief, report) => {
    const result = await send("animator_analyze", {
      clip: brief.clip,
      skin: BRIEF.skin,
      sample_count: 65,
      thresholds: { ...brief.thresholds },
      ...(brief.contact_windows ? { contact_windows: brief.contact_windows.map((w) => ({ ...w })) } : {}),
      mode: "report",
      report: { frame_rate: BRIEF.fps, ...report },
    });
    const body = envelopeOf(result);
    if (body?.ok !== true) throw new Error(`report refused: ${textOf(result).slice(0, 200)}`);
    return body.report;
  };
  const kindsOf = (report) => [...new Set(report.findings.map((finding) => finding.kind))].sort();

  const { timing, silhouette, contact, accent } = BRIEF.reviewer;

  await send("animator_open", { content: documents.flawed });
  for (const [name, brief] of [
    ["timing", timing],
    ["silhouette", silhouette],
    ["contact", contact],
  ]) {
    const report = await reportFor(brief, {});
    const found = kindsOf(report);
    signal[name] = {
      detected: found,
      expected: [...brief.expect].sort(),
      ok: brief.expect.every((kind) => found.includes(kind)),
      findings: report.findings.length,
      affected_frames: report.affected_frames.length,
    };
  }

  await send("animator_open", { content: documents.stylized });
  const defect = await reportFor(
    { clip: accent.clip, thresholds: accent.defect },
    {},
  );
  const polish = await reportFor(
    { clip: accent.clip, thresholds: accent.polish },
    { exceptions: accent.exceptions.map((exception) => ({ ...exception })) },
  );
  const annotated = polish.findings.filter((finding) => finding.intentional !== null);
  signal.accent = {
    defect_findings: defect.findings.length,
    defect_clean: defect.findings.length === 0,
    polish_findings: polish.findings.length,
    intentional_findings: annotated.length,
    stylized: annotated.every((finding) => finding.intentional?.stylization === true),
    reasons: [...new Set(annotated.map((finding) => finding.intentional?.reason))].sort(),
    preserved: annotated.length > 0 && defect.findings.length === 0,
  };
  return signal;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Run every workflow once on one session and return the measured receipt.
 *
 * @returns {Promise<object>}
 */
export async function runReviewCostBenchmark() {
  const documents = {
    flawed: await readFile(new URL("../../../reference/motion-quality/flawed/animator.ron", HERE), "utf8"),
    stylized: await readFile(new URL("../../../reference/motion-quality/stylized/animator.ron", HERE), "utf8"),
  };
  const toolNames = JSON.parse(await readFile(new URL("../tools.json", HERE), "utf8")).map(
    (tool) => tool.name,
  );

  const ledger = createLedger();
  const renderer = createStubRenderer();

  const store = composeTargets(composeScope(await createStandalone(), { mode: "standalone" }));

  // A composed tool reads the document and renders on its own behalf. Those
  // calls are recorded as nested so their bytes stay out of the client total
  // while their execution stays visible in the call count.
  let insideComposedTool = false;
  const composed = composeStoryboard(
    {
      async call(name, args) {
        if (!insideComposedTool) {
          return name === "animator_native_preview"
            ? renderer.call(name, args)
            : store.call(name, args);
        }
        const started = performance.now();
        const result =
          name === "animator_native_preview"
            ? await renderer.call(name, args)
            : await store.call(name, args);
        return ledger.record(name, args, result, started, true);
      },
      close: () => store.close(),
    },
    { mode: "standalone" },
  );

  // One client-facing send: top-level calls are the workflow's own requests.
  const sendTop = async (name, args) => {
    const started = performance.now();
    const composedCall = name === STORYBOARD_TOOL;
    if (composedCall) insideComposedTool = true;
    let result;
    try {
      result = await composed.call(name, args ?? {});
    } finally {
      if (composedCall) insideComposedTool = false;
    }
    return ledger.record(name, args ?? {}, result, started, false);
  };

  try {
    ledger.begin("setup");
    const opened = await sendTop("animator_open", { content: documents.flawed });
    if (envelopeOf(opened)?.ok !== true) {
      throw new Error(`fixture did not open: ${textOf(opened).slice(0, 200)}`);
    }
    const baseRevision = envelopeOf(opened).revision ?? 0;

    ledger.begin("per_frame");
    await perFrame(sendTop, renderer);
    const perFrameCalls = renderer.calls.length;

    ledger.begin("storyboard");
    const sheet = await storyboardThenReplay(sendTop, ledger);

    ledger.begin("focused_inspection");
    await focusedInspection(sendTop);

    ledger.begin("revision_summary");
    await revisionSummary(sendTop, baseRevision);

    ledger.begin("retry_probe");
    await retryProbe(sendTop, baseRevision);

    ledger.begin("reviewer_signal");
    const signal = await reviewerSignal(sendTop, ledger, documents);

    const workflows = {};
    for (const name of [
      "setup",
      "per_frame",
      "storyboard",
      "storyboard_replay",
      "focused_inspection",
      "revision_summary",
      "retry_probe",
      "reviewer_signal",
    ]) {
      const entries = ledger.entries.filter((entry) => entry.workflow === name);
      if (entries.length === 0 && name !== "setup") continue;
      const summary = summarize(entries);
      workflows[name] = { ...summary, estimate: estimateOf(summary) };
    }

    const used = new Set(ledger.entries.map((entry) => entry.tool));
    const unknown = [...used].filter((name) => !toolNames.includes(name)).sort();
    const schemaBytes = Buffer.byteLength(
      JSON.stringify(
        JSON.parse(await readFile(new URL("../tools.json", HERE), "utf8")),
        null,
        0,
      ),
    );

    return {
      format: 1,
      brief: BRIEF,
      discovery: {
        tool_count: toolNames.length,
        schema_bytes: schemaBytes,
        schema_calls_per_session: 1,
        estimate_schema_tokens: Math.ceil(schemaBytes / BYTES_PER_TOKEN),
        note:
          "One tools/list reply per session; every workflow then reuses the " +
          "schemas it already has. Composed tools report the reads they made " +
          "in their own `discovery` field.",
      },
      setup: workflows.setup,
      workflows,
      provider: {
        measured: false,
        provider_calls: 0,
        billed_tokens: null,
        reason:
          "The harness drives MCP tools only. No model, judge or paid API is started, " +
          "so provider usage is zero for this run and is not inferred from bytes.",
      },
      estimates: {
        text_tokens_per_workflow: Object.fromEntries(
          Object.entries(workflows).map(([name, summary]) => [name, summary.estimate.text_tokens]),
        ),
        image_tokens: null,
        note:
          "Separate from provider usage: text tokens are a bytes/4 estimate and image " +
          "tokens are left unestimated.",
      },
      signal,
      compatibility: {
        tools_used: [...used].sort(),
        unknown_tools: unknown,
        frame_calls: perFrameCalls,
        storyboard_handle: String(sheet.planned.handle),
        storyboard_cached: sheet.replay.cached === true,
      },
    };
  } finally {
    await composed.close();
  }
}

// Runnable directly: print the measured receipt as JSON for a one-off capture.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const receipt = await runReviewCostBenchmark();
  process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
}
