---
name: animator-mcp
description: Edit, inspect and diagnose an Avengine Animator 2D project through its local MCP tools or launcher CLI. Use when a request touches a rig, clip or keyframe in this editor, or when you need animator motion diagnostics, previews or exports.
---

# Animator MCP editing

This repository ships a local Animator 2D editor whose document store, sampler and MCP server share one document contract across the browser, the CLI and Node. Drive project edits through that contract instead of rewriting document text by hand.

## Pick the session

Both sessions expose the same document tools; pick by whether a browser project is open.

- **Private session** — the standalone stdio server owns an in-process document. It runs on Node with the prebuilt WebAssembly store, so no Rust build is needed: `node animator/mcp/server.mjs` or `npm run mcp`. Use it to inspect or edit a document you open yourself with `animator_open`. When the host configures `AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT`, it also serves `animator_native_preview`, which renders the current private revision to a bounded PNG through the local Rust sidecar without a browser. The sidecar binary is either the absolute path in `AVENGINE_ANIMATOR_NATIVE_PREVIEW` or, when that variable is unset, the build output this install discovers; `node animator/mcp/native-preview-discovery.mjs` reports which one, the root and the live capabilities without rendering. When it configures `AVENGINE_ANIMATOR_MCP_PROJECT_ROOT`, it also serves `animator_motion_library`, which lists, reads, saves, retargets and removes editable clip snapshots below that root as files: `save` needs the open document's exact revision and refuses a duplicate label, `apply` reuses the editor's joint-map suggestion and commits one undoable clip, and nothing is written without a host-named root. It serves `animator_motion`, which lists the parametric jump, action and gesture templates and the expressive pose presets, previews one, or writes one clip or pose as a single revision, the opt-in `animator_project`, which opens and saves one RON or JSON project file by relative path below that same root, and `animator_assets`, which lists, binds, replaces, unbinds and converts project image files there. Nothing is shown in a browser tab and no user project is touched.
- **Live session** — the Bridge connects one browser tab to the launcher's bridge child. Tools act on the project the user has open, including their current revision and undo history. This is the only session that also offers the live editor view, asset and motion-library transfers, stage captures, browser preview images and in-tab video export.

Never assume a live session: an unconnected bridge answers tool calls with a `bridge unavailable:` error rather than falling back to a private store. Ask which project to work on when the request could mean either.

## Choose tools by discovery

Call `tools/list` or read `--help` for the CLI once per session, and drive edits from the schemas the server actually advertises. Tool sets and request shapes differ between private and bridged sessions, so do not hardcode a tool count or a remembered argument list. When a tool you expect is missing, check which session mode you started and which editor build is installed: the launcher serves the server and the editor from one install, and an older build simply lacks newer tools. Relaunch that install from a current checkout or the matching portable package instead of working around its tool list.

The meaning of each tool, its arguments, its envelopes, its error codes and the bridge wire contract are in [the MCP guide](../../../animator/mcp/README.md). Documents, commands and revisions are specified in [the format contract](../../../animator/README.md) and the document store guide it links.

## Revision-safe edits

`animator_apply`, `animator_generate`, `animator_undo` and `animator_redo` carry `base_revision` and return the new revision. `animator_open` is the exception: it takes `content` only (RON or JSON text, format detected from the content) and replaces the store at revision `0` with fresh undo history.

1. Read the current revision with `animator_inspect` in its default summary mode. Use `mode: "snapshot"` only when you genuinely need the document body; a summary keeps the context small and still gives clip, node and skin ids. To read one clip's keys, use `mode: "clip_keys"` with `clip` and optional `node`, `channels`, `cursor` and `limit`: it returns one bounded page of `{node, channel, time_s, value, interpolation, locked}` entries plus per-channel `key_count`/`first_time_s`/`last_time_s`, so you never need the snapshot to see three keys.
2. Send one atomic request. Prefer `commands` for related edits so they commit as a single revision and one undo step; use `command` for a lone change. Add `preview: true` to see the proposed diff first: it returns `{ ok, revision, next_revision, change_count, truncated, changed_node_ids, clips, changes }` with JSON Pointer paths and bounded before/after text, and writes nothing — no revision, document, UI or history change. Read `clips` for the changed channels and affected time ranges and `detail` for the positions in `changes` that produced each summary line; treat `truncated: true` as "the scan stopped", not "nothing else changed", and a `detail: "coarse"` entry as a subtree compared as one value. Preview works in both a standalone session and a live bridge session.
3. Read the returned `revision` and use it as the next `base_revision`.

