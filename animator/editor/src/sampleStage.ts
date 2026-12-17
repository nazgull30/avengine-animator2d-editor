import { BlendModeFilter, Container, Graphics, Matrix, Mesh, MeshGeometry, Sprite, Texture } from "pixi.js";
import type { BlendMode, MeshBoneInfluence, MeshBoneWeightLock, MeshDraw, SlotClip } from "./session/types";
import type { AssetId, ImageAssets, ImageRegion } from "./imageAssets";

type Point = { x: number; y: number };
type Affine = {
  m11: number;
  m12: number;
  m21: number;
  m22: number;
  tx: number;
  ty: number;
};
type Shape =
  | { kind: "rect"; size: Point }
  | { kind: "circle"; radius: number }
  | { kind: "polygon"; points: Point[] }
  | { kind: "image"; asset: AssetId; region?: ImageRegion | null; size: Point }
  | {
      kind: "mesh";
      asset: AssetId;
      region?: ImageRegion | null;
      vertices: Point[];
      uvs: Point[];
      triangles: number[][];
      bone_influences?: MeshBoneInfluence[];
      bone_weight_locks?: MeshBoneWeightLock[];
    }
  | {
      kind: "linked_mesh";
      source: string;
      asset: AssetId;
      region?: ImageRegion | null;
    };

// Structural subset of runtime::Sample; the renderer never needs local poses.
export type StageSample = {
  meshes?: readonly MeshDraw[];
  nodes: readonly { id: string; world: Affine }[];
  slot_clips?: readonly SlotClip[];
  slots: readonly { id: string; bone: string; visible: boolean; clip_mask?: string; blend_mode?: BlendMode; tint?: SlotTint }[];
  drawables: readonly {
    clip_mask?: string;
    slot: string;
    attachment_id: string;
    attachment_world: Affine;
    pivot: { offset: Point };
    kind: Shape;
    /** Evaluated straight RGBA multiplier; omitted on the wire for white. */
    tint?: SlotTint;
  }[];
};

/** Straight RGBA multiplier as evaluated by the runtime. */
export type SlotTint = { r: number; g: number; b: number; a: number };
const IDENTITY_TINT: SlotTint = { r: 1, g: 1, b: 1, a: 1 };

function tintColor(tint: SlotTint) {
  const channel = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 255);
  return (channel(tint.r) << 16) | (channel(tint.g) << 8) | channel(tint.b);
}

/** Multiply two 24-bit RGB colors channel-wise, staying in 0..=0xffffff. */
function multiplyColor(base: number, tint: number) {
  const channel = (shift: number) =>
    Math.round((((base >> shift) & 0xff) * ((tint >> shift) & 0xff)) / 255);
  return (channel(16) << 16) | (channel(8) << 8) | channel(0);
}

// Indices belong only to the old Orbit artwork and shell, not the sample.
export const orbitIds = [
  "root",
  "pelvis",
  "chest",
  "head",
  "upper_arm.L",
  "forearm.L",
  "upper_arm.R",
  "forearm.R",
  "thigh.L",
  "shin.L",
  "thigh.R",
  "shin.R",
];
const artwork = new Map(orbitIds.map((id, i) => [`orbit.${id}`, i]));

function place(view: Container, m: Affine, offset?: Point, size?: Point) {
  // F M F: both the artwork and the presentation surface are Y-down.
  const matrix = new Matrix(m.m11, -m.m21, -m.m12, m.m22, m.tx, -m.ty);
  // Orbit artwork starts at the joint, not the envelope center.
  if (offset) matrix.append(new Matrix().translate(-offset.x, offset.y));
  if (view instanceof Sprite && size) {
    matrix.append(
      new Matrix(
        size.x / view.texture.width,
        0,
        0,
        size.y / view.texture.height,
      ),
    );
  }
  view.setFromMatrix(matrix);
}

function geometry(g: Graphics, shape: Shape) {
  g.clear();
  switch (shape.kind) {
    case "circle":
      g.circle(0, 0, shape.radius);
      break;
    case "polygon":
      g.poly(shape.points.flatMap(({ x, y }) => [x, -y]));
      break;
    case "rect":
    case "image": {
      const { x, y } = shape.size;
      g.rect(-x / 2, -y / 2, x, y);
      break;
    }
    case "mesh":
      return;
  }
  g.fill(0x89b6ff);
}

// Positions already include skinning and the attachment transform. Reflect Y
// once, leaving region-relative UVs for Pixi's framed texture matrix.
function meshView(previous: Container | undefined, draw: MeshDraw, texture?: Texture) {
  const length = draw.positions.length * 2;
  let mesh: Mesh;
  if (
    previous instanceof Mesh &&
    previous.geometry.positions.length === length &&
    previous.geometry.indices.length === draw.indices.length
  ) {
    mesh = previous;
  } else {
    previous?.destroy();
    const geometry = new MeshGeometry({
      positions: new Float32Array(length),
      uvs: new Float32Array(length),
      indices: new Uint32Array(draw.indices.length),
    });
    mesh = new Mesh({ geometry });
    // Mesh does not own its geometry by default. ImageAssets owns the texture.
    mesh.once("destroyed", () => geometry.destroy(true));
  }
  // Keep the same silhouette and hit testing even while the artwork is missing.
  mesh.texture = texture ?? Texture.WHITE;
  mesh.tint = texture ? 0xffffff : 0x89b6ff;
  const { positions, uvs, indices } = mesh.geometry;
  draw.positions.forEach(({ x, y }, i) => {
    positions[2 * i] = x;
    positions[2 * i + 1] = -y;
    uvs[2 * i] = draw.uvs[i].x;
    uvs[2 * i + 1] = draw.uvs[i].y;
  });
  indices.set(draw.indices);
  for (const buffer of mesh.geometry.buffers) buffer.update();
  return mesh;
}

