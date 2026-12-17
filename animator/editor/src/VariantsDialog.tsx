import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { compareVariantSamples, type VariantSample } from "./session";
import type {
  AnimDocument,
  AnimatorSession,
  Clip,
} from "./session";
import type { BakeMotionVariantCommand } from "./session/commands";
import type { Vec2 } from "./session/types";

type Channel = { node: string; rotation: number; x: number; y: number };

type VariantNodeSample = {
  id: string;
  local: {
    translation: Vec2;
    rotation_rad: number;
    scale: Vec2;
  };
};

type VariantPreview = {
  index: number;
  seed: number;
  support_drift: { samples: number; max_drift_units: number; max_drift_time_s: number };
  samples: { time_s: number; nodes: VariantNodeSample[] }[];
};

type Preview = {
  variants: VariantPreview[];
  nodes: string[];
  times: number[];
  comparison?: ReturnType<typeof compareVariantSamples>;
};

const MAX_TIMES = 8;
const MAX_VARIANTS = 16;
const MAX_FPS = 120;

const radians = (degrees: number) => (degrees * Math.PI) / 180;

function sampleTimes(start: number, end: number): number[] {
  if (!(end > start)) return [start];
  const count = Math.min(MAX_TIMES, 5);
  return Array.from({ length: count }, (_, index) =>
    index === count - 1 ? end : start + ((end - start) * index) / (count - 1),
  );
}