A worked round trip from rig inspection through preview, commit and rollback runs on the repository's Orbit fixture in [Inspecting, previewing, committing and rolling back](../../../animator/mcp/README.md#inspecting-previewing-committing-and-rolling-back).

Because `animator_open` resets the revision and history, use it to load a document into a private session or when the request explicitly replaces the project. In a live session it discards the user's open project and its history — the editor asks them to confirm, so never send one to "reopen" or "refresh" a live project.

A `stale_revision` error carries `expected` and `actual` and leaves the store untouched. Re-read the revision, re-check that your intended edit still applies to the changed document, and resend with the current value. Never retry the same `base_revision` in a loop, and never "fix" staleness with `replace_document` of a whole snapshot — that discards work the user or another client committed in between.

`animator_checkpoint` is the supported recovery path in both a standalone and a bridged session. The store keeps only the last 64 undo states, so a long editing run can drop the document you started from. Save one named snapshot with `operation: "save"` right after `animator_open`, and restore it with `operation: "restore"` at the current `base_revision` to get back to that exact document as one ordinary, undoable revision. A save refuses to overwrite an existing name unless you pass `replace: true`, storage is bounded to 8 snapshots and 4 MiB, and snapshots never cross documents: a successful `animator_open` starts an empty namespace in standalone mode and the editor keeps one namespace per mounted document, cleared on every open or reset. In a bridged session the snapshots live in the connected editor, never in the MCP process, so a reconnected or replaced editor answers `unknown checkpoint <name>` rather than restoring a stale document. The tool-free recovery contract still works when you have no snapshot: capture the document with `animator_inspect { mode: "snapshot" }`, and restore it with one `animator_apply` `replace_document` command at the exact `base_revision`, which the editor refuses when stale and otherwise records as one ordinary undo step. That is explicit recovery, not a way to paper over a `revision_conflict`.

## Edit by target

`animator_select` reads addressed targets — nodes, clips, slots, layers and clip-scoped events — by stable id with a bounded page and document totals, and `animator_patch` applies one atomic list of `create`, `update`, `delete` and `duplicate` operations. Both modes offer them, both compose the document tools, and neither echoes the document back.

