---
name: animator-mcp
description: Edit, inspect and diagnose an Avengine Animator 2D project through its standalone local MCP stdio server. Use when a request touches a rig, clip or keyframe in this editor, or when you need animator motion diagnostics, previews or exports.
---

# Animator MCP editing

This repository ships a local Animator 2D editor whose document store, sampler and MCP server share one document contract across the editor UI and Node. Drive project edits through that contract instead of rewriting document text by hand. The MCP server is a standalone stdio process: it owns its own document and needs no browser, launcher or bridge.

## Pick the session

There is one session: the standalone stdio server owning an in-process document.
It runs on Node with the prebuilt WebAssembly store, so no Rust build is needed:
`node animator/mcp/server.mjs` or `npm run mcp`. Use it to inspect or edit a
document you open yourself with `animator_open`.

When the host configures `AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT`, it also serves
`animator_native_preview`, which renders the current private revision to a
bounded PNG through the local Rust sidecar without a browser. The sidecar binary
is either the absolute path in `AVENGINE_ANIMATOR_NATIVE_PREVIEW` or, when that
variable is unset, the build output this install discovers;
`node animator/mcp/native-preview-discovery.mjs` reports which one, the root and
the live capabilities without rendering. Build that sidecar locally with
`cargo build --offline --manifest-path consumers/native-preview/Cargo.toml`; no
prebuilt binary is downloaded. It decodes PNG and static lossy or lossless WebP
textures (straight alpha) with shared limits of 8192 px per side, 16,777,216
pixels and 32 MiB of encoded WebP input, but the renderer uploads textures only
up to 2048 px per side. Decoder or format failures answer `unsafe_asset` with
the decoder code in the message, and larger-than-2048 textures answer
`native_preview_failed`. Animated WebP is refused.

When it configures `AVENGINE_ANIMATOR_MCP_PROJECT_ROOT`, it also serves
`animator_motion_library`, which lists, reads, saves, retargets and removes
editable clip snapshots below that root as files: `save` needs the open
document's exact revision and refuses a duplicate label, `apply` reuses the
joint-map suggestion and commits one undoable clip, and nothing is written
without a host-named root. It serves `animator_motion`, which lists the
parametric jump, action and gesture templates and the expressive pose presets,
previews one, or writes one clip or pose as a single revision, the opt-in
`animator_project`, which opens and saves one RON or JSON project file by
relative path below that same root, and `animator_assets`, which lists, binds,
replaces, unbinds and converts project image files there.

Nothing is shown in a browser tab and no user project is touched.

## Choose tools by discovery

Call `tools/list` once per session and drive edits from the schemas the server
actually advertises; do not hardcode a tool count or a remembered argument list.
When a tool you expect is missing, check which install you started: an older
build simply lacks newer tools, so relaunch from a current checkout or the
matching portable package instead of working around its tool list.

A request that starts from artwork and has to end at a rig, weights and a safe
undo follows [the rigging workflow guide](rigging-workflow.md): atlas pages and
placements, role uncertainty, a selected auto-rig, locks in all three places,
mesh weight authoring, checkpoint recovery, one-pose and sampled defect checks
with contact sheets, selective repair, and the stale-safe artist-agent file
handoff, each with tested calls.

The meaning of each tool, its arguments, its envelopes and its error codes are in [the MCP guide](../../../animator/mcp/README.md). Documents, commands and revisions are specified in [the format contract](../../../animator/README.md) and the document store guide it links.

## Tool inventory

The twenty-six live tools, grouped by the work they serve:

- Documents and revisions: `animator_open`, `animator_export`,
  `animator_apply`, `animator_inspect`, `animator_sample`, `animator_generate`,
  `animator_undo`, `animator_redo`.
- Addressed edits: `animator_select`, `animator_patch`, `animator_checkpoint`.
- Rig and skinning: `animator_rig` previews or applies a skeleton built from
  landmarks, and `animator_mesh` authors one part's weights through `rigid`,
  `contour`, `paint`, `correct`, `normalize` and `locks`.
- Motion: `animator_reach` solves one chain onto an IK target,
  `animator_variants` previews seeded offsets, `animator_motion` lists and
  applies the parametric templates and pose presets, and
  `animator_motion_library` saves and transfers motion files.
- Review: `animator_analyze`, `animator_storyboard`, `animator_compare`,
  `animator_native_preview`, `animator_export_html`.
- Project files: `animator_project`, `animator_assets`, `animator_atlas`,
  `animator_psd`.

