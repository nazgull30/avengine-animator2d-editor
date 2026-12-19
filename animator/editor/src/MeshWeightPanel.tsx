// Mesh weight authoring panel and its stage vertex picker.
//
// The panel is the manual workflow for one selected part. An image part is
// replaced by a textured contour mesh traced from its bound artwork and either
// bound rigidly to the slot bone or weighted automatically across a bone chain;
// an existing mesh exposes normalized automatic weights, rigid binding,
// normalization, per-vertex influence inspection, numeric weight edits, locks
// and the paint brush. Every commit is one document command, so undo and redo
// work exactly as they do for geometry edits, and locked cells are never
// rewritten.
//
// The picker draws clickable hotspots on the same stage projection the weight
// overlay uses, so a vertex is selected on the stage instead of by index. While
// the panel is open the editor keeps stage and hierarchy picks away from the
// bone, which is what keeps the inspected vertex and vertex edits stable.

import { useEffect, useRef, useState } from "react";
import type { Command } from "./session/commands";
import type { Snapshot } from "./session/types";
import type { AnimDocument, MeshDraw, NodeId, Vec2 } from "./session/types";
import type { ImageAssets } from "./imageAssets";
import { MAX_CONVERT_COVERAGE, readAlphaMask } from "./imageAlpha";
import {
  automaticWeights,
  chainTo,
  imagePart,
  influenceRows,
  lockedAt,
  normalizeWeights,
  rigidBind,
  setVertexWeight,
  toggleLock,
  vertexTotal,
  weightParts,
  weightTarget,
  type WeightPart,
} from "./meshWeights";

export type MeshWeightsProps = {
  doc: AnimDocument;
  skin: string;
  revision: number;
  /** Hierarchy selection: the tip of the automatic-weight chain. */
  bone: NodeId;
  /** `slot/attachment` of the part being authored. */
  part: string;
  selectPart: (key: string) => void;
  /** Selected mesh vertex, shared with the stage picker. */
  vertex?: number;
  selectVertex: (vertex?: number) => void;
  /** Applies one command and returns the snapshot it produced. */
  apply: (command: Command) => Snapshot;
  images: ImageAssets;
  painting: boolean;
  paint: (painting: boolean) => void;
  /** Keep the influence overlay on the mesh this panel edits. */
  focusMesh: (attachment: string) => void;
};

const percent = (value: number) => `${Math.round(value * 1000) / 10}%`;

const round = (value: number) => Math.round(value * 1000) / 1000;

/** One numeric weight cell; it commits on blur or Enter, never per keystroke. */
function WeightCell(props: {
  bone: NodeId;
  value: number;
  locked: boolean;
  disabled: boolean;
  commit: (value: number) => void;
  report: (message: string) => void;
}) {
  const [draft, setDraft] = useState(() => String(round(props.value)));
  const latest = useRef(props.value);
  useEffect(() => {
    if (latest.current === props.value) return;
    latest.current = props.value;
    setDraft(String(round(props.value)));
  }, [props.value]);
  function commit() {
    const next = Number(draft);
    if (!Number.isFinite(next) || next < 0 || next > 1) {
      props.report("Weight must be a number between 0% and 100%.");
      setDraft(String(round(props.value)));
      return;
    }
    if (next === round(props.value)) return;
    props.commit(next);
  }
  return (
    <input
      type="number"
      className="weightCell"
      aria-label={`Weight of ${props.bone}`}
      title={props.locked
        ? `${props.bone} is locked at this vertex`
        : `Share of ${props.bone} at this vertex`}
      min={0}
      max={1}
      step={0.01}
      disabled={props.disabled || props.locked}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        commit();
      }}
    />
  );
}