export function VariantsDialog({
  session,
  revision,
  doc,
  clip,
  skin,
  apply,
  close,
}: {
  session: AnimatorSession;
  revision: number;
  doc: AnimDocument;
  clip?: Clip;
  skin: string;
  apply: (command: BakeMotionVariantCommand) => Record<string, unknown>[];
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [clipId, setClipId] = useState(clip?.id ?? doc.clips[0]?.id ?? "");
  const active = doc.clips.find((item) => item.id === clipId) ?? doc.clips[0];
  const duration = active?.duration_s ?? 0;
  const joints = doc.skeleton.nodes;
  const firstJoint =
    active?.transform_tracks.find((track) =>
      joints.some((node) => node.id === track.node),
    )?.node ?? joints[0]?.id ?? "";
  const rootJoint =
    joints.find((node) => node.parent === null)?.id ?? firstJoint;
  const [seed, setSeed] = useState("7");
  const [count, setCount] = useState("2");
  const [keyInterval, setKeyInterval] = useState("0.5");
  const [samples, setSamples] = useState("21");
  const [channels, setChannels] = useState<Channel[]>([
    { node: firstJoint, rotation: 6, x: 0.2, y: 0 },
  ]);
  const [support, setSupport] = useState(rootJoint);
  const [start, setStart] = useState("0");
  const [end, setEnd] = useState(String(duration));
  const [fps, setFps] = useState("20");
  const [variant, setVariant] = useState("0");
  const [preview, setPreview] = useState<Preview>();
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);

  // A committed bake advances the revision, so the comparison that produced it
  // no longer describes the open document.
  useEffect(() => {
    setPreview(undefined);
  }, [revision]);

  function chooseClip(next: string) {
    setClipId(next);
    const nextClip = doc.clips.find((item) => item.id === next);
    setEnd(String(nextClip?.duration_s ?? 0));
    setPreview(undefined);
    setStatus("");
  }

  function request(): BakeMotionVariantCommand["request"] {
    if (!active) throw Error("Choose a clip.");
    const parsedSeed = Number(seed);
    if (!Number.isSafeInteger(parsedSeed) || parsedSeed < 0)
      throw Error("Seed must be a non-negative integer.");
    const parsedCount = Number(count);
    if (!Number.isInteger(parsedCount) || parsedCount < 1 || parsedCount > MAX_VARIANTS)
      throw Error(`Variant count must be between 1 and ${MAX_VARIANTS}.`);
    const parsedInterval = Number(keyInterval);
    if (!(parsedInterval > 0) || parsedInterval > active.duration_s)
      throw Error("Key interval must be positive and no longer than the clip.");
    const parsedSamples = Number(samples);
    if (!Number.isInteger(parsedSamples) || parsedSamples < 2)
      throw Error("Sample count must be an integer of at least 2.");
    if (channels.length === 0) throw Error("Add at least one noise channel.");
    const seen = new Set<string>();
    for (const channel of channels) {
      if (!channel.node) throw Error("Choose a joint for every channel.");
      if (seen.has(channel.node))
        throw Error("Choose a different joint for each channel.");
      seen.add(channel.node);
    }
    if (!support) throw Error("Choose a support joint.");
    return {
      clip: active.id,
      skin,
      seed: parsedSeed,
      count: parsedCount,
      key_interval_s: parsedInterval,
      channels: channels.map((channel) => ({
        node: channel.node,
        translation_units: { x: channel.x, y: channel.y },
        rotation_rad: radians(channel.rotation),
      })),
      support: { node: support },
      sample_count: parsedSamples,
    };
  }

  function previewVariants(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setStatus("");
    try {
      const base = request();
      const nodes = Array.from(
        new Set([...base.channels.map((channel) => channel.node), base.support.node]),
      );
      const times = sampleTimes(Number(start), Number(end));
      const response = session.previewMotionVariants({
        request: base,
        times_s: times,
        nodes,
      });
      if (!response.ok) {
        const failure = response.error as { message?: string; code?: string } | undefined;
        throw Error(failure?.message ?? failure?.code ?? "Variant preview failed.");
      }
      const variants = (response.variants ?? []) as VariantPreview[];
      if (variants.length === 0) throw Error("No variants were generated.");
      const comparison =
        variants.length > 1
          ? compareVariantSamples(
              variants[0].samples as unknown as VariantSample[],
              variants[0].samples as unknown as VariantSample[],
              variants[1].samples as unknown as VariantSample[],
              { requested: times, nodes },
            )
          : undefined;
      setPreview({ variants, nodes, times, comparison });
      setVariant(variants[0].index.toString());
    } catch (e) {
      setPreview(undefined);
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  function bake() {
    setError("");
    setStatus("");
    try {
      if (!active) throw Error("Choose a clip.");
      if (!preview) throw Error("Preview the variants before baking.");
      const base = request();
      const start_s = Number(start);
      const end_s = Number(end);
      if (!Number.isFinite(start_s) || !Number.isFinite(end_s))
        throw Error("Interval bounds must be finite numbers.");
      if (start_s < 0 || end_s > active.duration_s || end_s < start_s)
        throw Error("Interval must lie inside the clip and start at or before its end.");
      const parsedFps = Number(fps);
      if (!Number.isInteger(parsedFps) || parsedFps < 1 || parsedFps > MAX_FPS)
        throw Error(`Bake fps must be an integer between 1 and ${MAX_FPS}.`);
      const index = Number(variant);
      if (!preview.variants.some((item) => item.index === index))
        throw Error("Choose a generated variant to bake.");
      const metrics = apply({
        type: "bake_motion_variant",
        request: base,
        variant: index,
        start_s,
        end_s,
        fps: parsedFps,
      });
      const report = metrics.find((entry) => entry.type === "bake_motion_variant");
      setStatus(
        report
          ? `Baked variant ${index + 1} · ${String(report.frames)} frames · keys ${String(report.keys_before)} → ${String(report.keys_after)} · one undo`
          : `Baked variant ${index + 1} · one undo`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  const jointOptions = joints.map(({ id, name }) => (
    <option key={id} value={id}>
      {name} · {id}
    </option>
  ));
  const comparison = preview?.comparison;
  const changed = comparison?.times.filter((time) => time.difference_count > 0) ?? [];

  return (
    <dialog
      ref={dialog}
      className="transfer generator variantsDialog"
      aria-label="Motion variants"
      onCancel={close}
    >
      <strong>Motion variants</strong>
      <form onSubmit={previewVariants}>
        <div className="generateGrid">
          <fieldset onChange={() => setPreview(undefined)}>
            <legend>Procedural controls</legend>
            <div className="generateFields">
              <label>
                Base clip
                <select
                  aria-label="Base clip"
                  value={clipId}
                  onChange={(event) => chooseClip(event.target.value)}
                >
                  {doc.clips.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name || item.id}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Seed
                <input
                  aria-label="Seed"
                  type="number"
                  min={0}
                  step="1"
                  value={seed}
                  onChange={(event) => setSeed(event.target.value)}
                />
              </label>
              <label>
                Variant count
                <input
                  aria-label="Variant count"
                  type="number"
                  min={1}
                  max={MAX_VARIANTS}
                  step="1"
                  value={count}
                  onChange={(event) => setCount(event.target.value)}
                />
              </label>
              <label>
                Key interval (s)
                <input
                  aria-label="Key interval (s)"
                  type="number"
                  min="0"
                  step="any"
                  value={keyInterval}
                  onChange={(event) => setKeyInterval(event.target.value)}
                />
              </label>
              <label>
                Sample count
                <input
                  aria-label="Sample count"
                  type="number"
                  min={2}
                  step="1"
                  value={samples}
                  onChange={(event) => setSamples(event.target.value)}
                />
              </label>
              <label>
                Support joint
                <select
                  aria-label="Support joint"
                  value={support}
                  onChange={(event) => setSupport(event.target.value)}
                >
                  {jointOptions}
                </select>
              </label>
            </div>
            <h4>Noise channels</h4>
            {channels.map((channel, index) => (
              <div className="variantChannel" key={index}>
                <label>
                  Channel joint
                  <select
                    aria-label="Channel joint"
                    value={channel.node}
                    onChange={(event) =>
                      setChannels((current) =>
                        current.map((entry, position) =>
                          position === index
                            ? { ...entry, node: event.target.value }
                            : entry,
                        ),
                      )
                    }
                  >
                    <option value="">Choose joint…</option>
                    {jointOptions}
                  </select>
                </label>
                <label>
                  Rotation amplitude (°)
                  <input
                    aria-label="Rotation amplitude (°)"
                    type="number"
                    step="any"
                    value={channel.rotation}
                    onChange={(event) =>
                      setChannels((current) =>
                        current.map((entry, position) =>
                          position === index
                            ? { ...entry, rotation: event.target.valueAsNumber }
                            : entry,
                        ),
                      )
                    }
                  />
                </label>
                <label>
                  X amplitude (units)
                  <input
                    aria-label="X amplitude (units)"
                    type="number"
                    step="any"
                    value={channel.x}
                    onChange={(event) =>
                      setChannels((current) =>
                        current.map((entry, position) =>
                          position === index
                            ? { ...entry, x: event.target.valueAsNumber }
                            : entry,
                        ),
                      )
                    }
                  />
                </label>
                <label>
                  Y amplitude (units)
                  <input
                    aria-label="Y amplitude (units)"
                    type="number"
                    step="any"
                    value={channel.y}
                    onChange={(event) =>
                      setChannels((current) =>
                        current.map((entry, position) =>
                          position === index
                            ? { ...entry, y: event.target.valueAsNumber }
                            : entry,
                        ),
                      )
                    }
                  />
                </label>
                <button
                  type="button"
                  aria-label={`Remove channel ${index + 1}`}
                  onClick={() =>
                    setChannels((current) => current.filter((_, position) => position !== index))
                  }
                  disabled={channels.length === 1}
                >
                  Remove
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() => {
                const used = new Set(channels.map((channel) => channel.node));
                const next = joints.find((node) => !used.has(node.id))?.id ?? "";
                setChannels((current) => [
                  ...current,
                  { node: next, rotation: 0, x: 0.1, y: 0 },
                ]);
              }}
            >
              Add channel
            </button>
            <p>
              Each variant seeds independent offsets per channel. The support
              point stays at its base position.
            </p>
          </fieldset>
          <fieldset>
            <legend>Compare and bake</legend>
            <div className="generateFields">
              <label>
                Variant
                <select
                  aria-label="Bake variant"
                  value={variant}
                  onChange={(event) => setVariant(event.target.value)}
                  disabled={!preview}
                >
                  {(preview?.variants ?? []).map((item) => (
                    <option key={item.index} value={item.index}>
                      Variant {item.index + 1} · seed {item.seed}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Interval start (s)
                <input
                  aria-label="Interval start (s)"
                  type="number"
                  min="0"
                  step="any"
                  value={start}
                  onChange={(event) => setStart(event.target.value)}
                />
              </label>
              <label>
                Interval end (s)
                <input
                  aria-label="Interval end (s)"
                  type="number"
                  min="0"
                  step="any"
                  value={end}
                  onChange={(event) => setEnd(event.target.value)}
                />
              </label>
              <label>
                Bake fps
                <input
                  aria-label="Bake fps"
                  type="number"
                  min={1}
                  max={MAX_FPS}
                  step="1"
                  value={fps}
                  onChange={(event) => setFps(event.target.value)}
                />
              </label>
            </div>
            <h4>Variants</h4>
            {preview ? (
              <ul className="variantList">
                {preview.variants.map((item) => (
                  <li key={item.index}>
                    <span>
                      Variant {item.index + 1} · seed {item.seed} · drift{" "}
                      {item.support_drift.max_drift_units.toExponential(2)} units ·{" "}
                      {item.samples.length} samples
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <small>Preview to compare generated variants.</small>
            )}
            {comparison && (
              <div className="variantCompare">
                <p>
                  Variant 1 vs 2 · {comparison.difference_count} channel differences
                  {comparison.truncated ? " · truncated" : ""}
                </p>
                {changed.length === 0 ? (
                  <small>No sampled channel differences between the first two variants.</small>
                ) : (
                  <ul>
                    {changed.slice(0, 4).map((time) => (
                      <li key={time.time_s ?? "?"}>
                        <span>
                          {time.time_s?.toFixed(2)}s · {time.difference_count}
                        </span>
                        <small>
                          {time.nodes
                            .slice(0, 2)
                            .map(
                              (node) =>
                                `${node.node}: ${node.fields
                                  .map((field) => field.field)
                                  .join(", ")}`,
                            )
                            .join("; ")}
                        </small>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            <button type="button" onClick={bake} disabled={!preview}>
              Bake interval
            </button>
            {status && <small role="status">{status}</small>}
          </fieldset>
        </div>
        {error && <div role="alert">{error}</div>}
        <div className="clipActions">
          <span>
            {active
              ? `${active.name || active.id} · ${active.duration_s}s · one revision per bake`
              : "Choose a clip"}
          </span>
          <div className="space" />
          <button type="button" onClick={close}>
            Close
          </button>
          <button type="submit" disabled={!active}>
            Preview variants
          </button>
        </div>
      </form>
    </dialog>
  );
}