A patch needs `base_revision`; a mismatch is `revision_conflict` with `expected` and `actual` and writes nothing. A refused operation returns error codes only and leaves the document and revision as they were, so a failed patch needs no compensation. Ids are stable: there is no rename, and `duplicate` is how a second clip appears. Operation keys, flat field sets, defaults, refusal rules and the full error list are in [the targeted editing guide](../../../animator/mcp/tests/targets.md). Use it instead of hand-writing a `replace_document` for ordinary structural edits.
To construct skeleton branches from explicit coordinates, pass one `build_skeleton` operation with rest-space `anchors` (`id`, `x`, `y`) and `links` (`parent`, `child`); it compiles to existing node creates, supports branching, rejects invalid links, cycles and duplicate ids atomically, and needs no image recognition. The full shape and placement rules are in the [targeted editing guide](../../../animator/mcp/tests/targets.md#skeleton-construction-from-anchors-and-links).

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
]}}' | node animator/launcher/call.mjs animator_apply -
```

- `bone_path` writes each chain joint's world origin and rotation from the path tangent and keeps that joint's own sampled shear, compensating the rotation so the joint still sits on its sample. A shear key on a chain joint is therefore as meaningful as one on a bone outside the chain.
- The schema version rises only as far as a feature needs: shear needs none, `slot.tint` raises a v1 document to v7, path keys with their deformation to v8, and a mask clip key to v9. Earlier documents keep their bytes until then, a v7 document carrying path tracks and a v8 document carrying mask keys are refused on open, and removing the last mask key drops that track without lowering the version.

## Do not undo other people's work

- Touch only the clips, nodes, constraints or keys the request names. A whole-document replacement is a last resort for an empty or explicitly replaced project.
- `animator_undo` and `animator_redo` move the user's shared history. Call them only when the user asks for that, or to revert your own immediately preceding edit after they reject the result.
- In a live session, remember the browser tab shares revision and history with you: a large batch can invalidate a half-finished selection or inspector draft. Keep batches narrow.
- Report what you changed, by clip and node id, so the user can judge it in the editor.

## Steer the live view

In a connected editor, `animator_view` reads the live workspace with `{}` and updates it with any subset of the editor's own view fields: clip, joint, playing, `time_s`, `zoom`, `pan` or `fit`. It changes what the browser shows, never the document — no revision, key or history entry moves — so use it to put the user's tab on the frame you are discussing, then inspect or sample the document for the measurements. Read the view again if `fit_pending` is still true. The argument list is [the view schema](../../../animator/editor/src/bridge/view.schema.json) and the behaviour is in [the bridge guide](../../../animator/editor/src/bridge/README.md).

## Assets, motion library and stage capture

These connected-editor tools act on the user's browser session rather than a document command. `animator_assets` is also served in a standalone session when `AVENGINE_ANIMATOR_MCP_PROJECT_ROOT` names an allowed project root: list, bind, replace, unbind and convert work on document-relative PNG/WebP files under that root with the same region checks and one-undo conversion, while export, import, reference, clear_reference and the chunked transfer actions answer `unsupported_operation`. Standalone conversion and native previews read PNG bytes only; a WebP asset is listed with `native_preview: false`. Read [assets](../../../animator/editor/src/bridge/assets.md), [library](../../../animator/editor/src/bridge/library.md) and [screenshot](../../../animator/editor/src/bridge/screenshot.md) before the first call.

- `animator_assets` lists texture bindings, downloads the project as a ZIP and accepts a project ZIP upload, plus PNG/WebP uploads for texture bindings and reference images. A bind keeps the asset id and every attachment that names it, so use it to refresh artwork without editing the document; a replacement image must still hold every explicit mesh or linked-mesh pixel region, and `finish` refuses one that does not while keeping the previous texture. Every byte travels inside base64 chunks and there is no separate image download. Every start or immediate change carries the `revision` and `state` from the list; there is one transfer per connection with a fixed lifetime, so list again after any stale result, and never retry a commit blindly. Nothing is fetched from a path or URL.
- `animator_library` searches saved and bundled motions, saves the selected clip into this browser's library, and transfers one clip into the open project. A save is not a document edit and document undo does not remove it; a transfer is one edit with one undo.
- `animator_screenshot` returns a PNG of the stage alone: transparent background, no panels, dialogs or DOM gizmos. An empty call is the clean capture; `bones: true` adds the skeletal layer and `overlays` names one to four of `bones`, `motion_path`, `speed_path` and `speed`, with `node` choosing the joint a motion path follows. The capture paints those over the frame it rendered at the current playhead, so an unsaved edit and a seek both reach the image; other overlay names are refused. Every call asks the user for a fresh confirmation in the browser, so a denied or timed-out capture is a normal result to report, not a retry candidate.

None of this is available in the Pages build. The launcher, the editor tab, the MCP server and the CLI reach each other only over loopback on this machine: the CLI resolves the running launcher's own endpoint, and none of these steps resolves a remote host. That is a local-transport guarantee, not privacy — your MCP client still passes whatever it reads, documents and captured images included, to its own model provider.

## Diagnose, then preview

Work from measurements before editing timing.

1. `animator_analyze` in default summary mode reports velocity and acceleration peaks, loop gaps, contact sliding and joint-limit findings for a clip. Add `thresholds` only for the checks you care about. Use `mode: "issues"` with an optional `limit` (1 to 64, default 16) for one bounded page of findings: it returns a stable `report.issues[N]` detail per entry, the `provided`/`missing` threshold coverage and `truncated`/`issues_truncated` flags, and reports `issue_metrics.available: false` with a reason when no threshold was supplied. Switch to `mode: "full"` only when you need per-node detail.
2. `animator_sample` at specific `time_s` values shows exact node transforms, which is how you confirm a peak or a contact without guessing.
3. Make one narrow command batch, then sample and analyze again at the same times to compare before and after. When the batch only corrects one clip's motion, add `motion_delta: { sample_count, skin?, pose?, thresholds?, contact_windows?, joint_limits? }` to the apply so the same reply carries `before_revision`, `after_revision` and one `{ detail, unit, before, after, delta }` row per existing summary metric; rows without both sides, and finding counts without thresholds, are marked `available: false` with a reason, so treat a missing row as unmeasured rather than zero.
4. In a live session `animator_preview` renders a bounded grid of times or integer frames as a PNG in the tool result, so you can compare poses without describing them. Add `overlays` to request diagnostic layers (`bones`, speed-colored `motion_path` with an optional `node`, or the rendered `silhouette_balance` overlay); omit it for clean previews, use it before and after an edit at the same times, and pass `--out` on the CLI when the frame should survive as a file. To audit a motion diagnostic problem, select reference frames from the full report's peaks (error-severity issue `time_s` values first, then warning issues and per-node velocity, acceleration, jerk or path-turn peaks), deduplicate, cap at 12 and sort chronologically, then pass them as `times_s`; every selected frame shows its rounded timestamp, including a single frame.
5. `animator_storyboard` plans those frames for you and returns one bounded contact sheet with a compact frame map. Name the `clip`; the default plan is four equal intervals over the clip duration, with the end frame kept for a one-shot clip and the loop end dropped for a looping one. Use `start_s`/`end_s` for a window, `sample_count` (1..12), `mode: "events"` for the clip's authored events, `mode: "issues"` for the motion peaks or `mode: "representative"` to keep half the cells as evenly timed context and spend the rest on the extreme poses, timing breaks, contact transitions, loop seam and aggregated motion-report findings the measurements name, `times_s` for exact times, and `layout`/`image_budget` to bound the sheet. Each cell reports `frame` at 24 fps and a `label` like `#18 0.750s`, and the returned PNG already carries that frame number and timestamp painted on the cell in a high-contrast chip, so a sheet can be read without the frame map; `labels.geometry` reports the chip metrics and `frames[].label_chip` its rect. Any interval that is not the nominal step is marked `irregular` and painted with a `!` in warm ink on the frame line, so a peak-sampled sheet is not mistaken for a uniform grid. Keep the returned `handle` to replay the same frame map without rendering again: it is bound to that revision and expires after two minutes. A reply that reports other times or another image size than the plan is refused as `preview_mismatch`, and `image_budget` cannot exceed the transport ceilings (`max_pixels` 12 x 512 x 512, `max_bytes` 4,718,592).
6. `animator_compare` renders two sides into one comparison sheet when the question is which of two clips, skins or before/after states reads better. Name exactly two `sides` with `clip` and an optional `skin`/`label`; `basis: "auto"` keeps shared seconds for equal durations and switches to normalized `phase` for unequal ones, and each column reports both sides' `times_s`. Use `times_s` or `phase` for explicit positions and `sample_count` (1..6) otherwise. Column headers carry frame and seconds or the percentage, row chips carry the side label and duration, and `image_budget` bounds the one returned image. A time past the shorter clip is refused rather than clamped silently; the reply names the shorter duration. In a private session both rows render with `framing: "document"`, so one camera and one scale serve the whole sheet; the 5x7 label font paints digits, upper and lower case names and `%`, and a label it cannot paint is refused instead of painting blank.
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