export function MeshWeights(props: MeshWeightsProps) {
  const { doc, skin, bone, apply } = props;
  const parts = weightParts(doc, skin);
  const part: WeightPart | undefined =
    parts.find((entry) => entry.key === props.part) ?? parts[0];
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  /** Triangulation density for the traced contour; 0 keeps it boundary-only. */
  const [gridStep, setGridStep] = useState(8);
  const target = part && part.kind !== "image"
    ? weightTarget(doc, skin, part.key)
    : undefined;
  const rows = target ? influenceRows(target.kind) : [];
  const count = target ? target.kind.vertices.length : 0;
  const vertex = props.vertex !== undefined && props.vertex < count
    ? props.vertex
    : count ? 0 : undefined;
  const chain = part ? chainTo(doc.skeleton.nodes, part.bone, bone) : null;

  function run(
    edit: { command: Command } | { error: string },
    done: string,
  ) {
    if (!("command" in edit)) {
      setMessage(edit.error);
      return;
    }
    try {
      apply(edit.command);
      setMessage(done);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }

  /** Replace the image part with a contour mesh, then bind or weight it. */
  async function convert(rigid: boolean) {
    if (!part) return;
    const source = imagePart(doc, skin, part.key);
    if (!source) {
      setMessage("This part is no longer an image attachment.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const blob = props.images.blob(source.asset);
      if (!blob)
        throw Error(
          `Bind ${source.asset} in the image assets panel first; the contour is traced from its alpha.`,
        );
      const alpha = await readAlphaMask(blob, source.region, () => {}, MAX_CONVERT_COVERAGE);
      const snapshot = apply({
        type: "convert_image_attachment_to_mesh",
        slot: source.slot,
        attachment: source.attachment,
        alpha: {
          width: alpha.width,
          height: alpha.height,
          coverage: Array.from(alpha.coverage),
          ...(gridStep > 0 ? { grid_step: gridStep } : {}),
        },
      });
      props.focusMesh(source.attachment);
      const converted = weightTarget(snapshot.document, skin, part.key);
      if (!converted) {
        setMessage("The image was replaced, but no mesh resolved for this part.");
        return;
      }
      const vertices = converted.kind.vertices.length;
      props.selectVertex(0);
      if (rigid) {
        const bound = rigidBind(converted, part.bone);
        if ("error" in bound) {
          setMessage(`Converted. ${bound.error}`);
          return;
        }
        apply(bound.command);
        setMessage(
          `Rigid contour mesh: ${vertices} vertices at full weight on ${part.bone}. Undo twice to restore the image.`,
        );
      } else {
        if (!chain || chain.length < 2) {
          setMessage(
            `Converted. Select a joint below ${part.bone} and press Auto weights to weight the contour.`,
          );
          return;
        }
        const auto = automaticWeights(converted, chain);
        if ("error" in auto) {
          setMessage(`Converted. ${auto.error}`);
          return;
        }
        apply(auto.command);
        setMessage(
          `Deformable contour mesh: ${vertices} vertices weighted across ${chain.join(" → ")}. Undo twice to restore the image.`,
        );
      }
      props.paint(true);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  if (!parts.length)
    return (
      <section className="meshWeights" aria-label="Mesh weights">
        <h3>Mesh weights</h3>
        <p>This skin has no image or mesh parts to bind.</p>
      </section>
    );

  return (
    <section className="meshWeights" aria-label="Mesh weights">
      <h3>Mesh weights</h3>
      <label>
        Part{" "}
        <select
          aria-label="Mesh weight part"
          value={part.key}
          onChange={(e) => {
            props.selectPart(e.target.value);
            props.selectVertex(undefined);
            setMessage("");
            const next = weightParts(doc, skin).find(
              (entry) => entry.key === e.target.value,
            );
            if (next && next.kind !== "image") props.focusMesh(next.attachment);
          }}
        >
          {parts.map((entry) => (
            <option key={entry.key} value={entry.key}>
              {entry.slot} / {entry.name || entry.attachment} · {entry.kind}
            </option>
          ))}
        </select>
      </label>
      <small>
        {part.bone} · {part.layer} layer ·{" "}
        {part.kind === "image" ? "image part" : `${count} vertices`}
      </small>

      {part.kind === "image" ? (
        <>
          <label>
            Contour grid{" "}
            <input
              type="number"
              aria-label="Contour grid step"
              min={0}
              max={64}
              step={1}
              value={gridStep}
              onChange={(e) => setGridStep(Math.max(0, Math.trunc(e.target.valueAsNumber || 0)))}
            />{" "}
            px
          </label>
          <div className="weightActions">
            <button disabled={busy} onClick={() => void convert(true)}>
              Bind rigidly to {part.bone}
            </button>
            <button disabled={busy} onClick={() => void convert(false)}>
              Make deformable mesh
            </button>
          </div>
          <small>
            Rigid binding replaces this image with its alpha contour and gives
            every vertex full weight on {part.bone}. The deformable mesh uses the
            same contour and an automatic normalized weighting across{" "}
            {chain && chain.length > 1 ? chain.join(" → ") : "the slot bone"}.
          </small>
        </>
      ) : (
        <>
          <div className="weightActions">
            <button
              disabled={!chain || chain.length < 2}
              title={chain && chain.length > 1
                ? `Normalized weights across ${chain.join(" → ")}`
                : `Select a joint below ${part.bone} in the hierarchy`}
              onClick={() =>
                target && chain && run(
                  automaticWeights(target, chain),
                  `Automatic normalized weights across ${chain.join(" → ")}.`,
                )}
            >
              Auto weights
            </button>
            <button
              title="Give every vertex full weight on the slot bone"
              onClick={() =>
                target && run(
                  rigidBind(target, part.bone),
                  `Every vertex is bound rigidly to ${part.bone}.`,
                )}
            >
              Bind rigidly to {part.bone}
            </button>
            <button
              title="Renormalize the free cells around the locks"
              onClick={() =>
                target && run(normalizeWeights(target), "Weights normalized around the locks.")}
            >
              Normalize
            </button>
          </div>
          <div className="vertexPick">
            <button
              aria-label="Previous vertex"
              disabled={!count}
              onClick={() => props.selectVertex(((vertex ?? 0) - 1 + count) % count)}
            >
              ‹
            </button>
            <label>
              Vertex{" "}
              <input
                type="number"
                aria-label="Mesh weight vertex"
                min={0}
                max={Math.max(0, count - 1)}
                value={vertex ?? ""}
                onChange={(e) => {
                  const next = e.target.valueAsNumber;
                  if (Number.isFinite(next))
                    props.selectVertex(Math.min(count - 1, Math.max(0, Math.trunc(next))));
                }}
              />
            </label>
            <button
              aria-label="Next vertex"
              disabled={!count}
              onClick={() => props.selectVertex(((vertex ?? 0) + 1) % count)}
            >
              ›
            </button>
          </div>
          {target && vertex !== undefined ? (
            <>
              <ul className="influenceList">
                {rows.map((row) => {
                  const locked = lockedAt(target.kind, row.bone, vertex);
                  return (
                    <li key={row.bone}>
                      <span className="influenceBone">{row.bone}</span>
                      <span className="influenceShare">
                        {percent(row.weights[vertex] ?? 0)}
                      </span>
                      <WeightCell
                        bone={row.bone}
                        value={row.weights[vertex] ?? 0}
                        locked={locked}
                        disabled={false}
                        report={setMessage}
                        commit={(value) => {
                          const edit = setVertexWeight(target, vertex, row.bone, value);
                          if ("error" in edit) {
                            setMessage(edit.error);
                            return;
                          }
                          try {
                            apply(edit.command);
                            setMessage(
                              `Vertex ${vertex}: ${row.bone} set to ${percent(edit.effective)}.` +
                                (edit.clamped
                                  ? " The reachable share is smaller because of locks."
                                  : ""),
                            );
                          } catch (error) {
                            setMessage(
                              error instanceof Error ? error.message : String(error),
                            );
                          }
                        }}
                      />
                      <button
                        aria-pressed={locked}
                        aria-label={`Lock ${row.bone} at vertex ${vertex}`}
                        className={locked ? "lock locked" : "lock"}
                        onClick={() =>
                          run(
                            toggleLock(target, row.bone, vertex, !locked),
                            locked
                              ? `${row.bone} unlocked at vertex ${vertex}.`
                              : `${row.bone} locked at vertex ${vertex}.`,
                          )}
                      >
                        {locked ? "Locked" : "Free"}
                      </button>
                    </li>
                  );
                })}
              </ul>
              {rows.length ? (
                <small>
                  Total {percent(vertexTotal(target.kind, vertex))} · every vertex
                  sums to 100%; locked cells keep their value across paint,
                  numeric edits and normalization.
                </small>
              ) : (
                <small>
                  This mesh has no weights yet. Press Auto weights or Bind
                  rigidly to give every vertex a full set of shares.
                </small>
              )}
            </>
          ) : (
            <p>Select a stage vertex to inspect its influences.</p>
          )}
          <button
            aria-pressed={props.painting}
            onClick={() => props.paint(!props.painting)}
          >
            Paint weights
          </button>
        </>
      )}
      {message && <span role="status">{message}</span>}
      {busy && <span role="status">Tracing the contour…</span>}
    </section>
  );
}

/**
 * Clickable vertices for the weights panel.
 *
 * The hotspots sit on the same centred projection as the weight overlay, so the
 * panel and the stage agree on which vertex is inspected. A pan gesture belongs
 * to the stage, so the layer hands the pointer over instead of swallowing it.
 */
export function MeshWeightPick(props: {
  mesh: MeshDraw;
  view: Vec2 & { scale: number };
  pan: boolean;
  vertex?: number;
  select: (vertex: number) => void;
}) {
  const { mesh, view, pan, vertex, select } = props;
  return (
    <svg
      className="meshWeightPick"
      aria-label="Mesh weight vertices"
      width="100%"
      height="100%"
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 3,
        pointerEvents: pan ? "none" : "auto",
        cursor: "crosshair",
      }}
    >
      <g style={{ transform: "translate(50%, 50%)" }}>
        {mesh.positions.map((point, index) => (
          <circle
            key={index}
            data-weight-vertex={index}
            cx={view.x + point.x * view.scale}
            cy={view.y - point.y * view.scale}
            r={index === vertex ? 8 : 6}
            fill={index === vertex ? "#ff9842" : "#ffffffcc"}
            stroke="#10141b"
            strokeWidth={2}
            onPointerDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
              select(index);
            }}
          />
        ))}
      </g>
    </svg>
  );
}
