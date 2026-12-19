# Runtime acceptance evidence

Command used from the repository root:

```sh
CARGO_BUILD_JOBS=2 CARGO_PROFILE_TEST_DEBUG=0 \
CARGO_TARGET_DIR="$PWD/runs/runtime-acceptance-target" \
cargo test --offline --manifest-path consumers/runtime-acceptance/Cargo.toml
```

Result: `9 passed; 0 failed` across the consumer's three integration tests.

## Host mapping (`tests/host_mapping.rs`)

- `stable_bone_ids_drive_host_objects_across_sampled_worlds` passes for times
  `0.0`, `0.25`, `0.5`, `0.75` and `1.0`; the hand's host entity is unchanged,
  its sampled-then-offset world matches the expected composition, and a looping
  clip returns the first frame at `1.0`.
- `host_mapping_survives_skeleton_array_reordering` passes for the same times
  with the document skeleton in reverse array order; every bone world is equal
  by stable id.
- `host_binding_reports_unbound_sampled_bones_instead_of_inserting_them` passes:
  an empty host reports the sampled ids and keeps zero host objects.

## Skeletal playback versus baked frames (`tests/baked_frames.rs`)

- `baked_frame_boundaries_reproduce_skeletal_playback_exactly` passes at 30 fps
  for 31 frames.
- `baked_playback_wraps_a_looping_clip_like_the_runtime` passes at frame 7
  through a one-loop playback offset.
- `denser_bakes_reduce_between_frame_host_interpolation_error` passes for
  componentwise affine interpolation over 40 samples at 10, 30 and 60 fps,
  with 60 fps under `1e-3` rig units of translation error and lower than both
  coarser bakes.

## Individual images versus packed regions (`tests/image_regions.rs`)

- `individual_and_packed_images_share_pivots_and_draw_order` passes at five
  sampled times: both documents draw `arm_slot` before `torso_slot`, and share
  attachment ids, pivots, `attachment_world`, layer and `draw_order`.
- `packed_regions_preserve_displayed_size_and_aspect_ratio` passes: the packed
  source rectangles match the individual displayed sizes and aspect ratios.
- `packed_regions_do_not_change_world_transforms_or_slot_assignment` passes at
  `0.0`, `0.5` and `1.0`: node worlds and slot assignments are identical.

## Dependency boundary

`cargo tree` for the consumer contains `avengine-animator-runtime`,
`avengine-animator-schema`, `serde`, `ron` and `serde_json`. It contains no
editor, renderer, WASM, atlas or image-decoder crate, and no test reads a
texture file.