## Export is not saving

- `animator_export` returns the document text in the tool result and writes nothing to disk. Reimporting that text with `animator_open` is the round trip; user-visible saving stays in the editor's project and package commands.
- A private session may open and save files with `animator_project` when the host sets `AVENGINE_ANIMATOR_MCP_PROJECT_ROOT` to an allowed directory. `open { path }` loads a RON or JSON file by relative path, `save { base_revision, path?, format?, create?, overwrite? }` replaces one file atomically, and `context` reports `root`, `path`, `format`, `revision`, `saved_revision`, `dirty` and `changed_on_disk`. Paths are relative, use `/`, and cannot leave the root, so traversal and symlink escapes answer `path_escape`; a file the session did not open needs `overwrite: true`, a new file needs `create: true`, and a file changed on disk answers `external_edit` instead of being replaced. A save never changes the revision, history or authoring locks, and every call answers `project_unavailable` when no root is configured.
- `animator_export_video` renders in the browser tab and streams bounded chunks. Even with a CLI, the bytes only reach disk when you pass `--out`. Its `begin` takes `clip`, or `clips` (one to eight ids) for one separate result per clip in a single tool call with a `failures` list; the CLI writes those as `reel.<clip>.<ext>`.
- Loose RON and JSON files store image references only, so a document you export and reopen can lose its art bindings. Say so instead of implying a portable project.

