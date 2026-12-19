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
  /**
   * Stages a conversion and its weighting, then commits both as one revision.
   *
   * `plan` reads the document the conversion produces; commands it returns
   * join the same atomic batch, and an error leaves the project untouched.
   */
  applyStaged: (
    command: Command,
    plan: (document: AnimDocument) => Command[] | { error: string },
  ) => Snapshot;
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
  /**
   * Panel notice and the revision it describes.
   *
   * A message that follows a successful write belongs to that revision, so any
   * later edit - including a brush stroke committed by the stage - drops it
   * instead of leaving a refusal or a confirmation that no longer holds.
   */
  const [notice, setNotice] = useState<{ text: string; revision: number } | null>(null);
  const message =
    notice && notice.revision === props.revision ? notice.text : "";
  function setMessage(text: string, revision = props.revision) {
    setNotice(text ? { text, revision } : null);
  }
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
      const snapshot = apply(edit.command);
      setMessage(done, snapshot.revision);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * Report the rigid sprite binding of an image part.
   *
   * A sprite follows its slot bone exactly like a mesh with no bone
   * influences, which is what `animator_mesh` answers with `changed: false`,
   * so this stage writes no command and spends no revision. Turning the image
   * into contour geometry is the separate, explicitly labelled conversion.
   */
  function bindSprite() {
    if (!part) return;
    setMessage(
      `${part.name || part.attachment} is an image sprite that already follows ${part.bone};` +
        " a rigid binding changes nothing and keeps the image. Use Make rigid contour" +
        " mesh to convert it into weighted geometry.",
    );
  }

  /**
   * Replace the image part with a contour mesh and bind or weight it.
   *
   * The conversion and its weighting are one atomic revision: the plan reads the
   * document the conversion produces, so a weighting that cannot be built
   * leaves the image part untouched. One undo restores the image.
   */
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
      let summary = "";
      const snapshot = props.applyStaged(
        {
          type: "convert_image_attachment_to_mesh",
          slot: source.slot,
          attachment: source.attachment,
          alpha: {
            width: alpha.width,
            height: alpha.height,
            coverage: Array.from(alpha.coverage),
            ...(gridStep > 0 ? { grid_step: gridStep } : {}),
          },
        },
        (converted) => {
          const target = weightTarget(converted, skin, part.key);
          if (!target) return { error: "The converted contour mesh could not be read." };
          const vertices = target.kind.vertices.length;
          if (rigid) {
            const bound = rigidBind(target, part.bone);
            if ("error" in bound) return bound;
            summary =
              `Rigid contour mesh: ${vertices} vertices at full weight on ${part.bone}.` +
              " One undo restores the image.";
            return [bound.command];
          }
          const weighted = chainTo(converted.skeleton.nodes, part.bone, bone);
          if (!weighted || weighted.length < 2) {
            summary =
              `Converted. Select a joint below ${part.bone} and press Auto weights to weight the contour.`;
            return [];
          }
          const auto = automaticWeights(target, weighted);
          if ("error" in auto) return auto;
          summary =
            `Deformable contour mesh: ${vertices} vertices weighted across ${weighted.join(" → ")}.` +
            " One undo restores the image.";
          return [auto.command];
        },
      );
      props.focusMesh(source.attachment);
      props.selectVertex(0);
      setMessage(summary, snapshot.revision);
      props.paint(true);
    } catch (error) {
      setMessage(
        `${error instanceof Error ? error.message : String(error)} Nothing was changed.`,
      );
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
            <button
              disabled={busy}
              title={`An image sprite already follows ${part.bone} without weights`}
              onClick={bindSprite}
            >
              Bind rigidly to {part.bone}
            </button>
          </div>
          {/* Converting is a different, explicitly labelled step: a rigid bind
              never turns a sprite into a mesh on its own. */}
          <div className="weightActions weightBinding">
            <button disabled={busy} onClick={() => void convert(true)}>
              Make rigid contour mesh
            </button>
            <button disabled={busy} onClick={() => void convert(false)}>
              Make deformable mesh
            </button>
          </div>
          <small>
            The image sprite on {part.slot} already follows {part.bone}, so a rigid
            sprite binding writes nothing and keeps the image. Making a rigid
            contour mesh replaces the image with its alpha contour and gives every
            vertex full weight on {part.bone}; the deformable mesh uses the same
            contour and an automatic normalized weighting across
            {" "}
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
          </div>
          {/* Binding and normalization are whole-mesh passes, so they sit in
              their own row instead of reading as another weight brush mode. */}
          <div className="weightActions weightBinding">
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
                            const snapshot = apply(edit.command);
                            setMessage(
                              `Vertex ${vertex}: ${row.bone} set to ${percent(edit.effective)}.` +
                                (edit.clamped
                                  ? " The reachable share is smaller because of locks."
                                  : ""),
                              snapshot.revision,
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
          {/* The brush button is the panel footer, so it keeps a gap from the
              influence list instead of sitting against the last row. */}
          <button
            className="weightPaint"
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
          // The hotspot is a ring, never a filled dot: the influence colour
          // underneath stays readable, and the selected vertex is marked by a
          // wider ring around the same centre.
          <circle
            key={index}
            data-weight-vertex={index}
            cx={view.x + point.x * view.scale}
            cy={view.y - point.y * view.scale}
            r={index === vertex ? 9 : 6.5}
            fill="transparent"
            stroke={index === vertex ? "#ffd166" : "#ffffff"}
            strokeWidth={index === vertex ? 3 : 1.5}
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