export function sampleLayers(art: (index: number) => Graphics) {
  const body = new Container(),
    overlay = new Container();
  // Pixi's fixed-function multiply loses the source over transparent pixels.
  // Scale premultiplied source RGB by the backdrop plus its uncovered fraction;
  // normal source-over then contributes the remaining backdrop exactly once.
  let multiply: BlendModeFilter | undefined;
  body.once("destroyed", () => multiply?.destroy());
  const parts = new Map<string, { view: Graphics | Sprite | Mesh; index?: number; stencil?: Graphics }>(),
    marks = new Map<string, Graphics>();
  function update(
    sample: StageSample,
    bind: (view: Container, id: string) => void,
    mark: (view: Graphics, id: string) => void,
    images?: ImageAssets,
  ) {
    const diagnostics: string[] = [];
    const slots = new Map(sample.slots.map((slot) => [slot.id, slot]));
    const meshes = sample.meshes && new Map(sample.meshes.map((mesh) => [mesh.attachment, mesh]));
    const clips = sample.slot_clips && new Map(sample.slot_clips.map(clip => [clip.id, clip]));
    const active = new Set<string>();
    for (const d of sample.drawables) {
      const slot = slots.get(d.slot);
      if (!slot?.visible) continue;
      const id = d.attachment_id;
      const image = d.kind.kind === "image" ? d.kind : undefined;
      const mesh = d.kind.kind === "mesh" || d.kind.kind === "linked_mesh" ? meshes?.get(id) : undefined;
      if ((d.kind.kind === "mesh" || d.kind.kind === "linked_mesh") && (!mesh || mesh.slot !== d.slot)) {
        diagnostics.push(`${id}: missing sampled mesh geometry`);
        continue;
      }
      const source = mesh ?? image;
      const index = source ? undefined : artwork.get(id);
      active.add(id);
      const result =
        source &&
        (images?.resolve(source.asset, source.region) ??
          `${source.asset}: missing image`);
      if (typeof result === "string") diagnostics.push(`${id}: ${result}`);
      const texture = typeof result === "string" ? undefined : result;
      const previous = parts.get(id);
      let part = previous?.view;
      if (part && previous?.stencil) part.mask = null;
      if (mesh) {
        part = meshView(part, mesh, texture);
      } else if (texture) {
        if (!(part instanceof Sprite)) {
          part?.destroy();
          part = new Sprite(texture);
          part.anchor.set(0.5);
        } else part.texture = texture;
      } else {
        if (!(part instanceof Graphics) || previous?.index !== index) {
          part?.destroy();
          part = index ? art(index) : new Graphics();
        }
        if (!index) geometry(part, d.kind);
      }
      const mode = slot.blend_mode ?? "normal";
      if (mode === "multiply") {
        multiply ??= new BlendModeFilter({
          gl: { functions: "", main: "finalColor = vec4(front.rgb * (back.rgb + (1.0 - back.a)), front.a);" },
          gpu: { functions: "", main: "out = vec4<f32>(front.rgb * (back.rgb + vec3<f32>(1.0 - back.a)), front.a);" },
        });
        if (part.filters?.[0] !== multiply) part.filters = [multiply];
      } else if (part.filters?.length) part.filters = null;
      part.blendMode = mode === "additive" ? "add" : mode === "multiply" ? "normal" : mode;
      // Straight RGBA multiplier: Pixi applies the color to the texture's
      // straight RGB and `alpha` to its coverage, which is the documented
      // premultiplied composition `(src_rgb * tint.rgb) * (src_a * tint.a)`.
      const tint = d.tint ?? IDENTITY_TINT;
      const tinted = tintColor(tint);
      // A missing mesh texture keeps its placeholder silhouette color.
      part.tint = mesh && !texture ? multiplyColor(0x89b6ff, tinted) : tinted;
      part.alpha = tint.a;
      part.tint = tintColor(tint);
      part.alpha = tint.a;
      part.label = id;
      // Stencils are siblings in document space, not children of the attachment.
      // Per-part masks preserve interleaved draw order after animated reordering.
      const clip = clips?.get(d.clip_mask ?? slot.clip_mask ?? "");
      let stencil = previous?.stencil;
      if (clip) {
        stencil ??= body.addChild(new Graphics());
        stencil.clear().poly(clip.polygon.flatMap(({ x, y }) => [x, -y])).fill(0xffffff);
        part.setMask({ mask: stencil, inverse: clip.invert });
      } else if (stencil) {
        stencil.destroy();
        stencil = undefined;
      }
      parts.set(id, { view: part, index, stencil });
      if (!mesh) place(part, d.attachment_world, index ? d.pivot.offset : undefined, image?.size);
      bind(part, slot.bone);
      body.addChild(part); // Re-adding an existing child moves it to the front.
    }
    for (const [id, part] of parts) {
      if (active.has(id)) continue;
      if (part.stencil) {
        part.view.mask = null;
        part.stencil.destroy();
      }
      part.view.destroy();
      parts.delete(id);
    }
    const nodes = new Set(sample.nodes.map((node) => node.id));
    for (const [id, view] of marks) {
      if (nodes.has(id)) continue;
      view.destroy();
      marks.delete(id);
    }
    for (const { id, world } of sample.nodes) {
      let view = marks.get(id);
      if (!view) {
        view = overlay.addChild(new Graphics());
        view.label = id;
        marks.set(id, view);
      }
      place(view, world);
      bind(view, id);
      mark(view, id);
    }
    return diagnostics;
  }
  return { body, overlay, update };
}
