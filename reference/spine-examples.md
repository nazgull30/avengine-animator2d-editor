# Spine example projects: prior-art audit

Feature-coverage audit of the public [Spine example projects][index], kept as a
map for choosing which behaviours our own reference fixtures should grow. It is
documentation only: this file copies no Spine project file, exported skeleton or
animation data, and links below are references, not dependencies.

Six audited examples are bundled separately as native example packs under
[`examples/`](../examples/README.md) — Tank, Stretchyman, Spineboy, Raptor, Owl
and Mix and Match — re-authored in this repository's own format from the upstream
project data, with their original artwork and terms. Their attribution and the
noncommercial limit on that artwork live in
[THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md#4-example-art); nothing in
this audit changes those terms, and the reference fixtures it names stay
hand-authored.

Audited 2026-12-17 against the index and each detail page (all fetch with HTTP
200); the exported example data lives in the upstream
[`spine-runtimes` examples tree][runtimes]. The tag lists paraphrase the
features each page declares. Every claim below was checked against the
[schema summary](../animator/README.md#schema-summary), CodeGraph lookups and
the named tests; see [Limits](#limits). We import no Spine file format, so this
is a behavioural comparison, not a conversion test.

## What our format already covers

From the [schema summary](../animator/README.md#schema-summary): `ik` and
`two_bone_ik` (with pole, stretch and squash limits), `transform` and
`copy_transform`, `bone_path`, `foot_lock`, `look_at`, `rotation_limit`,
`spring_bone`, `parameter_driver`; mesh attachments with baked or edited bone
weights and sparse clip deformation tracks; skins, linked meshes, attachment
tracks (discrete frame-by-frame swaps), draw-order tracks, events, layers and
masks, slot range clipping masks, and normal/additive/multiply/screen blend
modes.

Not every mismatch means the same thing, so the rows and the shortlist separate
three cases:

- **Missing fixture coverage** — implemented and tested, but no committed
  reference document or metric exercises it: mesh deformation
  (`runtime/tests/mesh_deform.rs`, `document/tests/mesh_vertex_edit.rs`),
  `bone_path` and `foot_lock` (`runtime/tests/bone_path.rs`,
  `mcp/tests/standalone-bone-path.mjs`), and any slot `blend_mode` other than
  `normal` (`runtime/tests/slot_blend.rs`,
  `mcp/tests/standalone-blend-mode.mjs`, editor `slotsetup.mjs` and
  `psd-import.mjs`). `reference/metrics.json` records no blend mode, so that
  metric cannot detect one either.
- **Partial semantic compatibility** — present under different rules: clipping is
  a schema v4 `SlotRangeMask` polygon over one contiguous slot run
  (`runtime/tests/slot_range_masks.rs`), not a Spine clipping attachment that
  follows draw order and deforms; sliders map to `parameter_driver`, which copies
  one local node channel onto another instead of driving keyed properties
  generally; physics maps only to `spring_bone` secondary motion, with no chain
  solver.
- **Missing functionality** — skew, tint black, bounding boxes, audio playback
  inside a document (the editor's reference audio only drives motion sync) and
  any Spine file importer. None of these is a fixture away.

## Verdicts for the public examples

| Example | Upstream declares | Verdict | Nearest original reference |
| --- | --- | --- | --- |
| [Tank][tank] | Path and transform constraints, meshes, weights, clipping, tint black | Bundled as `examples/tank`: closest mechanical analogue; its clipping maps only partly to `SlotRangeMask` and tint black is missing | [`orbit`](../examples/orbit/animator.ron) IK arm; [`chain`](chain/animator.ron) for path-like linkage |
| [Stretchyman][stretchyman] | Path and transform constraints, IK, meshes, weights | Bundled as `examples/stretchyman`: `bone_path` is implemented and tested, but no reference document samples it | [`marionette`](marionette/animator.ron) IK and transform coverage |
| [Owl][owl] | Meshes, transform constraints, additive blending | Bundled as `examples/owl`: additive slot blending works and is tested, but neither a fixture nor a metric compares it | [`marionette`](marionette/animator.ron) disabled transform constraint |
| [Windmill][windmill] | Skew | Include only as a gap record: skew is not in the schema at all, so the blades have no equivalent | None |
| [Celestial Circus][circus] | Physics constraints, transform constraints, meshes, weights | Include as an aspiration record: `spring_bone` gives secondary motion, not a physics chain | None |
| [Spineboy][spineboy] | Audio, clipping, deformation, meshes, weights, transform and IK constraints | Bundled as `examples/spineboy`: the humanoid plus effects archetype, with audio and clipping still unmapped | [`examples/orbit`](../examples/orbit/animator.ron) |
| [Raptor][raptor] | Deformation, meshes, weights, IK | Bundled as `examples/raptor`: its weighted-mesh and IK ideas are also pinned by `marionette` and the document tests | [`marionette`](marionette/animator.ron) |
| [Alien][alien] | Frame-by-frame plus deformation, transform constraints, weights | Skip: character rig mixing drawings with rigging | [`chain`](chain/animator.ron) attachment and event keys |
| [Mix-and-match][mix] | Skins, path/transform/IK constraints, deformation, weights | Bundled as `examples/mix-and-match`: skin switching is covered; path use still is not | [`marionette`](marionette/animator.ron) skins |
| [Chibi Stickers][chibi] | Skins, IK and transform constraints, meshes, weights | Skip: character emote set, duplicates skin and IK coverage | [`marionette`](marionette/animator.ron) |
| [Dragon][dragon] | Frame-by-frame drawings only | Excluded: no rig, so it maps to attachment tracks and nothing else | [`chain`](chain/animator.ron) stepped keys |
| [Coin][coin] | Clipping, tint black, weights | Excluded by scope: effect-only, and tint black is missing while clipping only partly maps | None |
| [Diamond][diamond] | Sliders, meshes, weights, update bindings | Excluded by scope: faux-3D effect; `parameter_driver` is only a partial slider analogue | None |
| [Power-up][powerup] | Meshes, weights, effects | Excluded by scope: effect-only showcase | None |

## Practical shortlist

Hand-authored extensions to the committed fixtures, cheapest first:

1. **Weighted deforming sheet.** Mesh deformation is implemented and covered by
   the mesh tests, but no reference document holds a `mesh` attachment. A
   two-bone weighted sheet with a bend key would close the fourth archetype the
   [coverage table](README.md#audited-coverage) names as outside the set.
2. **Path-following chain.** A cable or tread rig would pin `bone_path`
   arc-length spacing, closed versus open paths and the implicit closing segment
   in a committed metric, the way the bundled Tank and Stretchyman packs motivate
   it upstream.
3. **Blend mode and clipping in the metrics.** Slot entries in
   `reference/metrics.json` carry only id, attachment, draw order, visibility and
   pivot, so a `blend_mode` or `SlotRangeMask` regression stays invisible. That is
   a metric change, not a schema one.
4. **Leave skew, tint black and an importer alone.** They are absent rather than
   under-sampled; adding any of them is a versioned schema decision.

The best original demo alternatives stay the three committed fixtures:
[`examples/orbit`](../examples/orbit/animator.ron) for a mechanical IK-driven
rig, [`reference/chain`](chain/animator.ron) for a constraint-free serial chain,
and [`reference/marionette`](marionette/animator.ron) for a constraint-dominated
humanoid. Extending one of them, rather than importing artwork, keeps every
fixture hand-authored and metric-checkable with
`node --test reference/projects.test.mjs`.

## Limits

- Our document format is original and has no Spine JSON, atlas or binary
  importer, so none of these projects can be loaded, diffed or converted here;
  the comparison is at the level of published feature tags and described setup.
- Feature tags come from the upstream pages as audited above and can drift;
  re-check the index and detail pages before acting on a verdict.
- No rendered frame, pixel comparison or timing figure was taken from a Spine
  project. Visual claims stay with the text metrics in
  [`reference/metrics.json`](metrics.json), the browser tests and the bundled
  example packs under [`examples/`](../examples/README.md).
- Excluding an example is a scope decision, not a judgement of its quality, and
  a skipped example can still motivate an original fixture.
- Verification used here: `CODEGRAPH_NO_DAEMON=1 codegraph` symbol lookups plus
  `cargo test --test bone_path --test mesh_deform --test slot_blend --test
  slot_range_masks` (97 passed) and `node --test
  animator/mcp/tests/standalone-bone-path.mjs standalone-blend-mode.mjs
  standalone-slot-range-masks.mjs` (14 passed), so each "supported" claim above
  has an implementation and a test behind it.

[index]: https://en.esotericsoftware.com/spine-examples
[runtimes]: https://github.com/EsotericSoftware/spine-runtimes/tree/4.3/examples
[tank]: https://en.esotericsoftware.com/spine-examples-tank
[stretchyman]: https://en.esotericsoftware.com/spine-examples-stretchyman
[owl]: https://en.esotericsoftware.com/spine-examples-owl
[windmill]: https://en.esotericsoftware.com/spine-examples-windmill
[circus]: https://en.esotericsoftware.com/spine-examples-celestial-circus
[spineboy]: https://en.esotericsoftware.com/spine-examples-spineboy
[raptor]: https://en.esotericsoftware.com/spine-examples-raptor
[alien]: https://en.esotericsoftware.com/spine-examples-alien
[mix]: https://en.esotericsoftware.com/spine-examples-mix-and-match
[chibi]: https://en.esotericsoftware.com/spine-examples-chibi-stickers
[dragon]: https://en.esotericsoftware.com/spine-examples-dragon
[coin]: https://en.esotericsoftware.com/spine-examples-coin
[diamond]: https://en.esotericsoftware.com/spine-examples-diamond
[powerup]: https://en.esotericsoftware.com/spine-examples-powerup
