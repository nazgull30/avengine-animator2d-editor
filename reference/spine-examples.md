# Spine example projects: prior-art audit

Feature-coverage audit of the public [Spine example projects][index], kept as a
map for choosing which behaviours our own reference fixtures should grow. It is
documentation only: no Spine project file, artwork, exported skeleton or
animation data from Esoteric Software is copied, downloaded into this tree or
bundled, and nothing here changes [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).
Links below are references, not dependencies.

Audited 2026-12-17 against the index and each detail page (all fetch with HTTP
200); the exported example data lives in the upstream
[`spine-runtimes` examples tree][runtimes]. The tag lists paraphrase the
features each page declares. We import no Spine file format (see
[Limits](#limits)), so this is a behavioural comparison, not a conversion test.

## What our format already covers

From the [schema summary](../animator/README.md#schema-summary): `ik` and
`two_bone_ik` (with pole, stretch and squash limits), `transform` and
`copy_transform`, `bone_path`, `foot_lock`, `look_at`, `rotation_limit`,
`spring_bone`, `parameter_driver`; mesh attachments with baked or edited bone
weights and sparse clip deformation tracks; skins, linked meshes, attachment
tracks (discrete frame-by-frame swaps), draw-order tracks, events, layers and
masks, slot range clipping masks, and normal/additive/multiply/screen blend
modes.

Not supported today: skew, tint black, attachment-level clipping, global
sliders, physics constraints other than `spring_bone`, and audio playback inside
a document (the editor's reference audio only drives motion sync).

## Verdicts for the public examples

| Example | Upstream declares | Verdict | Nearest original reference |
| --- | --- | --- | --- |
| [Tank][tank] | Path and transform constraints, meshes, weights, clipping, tint black | Include: closest mechanical analogue; clipping and tint black are the recorded gaps | [`orbit`](../examples/orbit/animator.ron) IK arm; [`chain`](chain/animator.ron) for path-like linkage |
| [Stretchyman][stretchyman] | Path and transform constraints, IK, meshes, weights | Include: path-constraint rig we support but never sample | [`marionette`](marionette/animator.ron) IK and transform coverage |
| [Owl][owl] | Meshes, transform constraints, additive blending | Include: additive blending plus transform copying on a non-character scene | [`marionette`](marionette/animator.ron) disabled transform constraint |
| [Windmill][windmill] | Skew | Include only as a gap record: skew is unsupported, so the blades have no equivalent | None |
| [Celestial Circus][circus] | Physics constraints, transform constraints, meshes, weights | Include as an aspiration record: `spring_bone` covers secondary motion, not a physics chain | None |
| [Spineboy][spineboy] | Audio, clipping, deformation, meshes, weights, transform and IK constraints | Skip: humanoid plus effects, already the orbit and marionette archetype | [`examples/orbit`](../examples/orbit/animator.ron) |
| [Raptor][raptor] | Deformation, meshes, weights, IK | Skip: character rig; its weighted-mesh and IK ideas are what `marionette` and the document tests already pin | [`marionette`](marionette/animator.ron) |
| [Alien][alien] | Frame-by-frame plus deformation, transform constraints, weights | Skip: character rig mixing drawings with rigging | [`chain`](chain/animator.ron) attachment and event keys |
| [Mix-and-match][mix] | Skins, path/transform/IK constraints, deformation, weights | Skip: character wardrobe; skin switching is covered, path use is not | [`marionette`](marionette/animator.ron) skins |
| [Chibi Stickers][chibi] | Skins, IK and transform constraints, meshes, weights | Skip: character emote set, duplicates skin and IK coverage | [`marionette`](marionette/animator.ron) |
| [Dragon][dragon] | Frame-by-frame drawings only | Excluded: no rig, so it maps to attachment tracks and nothing else | [`chain`](chain/animator.ron) stepped keys |
| [Coin][coin] | Clipping, tint black, weights | Excluded by scope: effect-only, and both features are unsupported | None |
| [Diamond][diamond] | Sliders, meshes, weights, update bindings | Excluded by scope: faux-3D effect driven by sliders we do not model | None |
| [Power-up][powerup] | Meshes, weights, effects | Excluded by scope: effect-only showcase | None |

## Concrete gaps worth an original fixture

1. **Deforming mesh.** The reference set has no mesh-deformation sample, and
   mesh deformation is now supported (sparse deform tracks, weight editing). An
   original two-bone weighted sheet with a bend key would close this, the way
   Tank and Raptor motivate it upstream.
2. **Path-following chain.** `bone_path` and `foot_lock` have no reference
   sample; a small tank-tread or cable rig would exercise arc-length spacing,
   closed versus open paths and the implicit closing segment.
3. **Additive layering.** Blend modes are declared but no fixture compares
   normal against additive output; Owl's approach is the model for a minimal
   two-slot original rig.
4. **Skew, tint black, clipping attachments, sliders.** No equivalent exists.
   Recording them as unsupported is the honest outcome; adding any of them is a
   schema decision with its own version bump, not an example change.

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
  [`reference/metrics.json`](metrics.json) and the browser tests.
- Excluding an example is a scope decision, not a judgement of its quality, and
  a skipped example can still motivate an original fixture.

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
