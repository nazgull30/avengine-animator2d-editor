# Editor examples

Orbit opens by default. Play **wave** or drag the timeline ruler. Choose **Duplicate clip → Create clip**, select **Head → Last frame**, enter `15` in **Rotation**, press Enter and choose **Save JSON**. Reopening the download requires selecting the copy and rebinding its images in **Setup** if it uses any; the built-in example loads its own artwork.

## Orbit demo

[orbit.json](orbit.json) is a [v1 document](../../README.md). Rest and local are the shell’s Setup drawing. `wave` holds 71 stepped rotation keys at 24 fps over two seconds; frame 48 repeats frame 0. Keep the closing keys for timeline display. Local `(x, y, degrees)` becomes `(x, -y, -degrees × π/180)`; one rig unit is one unzoomed pixel.

The illustrated parts are portable artwork, not a renderer painting: every
attachment is an `image` kind whose asset id is its own attachment id, and the
document's `textures` map names `parts/orbit.<id>.png` inside the `orbit` example
pack. The demo binds that pack on open, so PixiJS, the Rust WebGPU stage, the
Rust WebGL2 fallback, clean captures and exports all sample the same pixels. The
textures are generated from [`src/orbitArt.ts`](../src/orbitArt.ts) by
[`tools/orbit-artwork/generate.mjs`](../tools/orbit-artwork/generate.mjs); keep
that painter and the PNGs in step rather than editing either by hand.

## Legacy shell mapping

An older document without `textures` may still leave `orbit.<id>` attachments as
rects. Use the resolved attachment ID, not array order or display name; each
`orbit.<node ID>` selects the drawing in `Stage.tsx` below. The v1 rect is a
conservative artwork envelope, not a second painted shape. Keep the original
fills, strokes and details in the renderer; no custom JSON fields are needed.

| Node ID | Shell `art` case | Overlay color |
| --- | --- | --- |
| `root` | none | `#66e2bf` |
| `pelvis`, `chest` | 1, 2 | `#66e2bf` |
| `head` | 3 | `#fac371` |
| `upper_arm.L`, `forearm.L`, `thigh.L`, `shin.L` | 4, 5, 8, 9 | `#89b6ff` |
| `upper_arm.R`, `forearm.R`, `thigh.R`, `shin.R` | 6, 7, 10, 11 | `#ff927d` |

Use sampled slot order and visibility. For the existing Y-down drawing, convert a rig world matrix `M` to `F M F`, where `F` reflects Y. With the attachment world matrix, translate its drawing child by `(-pivot.offset.x, +pivot.offset.y)` to recover the joint origin (all pivot rotations are zero). With the bone world matrix instead, draw directly at the origin. Do not apply both offsets. Keep the ground shadow outside the rig.

The bone overlay points along local +Y in rig space for chest and head, −Y for limbs. Root and pelvis have no length marker.