## CLI

The CLI talks to a running launcher over a private per-checkout socket and prints the canonical MCP text envelope. Run it with Node 22.12+, from the repository root or from an extracted portable folder.

```sh
npm run animator:call -- animator_inspect '{}'
node animator/launcher/call.mjs animator_inspect '{"mode":"snapshot"}'
echo '{"mode":"snapshot"}' | node animator/launcher/call.mjs animator_inspect -
node animator/launcher/call.mjs animator_analyze '{"clip":"idle","skin":"default","sample_count":32}'
jq -Rs '{content: .}' rig.ron | node animator/launcher/call.mjs animator_open -
node animator/launcher/call.mjs animator_export_video '{"clip":"wave","skin":"default","format":"webm","preset":"compact","background":"#20242c","repeats":1}' --out clip.webm
node animator/launcher/call.mjs animator_export_video '{"clips":["idle","wave"],"skin":"default","format":"webm","preset":"compact","background":"#20242c","repeats":1}' --out reel.webm
node animator/launcher/call.mjs animator_preview '{"clip":"idle","times_s":[0,0.5,1]}' --out sheet.png
node animator/launcher/call.mjs animator_storyboard '{"project":"orbit","clip":"idle","sample_count":4}' --out storyboard.png
node animator/launcher/call.mjs animator_screenshot '{}' --out stage.png
node animator/launcher/call.mjs animator_compare '{"project":"orbit","sides":[{"label":"before","clip":"idle"},{"label":"after","clip":"wave"}]}' --out comparison.png
```

Pipe a document into `animator_open -` as above. Do not pass a whole document as a command-line argument and do not write a temporary JSON file: stdin keeps large documents out of the argument list and leaves nothing behind.

- Arguments are one JSON object; `-` reads them from stdin. A bare document path is rejected.
- Exit codes: `0` success, `1` tool-level failure (`isError` or `"ok": false`), `2` usage or transport error.
- Options: `--socket <path>`, `--timeout <ms>`, and `--out <path>` for video, preview and screenshot plus `--force` to replace a file. Video requires `--out`; a capture takes it optionally.
- For several clips use `clips` instead of `clip`: one call per clip, every other option reused, and one derived file each next to `--out` (`reel.webm` becomes `reel.<clip>.webm`). The batch is bounded at 16 unique clips and prints `{ok, clips:[...], failures?:[{clip, code, message}]}`; a failed clip is reported while the remaining clips still run, and the command exits `1` when any clip failed. Read the receipt instead of re-exporting.
- A capture with `--out` prints a receipt (`path`, `bytes`, `sha256`, `mime`) instead of image data, must name a `.png` file in an existing directory, and refuses an existing file with `output_exists` unless `--force` is given. Check the saved file rather than re-requesting a capture.
- The CLI never starts or stops a launcher and never writes files except where `--out` names one. It also needs a launcher with a connected browser peer; when it reports no session, start the launcher as documented with `npm run animator` if the task covers running it, otherwise ask the user to start or connect it.
- It resolves the install above its own directory before the working directory, so the same command works from an extracted portable folder that has no Git checkout. On Windows the endpoint is a named pipe and the shell passes quotes literally: `node "C:\path\animator\launcher\call.mjs" animator_inspect "{}"`.

The socket, framing, exit-code and bound contract is in [the launcher guide](../../../animator/launcher/server.md); the user-facing setup is in [the README](../../../README.md).

## Limits

Every result is bounded so one request cannot flood the channel: a bridge or CLI frame is capped at 8 MiB, an asset chunk at 768 KiB raw, a package transfer and a single image have their own byte and pixel ceilings, and a stage capture at 1024 px per side and 6 MiB of base64. `animator_inspect` in summary mode and truncated `animator_select` pages keep context small. When a call reports a bound, narrow the request rather than retrying larger; the exact figures and per-connection staging totals are in the [assets](../../../animator/editor/src/bridge/assets.md) and [launcher](../../../animator/launcher/server.md) guides.

## Keep the session private

A connected peer can read, change and export the open project. Keep loopback-only endpoints, never echo a bridge secret, and stop a server you started when the task ends.