The [Tools section](../../../animator/mcp/README.md#tools) of the MCP guide is
the canonical inventory and `animator/mcp/tools.json` holds the single copy of
the definitions; the list above only says which tool serves which request.

## Create a clip, save it and preview it

The path from an empty session to a reviewed file, and the prerequisite each
step needs:

1. The host sets `AVENGINE_ANIMATOR_MCP_PROJECT_ROOT` to an absolute folder;
   see [Filesystem projects](../../../animator/mcp/README.md#filesystem-projects).
   That variable is the whole opt-in: without it `animator_project`,
   `animator_assets`, `animator_atlas` and `animator_psd` answer
   `project_unavailable` or `no_project`.
2. `animator_project { operation: "context" }` reports `root`, `formats`,
   `limits` and the bound file, and `open { path }` binds one `animator.ron` or
   `.json`. A new file is written with `create: true`.
3. Author the clip: `animator_patch` `duplicate` copies an existing clip, and
   `create` with `kind: "clip"` adds one where only `value.id` is required
   (`name`, `duration_s`, `looping` and `mask` are optional). Then key it with
   `animator_apply`. Both carry `base_revision`.
4. `animator_project { operation: "save", base_revision }` writes those exact
   bytes atomically and adds no revision and no undo state; a file changed on
   disk answers `external_edit` instead of being replaced.
5. An image needs the native sidecar as well as a root:
   `animator_native_preview`, `animator_storyboard` and `animator_compare`
   render through the binary in `AVENGINE_ANIMATOR_NATIVE_PREVIEW` or the one
   discovery finds, below `AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT`, and a missing
   sidecar, root or adapter is `native_preview_unavailable` rather than a
   degraded image. A storyboard handle is bound to the revision it rendered.

## Revision-safe edits

`animator_apply`, `animator_generate`, `animator_undo` and `animator_redo` carry `base_revision` and return the new revision. `animator_open` is the exception: it takes `content` only (RON or JSON text, format detected from the content) and replaces the store at revision `0` with fresh undo history.

1. Read the current revision with `animator_inspect` in its default summary mode. Use `mode: "snapshot"` only when you genuinely need the document body; a summary keeps the context small and still gives clip, node and skin ids. To read one clip's keys, use `mode: "clip_keys"` with `clip` and optional `node`, `channels`, `cursor` and `limit`: it returns one bounded page of `{node, channel, time_s, value, interpolation, locked}` entries plus per-channel `key_count`/`first_time_s`/`last_time_s`, so you never need the snapshot to see three keys.
2. Send one atomic request. Prefer `commands` for related edits so they commit as a single revision and one undo step; use `command` for a lone change. Add `preview: true` to see the proposed diff first: it returns `{ ok, revision, next_revision, change_count, truncated, changed_node_ids, clips, changes }` with JSON Pointer paths and bounded before/after text, and writes nothing — no revision, document, UI or history change. Read `clips` for the changed channels and affected time ranges and `detail` for the positions in `changes` that produced each summary line; treat `truncated: true` as "the scan stopped", not "nothing else changed", and a `detail: "coarse"` entry as a subtree compared as one value.
3. Read the returned `revision` and use it as the next `base_revision`.

A worked round trip from rig inspection through preview, commit and rollback runs on the repository's Orbit fixture in [Inspecting, previewing, committing and rolling back](../../../animator/mcp/README.md#inspecting-previewing-committing-and-rolling-back).

Because `animator_open` resets the revision and history, use it to load a document into a private session or when the request explicitly replaces the project. To work on a file instead, use `animator_project` `open`, which records the path so a later `save` can replace it.

A `stale_revision` error carries `expected` and `actual` and leaves the store untouched. Re-read the revision, re-check that your intended edit still applies to the changed document, and resend with the current value. Never retry the same `base_revision` in a loop, and never "fix" staleness with `replace_document` of a whole snapshot — that discards work the user or another client committed in between.

`animator_checkpoint` is the supported recovery path. The store keeps only the last 64 undo states, so a long editing run can drop the document you started from. Save one named snapshot with `operation: "save"` right after `animator_open`, and restore it with `operation: "restore"` at the current `base_revision` to get back to that exact document as one ordinary, undoable revision. A save refuses to overwrite an existing name unless you pass `replace: true`, storage is bounded to 8 snapshots and 4 MiB, and snapshots never cross documents: a successful `animator_open` starts an empty namespace. The tool-free recovery contract still works when you have no snapshot: capture the document with `animator_inspect { mode: "snapshot" }`, and restore it with one `animator_apply` `replace_document` command at the exact `base_revision`, which the store refuses when stale and otherwise records as one ordinary undo step. That is explicit recovery, not a way to paper over a `revision_conflict`.

## Edit by target

`animator_select` reads addressed targets — nodes, clips, slots, layers, clip-scoped events, masks and annotations — by stable id with a bounded page and document totals, and `animator_patch` applies one atomic list of `create`, `update`, `delete` and `duplicate` operations. Both modes offer them, both compose the document tools, and neither echoes the document back.

A patch needs `base_revision`; a mismatch is `revision_conflict` with `expected` and `actual` and writes nothing. A refused operation returns error codes only and leaves the document and revision as they were, so a failed patch needs no compensation. Ids are stable: there is no rename, and `duplicate` is how a second clip appears. Operation keys, flat field sets, defaults, refusal rules and the full error list are in [the targeted editing guide](../../../animator/mcp/tests/targets.md). Use it instead of hand-writing a `replace_document` for ordinary structural edits.
To construct skeleton branches from explicit coordinates, pass one `build_skeleton` operation with rest-space `anchors` (`id`, `x`, `y`) and `links` (`parent`, `child`); it compiles to existing node creates, supports branching, rejects invalid links, cycles and duplicate ids atomically, and needs no image recognition. The full shape and placement rules are in the [targeted editing guide](../../../animator/mcp/tests/targets.md#skeleton-construction-from-anchors-and-links).

## Generate, preview variants and reach a target

`animator_generate` authors one `breathing`, `walk_cycle`, `anticipation` or
`follow_through` clip at `base_revision`. A `walk_cycle` reply adds `feedback`,
produced by [`generate-feedback.mjs`](../../../animator/mcp/generate-feedback.mjs),
the one rule the server shares: an entry is
`{severity, code, binding, node, channels, constraint, target, message}` with
`code: "ik_overrides_generated_binding"` when an enabled IK constraint re-solves
a generated track onto a target that keeps its document pose, so the authored
keys never move the limb. The clip is still written and undoable, so key the
reported `target` instead of regenerating; `feedback` is `[]` for an ordinary
walk and `breathing` carries no such field.

`animator_variants { request, times_s?, nodes? }` previews the runtime's
deterministic seeded offsets without touching the revision: `count` stays in
1..=16, `times_s` holds at most 16 times and `nodes` at most 32 ids. Baking one
variant is the `bake_motion_variant` command, not a second tool, and it
regenerates the same variant from the same `request` as linear keys over
`start_s`..=`end_s`. See
[Previewing and baking motion variants](../../../animator/mcp/README.md#previewing-and-baking-motion-variants).

`animator_reach { base_revision, chain, target, skin, time_s }` solves one
parent-to-child chain to a document-space point and commits one root-parented
`ik_target` node plus one `ik` constraint as a single revision. It returns the
evaluated tip `position`, the `residual` and `reached`; an unreachable `target`
still commits and reports the closest pose, so measure the gap rather than
retrying. The chain must be contiguous and may not include the skeleton root,
and `iterations` stays in 1..=1024. See
[Reaching an IK target](../../../animator/mcp/README.md#reaching-an-ik-target).

## Animate shear, path deformation and two-color tint

Shear is the fourth transform channel: `set_keyframe` takes `channel: "shear"` with a dimensionless `{x, y}` value. Path deformation needs a `bone_path` constraint first, then `set_path_key` for its start and spacing and `set_path_deform_key` for sparse knot and handle offsets; a keyed shear on a constrained chain joint survives that solve, with the rotation compensated for the slanted local X axis. The two-color tint keys a `light` and a `dark` layer through `set_slot_color_key`; a layer with one key holds that color for the whole clip, so key both ends to animate it. Send all of it in one `animator_apply` batch, which is one revision and one undo step.

The payload below is the verified one from [the combined acceptance test](../../../animator/mcp/tests/standalone-shear-path-tint.mjs); it replies `{ok:true, revision}` in 24 bytes, undo the same, and the one-time reads stay at 310 B for a summary, 601 B for a clip page, 2.4 KB for one sample and 3.4 KB for a snapshot.

```sh
echo '{"base_revision":0,"command":{"type":"batch","commands":[
  {"type":"add_constraint","id":"path_pin","enabled":true,"kind":{"kind":"bone_path","chain":["root","mid","tip"],"path":{"start":{"x":0,"y":0},"segments":[{"kind":"cubic","control1":{"x":1,"y":1},"control2":{"x":2,"y":-1},"to":{"x":4,"y":0}}]},"spacing":1,"start":0}},
  {"type":"set_path_key","clip":"wave","constraint":"path_pin","channel":"start","time_s":0,"value":0},
  {"type":"set_path_key","clip":"wave","constraint":"path_pin","channel":"start","time_s":1.5,"value":3},
  {"type":"set_path_deform_key","clip":"wave","constraint":"path_pin","time_s":1,"offsets":[{"point":1,"offset":{"x":0,"y":1}}]},
  {"type":"set_keyframe","clip":"wave","node":"flap","channel":"shear","time_s":0,"value":{"x":0,"y":0},"interpolation":{"mode":"linear"}},
  {"type":"set_keyframe","clip":"wave","node":"flap","channel":"shear","time_s":1.5,"value":{"x":0.4,"y":-0.2},"interpolation":{"mode":"linear"}},
  {"type":"set_keyframe","clip":"wave","node":"mid","channel":"shear","time_s":0,"value":{"x":0,"y":0},"interpolation":{"mode":"linear"}},
  {"type":"set_keyframe","clip":"wave","node":"mid","channel":"shear","time_s":1.5,"value":{"x":0.3,"y":0.2},"interpolation":{"mode":"linear"}},
  {"type":"set_slot_color_key","clip":"wave","slot":"body","layer":"light","time_s":0,"color":{"r":0.2,"g":0.4,"b":1,"a":1}},
  {"type":"set_slot_color_key","clip":"wave","slot":"body","layer":"light","time_s":1.5,"color":{"r":1,"g":0.25,"b":0.25,"a":1}},
  {"type":"set_slot_color_key","clip":"wave","slot":"body","layer":"dark","time_s":0,"color":{"r":0,"g":0,"b":0.1,"a":1}},
  {"type":"set_slot_color_key","clip":"wave","slot":"body","layer":"dark","time_s":1.5,"color":{"r":0.05,"g":0,"b":0.2,"a":1}}
]}}'
```

- `bone_path` writes each chain joint's world origin and rotation from the path tangent and keeps that joint's own sampled shear, compensating the rotation so the joint still sits on its sample. A shear key on a chain joint is therefore as meaningful as one on a bone outside the chain.
- The schema version rises only as far as a feature needs: shear needs none, `slot.tint` raises a v1 document to v7, path keys with their deformation to v8, and a mask clip key to v9. Earlier documents keep their bytes until then, a v7 document carrying path tracks and a v8 document carrying mask keys are refused on open, and removing the last mask key drops that track without lowering the version.

## Do not undo other people's work

- Touch only the clips, nodes, constraints or keys the request names. A whole-document replacement is a last resort for an empty or explicitly replaced project.
- `animator_undo` and `animator_redo` move the user's shared history. Call them only when the user asks for that, or to revert your own immediately preceding edit after they reject the result.
- Keep batches narrow: one small batch is easier to re-read after a refusal and undoes as one step.
- Report what you changed, by clip and node id, so the user can judge it in the editor.

## Project assets, motion library and previews

These tools run in the same private session when the host names a project root.
`animator_assets` lists declared textures under `AVENGINE_ANIMATOR_MCP_PROJECT_ROOT`,
binds a project-relative PNG or WebP, replaces bytes while keeping every declared
mesh region, unbinds a declaration and converts an image attachment to a mesh
from the bound PNG or static WebP pixels (static lossy and lossless WebP where
PNG pixels are accepted; animated WebP is refused). Asset files are capped at
16 MiB (`file_too_large`) and conversion coverage at 1,048,576 pixels
(`conversion_too_large`); WebP pixel paths keep decoder codes such as `animated`
or `dimensions_too_large`. Export, import, ghost
references and chunked transfers answer `unsupported_operation`: there is no
browser transfer channel.

- A bind keeps the asset id and every attachment that names it, so use it to
  refresh artwork without editing the document; a replacement image must still
  hold every explicit mesh or linked-mesh pixel region, and a replacement that
  does not is refused with the previous texture kept.
- `animator_motion_library` saves and transfers motions as files below the same
  root. A transfer is one document edit with one undo. There is no bundled
  browser catalogue.
- `animator_native_preview` returns a PNG in the tool result. It renders the
  document, not the editor stage: there is no live camera, no diagnostic
  overlay and no stage screenshot over MCP. Use the editor UI for those.

Loose RON and JSON files store image references only, so a document you export
and reopen can lose its art bindings. Say so instead of implying a portable
project; a project folder or package keeps the original texture files.

`animator_atlas` reads and authors a packed `avengine.texture-atlas` record
below the root. `pages` and `regions` summarize and page regions, and a region
id is `<record path>#<asset>`, never a coordinate or an index. `suggest`
proposes regions from one page's own pixels with explicit `corrections`,
`preview` copies regions into one bounded labelled PNG or writes it to
`save_path` and answers text only, `links` joins regions with the open
document's skins in both directions, and `apply` writes record changes plus
`placements` as one revision whose undo and redo move the record in step. PNG
and static WebP sheets are decoded for alpha coverage, suggestions and previews
(static WebP through the shared decoder; 16 MiB sheet, 8192 px per side and
16,777,216 pixel bounds), while `pages` reads only the header and an undecodable
sheet answers `image_unreadable`. The
read-only operations never move a revision, and a record edited outside the
session answers `atlas_changed`. See
[Atlas pages without a browser](../../../animator/mcp/README.md#atlas-pages-without-a-browser).

`animator_psd { operation, path }` imports Photoshop layers without a browser.
`preview` decodes one project-relative `.psd` and reports the canvas, the
importable layers, the texture each becomes, the document `apply` would commit
and the `gaps` codes it cannot express (`adjustment`, `effects`, `mask`,
`clipping`, `group`, `hidden`, `empty`, `compression`, `blend`), so a partial
import is never silent. `apply` writes the layer PNGs and commits one
`replace_document` at `base_revision`, and it needs `replace: true` once the
document carries slots, clips or textures. An existing texture with different
bytes, or one a locked asset declares, is refused before any write, and
identical bytes are reused. Undo restores the document while the written PNGs
stay on disk, and under strict scoped editing `apply` is refused with
`unscoped_write` while `preview` still reads. Only 8-bit RGB or RGBA is accepted:
PSB, 16-bit, CMYK and greyscale answer `unsupported_format`,
`tests/standalone-psd.mjs` holds the validated round trip.

## Diagnose, then preview

Work from measurements before editing timing.

1. `animator_analyze` in default summary mode reports velocity and acceleration peaks, loop gaps, contact sliding and joint-limit findings for a clip. Add `thresholds` only for the checks you care about. Use `mode: "issues"` with an optional `limit` (1 to 64, default 16) for one bounded page of findings: it returns a stable `report.issues[N]` detail per entry, the `provided`/`missing` threshold coverage and `truncated`/`issues_truncated` flags, and reports `issue_metrics.available: false` with a reason when no threshold was supplied. Switch to `mode: "full"` only when you need per-node detail.
2. `animator_sample` at specific `time_s` values shows exact node transforms, which is how you confirm a peak or a contact without guessing.
3. Make one narrow command batch, then sample and analyze again at the same times to compare before and after. When the batch only corrects one clip's motion, add `motion_delta: { sample_count, skin?, pose?, thresholds?, contact_windows?, joint_limits? }` to the apply so the same reply carries `before_revision`, `after_revision` and one `{ detail, unit, before, after, delta }` row per existing summary metric; rows without both sides, and finding counts without thresholds, are marked `available: false` with a reason, so treat a missing row as unmeasured rather than zero.
4. `animator_native_preview` renders a bounded grid of times or integer frames as a PNG in the tool result, so you can compare poses without describing them. It needs the native sidecar and `AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT`, and its `project` argument is relative to that root; omit `framing` for the document camera. Diagnostic overlays and stage screenshots have no MCP replacement, so use the editor UI for those. To audit a motion diagnostic problem, select reference frames from the full report's peaks (error-severity issue `time_s` values first, then warning issues and per-node velocity, acceleration, jerk or path-turn peaks), deduplicate, cap at 12 and sort chronologically, then pass them as `times_s`; every selected frame shows its rounded timestamp, including a single frame.
5. `animator_storyboard` plans those frames for you and returns one bounded contact sheet with a compact frame map. Name the `clip`; the default plan is four equal intervals over the clip duration, with the end frame kept for a one-shot clip and the loop end dropped for a looping one. Use `start_s`/`end_s` for a window, `sample_count` (1..12), `mode: "events"` for the clip's authored events, `mode: "issues"` for the motion peaks or `mode: "representative"` to keep half the cells as evenly timed context and spend the rest on the extreme poses, timing breaks, contact transitions, loop seam and aggregated motion-report findings the measurements name, `times_s` for exact times, and `layout`/`image_budget` to bound the sheet. Each cell reports `frame` at 24 fps and a `label` like `#18 0.750s`, and the returned PNG already carries that frame number and timestamp painted on the cell in a high-contrast chip, so a sheet can be read without the frame map; `labels.geometry` reports the chip metrics and `frames[].label_chip` its rect. Any interval that is not the nominal step is marked `irregular` and painted with a `!` in warm ink on the frame line, so a peak-sampled sheet is not mistaken for a uniform grid. Keep the returned `handle` to replay the same frame map without rendering again: it is bound to that revision and expires after two minutes. A reply that reports other times or another image size than the plan is refused as `preview_mismatch`, and `image_budget` cannot exceed the transport ceilings (`max_pixels` 12 x 512 x 512, `max_bytes` 4,718,592).
6. `animator_compare` renders two sides into one comparison sheet when the question is which of two clips, skins or before/after states reads better. Name exactly two `sides` with `clip` and an optional `skin`/`label`; `basis: "auto"` keeps shared seconds for equal durations and switches to normalized `phase` for unequal ones, and each column reports both sides' `times_s`. Use `times_s` or `phase` for explicit positions and `sample_count` (1..6) otherwise. Column headers carry frame and seconds or the percentage, row chips carry the side label and duration, and `image_budget` bounds the one returned image. A time past the shorter clip is refused rather than clamped silently; the reply names the shorter duration. Both rows render with `framing: "document"`, so one camera and one scale serve the whole sheet; the 5x7 label font paints digits, upper and lower case names and `%`, and a label it cannot paint is refused instead of painting blank.
7. A `handle` from `animator_storyboard` also serves details from the pixels it already returned, with no new render: `detail: { kind: "crop", cell }` copies one captured cell, `cells` or `start_s`/`end_s` copies a rectangle of captured cells, `kind: "poses"` lays the anchor and `neighbors` (1..2) on each side out as a strip, and `kind: "onion"` ghosts those neighbours over the anchor in warm and cool tints. Cells keep their artwork and caption band pixel for pixel, so timing and framing match the sheet. The document must still be at the handle's revision (`handle_stale`) and the handle must not have expired, the reply is bounded by `max_bytes`, and `discovery` is a single `animator_inspect` read.

Diagnostics are read-only: they never change the revision or history, so measure as often as the question needs.

The judgement half — staging, timing, spacing, arcs, anticipation, squash and stretch, follow-through, overlap, easing, exaggeration and how to keep an accepted deviation — is in [worked motion principles](motion-principles.md); load it when the request is about how a motion should read.

## Repair in bounded steps

When you cannot tell which correction will help, let the tools measure it: add
`motion_repair` to one `animator_apply` and pass the candidate corrections in
`commands`. Each step is applied, re-measured with the same aggregated report
and kept only if unaccepted error findings fall, or stay level while warnings
fall; a step that raises unaccepted errors or warnings, loses measured check
coverage, or leaves every count unchanged is undone in the same reply. Stops are
`exhausted`, `budget`, `regression`, `no_improvement`, `locked`,
`stale_revision` and `error`, so read `stop`, `accepted`, `rejected`, `steps`,
`pending` and the bounded `unresolved` findings instead of assuming the whole
list ran.

- Pass `sample_count`, at least one `thresholds` member or a `contact_windows`
  list, and `report: { frame_rate }`. `report.exceptions` is preserved on every
  read and its findings stay in `intentional_finding_count`, so a stylization
  the author accepted is never counted as a defect or repaired away.
- Bound the attempt with `max_steps` (accepted edits) and `max_rejections`
  (rejected and undone edits). The reply reports both budgets and the steps it
  never tried.
- Name `checkpoint` before a risky repair. A store or measurement failure
  restores it by default (`restore: "on_error"`); `"always"` also rolls back
  after a rejection stop and `"never"` keeps whatever was accepted. A restore is
  one undoable revision, and `restored`/`restore_error` say what happened.
- A clip covered by a bone, track, key or time-range lock, or naming a node in
  `protected_nodes`, is refused with `locked` and a blocker list before any
  write. Unlock deliberately with the matching `set_locked_*` command when the
  edit is really wanted; never unlock just to make a repair fit.
- Redo the whole request against a fresh `base_revision` after a
  `stale_revision`; the refusal happens before the first step, so no partial
  repair is left behind.
- Report the measured evidence (`steps[].before`, `steps[].after`,
  `report_bytes`) and the remaining `unresolved` findings. A repair that stops
  at `no_improvement` or `budget` has not fixed the clip, and the reply says
  which findings are still open.

## Export the Review Player

`animator_export_html` is a standalone-only tool that publishes one autonomous
interactive live-WASM Review Player HTML file. Its only mode is `interactive`;
the request-boundary alias `wasm` is accepted, and `gif` or any other mode
answers `unsupported_mode`. There is no GIF mode, GIF metadata, codec or
native sidecar in this path, and the existing `animator_export` document-text
tool is untouched. Interactive HTML embeds the rig document and every bound
texture, so recipients can extract the character, animations and artwork;
every capability and export result carries the `interactive_extractable`
warning.

Start with `{ "operation": "capabilities" }`. It has no side effects, names no
absolute project root, and returns the supported modes, exact resolved
limits, write availability, runtime package ids, byte lengths and SHA-256,
and that warning. The verified reply reports
`runtime.profile: "webgpu-then-webgl2"`, `runtime.webgl2Required: true`, and the
`adapter` and `render-webgl2` packages.
`render-webgl2` packages.

Choose the source:

- `source: "current"` exports the loaded snapshot including unsaved edits and
  requires `base_revision`; a stale value answers `stale_revision` with
  `expected` and `actual` and writes nothing. Opening and exporting change no
  document, revision, history, playhead, locks, dirty state or input file.
- `source: "projects"` takes an ordered `projects` array of relative paths
  below `AVENGINE_ANIMATOR_MCP_PROJECT_ROOT`, each with optional `id`, `name`
  and `clips` selection (`"id"` or an object with `id`, `label`, `holdMs` and
  `looping`). Use this for a multi-character or package deck; project and
  clip order and labels are preserved and display names may repeat.

Real export options are `operation: "export"`, `source`, `mode`, `title`,
`language`, `background`, `capture` (`width`, `height`, `fps`, `camera` with
`scope: "clip" | "project"`, `fit: "artwork" | "document" | "explicit"`,
`paddingPx` and `explicit: { "scale", "originPx": [x, y] }`), `player`
(`defaultProject`, `defaultClip`, `loopDefault`), `clips`, `projects`,
`base_revision`, relative `output`, explicit `overwrite` and `wait_ms`. A
verified current-snapshot export runs after
`animator_project { operation: "open", path: "examples/fabric/animator.ron" }`
(revision 0) and one patch to revision 1:
to revision 1:

```json
{
  "operation": "export",
  "source": "current",
  "mode": "wasm",
  "base_revision": 1,
  "clips": [
    {"id": "breeze", "label": "Breeze dirty", "holdMs": 125, "looping": false},
    {"id": "gust", "label": "Gust dirty", "holdMs": 0, "looping": true}
  ],
  "title": "Current dirty snapshot",
  "capture": {
    "width": 640, "height": 480, "fps": 10,
    "camera": {"scope": "clip", "fit": "explicit", "explicit": {"scale": 1.5, "originPx": [320, 240]}}
  },
  "output": "runs/review-mcp/current-dirty.html",
  "overwrite": true,
  "wait_ms": 60000
}
```

The compact reply reports `ok`, `state: "done"`, `mode: "interactive"`,
`output` (`path`, `bytes`, `sha256`), `projects` (`id`, `name`, `revision`,
`clipCount`, `textures`, `documentSha256`), `counts` (`projects`, `clips`,
`frames`, `textures`), `capture`, `durations` and `runtime`; it never contains
HTML, base64 or a host path.

Two ordered multi-character projects use `source: "projects"` with ordered
relative paths such as `examples/ribbon/animator.ron` then
`examples/fabric/animator.ron`, optional project `id` and `name` and
per-project `clips`. With `wait_ms: 0` the export returns
`{ "ok": true, "job_id", "state": "running", "progress" }`. Poll
`{ "operation": "status", "job_id", "wait_ms": 90000 }` until `state` is
`done`, `failed` or `cancelled`;
`{ "operation": "result", "job_id", "cursor", "limit" }` pages over
`durations` only. `{ "operation": "cancel", "job_id" }` aborts
cooperatively, removes the staging file and leaves a previous target
untouched; cancelling a terminal job is idempotent. Unknown job ids answer
`job_not_found` and expired ids `job_expired`; jobs are bounded by
concurrent-job, runtime, TTL and cancel-grace limits.

Call `capabilities` before export and keep within the reported write state.
Paths are relative only inside `AVENGINE_ANIMATOR_MCP_PROJECT_ROOT`, with
realpath containment and symlink refusal; an existing target needs
`overwrite: true` or answers `target_exists`; an output matching an input
document or texture answers `output_conflict`; a missing declared texture
answers `missing_texture`; a budget overflow answers `budget_exceeded`; and
strict scoped editing (`AVENGINE_ANIMATOR_MCP_SCOPED_EDITING=1`) refuses with
`unscoped_write` before a job starts. Complete HTML is staged and published
atomically through a temporary sibling, `fsync` and `rename`, so refusals,
failures and cancellation preserve the previous file and real inputs.

The published HTML is autonomous and offline, with a strict CSP and no
network requests. It embeds the live Rust WASM runtime and requires WebGL2 in
the recipient browser; when the host has not supplied a WebGL2 runtime
package, the export reports `wasm_package_unavailable` instead of falling
back. The browser editor exports only the current character with one, many or
all clips; multi-character decks are exported through this standalone MCP
tool. Existing editor GIF, WebP, video and PNG sequence export stays a
separate browser feature, and the Review Player has no GIF mode.

## Export is not saving

- `animator_export` returns the document text in the tool result and writes nothing to disk. Reimporting that text with `animator_open` is the round trip; user-visible saving stays in the editor's project and package commands.
- A private session may open and save files with `animator_project` when the host sets `AVENGINE_ANIMATOR_MCP_PROJECT_ROOT` to an allowed directory. `open { path }` loads a RON or JSON file by relative path, `save { base_revision, path?, format?, create?, overwrite? }` replaces one file atomically, and `context` reports `root`, `path`, `format`, `revision`, `saved_revision`, `dirty` and `changed_on_disk`. Paths are relative, use `/`, and cannot leave the root, so traversal and symlink escapes answer `path_escape`; a file the session did not open needs `overwrite: true`, a new file needs `create: true`, and a file changed on disk answers `external_edit` instead of being replaced. A save never changes the revision, history or authoring locks, and every call answers `project_unavailable` when no root is configured.
- No MCP tool encodes video or writes image or GIF files to a path. In-tab GIF, WebP, video and PNG sequence export stays a browser UI feature, and a native preview or storyboard returns its PNG as base64 inside the tool result only. The Review Player tool is the one file publisher for review decks: it writes a self-contained interactive HTML file to a relative `output` path and returns only a compact summary, never HTML or base64.
- Loose RON and JSON files store image references only, so a document you export and reopen can lose its art bindings. Say so instead of implying a portable project.

## Invoking the server

Speak JSON-RPC 2.0 over stdin, one line per message. `npm run mcp` or
`node animator/mcp/server.mjs` starts the session; an MCP client configures it
directly. A one-off probe from a shell:

```sh
printf '%s\n%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | node animator/mcp/server.mjs
```

Pipe a document into `animator_open` as a JSON string argument; do not pass a
whole document as a command-line argument and do not write a temporary file.
Diagnostics go to stderr, so stdout stays parseable.

## Limits

Every result is bounded so one request cannot flood the channel: `animator_native_preview` keeps cells at or below 512 px per side over at most 12 cells, its sidecar reply is bounded, `animator_storyboard` and `animator_compare` image budgets cannot exceed 4,718,592 bytes, an atlas region page caps `limit` at 64, `animator_project` reads at most 32 MiB per file, and `animator_psd` accepts at most 64 MiB, 512 layers, 8192 px per side and 16,777,216 pixels. MCP asset files and atlas sheets are capped at 16 MiB, and conversion coverage at 1,048,576 pixels. Shared texture decoding accepts 8192 px per side, 16,777,216 pixels and 32 MiB of encoded WebP input, while the renderer uploads only textures at most 2048 px per side; animated, malformed, truncated or oversized WebP must be re-encoded or resized as static art within those limits rather than retried. Review Player exports share the resolved `animator_export_html` limits: 32 projects, 512 clips, 2048 px per side and 4,194,304 pixels, 256 MiB of HTML, 32 MiB and 2048 px per texture with 128 MiB of textures total, 2 concurrent jobs, a 10-minute job runtime, a 15-minute terminal TTL, a 5-second cancel grace and 1024-character paths; `capabilities` reports any host overrides. `animator_inspect` in summary mode and truncated `animator_select` pages keep context small. When a call reports a bound, narrow the request rather than retrying larger; the exact figures are in the [MCP guide](../../../animator/mcp/README.md).

## Keep the session private

The server can read, change and export whatever project it opened and whatever files the host root exposes. Keep project roots narrow, never echo a host path you were not given, and stop a server you started when the task ends.
