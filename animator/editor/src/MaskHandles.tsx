// Draggable polygon handles for one animated slot range mask.
//
// The mask outline is authored in bone-local rig units and the runtime draws it
// through the bone's sampled world matrix. This overlay therefore projects each
// vertex through that same matrix and the shared camera, then inverts it on
// drag, so a handle always sits on the clipped outline the stage shows.
//
// Where an edit lands depends on the mode, mirroring the document model:
// Setup edits the mask's static polygon (`set_slot_range_mask`), and Animate
// edits the offsets of the key at the playhead (`set_mask_key`). A clip with no
// key at the playhead has nothing to move yet, so the handles stay read-only
// until a key is inserted from the timeline. Every committed drag is one
// undoable command, and a refused edit (a locked time range, a keyed clip that
// refuses the value) is reported instead of silently dropped.

import { useRef, useState } from "react";
import type { Camera } from "./editorCamera";
import { compactOffsets, maskKeyAt, maskOffsets, maskOutline, maskState } from "./maskKeys";
import type { MaskKeyCommand, RangeMaskCommand } from "./session/commands";
import type {
  ClipId,
  MaskClipKey,
  NodeSample,
  SlotRangeMask,
  Vec2,
} from "./session/types";

export type MaskHandlesProps = {
  camera: Camera;
  pixelsPerUnit: number;
  mirrored?: boolean;
  /** One selected mask; without it the overlay draws nothing. */
  mask?: SlotRangeMask;
  /** Current sample's nodes, used for the mask bone's world matrix. */
  nodes: readonly Pick<NodeSample, "id" | "world">[];
  clip?: ClipId;
  time_s: number;
  /** Setup edits the static outline, Animate edits the playhead key's offsets. */
  setup: boolean;
  apply: (command: RangeMaskCommand | MaskKeyCommand) => void;
};

type Projection = { scale: number; originX: number; originY: number };

function projection(camera: Camera, pixelsPerUnit: number, mirror: boolean) {
  const scale = camera.zoom * pixelsPerUnit;
  const center = camera.center ?? { x: 0, y: -145 };
  const flip = mirror ? -1 : 1;
  return {
    scale,
    originX: camera.x - center.x * scale * flip,
    originY: camera.y - center.y * scale,
    mirror: flip,
  };
}

function toScreen(point: Vec2, view: Projection & { mirror: number }) {
  const x = point.x * view.scale * view.mirror + view.originX;
  const y = -point.y * view.scale + view.originY;
  return { x, y };
}

/** Bone-local point to world space through the sampled affine matrix. */
function toWorld(point: Vec2, world: NodeSample["world"]) {
  return {
    x: world.m11 * point.x + world.m12 * point.y + world.tx,
    y: world.m21 * point.x + world.m22 * point.y + world.ty,
  };
}

/** World point back to bone-local space; undefined for a singular matrix. */
function toLocal(point: Vec2, world: NodeSample["world"]) {
  const determinant = world.m11 * world.m22 - world.m12 * world.m21;
  if (!determinant) return undefined;
  const x = point.x - world.tx;
  const y = point.y - world.ty;
  return {
    x: (world.m22 * x - world.m12 * y) / determinant,
    y: (world.m11 * y - world.m21 * x) / determinant,
  };
}

const round = (value: number) => Number(value.toFixed(3));

export function MaskHandles(props: MaskHandlesProps) {
  return props.mask ? <Handles {...props} mask={props.mask} /> : null;
}

function Handles(props: MaskHandlesProps & { mask: SlotRangeMask }) {
  const { mask, camera, pixelsPerUnit, mirrored, nodes, clip, time_s, setup } =
    props;
  const [drag, setDrag] = useState<{ vertex: number; local: Vec2 }>();
  const start = useRef<{ vertex: number; x: number; y: number } | null>(null);
  const bone = nodes.find((node) => node.id === mask.bone);
  if (!bone) return null;
  const state = maskState(mask, clip, time_s);
  const key: MaskClipKey | undefined = setup
    ? undefined
    : maskKeyAt(mask, clip, time_s);
  const view = projection(camera, pixelsPerUnit, !!mirrored);
  // The draft outline stays local until the pointer is released, so one drag
  // produces one command in the history.
  const outline = mask.polygon.map((vertex, index) =>
    drag?.vertex === index ? drag.local : state.polygon[index] ?? vertex,
  );
  const screen = outline.map((vertex) => toScreen(toWorld(vertex, bone.world), view));
  const editable = setup || !!key;

  function commit(vertex: number, local: Vec2) {
    if (setup) {
      props.apply({
        type: "set_slot_range_mask",
        id: mask.id,
        name: mask.name,
        bone: mask.bone,
        invert: mask.invert,
        polygon: mask.polygon.map((point, index) =>
          index === vertex ? { x: round(local.x), y: round(local.y) } : point,
        ),
        ...mask.range,
      });
      return;
    }
    if (!key) return;
    const offsets = compactOffsets(
      maskOffsets(
        mask.polygon,
        maskOutline(
          mask.polygon,
          state.polygon.map((point, index) =>
            index === vertex ? local : point,
          ),
        ),
      ),
    );
    props.apply({
      type: "set_mask_key",
      mask: mask.id,
      clip: clip!,
      time_s,
      active: key.active ?? true,
      offsets,
    });
  }

  return (
    <div className="maskHandles" aria-hidden={!editable}>
      <svg width="100%" height="100%" className={editable ? undefined : "locked"}>
        <g transform={`translate(${view.originX},${view.originY})`}>
          <polygon
            points={screen.map((p) => `${p.x},${p.y}`).join(" ")}
            fill={state.active ? "rgba(120,205,255,.12)" : "rgba(150,150,150,.08)"}
            stroke={state.active ? "#78cdff" : "#8d99a6"}
            strokeWidth="1.5"
            strokeDasharray={state.active ? undefined : "5 4"}
          />
          {screen.map((point, vertex) => (
            <circle
              key={vertex}
              cx={point.x}
              cy={point.y}
              r={6}
              className="maskVertex"
              role="button"
              aria-label={`Mask vertex ${vertex + 1}`}
              aria-disabled={!editable}
              onPointerDown={(event) => {
                if (!editable) return;
                event.stopPropagation();
                event.currentTarget.setPointerCapture(event.pointerId);
                start.current = {
                  vertex,
                  x: event.clientX,
                  y: event.clientY,
                };
              }}
              onPointerMove={(event) => {
                const origin = start.current;
                if (!origin || origin.vertex !== vertex) return;
                const world = toWorld(state.polygon[vertex] ?? mask.polygon[vertex], bone.world);
                const moved = {
                  x: world.x + (event.clientX - origin.x) / view.scale,
                  y: world.y - (event.clientY - origin.y) / view.scale,
                };
                const local = toLocal(moved, bone.world);
                if (local) setDrag({ vertex, local });
              }}
              onPointerUp={() => {
                start.current = null;
                if (drag?.vertex === vertex) {
                  commit(vertex, drag.local);
                  setDrag(undefined);
                }
              }}
              onPointerCancel={() => {
                start.current = null;
                setDrag(undefined);
              }}
            />
          ))}
        </g>
      </svg>
    </div>
  );
}
