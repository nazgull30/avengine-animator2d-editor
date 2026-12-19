# animator MCP

Local Model Context Protocol (MCP) server for the animator editor, written in
Node ESM as `server.mjs`. One process owns exactly one optional document store,
performs no network, no shell and no file access of its own, and keeps no state
between processes. The one filesystem surface is the opt-in
[`animator_project`](#filesystem-projects) tool: it reads and writes a project
file only when the host names an absolute allowed root, and reads or writes
nothing at all otherwise. It needs Node 22.12+ and nothing else: the document
store and runtime sampler arrive as the prebuilt WebAssembly package in
[`../crates/wasm/pkg`](../crates/wasm/README.md), so running the editor and its
MCP server requires no Rust toolchain.

## Launch

```sh
node animator/mcp/server.mjs      # from the repository root
npm run mcp                       # same entry point
```

`node animator/mcp/server.mjs` speaks MCP JSON-RPC 2.0 over stdin/stdout with one
compact JSON message per line. Diagnostics go to stderr; stdout carries response
lines only. It supports `initialize`, `notifications/initialized`, `ping`,
`tools/list` and `tools/call`, and exits cleanly on EOF. It negotiates
`2025-06-18`, `2025-03-26` or `2024-11-05` (latest `2025-06-18`). Malformed
JSON yields `-32700`, invalid requests `-32600`, unknown methods `-32601` and
invalid parameters/unknown tools `-32602`; tool failures return a normal tool
result with `isError: true` and a canonical JSON envelope in `content[0].text`.

`AVENGINE_ANIMATOR_MCP_MAX_REQUEST_BYTES` bounds one request line, and unset or
`0` leaves requests unbounded, which is the parity default.
`AVENGINE_ANIMATOR_MCP_SCOPE_CLIP` is the standalone-only authorized layer clip
described in
[Bounded clip pages and the authorized layer scope](#bounded-clip-pages-and-the-authorized-layer-scope);
bridge mode resolves the same scope from the editor selection instead.
`AVENGINE_ANIMATOR_MCP_SCOPED_EDITING=1` (or `true`) is the host's explicit
opt-in to strict scoped editing: every write that cannot be proven inside that
clip and mask is then refused before the store is touched.
`AVENGINE_ANIMATOR_MCP_PROJECT_ROOT` is the absolute allowed root of the
standalone-only [`animator_project`](#filesystem-projects) tool: when it is set,
that tool opens and saves RON and JSON project files by relative path below it,
and when it is unset or not absolute every call answers `project_unavailable`
and no file is touched. The standalone
[`animator_assets`](#project-assets-without-a-browser) tool reads and writes
image bytes through the same root.
`AVENGINE_ANIMATOR_NATIVE_PREVIEW` optionally names the absolute prebuilt native
preview sidecar and `AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT` the absolute allowed
project root; with that root, standalone `animator_native_preview` renders the
current private document without a browser. When the binary variable is unset,
discovery looks only at this install's own build outputs
(`runs/target/{debug,release}`, `target/{debug,release}` and the consumer's
`target`) and then `PATH`, never at a tool argument or the current directory.
Defining it, even as an empty string, is an explicit host decision that skips
discovery. `AVENGINE_ANIMATOR_NATIVE_PREVIEW_TIMEOUT_MS` optionally bounds one
render between 1 and 120000 ms (default 20000), and
`AVENGINE_ANIMATOR_NATIVE_PREVIEW_BACKEND` selects `metal` (default),
`primary`, `vulkan`, `dx12` or `gl` in the sidecar's host environment. Only the
host sets these; no tool argument chooses the executable or the root.

## Files

| File | Role |
| --- | --- |
| `server.mjs` | Entry point: transport mode, factory injection, stdio framing |
| `protocol.mjs` | JSON-RPC session, error codes, canonical tool envelope and diagnostics |
| `protocol-stdio.mjs` | Newline framing over stdin/stdout and clean EOF exit |
| `standalone.mjs` | In-process store over `../crates/wasm/pkg`; `createStandalone()` |
| `targets.mjs` | Targeted read/patch helpers and their two additive tool definitions |
| `scope.mjs` | Bounded clip-note and clip-key pages, the authorized-layer gate over the typed selected-edit command and the strict scoped-editing policy |
| `reach.mjs` | Closed argument, document and sample helpers for the additive `animator_reach` tool |
| `preview.mjs` | Bounded document diff for `animator_apply { preview: true }` and the two-proposal sample comparison |
| `native-preview.mjs` | Standalone-only `animator_native_preview`: strict arguments, allowed-root containment and the prebuilt Rust sidecar |
| `motion-library.mjs` | Standalone-only `animator_motion_library`: the root-contained, lock-serialised snapshot store, joint-map suggestion and the retarget transfer composed over the document tools |
| `parametric-motion.mjs` | Rig role resolution, the eight parametric templates, the 26 pose presets and the payload builders behind the standalone-only `animator_motion` |
| `native-preview-discovery.mjs` | Sidecar discovery, the explicit override and the `{"capabilities": true}` probe: `resolveSidecar`, `describeNativePreview` and the diagnostics CLI |
| `storyboard.mjs` | `animator_storyboard`: pure frame-map planning, image budget and the revision-bound handle over either preview owner |
| `comparison.mjs` | `animator_compare`: synchronized two-row planning, header/footer labelling and the bounded sheet over either preview owner |
| `project.mjs` | Standalone-only `animator_project`: the opt-in allowed root, relative-path containment, format detection, atomic save and the external-edit and overwrite refusals |
| `storyboard-detail.mjs` | `animator_storyboard` details: a crop, neighbouring poses or an onion skin copied out of one stored sheet capture without rendering again |
| `image-labels.mjs` | PNG reader/writer, 5x7 label font and the caption bands a storyboard cell or a comparison sheet composes around artwork, plus the crop and onion detail renderers |
| `image-alpha.mjs` | Independent PNG alpha coverage for standalone conversion: header bounds, row-major decoding with `node:zlib`, explicit-region checks and the conversion cap |
| `assets.mjs` | Standalone `animator_assets`: project-relative listing, binding, byte replacement, region checks, unbinding and alpha-extracted image-to-mesh conversion over the shared project guards |
| `frame-selection.mjs` | Representative frame selection for `animator_storyboard`: category mapping over summary peaks, motion-report findings and contact windows, an even-context reservation and a bounded cell budget |
| `bridge.mjs` | Loopback WebSocket client transport; `createBridge()` |
| `bridge-protocol.mjs`, `bridge-validators.mjs` | Bridge wire types, framing, auth and argument/result validation |
| `tools.json` | The single copy of the twenty-six `tools/list` definitions, mode-only tools last |
| `tests/` | Node test suites, including the optional external-oracle parity check |

Both owner factories resolve to `{ call(name, args), close() }`, where
`await call` returns an MCP `CallToolResult` (`content`, optional `isError`) and
`close` may be async. `server.mjs` imports the factory lazily from the module the
environment selects, so the stdio layer, the store, the bridge and any external
oracle binary stay independent.

Module resolution is Node builtins only. `bridge.mjs` implements the loopback
WebSocket transport on `node:net`, so no dependency is needed; if one is ever
declared it belongs in an `animator/mcp/package.json` pair with its lockfile,
must be pure JavaScript with no native addon, and is shipped from
`animator/mcp/node_modules` by the [portable packer](../../scripts/portable.md).

## Tools

`tools/list` advertises all twenty-six definitions. Standalone mode filters
the five bridge-only names and advertises the twenty-one tools it can actually
serve, including `animator_native_preview`, `animator_motion_library`,
`animator_motion`, `animator_project` and the shared `animator_assets`; bridge
mode filters the four standalone-only names and advertises the other
twenty-two, including `animator_preview`, `animator_export_video`,
`animator_view`, `animator_library` and `animator_screenshot`. The nine
standalone tools keep their names, arguments, results and error codes; the
additive names, `animator_checkpoint`, `animator_reach`, `animator_variants`,
`animator_native_preview`, `animator_motion_library`, `animator_motion`,
`animator_storyboard`, `animator_compare`, `animator_project` and the shared
`animator_assets` are the additions, with no protocol revision change.
`animator_native_preview`, `animator_motion_library`, `animator_motion` and
`animator_project` are standalone-only names because a connected editor already
serves `animator_preview` from its live stage, keeps browser-local motions
behind its own `animator_library`, the parametric layer needs the private
document store, and the bridge has no document store to open a file into while
the editor owns its own project files; `animator_assets` is live in both modes
through one compatible schema whose `oneOf` branches dispatch by session: bridge
branches carry `revision` and the connection `state`, standalone branches carry
`base_revision` and project-relative paths. The one additive argument is
`animator_apply`'s optional `preview` switch, together with the `variants` and
`sample` members that compare two proposals; each changes nothing when it is
omitted. See [Previewing a batch](#previewing-a-batch) and
[Comparing two proposals](#comparing-two-proposals).

`animator_select` and `animator_patch` are composed in `server.mjs` from the
legacy tools: one `animator_inspect { mode: "snapshot" }` read, then a local
`selectTargets`/`patchTargets` call from `targets.mjs`, then at most one
`animator_apply { command: { type: "replace_document" } }` at the caller's
`base_revision`. A refused operation or a stale revision therefore writes
nothing, and the bridge only ever sees the two legacy calls. The composed calls
are serialized with every other tool call, so no request can land between the
read and the write. See [tests/targets.md](tests/targets.md) for the shapes.

`animator_reach` is composed in `server.mjs` from legacy calls too: one
`animator_inspect { mode: "snapshot" }` read, one dry `animator_sample` of the
root frame, one atomic `animator_apply` `replace_document` that adds the target
node and IK constraint, and one `animator_sample` that evaluates the solved
tip. The bridge therefore sees only legacy tool names, and the same code path
serves standalone and bridge sessions.

`animator_checkpoint` is advertised in both modes, but the two owners keep
the snapshots in different places. Standalone stdio holds them in the MCP
process, beside the document store they capture; bridge mode forwards the call
to the connected editor, which owns one isolated namespace per loaded document
and clears it on every document open or reset. Both owners apply the same
bounds (8 snapshots, 64-character names, 4 MiB of document text) and the same
revision guard: `save` records the revision it captured, and `restore` commits
the snapshot as one `replace_document` at the caller's `base_revision`, so a
stale request writes nothing and a successful restore stays one undo step.
Neither has a local fallback when its owner is missing: standalone reports
`not_loaded` and bridge mode reports that no editor is connected. A save never
replaces a name without `replace: true` and never drops another snapshot to make
room, so a refused save leaves the old snapshot and both history stacks intact.
room, so a refused save leaves the old snapshot and both history stacks intact.


`animator_view` is bridge-only and carries the editor's own live-view schema
(`animator/editor/src/bridge/view.schema.json`) verbatim: `{}` reads the view,
any allowed field updates it. `server.mjs` passes it through to the bridge
unchanged; a standalone session rejects it like any other bridge-only tool.

`animator_library` and `animator_screenshot` are bridge-only and carry the
editor's schema verbatim
(`animator/editor/src/bridge/{library,screenshot}.schema.json`). The connected
editor owns their behaviour, arguments, transfers and approvals; the MCP layer
only forwards the call and validates the result shape. See
[the library bridge](../editor/src/bridge/library.md) and
[the stage screenshot](../editor/src/bridge/screenshot.md).

`animator_assets` is shared. The bridge side carries the editor's own
[asset schema](../editor/src/bridge/assets.schema.json) and keeps its
`revision`/`state` transfer contract, including the `convert` action that
turns one bound image attachment into a mesh in the editor session. The
standalone side serves the same tool name from project files and needs no
browser; see
[project assets without a browser](#project-assets-without-a-browser).

All other tool results are canonical JSON envelopes serialized into a single text
content item: `{ "ok": true, ... }` or
`{ "ok": false, "revision": <unchanged>, "error": { "code": ..., "message": ... } }`.
Stable error codes match the document store: `stale_revision`,
`invalid_argument`, `unknown_id`, `invalid_document`, `parse_error`,
`unsupported_schema_version`, `not_loaded`. Sampling errors use
`error.code = "sample_error"` with the runtime error `kind`.

- `animator_open { content }` — parse and validate a complete schema v1
  document from RON or JSON text. Format is detected by content (JSON starts
  with `{`; otherwise RON). Success replaces the session store at revision `0`
  and returns compact `{ ok, revision, format, summary }` counts and ids, not
  the document body. Failure leaves the existing session store untouched.
  Without `content`, the standalone-only
  [`animator_project`](#filesystem-projects) tool reads the same text from a
  file below the configured root and loads it through this tool.
- `animator_inspect { mode? }` — `mode: "summary"` (default) returns
  `{ ok, revision, summary }`; explicit `mode: "snapshot"` returns
  `{ ok, revision, document }`; explicit `mode: "order"` returns
  `{ ok, revision, order }` with the effective constraint evaluation order
  described in
  [Evaluation order and inspection](#evaluation-order-and-inspection);
  explicit `mode: "limits"` with a required `node` returns
  `{ ok, revision, node, clip?, time_s?, rotation_rad?, limits }` for that
  node's authored `rotation_limit` entries, described in
  [Effective rotation limits over `animator_inspect`](#effective-rotation-limits-over-animator_inspect);
  explicit `mode: "symmetry"` returns a bounded list of explicit pairs and,
  when an optional `target` is supplied, its deterministic counterpart
  resolution, described in [Symmetric pairs](#symmetric-pairs). Explicit
  `mode: "contact_points"` returns `{ ok, revision, clip?, time_s?, points }`
  with every contact and support point resolved to document-space `world`
  positions, described in
  [Contact and support points over MCP](#contact-and-support-points-over-mcp).
  Explicit `mode: "rig"` returns a compact bounded summary of roles, explicit
  symmetric pairs, kinematic chains and unknown skeleton nodes, described in
  [Rig summary inspection](#rig-summary-inspection).
  Explicit `mode: "clip_notes"` returns one bounded page of
  `{ ok, revision, clip, total, returned, truncated, next_cursor, notes }`
  for one clip's `clip_notes` entries, and `mode: "clip_keys"` returns one
  bounded page of
  `{ ok, revision, clip, duration_s, total, returned, truncated, next_cursor, channels, keys }`
  for one clip's transform keys. Both are described in
  [Bounded clip pages and the authorized layer scope](#bounded-clip-pages-and-the-authorized-layer-scope).
  Every other inspect mode also refuses fields it does not own.
- `animator_apply { base_revision, command? | commands? }` — apply one
  revisioned canonical `Command` (`replace_document`, `set_keyframe`,
  `move_keyframe`, `remove_keyframe`, the two symmetric pair commands in
  [Symmetric pairs](#symmetric-pairs), the seven modifier commands in
  [Modifier stack commands](#modifier-stack-commands),
  `convert_image_attachment_to_mesh`, the six mesh weight commands in
  [Mesh weight commands](#mesh-weight-commands), the two linked mesh commands
  in [Linked mesh commands](#linked-mesh-commands), the three mesh vertex
  commands in [Mesh vertex commands](#mesh-vertex-commands), the three mesh
  deformation key commands in
  [Mesh deformation key commands](#mesh-deformation-key-commands), the mesh
  diagonal flip, the two pose corrective shape commands in
  [Pose corrective shape commands](#pose-corrective-shape-commands) and the two
  two-bone IK/FK switch commands in
  [Two-bone IK/FK switch commands](#two-bone-ikfk-switch-commands), the three
  four motion correction commands in [Motion corrections](#motion-corrections), the
  four keyed path placement and deformation commands in
  [Keyed path position and spacing](#keyed-path-position-and-spacing) and
  [Keyed path knot and handle deformation](#keyed-path-knot-and-handle-deformation), the
  two contact point commands in
  [Contact and support points over MCP](#contact-and-support-points-over-mcp),
  the four authoring lock commands in
  [Authoring locks over MCP](#authoring-locks-over-mcp), the layer-scoped
  `apply_proposed_edits` command in
  [Bounded clip pages and the authorized layer scope](#bounded-clip-pages-and-the-authorized-layer-scope), `batch`)
  or the `commands`
  array shorthand as one atomic `batch`. The convert command replaces one
  existing image attachment with a textured mesh traced from caller-provided
  `alpha` (`width`, `height`, row-major `coverage`, optional `threshold` and
  `grid_step`); the coverage must match the attachment's source region, and an
  empty mask, rejected topology or mismatched size leaves the document, the
  revision and history untouched. Because the alpha arrives in the command, the
  standalone server needs no bound texture. A mismatch returns
  `stale_revision` with `expected` and `actual`; any failed batch rolls back
  completely, keeps the revision, and leaves both history stacks untouched, so a
  redo staged before the failed batch still applies. A committed batch is one
  history step: one `animator_undo` reverts every command it contained and one
  `animator_redo` restores them all. Optional `preview: true` proposes the same
  payload instead of committing it; see
  [Previewing a batch](#previewing-a-batch). With `variants` and `sample` the
  same switch compares two proposals instead of one; see
  [Comparing two proposals](#comparing-two-proposals). A correction batch
  returns `metrics` with one measured entry per correction in execution order.
  An optional `motion_delta: { sample_count, skin?, pose?, thresholds?,
  contact_windows?, joint_limits? }` compares existing `animator_analyze`
  summaries taken before and after the commit: it reports one entry per
  corrected clip with `before_revision`, `after_revision`, threshold coverage,
  `issue_metrics_available`, `issues_truncated` and a `metrics` row per existing
  summary value (`detail`, `unit`, `before`, `after`, `delta`). A row without
  both measured sides, and a finding count without caller-supplied thresholds,
  carries `available: false` and its `reason` instead of a zero, and no row
  combines several measurements into a new score. The switch needs a committed
  apply with at least one clip correction (`filter_clip_motion`,
  `simplify_clip_motion`, `repair_clip_loop_seam`, `correct_contact_drift`,
  `bake_procedural_motion` or `bake_motion_variant`) and is refused before any
  write for a preview, a variant comparison or a batch without one. Measured on
  the flawed motion-quality fixture, one `correct_contact_drift` apply with a
  delta was 2071 B against 87 B without it, and each internal summary read was
  938 B.
  A bounded repair is the same tool with `motion_repair`: one candidate list in
  `command` or `commands`, applied one step at a time and judged only from the
  existing aggregated report. The request takes the same measurement members
  as `motion_delta` plus `report` (forwarded to `animator_analyze`, so declared
  `exceptions` are sent on every read), `max_steps` (1..16, default the
  candidate count), `max_rejections` (1..8, default 1), `checkpoint` (1..64
  characters, saved before the first edit), `restore` (`on_error` by default,
  `always` or `never`) and `protected_nodes` (at most 64 ids). It needs at least
  one motion threshold or contact window: a repair without measured criteria
  cannot judge a step, so it is refused instead of reporting a clean zero.
  Each step is committed against the revision of the previous measurement and
  re-measured; a step is kept only when unaccepted error findings fall, or fall
  nowhere while unaccepted warnings fall with no regression. A rise in
  unaccepted errors, a fall in measured check coverage or a newly truncated
  finding list is a regression, and a step that leaves every count unchanged
  stops the repair. A rejected step is undone in the same call, so a harmful
  correction never stays committed, and the verdict uses no composite score:
  errors decide first and warnings only break an error tie. Findings accepted by
  a declared exception stay in `intentional_finding_count` and out of both
  counts, so an accepted stylization is neither a defect nor a reward. The loop
  stops on `exhausted`, `budget` (`max_steps` or `max_rejections`), `regression`,
  `no_improvement`, `locked`, `stale_revision` or `error`. A clip covered by a
  bone, track, key or time-range lock, or naming a node in `protected_nodes`, is
  refused with `locked` and its blocker list before any write, because a
  whole-track correction cannot prove a protected pose stays untouched. A
  `base_revision` that is no longer current is refused before the first step,
  never after a partial run. When `restore` covers the stop and a `checkpoint`
  was saved, the snapshot is put back as one `replace_document` revision and
  `restored` is reported with any `restore_error`. The reply carries `stop` and
  `detail`, `accepted`, `rejected`, one `steps` entry per attempted step with
  `verdict`, `reason`, both `before`/`after` counts, the correction `metrics` and
  `undone`, the unvisited `pending` steps, one `clips` row with both evidence
  sets and `report_bytes` (`before`, `after`), the summed `report_bytes`, and a
  bounded `unresolved` list of the findings the attempt left with a
  `report.findings[N]` detail each. Measured on the flawed motion-quality
  fixture, the accepted drift step turned 1 unaccepted error into 0 with two new
  warnings and reported 1544 B before and 1833 B after bridged evidence in a
  1903 B reply, the same request without `motion_repair` was 87 B, and the
  rejected loop correction was undone inside the reply at revision 2. A
  `motion_repair` call is mutually exclusive with `motion_delta`, `preview`,
  `sample` and `variants`, and under strict scoped editing it is refused like
  any other direct write.
- `animator_undo { base_revision }` / `animator_redo { base_revision }` —
  bounded history operations that increment the revision monotonically. The
  store keeps the last 64 undo states, so a long editing run can age out the
  document you started from; `animator_checkpoint` is the way back.
- `animator_checkpoint { operation, name?, base_revision?, replace? }` —
  in-session snapshots in both modes. `operation: "save"` captures the
  validated document text at the current revision under `name` (1 to 64
  characters); `operation: "list"` reports `{ ok, revision, operation,
  checkpoints, limit, total_bytes }` with the snapshots sorted by name;
  `operation: "drop"` returns the removed entry as `checkpoint` and reports
  only the remaining entries in `checkpoints` and `total_bytes`;
  `operation: "restore"` commits one snapshot
  as a single `replace_document` revision. A save never replaces an existing
  name unless `replace: true`, so nothing is overwritten silently. Storage is
  bounded to 8 checkpoints and 4 MiB of snapshot text, and both limits are
  reported by `limit` and `total_bytes`. A restore is an ordinary revision at
  the caller's `base_revision`: a stale request returns `stale_revision` with
  `expected` and `actual` and writes nothing, the revision increments, and the
  replaced document stays in the undo history, so one `animator_undo` returns
  to it. A missing name is `invalid_argument` with `unknown checkpoint <name>`.
  `operation: "compare"` is the read-only inspection described under
  [Comparing a checkpoint](#comparing-a-checkpoint) below.
  Snapshots belong to the loaded document: standalone starts an empty namespace
  after a successful `animator_open` (a failed open keeps it), and the bridged
  editor keeps one namespace per mounted document, cleared on every open or
  reset. Two surfaces never share snapshots, revisions or history. Typical
  recovery: save `initial` right after `animator_open`, edit freely, then
  `restore` `initial` at the current `base_revision`. The operations do not
  ride on `animator_undo` or `animator_redo`: both are legacy parity names
  whose schemas must stay byte-identical to the previous server. The separate
  tool is therefore the compatible shape, and its measured incremental cost is
  1856 B (1855 B of definition plus its list separator) inside a dedicated
  2 KiB budget instead of a raised legacy or bridge ceiling.
- `animator_reach { base_revision, chain, target, skin, time_s, clip?, pose?, pole?, iterations?, tolerance? }` —
  reach a document-space IK target point with one parent-to-child `chain`
  (root-to-tip, excluding the skeleton root) at the requested sample. Adds one
  root-parented target node and one appended `ik` constraint as a single
  `replace_document` revision, then returns `{ ok, revision, base_revision,
  constraint, target_node, node, position, target, residual, reached,
  tolerance, iterations }`: `position` is the evaluated tip world point,
  `residual` is its distance to `target`, and `reached` is
  `residual <= tolerance`. Unreachable targets still commit and report the
  closest pose with `reached: false`; malformed targets, unknown skin/clip/pose
  or chain ids, duplicate/non-contiguous chains and chains including the root
  fail before any write, and a stale `base_revision` returns `revision_conflict`
  with `expected`/`actual`. One `animator_undo` removes both the target node and
  the constraint. See [Reaching an IK target](#reaching-an-ik-target).
- Bridge recovery therefore has both paths: the checkpoint tool above, whose
  snapshots live in the connected editor and never in the MCP process, and the
  tool-free path where `animator_inspect { mode: "snapshot" }` captures the
  document text and one `animator_apply` with `replace_document` at the exact
  `base_revision` restores it as an ordinary revision. Both refuse a stale base
  without writing and both keep the restored document undoable.
- `animator_sample { clip?, pose?, skin, time_s, nodes? }` — pure runtime
  sample over the current store. Optional `nodes` filters `sample.nodes` to
  the listed node ids in document order; unknown node ids fail with
  `unknown_id`. Returns `{ ok, revision, sample }`.
- `animator_analyze { clip, pose?, skin, sample_count, contact_windows?,
  joint_limits?, thresholds?, base_revision?, mode?, target?, report? }` — read-only
  runtime diagnostics over the current store. `target: "motion"` (default)
  runs `diagnose_motion`; `target: "mesh"` runs `diagnose_mesh_triangles` over
  the evaluated mesh draws of the clip. `mode: "summary"` (default)
  returns `{ ok, revision, summary }`; explicit
  `mode: "full"` returns `{ ok, revision, report }` with the complete runtime
  `MotionDiagnosticsReport` or `MeshTriangleDiagnosticsReport`; explicit
  `mode: "report"` (motion target only) returns the aggregated `MotionReport`
  described below. Optional
  `base_revision` is checked
  against the current store revision first (`stale_revision` with
  `expected`/`actual` on mismatch, `invalid_argument` for a non-integer,
  negative or unsafe number). Diagnostics never mutate the document, revision
  or undo/redo history. Runtime failures use `error.code = "motion_error"` or
  `"mesh_error"` with the runtime `kind` and structured fields (for example
  `invalid_sample_count`, `sample_budget_exceeded`, `unknown_clip`,
  `invalid_contact_window`, `invalid_issue_threshold`, `unknown_ground_node`,
  `invalid_threshold`, `triangle_budget_exceeded`).

  `target: "motion"` reports the clip header, node count, worst velocity,
  acceleration and jerk peaks, worst path-turn peak, loop-gap count and worst
  gap, contact and joint-limit counts and worst slide/deviation, plus
  `issue_count`, `issue_error_count`, `issue_warning_count` and
  `issues_truncated`; the full report adds per-node peaks/bounds/jerk values
  and `path_turn`, loop gaps, contact sliding and joint-angle diagnostics, and
  the bounded `issues` list with its `truncated` flag.
  `mode: "issues"` returns one bounded page of the same findings instead of the
  whole report: `{ ok, revision, clip, skin, pose, sample_count, thresholds:
  { provided, missing }, issue_metrics: { available, reason }, issue_count,
  issue_error_count, issue_warning_count, issues_truncated, limit, returned,
  truncated, detail_base, issues }`. The page is a prefix of the runtime's fixed
  kind/time/node order and is never re-ranked, `limit` is 1 to 64 (default 16),
  and each entry names a stable `detail` index (`report.issues[N]`) plus `kind`,
  `severity`, `node`, `time_s`, `value`, `threshold` and `unit`.
  `thresholds.provided` and `thresholds.missing` state the coverage, and a
  request without thresholds reports `issue_metrics.available: false` with its
  reason rather than an empty list as a clean verdict. `truncated` is true when
  the page cut the report or the runtime cap did, and `issues_truncated` carries
  the runtime cap alone. On the flawed fixture the full report was 3547 B and
  the two-finding page 813 B (all three findings 980 B).

  `jerk_peak` carries `node`, `units_per_s3` in rig units per second cubed and
  `time_s`; the reported time is a grid sample and is only accurate to one
  sample interval, because a velocity kink produces a two-lobe jerk signature
  on either side of the kink.

  Path turns come from the same uniform grid as velocity and acceleration, with
  no extra sampling: consecutive nonzero world-origin displacements define a
  direction, and `path_turn` reports the largest single-vertex change
  (`max_turn_rad`, radians) and its earliest vertex time, the sum of all changes
  (`total_turn_rad`, radians, not wrapped) and the dimensionless
  `corner_ratio = max_turn_rad / total_turn_rad` (`0` when the path never
  turns). The summary `path_turn_peak` identifies the `node` with the largest
  maximum turn and reports its turn metrics, using `time_s` for the full
  report’s `max_turn_time_s`. Stationary or repeated positions are skipped rather
  than adding a turn or a `NaN`, and the loop seam is not folded in. A polyline
  corner aligned with a sample reports its full authored angle at any sample
  rate; a smooth arc spreads the same total across its steps, so for a uniformly
  sampled arc `corner_ratio` is about `1 / (sample_count - 2)` while
  `max_turn_rad` is rate-dependent. Angles survive translation and uniform
  scale but shift under non-uniform scale, and an off-sample corner
  under-reports the maximum; only world-origin paths are measured, not node
  rotation or scale. Path turns add no issue threshold and stay out of
  `issues`.

  `target: "mesh"` reports complete evaluation counts (samples, triangle
  evaluations, skipped triangles, collapsed and inverted evaluations) and one
  roll-up per slot: `triangle_count`, `mirrored` for a slot whose sampled skin
  map is globally flipped, `orientation_undefined_samples`, defect counts and
  the smallest `area_ratio`. Its summary also carries `slot_count`,
  `triangle_count`, `mirrored_slot_count`, `orientation_undefined_samples`,
  `min_area_ratio`, `issue_count` and `issues_truncated`. The bounded full
  report lists at most 64 issues, each with `kind` (`collapsed` or `inverted`),
  `slot`, `attachment`, `triangle` index, `time_s` sample timestamp, both areas
  and the ratio; counts stay complete when the list is truncated. A global
  mirror is healthy and only sets `mirrored`; a local fold or a flattening
  deform is reported at its triangle index and sample time. Mesh diagnostics
  accept `thresholds.min_area_ratio` and `thresholds.min_area_units2` and
  reject `contact_windows` and `joint_limits`, which are motion-only.

  `mode: "report"` aggregates every check into one ordered, bounded report
  instead of a summary or the raw report. The sampling members are unchanged, so
  `sample_count`, `contact_windows`, `joint_limits` and `thresholds` drive the
  same diagnostics. The optional `report` object is accepted only in this mode
  and carries `frame_rate` (nearest frame per finding), `arc_corner_ratio`
  (inclusive corner-ratio ceiling for the `arcs` check), `exceptions` (declared
  intentional deviations), and the opt-in measurement switches `mesh`,
  `collisions` and `balance`. `mesh` reuses `diagnose_mesh_triangles`; the other
  two evaluate every pose on the same uniform grid with the existing
  `mesh_self_intersections` and `evaluate_balance` runtime calls, so nothing is
  recomputed or invented. A check the request does not opt into stays
  `not_configured` with a reason, a document without mesh attachments or support
  points reports `unavailable`, and a non-looping clip reports the loop seam as
  `not_applicable` — never as clean. Each finding carries the check, a stable
  kind, severity, optional `node`/`slot`/`attachment`/`triangle` references,
  `time_s`, nearest `frame`, measured `value`, configured `threshold`, `units`,
  the sampling `uncertainty_s` and an optional `intentional` match. The list is
  ordered by time, then check, kind and node, bounded at 256 findings with
  `truncated`, and the report adds `affected_frames`, `intentional_finding_count`
  and `source_truncated`. An exception annotates a matching finding with its
  `reason` and `stylization` flag and never deletes evidence, so a stylized
  accent stays visible next to an unaccepted defect. `target: "mesh"` cannot
  produce this report and is refused with `invalid_argument`, as is a `report`
  member outside report mode; invalid ranges and malformed exceptions return
  `report_error` with the runtime `kind`. The aggregated report is a separate
  read and does not reuse the editor's pending-issues list or change any clip.
  See [`tests/standalone-motion-report.mjs`](tests/standalone-motion-report.mjs).

  The motion `thresholds` object is optional and each member is opt-in, using
  exactly the runtime `MotionIssueThresholds` names: `joint_break_units`,
  `loop_gap_units`, `loop_velocity_units_per_s`, `speed_units_per_s`,
  `rotation_rad_per_s`, `jerk_units_per_s3`, `ground_y_units` and
  `ground_nodes`. `jerk_units_per_s3` compares world-origin jerk in rig units
  per second cubed and reports one `jerk_spike` warning per node at its peak
  grid time, so a spike's timestamp is a sampled neighbourhood accurate to one
  sample interval rather than an exact event time. Omitting the object
  keeps the measurement-only report, with `issues` present as `[]` and
  `truncated` as `false`. A finding is reported without any threshold only when
  an explicit contact tolerance is exceeded. Unknown threshold members,
  non-finite limits, negative limits other than the signed `ground_y_units`
  floor, a missing `ground_y_units` for listed `ground_nodes` and unknown
  `ground_nodes` ids are rejected. Thresholds never appear in the report; the
  motion summary carries only the issue counts and the measured peaks listed
  above.
- `animator_export { format? }` — `format: "json"` (default) or `"ron"`.
  Returns `{ ok, revision, format, document }` where `document` is the document
  content text; nothing is written to disk. Pass that text to `animator_open`
  to reimport. Both formats reopen the same document, and the JSON text keeps
  the closed schema and the sampled pose at every clip time; a second export of
  the reopened document is byte-identical. Only non-default fields are written,
  so a blend mode of `normal` and a unit spring mass stay omitted. See
  [`tests/standalone-export-json.mjs`](tests/standalone-export-json.mjs).
- `animator_project { operation, path?, base_revision?, format?, create?, overwrite? }`
  — standalone only. `context` reports the [filesystem project
  context](#filesystem-projects), `open` loads one RON or JSON file by relative
  path below the configured allowed root, and `save` writes the current
  document there in one atomic replacement. Both open and save take a path
  relative to that root, and a refusal leaves the document, the file and the
  history untouched.
- `animator_generate { base_revision, kind, request }` — generate one editable
  schema v1 clip with the runtime procedural authoring API and insert it into
  the loaded document. `kind` is exactly `"breathing"`, `"walk_cycle"`,
  `"anticipation"` or `"follow_through"`; `request` is the corresponding
  runtime `BreathingRequest`, `WalkCycleRequest`, `AnticipationRequest` or
  `FollowThroughRequest` object defined in
  [`../crates/runtime/README.md`](../crates/runtime/README.md#procedural-clip-authoring)
  (not wrapped in a kind field). Breathing and walk-cycle clips loop;
  anticipation and follow-through are one-shot clips that start from the bound
  node's authored `local` and return to it or reach the prepared pose. The
  runtime validates the document and request before building a clip, so a
  colliding `request.clip`, unknown binding node, duplicate binding, non-finite
  or out-of-range parameter, invalid easing or torso bob without a binding is
  rejected without mutation.

  Generation and insertion are one `replace_document` command at
  `base_revision`, committed as exactly one revision with one undo state. On a
  stale `base_revision` the request is not generated. Success returns the
  compact envelope

  ```json
  {
    "ok": true,
    "revision": 3,
    "clip": "breath_loop",
    "kind": "breathing",
    "name": "Breathing",
    "duration_s": 2.4,
    "looping": true,
    "node_ids": ["spine"],
    "track_count": 1,
    "key_count": 6
  }
  ```

  `node_ids` lists authored transform tracks in clip track order and `key_count`
  counts every authored translation, rotation and scale key. The document body
  is never returned; use `animator_inspect` or `animator_export` for that.

  A `walk_cycle` reply adds `feedback`: advisory entries for bindings whose
  generated track an enabled constraint re-solves onto a target that keeps its
  document pose. Each entry is `{ severity, code, binding, node, channels,
  constraint, target, message }` with `code: "ik_overrides_generated_binding"`
  and a message naming the target to key instead. On the marionette reference
  rig the default leg and arm bindings report `leg_ik_l`/`foot_target_l`,
  `leg_ik_r`/`foot_target_r`, `arm_ik_l`/`hand_target_l` and
  `arm_ik_r`/`hand_target_r`. The clip is still generated, inserted and
  undoable as one revision, so the correction is to key the reported target.
  Disabled or zero-blend entries, chains the clip does not key and targets the
  clip already moves are not reported; `feedback` is `[]` for an ordinary
  walk, and `breathing` replies carry no such field.
  Generation failures use the canonical failure envelope with
  `error.code = "procedural_error"`, the runtime `ProceduralError` `kind` and
  its structured fields, for example:

  ```json
  {
    "ok": false,
    "revision": 1,
    "error": {
      "kind": "duplicate_clip",
      "clip": "breath_loop",
      "code": "procedural_error",
      "message": "clip \"breath_loop\" already exists"
    }
  }
  ```

  A malformed `request` object is `error.code = "parse_error"`; a stale
  `base_revision` is `stale_revision` with `expected`/`actual`. Every failure
  keeps the document, revision and undo/redo history unchanged. `kind` and
  `request` are both required.

  `tools/list` advertises both request alternatives with one shared, explicit
  easing schema rather than an opaque object. In both alternatives `easing` is
  required and has exactly this shape, matching runtime `CubicEasing`: all four
  coordinates are required finite numbers, control x is in `0..=1`, and no
  other fields are accepted.

  ```json
  {
    "easing": {
      "control1": { "x": 0.37, "y": 0.0 },
      "control2": { "x": 0.63, "y": 1.0 }
    }
  }
  ```

  Optional/defaulted fields match the runtime serde types: `name` is optional
  with default `""` in both requests, `bindings.torso` is an optional nullable
  node id, and `walk_cycle` `phases` is optional. Every other listed request
  field is required. An omitted `phases` object, or any omitted field inside it,
  keeps the ordinary paired-walk default `leg_phase_offset_cycles: 0.5`,
  `arm_phase_offset_cycles: 0.5`, `torso_phase_offset_cycles: 0.25`, so a plain
  walk alternates its legs, counter-swings its arms and bobs a quarter cycle
  after the left contact without a special prompt. Explicit values, including
  `0`, are used verbatim; pass all three zeros for a deliberate in-phase hop.

### Gait authoring on a walk cycle

`walk_cycle` has two paths. Without a composition control it keys limb
rotations and one torso bob and never plants a foot. With any of
`stride_units`, `speed_units_per_s`, `support_fraction`, `lift_units`,
`weight_shift_units` or `arm_counter_swing` present it composes a planted gait
as a single editable clip: each bound leg must resolve to the two-link chain
the document already holds (thigh, shin, ankle), the generator solves that chain
analytically, bakes the solution into ordinary rotation keys and adds the hip
weight transfer, arm counter-swing and optional torso bob in the same clip. No
IK target node, document constraint or caller-authored assist key is needed, and
none is created; the reply's `feedback` stays empty because there is no IK chain
for the sampler to override.

Controls, all measured in rig units:

| field | meaning |
| --- | --- |
| `stride_units` | forward travel per cycle; the planted stance foot slides back by `stride_units * support_fraction`. Defaults to one bound leg length, half the combined two-leg span |
| `speed_units_per_s` | derived stride `speed * duration_s`, taking precedence over `stride_units` |
| `support_fraction` | fraction of the cycle each foot stays planted, `0.5..=0.95`, default `0.6` |
| `lift_units` | swing apex above the ankle rest height, rig units, default one eighth of the combined two-leg span (a quarter of one bound leg) |
| `weight_shift_units` | lateral hip sway towards the planted foot, rig units, default `0` |
| `arm_counter_swing` | `true` swings each arm against its same-side leg, `false` with it, default `true` once the gait is composed |

Each leg is solved from its own thigh joint, which may sit away from the shared
hip node's origin. The nominal target is only an apex while the two-link leg can
reach it: on a rest pose with the legs fully extended, a full-leg-length stride
puts the stance target at the reach limit, so the analytic clamp carries the
ankle above the requested lift and shortens the visible contact. Pass a smaller
`stride_units`, a shorter `lift_units` or a knee-bent rest pose when the exact
requested apex matters. The locomotion frame advances at `speed_units_per_s`, so
a planted foot keeps `world_x + speed * time` constant while its root-space x
slides backwards. The clip seam sits half a stance after the left heel strike,
so `t = 0` and `t = duration_s` agree in both position and velocity.

`tests/standalone-walk-sheets.mjs` renders one labelled sheet per proportion
through the native preview sidecar and asserts the framing, the shared camera
and contact-derived phases: every cell keeps both feet visible with a positive
margin, the planted foot keeps one pixel row across the cycle, and a second
layout reproduces the same cells pixel for pixel. It samples 200 times per
cycle, so `t = 0.8 s` is reported as double support instead of the old
mid-swing label, and it states that the straight hip-mounted arms hang below
the torso at `t = 0.5 s` because each elbow keeps its rest angle while the
wrists sit among the legs. It saves the sheets and a text report under
`runs/walk-gait-native/`.

`tests/standalone-walk-cycle-gait.mjs` drives the real request on three
proportion variants of one biped, with the same relative style on each:
`leg_swing_rad` 0.4, `arm_swing_rad` 0.3, `stride_units` one third of leg
length, `support_fraction` 0.6, `lift_units` 0.21 of leg length and
`weight_shift_units` 0.05 of leg length. The numbers below are from that run:

| proportion | leg length | stride | stance drift | seam position | seam velocity step | peak speed | lift | hip sway |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| standard | 2.40 | 0.800 | 6.6e-6 | 0 | 2.0e-4 | 0.800 | 0.504 | 0.240 |
| tall | 3.60 | 1.200 | 9.1e-6 | 0 | 3.0e-4 | 1.200 | 0.756 | 0.360 |
| stubby | 1.70 | 0.567 | 7.7e-6 | 0 | 1.4e-4 | 0.567 | 0.357 | 0.170 |

Stance drift is measured in the locomotion frame over the contact that spans
the seam, and the seam velocity step is the finite-difference difference across
`t = 0` against the cycle's interior motion. Each generated clip is exactly one
revision and one undo step, and undo removes it whole. Doubling `stride_units`
doubles measured foot travel, doubling `lift_units` raises the apex about twice,
a larger `support_fraction` extends the plant, and `weight_shift_units: 0`
removes hip sway.

Authored annotation roles are read with `animator_select`
(`kinds: ["annotation"], role: "left_leg"`) and passed as explicit bindings; the
generator still refuses an unknown, duplicate or unbound node with
`procedural_error` `unknown_binding_node`, `duplicate_binding` or
`torso_bob_without_binding`. A bound node that is locked in the document refuses
the composed generation with `procedural_error` `locked_node` before anything is
authored, and a leg that is not a two-link chain refuses it with
`unsupported_limb_chain`, so an unsupported rig is reported instead of guessed.
A rig with no authored role answers an empty annotation page. Mapping a role
label to a binding automatically is still caller work.

## Filesystem projects

`animator_project` is the only tool that reads or writes a file, it is
standalone-only, and it is off until the host sets
`AVENGINE_ANIMATOR_MCP_PROJECT_ROOT` to an absolute directory. With the variable
unset, empty or not absolute every call answers `project_unavailable` with that
variable named and the in-memory `animator_open { content }` /
`animator_export { format }` pair stays the only way to move a document.
Setting the variable is the whole opt-in; it is never read from a tool
argument, and bridge mode neither composes the tool nor advertises it.

The operations are `context`, `open` and `save`, and they never replace a
document operation:

- `context` is the stable project context sibling tools can rely on. It writes
  nothing and always answers `ok: true` when the root is configured:

  ```json
  {
    "ok": true,
    "root": "/absolute/allowed/root",
    "operations": ["context", "open", "save"],
    "formats": ["ron", "json"],
    "loaded": true,
    "revision": 2,
    "path": "project/animator.ron",
    "format": "ron",
    "saved_revision": 1,
    "dirty": true,
    "bytes": 48213,
    "sha256": "9c1f...",
    "changed_on_disk": false,
    "limits": { "max_path_chars": 1024, "max_file_bytes": 33554432 }
  }
  ```

  `revision` is the store revision while a document is loaded and `null`
  otherwise.
  `path`, `format`, `saved_revision`, `bytes` and `sha256` describe the one file
  this session opened or last saved, or are `null`. `dirty` is true when the
  loaded revision is not the saved one. `changed_on_disk` is true when the file
  no longer matches the recorded SHA-256, `false` when it still does, and
  `null` before the first open or save.
- `open { path }` reads one UTF-8 file at or below 32 MiB and loads its text
  through `animator_open`, so parsing, validation, revision `0`, the history
  reset and the empty checkpoint namespace stay the store's behaviour, and a
  refused file leaves the loaded document and its history untouched. The format
  comes from the content exactly as for `animator_open` (`{` starts JSON), a
  leading UTF-8 BOM is dropped, and the reply is
  `{ ok, revision, format, path, root, bytes, sha256, summary }`. Opening
  replaces the session's file binding, so a later save without a path writes
  that file.
- `save { base_revision, path?, format?, create?, overwrite? }` exports the
  current document with `animator_export` at the revision it reads and writes
  those exact bytes, one atomic replacement: a temporary sibling file, `fsync`
  and `rename`, so a reader sees the old file or the complete new one, and a
  failed write removes the temporary file and leaves the previous file intact.
  The reply is
  `{ ok, revision, format, path, root, bytes, sha256, created }`. A save adds
  no revision, pushes no undo state and does not touch authoring locks, so
  undo, redo and every lock behave exactly as they did before the save. Without
  a `path` it writes the bound file; `format` defaults to the bound format and
  otherwise to the `.ron` or `.json` extension, and an unknown extension is
  `format_required`. A save that names a path becomes the session's new bound
  file, so the next save without a path writes it too.

Paths always use `/` as the separator. The argument must be relative and may
not contain a `..` segment, a NUL, a backslash or a drive prefix; anything else
is `path_escape` or `invalid_argument`. An existing path is canonicalized with
`realpath` and must stay below the canonical root, so a symlinked file or
directory cannot escape it. A new path is canonicalized through its existing
parent directory, which must already be inside the root, and its final
component may not be a symbolic link, so a save never follows a link out of the
root. Files, directories and symbolic links outside the root are unreadable and
unwritable through this tool.

Two further refusals keep the file on disk intact:

- a save to a path this session did not open or save needs `overwrite: true`,
  and a path that does not exist yet needs `create: true`; a target that exists
  without `overwrite` is `target_exists`, a missing one without `create` is
  `file_not_found`, and `create` with `overwrite` is `invalid_argument`;
- a save re-reads the bound target and compares its SHA-256 with the
  fingerprint recorded at the last open or save. A different document on disk,
  or a bound target that disappeared, is `external_edit` and is never
  overwritten; reopen it to accept the outside edit.

`base_revision` is required on a save and is compared with the revision of the
text that would be written, so a concurrent edit is `revision_conflict` with
`expected` and `actual`, the same optimistic guard `animator_apply` uses.
Unreadable input is `file_not_found`, `read_failed`, `not_text` or
`file_too_large`; an invalid root is `project_unavailable`; and any filesystem
write error is `write_failed`. Under strict scoped editing
(`AVENGINE_ANIMATOR_MCP_SCOPED_EDITING=1`) a save is refused with
`unscoped_write`, because a whole-project file write cannot be proven to address
the authorized clip and mask, while `open` still passes through the same store
load the scope layer already gates.

The tool never opens a browser or a socket: it reads and writes the one file
and delegates every document operation to the owner below it, so no bridge,
launcher or port is involved. See
[`tests/standalone-project.mjs`](tests/standalone-project.mjs) for the disk
reopen, overwrite, external-edit, failed-write and browser-free checks.

## Storyboarding a clip

`animator_storyboard` plans one clip's contact sheet and returns it with the
frame map that names every cell. It adds no renderer: the resolved times and
layout go to the preview tool the live mode already owns, `animator_preview` in
a connected editor and `animator_native_preview` over the private store, so
neither preview schema changes and both renders stay local.

```sh
# Four equal intervals over a 5.23 s looping clip.
animator_storyboard { "project": "owl", "clip": "blink" }
# One bounded window at two explicit times, 128 px cells in one column.
animator_storyboard { "project": "owl", "clip": "blink", "start_s": 0.5, "end_s": 1.5,
                      "times_s": [0.5, 1.5], "layout": { "columns": 1, "cell_width": 128 } }
# Sample the clip's own events, or the peaks the motion analysis reports.
animator_storyboard { "project": "owl", "clip": "blink", "mode": "events" }
animator_storyboard { "project": "owl", "clip": "blink", "sample_count": 3, "mode": "issues" }
animator_storyboard { "project": "owl", "clip": "jump", "mode": "representative", "sample_count": 6 }
```

Sampling modes are `times` (the default equal-interval plan), `events` (the
clip's authored event times, merged into an interval plan by `include_events`)
and `issues` (the velocity, acceleration, jerk and path-turn peak times of the
motion summary, with a documented interval fallback when the clip reports no
peak). `times_s` replaces the plan with explicit times, wraps a time past a
looping clip's duration and is refused past a one-shot duration. A looping clip
sampled over its whole duration uses `duration / count`, because its last frame
is its first, so no cell repeats the loop start; a non-looping range keeps its
end frame and a one-sample request is one cell. Any interval that is not the
plan's nominal step is marked `irregular` on the cell and listed with its gap,
which is what makes event and issue sampling legible instead of looking like a
uniform grid.

`representative` selects the frames a reviewer needs instead of evenly spaced
samples: the motion summary's velocity and path-turn extremes and its
acceleration and jerk timing breaks, the contact transitions read from the
clip's contact windows, the loop seam of a looping clip, and every aggregated
motion-report finding, which keeps its severity, node, stable kind and sampling
uncertainty. Half the `sample_count` cells (rounded down, at least one) stay
evenly timed context, and the rest are filled in a fixed category round-robin —
extreme, timing, contact, loop, flagged — so one noisy check cannot crowd out
the others. The enclosing `representative` object reports
`requested_sample_count`, `selected`, `context`, `candidates`, `dropped`,
`categories`, its `sources`, the `flagged_intervals` each selected finding
implies, and at most twelve `dropped_candidates`. A selected time is never
repeated as context, a one-cell budget shows the most severe candidate, a plan
with fewer candidates than the budget returns fewer cells rather than padding
duplicates, and a range with nothing selectable falls back to the interval plan.
Contact windows are read with `animator_inspect { mode: "contact_windows" }`
and forwarded to the aggregated report, so contact evidence is read rather than
guessed; `discovery` therefore lists the summary analyze, that inspect and the
report analyze, plus the skin summary when `skin` is omitted.

The result is one bounded image plus a compact text envelope: `revision`,
`duration_s`, `looping`, `range`, `sampling`, `nominal_s`, `regular`,
`irregular`, `layout`, `labels`, `image` (`bytes`, `max_bytes`, `local_only`,
`labels_painted`), the metadata tools it read in `discovery`, and one `frames`
entry per cell with `index`, `cell`, `frame` at 24 fps, `time_s`, a readable
`label` (`#18 0.750s`), the two `label_lines` painted into that cell and its
`label_chip` rect, plus its `kind` or `wrapped`/`irregular` flags. A
representative cell also carries its `reason`, and when the candidate has one,
its `node`, `check`, `severity`, `uncertainty_s` and `intentional` flags.

The returned sheet is labelled in the pixels, not only in the frame map. After
the preview owner renders the cell grid, the planner composes a taller sheet
whose every cell reserves a caption band below the artwork, then paints the
frame number and sampled timestamp from a 5x7 bitmap font into that band on an
opaque near-black background. Artwork pixels are copied row for row into the
top of each composed cell, so a pose that draws the feet on the last row stays
visible and no label pixel can cover it. The re-encode is lossless and both
render paths return the same kind of image. White ink on the dark band measures
a 20:1 contrast ratio, the scale is one pixel per glyph pixel up to 128 px cells
and two above, and the timestamp drops from three to two or one decimal only
when a narrow cell cannot fit it. A cell whose interval differs from the nominal
step carries an explicit `!` in the frame line, drawn in a warm amber ink, so
irregular sampling is visible in the image rather than inferred from cell order;
the frame map keeps the same `irregular` flags. `labels.geometry` reports the
band and glyph metrics, `layout.caption_height` and `labels.placement` name the
reserved band, and the planner refuses a preview PNG it cannot read
(`preview_unsupported`) instead of returning an unlabelled sheet.
The planner refuses a render that reports other times or another image size
than the plan (`preview_mismatch`) instead of returning a frame map that does
not describe the image. `image_budget { max_pixels, max_bytes }` shrinks the
cells and then the columns until the sheet fits, refuses a budget that cannot
hold the smallest accepted sheet (`image_budget_exceeded`), and refuses a
render that encodes above `max_bytes` with the measured size. `max_pixels` is
capped at the 12 x 512 x 512 sheet bound and `max_bytes` at the 4,718,592-byte
base64 transport ceiling the bridge and the CLI both enforce, so a budget can
never ask for a reply the transport would drop.

The envelope also carries a `handle` of the form `sb-<revision>-<token>`.
Passing `{ "handle": ... }` replays the stored frame map without a second render;
the handle names the revision it was built from and expires after 120 s, so a
replay against an edited document answers `handle_stale` and an expired or
evicted one answers `handle_expired`. One process keeps at most sixteen maps.

Discovery is bounded: the planner reads `animator_analyze` summary once for
duration, looping and peaks, `animator_inspect` summary once when the caller
omits `skin`, and `animator_select` once per event plan. No snapshot is read, no
document is written and no history entry is created.

### Reusing a capture for a crop, neighbouring poses or an onion skin

The handle is also the address of the pixels already returned. Adding a
`detail` object to a handle request answers from that stored capture instead of
rendering again, with one bounded `animator_inspect` revision read and no
preview call:

```sh
# The cell that captured 0.5 s, exactly as it appears on the sheet.
animator_storyboard { "handle": "sb-12-1a2b3c4d", "detail": { "kind": "crop", "cell": 1 } }
# Every captured cell between two times, if they form one rectangle.
animator_storyboard { "handle": "sb-12-1a2b3c4d", "detail": { "kind": "crop", "start_s": 0.4, "end_s": 1.6 } }
# The anchor pose with its earlier and later neighbours in one strip.
animator_storyboard { "handle": "sb-12-1a2b3c4d", "detail": { "kind": "poses", "cell": 1 } }
# The anchor pose with those neighbours ghosted over it.
animator_storyboard { "handle": "sb-12-1a2b3c4d", "detail": { "kind": "onion", "time_s": 0.5, "neighbors": 2 } }
```

A detail request names its kind and exactly one selector: `cell` (a captured
cell index), `cells` (up to twelve indices, which must form one rectangle of the
sheet), `time_s` (the nearest captured cell, with `anchor_snapped_s` reporting
the measured offset) or `start_s`/`end_s` (the captured cells inside that
range). `poses` and `onion` take one anchor cell or time and an optional
`neighbors` of one or two cells on each side, clamped at the sheet edges.
`max_bytes` defaults to the transport ceiling and is the ceiling for the reply.

Every copied cell keeps its artwork and its caption band pixel for pixel, so a
crop, strip or onion skin carries the same framing and timing as the sheet the
receipt described; each returned `frames` entry repeats the cell's `index`,
`cell`, `frame`, `time_s` and `label`. A crop reports its `crop` rectangle; a
strip reports `center`; an onion skin reports its `ghosts` with `side`, `alpha`
and `tint`, where the earlier pose is tinted warm and the later one cool. The
text envelope repeats `layout`, `image` (`bytes`, `max_bytes`, `local_only`,
`labels_painted`), `cached: true`, `reused_capture: true` and
`discovery: ["animator_inspect"]`.

Because the capture belongs to the handle, an edited document refuses a detail
request with `handle_stale` and an expired or evicted handle with
`handle_expired`, exactly as a frame-map replay does. The detail never asks for
cells the sheet did not capture: a missing cell index is `cell_out_of_range`, a
range without a captured frame is `not_captured` and a non-rectangular run is
`cells_not_contiguous`. The output can only be as large as the sheet it copies,
and a reply that encodes above `max_bytes` is refused with `image_budget_exceeded`
and the measured size.

### Measured overhead

Apple Silicon macOS, Node 24, the committed Orbit project and `wave` (2 s,
looping) rendered by both real owners: the editor's WebGPU clean capture over
the bridge and the native preview sidecar over wgpu/Metal. Neither run uses a
stub renderer. A four-cell 256 px sheet, so the image bytes are real artwork
rather than a solid fill:

```text
bridge:  1024x296 4 cells, artwork 1024x256, 40 px captions, PNG 68,592 B, text 1,794 B, base64 91,456 B
native:  1024x296 4 cells, artwork 1024x256, 40 px captions, PNG 74,074 B, text 1,794 B, base64 98,768 B
bridge discovery:  inspect 396 B, analyze 973 B, 4-7 ms per warm read
native discovery:  inspect 458 B, analyze 971 B, 1-32 ms per warm read
snapshot:         13,695 B (bridge) / 21,893 B (native) for the same document
handle replay:    one inspect summary read, no render, no analyze
bridge detail:    192x232 crop 13,241 B PNG, 660 B text, one inspect read, no render
bridge strip:     576x232 3 cells 27,348 B PNG, 1,176 B text, no render
bridge onion:     192x232 ghosts 0/2/3 22,038 B PNG, 2,067 B text, no render
native detail:    192x232 crop 14,180 B PNG, 29,374 B strip, 21,483 B onion, no sidecar spawn
labels:           caption band 40 px below 256 px artwork, scale 2, 20:1 contrast, no extra image
```

So one sheet costs one to two bounded metadata reads between 0.8 KB and 1.4 KB
and one render whose PNG is returned once as base64, against the 13.7 KB to
21.9 KB snapshot the same clip metadata would otherwise cost. The sheet's text
envelope stays under 1 KB on both owners. The byte counts are stable; the
wall-clock figures vary with host load and a first analyze on a cold page also
pays the WebAssembly start.
A detail request costs less than that: one inspect summary read and no render,
because it copies cells the sheet already paid for. Over the Chromium bridge a
4-cell 192 px sheet is 41,924 client bytes; from its handle a crop answered in
13,901 B, a three-cell strip in 28,524 B and a two-ghost onion skin in
24,105 B, so 32-67% below refetching the sheet, and each reply spent 660-2,067 B
of text against 1,369 B for the plan's `animator_inspect` and `animator_analyze`.
`animator/editor/tests/storyboard-bridge.mjs` compares those pixels with the
sheet's own cells and checks that an edited document and an unknown handle are
refused; it measured a one-cell render at 14,538 B and 350.6 ms against the
17.7 ms crop. Wall clock varies, and the native lines above replay the same
detail from one sidecar sheet without spawning it again.

## Review cost budgets

One review pass can sweep every frame, look at one storyboard sheet, read a few
bounded pages or preview one diff. [Review cost budgets](review-costs.md) measures
what each of those choices costs through the tools on this page — client calls,
internal reads, text bytes, image bytes, cached replay, retries and discovery —
and fixes the measurement as a regression budget that
`node --test animator/mcp/tests/standalone-review-cost.mjs` enforces. No model or
paid API is started; provider usage stays unmeasured and separate from the
text-only token estimates. The same guide also covers a real-artwork pass over a
scratch copy of the Orbit project: the native preview sidecar renders ten
authored clips and the harness weighs one preview per frame against one sheet at
the same eight timestamps, then writes the blinded Astra review samples and a
separate answer key under `runs/`. Run it with
`node animator/mcp/tests/review-cost-real-artwork.mjs` after building
`consumers/native-preview`; the check
`node --test animator/mcp/tests/standalone-review-cost-real.mjs` skips cleanly
when the sidecar is absent.

## Comparing two sides of one document

`animator_compare` renders two sides into one comparison sheet: the rows are
the sides and the columns are synchronized sample positions. A side names a
`clip` and an optional `skin`, so the pair is either two motion variants
(different clips or skins) or a before/after pair of clips. Like the
storyboard planner it adds no renderer: both rows go to the preview tool the
live mode already owns, with the same cell size, column count and sample
plan, so neither preview schema changes and the document is never written.

```sh
# Two clips of the same length compared at shared seconds.
animator_compare { "project": "owl", "sides": [ { "label": "before", "clip": "walk" },
                                            { "label": "after", "clip": "walk_fixed" } ] }
# Clips of unequal length compared at normalized phase.
animator_compare { "project": "owl", "sides": [ { "clip": "idle" }, { "clip": "jump" } ],
                  "basis": "phase", "sample_count": 5 }
```

`basis: "auto"` (the default) keeps shared seconds when both clip durations
match and switches to normalized phase when they differ by more than one
percent, which is what keeps unequal clips interpretable. In `phase` mode each
column is a fraction of each side's own duration (0%, 50%, 100% for three
columns of a one-shot pair, or 0%, 33%, 67% when both sides loop, which
drops the duplicate first frame the storyboard planner also drops), and every
column reports both sides' resolved `times_s`, so a viewer
can map the percentage back to either clip. `times_s` supplies explicit shared
seconds, `phase` supplies explicit fractions, and either replaces
`sample_count` (1..6, default four). In `seconds` mode `end_s` is clamped to
the shorter clip and reported as `truncated_to_s`; an explicit time past that
clip is refused with `invalid_argument` and points at `basis: "phase"`. A
`phase` plan samples each clip's full duration and ignores `start_s`/`end_s`.
The scalar `project` argument is standalone-only, matching the native preview.

The returned image has one header chip per column and one label chip below
each side. Column headers carry the frame number and explicit seconds in
`seconds` mode, or the percentage and `phase` in `phase` mode; row chips carry
the side label and its clip duration. Artwork pixels are copied row for row,
so neither side is rescaled or cropped. The bundled 5x7 font paints digits,
uppercase and lowercase names and the punctuation a project name uses; a label
carrying a character it cannot paint is refused with `invalid_argument`
instead of leaving a blank chip. The compact text envelope adds
`basis`, `framing`, `range`, `sample_count`, `columns` (`phase` or `frame`,
`label`, `times_s` for both sides, painted `header`), `sides` (`label`,
`clip`, `duration_s`, `looping`, `row`), `layout` with the measured header and
footer bands, `labels` with the painted `header_texts`/`rows_text` and the
geometry a receipt needs to read them back, `image` bytes and `discovery`.
`image_budget { max_pixels, max_bytes }` shrinks the cells until the stacked
sheet fits, and refuses a byte overrun with `image_budget_exceeded`, so one
request returns one bounded image and no second render.

Discovery is bounded and reported exactly: one `animator_analyze` summary per
side for `duration_s`, `looping` and the revision, then one preview call per
row. Both analyze reads must report the same revision as the renders, or the
call answers `revision_changed` instead of mixing two document states. A
preview that reports other times, another image size or different artwork rows
is refused with `preview_mismatch`.

In standalone mode the comparison forwards `framing: "document"` to both native
preview rows, so one camera is fitted over the phase grid of every clip of the
document and the two rows cannot drift apart in camera or scale: the same world
landmark lands on the same pixel in either row. The receipt records
`framing: "document"`, and each row is pixel-identical to a direct
document-framed render at the same times. A connected-editor comparison keeps
the bridge preview's own per-row fit, because `animator_preview` does not
advertise framing, so the receipts record `framing: "clip"` there.

### Measured overhead

Apple Silicon macOS, Node 24, real renders through the native preview sidecar
over wgpu/Metal, three columns of 256 px cells. Both receipts live under
`runs/compare-native` and each names its own PNG:

```text
orbit Wave vs Reach, shared seconds:
  768x632 (3 columns, 2 rows, 40 px header, 40 px row footer), framing
  document, both clips 2.000 s, PNG 68,873 B, budget 2,000,000 px / 1,500,000 B
fabric Breeze vs Gust, normalized phase:
  768x632, framing document, 2.000 s vs 1.000 s, columns 0% / 33% / 67%
  resolving to 0 / 0.667 / 1.333 s on Breeze and 0 / 0.333 / 0.667 s on Gust,
  PNG 155,688 B
discovery:    inspect 1 (only when a skin is omitted) + analyze 2 + preview 2
```

## Previewing and baking motion variants

`animator_variants { request, times_s?, nodes? }` previews the shared Rust
runtime's deterministic motion variants without mutating anything. `request` is
the closed `MotionVariantsRequest` from
[`../crates/runtime/README.md`](../crates/runtime/README.md#motion-variants):
`clip`, optional `pose`, `skin`, `seed`, `count` (1..=16), `key_interval_s`,
explicit `channels`, the planted `support` point and `sample_count`. `times_s`
accepts at most 16 finite clip-local times and `nodes` at most 32 existing node
ids; without `nodes` the response samples the offset channels and the support
node. The envelope is `{ ok, revision, variants }`, where each variant reports
its index, derived seed, duration, offset key times, channels, offsets, measured
`support_drift` and the local transforms a bake writes at every requested time.
The revision and document are unchanged; identical requests reproduce identical
variants.

Baking a preview into editable keys is the `bake_motion_variant` command, not a
second tool:

```json
{
  "type": "bake_motion_variant",
  "request": { "clip": "wave", "skin": "orbit", "seed": 5, "count": 2,
               "key_interval_s": 0.5,
               "channels": [{ "node": "forearm.R",
                              "translation_units": { "x": 0.15, "y": 0 },
                              "rotation_rad": 0.1 }],
               "support": { "node": "forearm.R" }, "sample_count": 21 },
  "variant": 0,
  "start_s": 0.5,
  "end_s": 1.5,
  "fps": 20
}
```

The command regenerates the same variant from the same request, so a preview and
a bake always describe one overlay. It re-authors `start_s..=end_s` as `linear`
local translation, rotation and scale keys on `1 / fps` frames for every offset
node and, when the rigid support correction is non-zero, for every root node;
keys strictly outside the interval keep their authored time, value and
interpolation. Applying it through `animator_apply` is one revision and one
undo. An unknown `request.clip` is `unknown_id`; an inverted or out-of-clip
interval, `fps` outside `1..=120`, an unknown `variant` index, an exceeded key
budget and a clip whose enabled constraint still changes it are
`invalid_argument` with no write. `bake_procedural_motion { clip, start_s,
end_s, tolerance?, samples_per_span? }` remains the tolerance-driven curve bake
for clips the procedural generators authored.

## Authoring locks over MCP

Four revisioned commands replace the whole lock list and are the only way to
change it, so an explicit unlock is always possible and locking never traps a
document. Each accepts an empty list to unlock everything, keeps the supplied
order, and is omitted from the document while empty, so a document without locks
round-trips byte-compatibly:

```json
{ "type": "set_locked_bones", "nodes": ["chest", "head"] }
{ "type": "set_locked_tracks", "tracks": [{ "clip": "wave", "node": "head" }] }
{ "type": "set_locked_keys", "keys": [
  { "clip": "wave", "node": "head", "channel": "rotation", "time_s": 0.5 }
] }
{ "type": "set_locked_time_ranges", "ranges": [{ "clip": "wave", "start_s": 0.5, "end_s": 1.0 }] }
```

A bone lock protects that node's record, its transform track in every clip
(including creating or removing one) and its transform entry in every named
pose. A track lock protects one clip and node pair only, so another node in the
same clip or the same node in another clip stays editable. A key lock protects
the value and interpolation of one exact clip, node, channel (`translation`,
`rotation`, `scale` or `shear`) and `time_s`, while sibling keys stay
editable. A time range lock protects the set of authored key
times inside the inclusive `start_s..=end_s` bounds: inserting an in-range key,
removing one, or moving a key into, out of or across the range is refused, while
a value edit at an already keyed in-range time and every out-of-range key stay
editable. The four families are independent and can be combined.

Enforcement runs in the store against a staged clone before validation, so no
command can reach a protected value by a side effect: overwriting, moving or
removing a key, a clip-wide bake or correction, a parent move that compensates
ancestor keys, and a whole `replace_document` all pass through the same check.
A refusal is an `invalid_argument` envelope at the unchanged `base_revision`
whose message names the lock and the command that releases it, for example
`bone "chest" is locked; unlock it with set_locked_bones before editing`. The
staged clone is discarded, so the document, the revision, the undo stack and any
staged redo entry stay exactly as they were; one `animator_undo` still reverts
the last committed step. A batch is one clone, so a refused step rolls back
earlier steps in the same batch, while unlock, edit and re-lock in one batch
commit as a single revision and a single undo step. `preview: true` proposes a
lock change with the same rules and writes nothing. A malformed list is refused
before any write: a missing clip or node is `unknown_id`, and a repeated entry,
non-finite or out-of-duration range bounds are `invalid_argument`.
[`tests/standalone-locks-regeneration.mjs`](tests/standalone-locks-regeneration.mjs)
exercises these guards against a manual value correction made during an agent
regeneration: a time-range lock keeps the corrected value and every protected
key time while refusing an interval bake, a key lock refuses the same value, a
track lock refuses the whole track, and the scoped selected edit, atomic batch
rollback and undo follow the same store rules.

## Previewing a batch

`animator_apply { base_revision, command? | commands?, preview: true }` answers
with a bounded description of what the same payload would change, and writes
nothing. The document, the revision, the undo stack and any staged redo entry
stay exactly as they were, so a preview is safe while someone is editing and can
be repeated or skipped without bookkeeping.

The proposal runs through the real store: the server loads the live snapshot
into a second WebAssembly store and applies the command or atomic batch there,
with the same Rust deserializer, revision check and rollback. Preview therefore
adds no second copy of the command rules, and it fails exactly where a commit
fails. The reply is a success envelope in the usual canonical JSON form:

```json
{
  "ok": true,
  "revision": 3,
  "next_revision": 4,
  "preview": true,
  "change_count": 2,
  "truncated": false,
  "changed_node_ids": ["pelvis", "upper_arm.L"],
  "clips": [
    {"clip": "wave", "first_time_s": 0.25, "last_time_s": 0.5,
     "change_count": 2, "channels": ["transform:rotation"],
     "node_ids": ["pelvis", "upper_arm.L"], "detail": [0, 1]}
  ],
  "changes": [
    {
      "path": "/clips/wave/transform_tracks/pelvis/rotation/0.5/value",
      "change": "changed",
      "before": "-0.05235987755982988",
      "after": "0"
    },
    {
      "path": "/clips/wave/transform_tracks/upper_arm.L/rotation/0.25",
      "change": "added",
      "after": "{\"interpolation\":{\"mode\":\"linear\"},\"time_s\":0.25,\"value\":0.5}"
    }
  ]
}
```

`revision` is the unchanged live revision and `next_revision` is the revision a
matching commit would leave behind (a batch is one history step). `path` is a
JSON Pointer into the document, `change` is `added`, `removed` or `changed`, and
`before`/`after` are the bounded JSON text of each side. An array of objects that
all carry a unique `id`, `node` or `time_s` is addressed by that field instead of
by index, so a path survives an insertion into the same track; every other array
is compared positionally.

The diff is bounded on purpose (`preview.mjs`): at most 32 changes are listed,
one rendered value is cut at 120 characters, and the traversal stops after
20000 visited values or 16 levels of nesting. A subtree the scan stopped in is
still compared as one value, so an exhausted scan reports a coarse `changed`
entry for it (carrying `"detail": "coarse"`) instead of answering
`change_count: 0` for a document that does differ. `change_count` therefore
counts every difference seen, one coarse entry per unexamined subtree, and
`truncated` reports that a bound cut the list or the traversal short, so a
client never reads a partial list as the whole change set.

The reply also carries the compact summary a checkpoint comparison reports:
`changed_node_ids` in first-seen order and one `clips` entry per affected clip
with `clip`, `first_time_s`, `last_time_s`, `change_count`, `channels`,
`node_ids` and `detail`. A channel is `transform:translation`,
`transform:rotation`, `transform:scale`, `transform:shear`, `attachment`,
`draw_order`, `influence`, `mesh_deform`, `events` or `clip`; `detail` holds
the positions in the bounded `changes` list that produced the entry, so a
summary line always resolves to its own evidence in the same reply.

## Comparing two proposals

`animator_apply { base_revision, variants: [batchA, batchB], preview: true,
sample: { skin, times_s, clip?, pose?, nodes? } }` answers with what each
proposal would change and how the two would sample. `variants` is exactly two
non-empty command arrays, each committed as one atomic batch; `sample.times_s`
holds 1 to 16 finite times and `nodes` (at most 32) narrows the comparison to
the nodes a caller cares about. `sample.skin` is required, and `clip` and `pose`
are optional like they are for `animator_sample`. Omitting `variants` keeps both
the commit path and the single-proposal preview byte-identical to before.

Three throwaway stores are loaded from the same live snapshot: one samples the
original animation and one runs each batch through the same Rust deserializer,
revision check and rollback as a commit. The live document, its revision, both
history stacks and every checkpoint stay exactly where they were, on success and
on every refusal, so a comparison can be repeated or skipped without
bookkeeping. A stale revision is `stale_revision` with `expected` and `actual`.
A refused batch returns the store's own error body plus `variant` (0 or 1) and
writes nothing; an unparsable command is refused before any copy runs and names
its place, `variants[1].commands[0]`. A node id the original skeleton lacks is
`unknown_id`, the same failure `animator_sample` gives.

The reply keeps the preview envelope and adds two members:

- `variants` — one entry per proposal with `index`, `next_revision`,
  `change_count`, `truncated`, `changed_node_ids` and `clips`: the bounded
  document diff summary a checkpoint comparison reports, measured against the
  original animation.
- `sample` — the echoed `skin`, `clip`, `pose` and `times_s` plus `times`: the
  normalized `time_s` the sampler used and the fields where the two proposals
  disagree, with the original value as context.

```json
{
  "ok": true,
  "preview": true,
  "revision": 0,
  "variants": [
    {
      "index": 0,
      "next_revision": 1,
      "change_count": 1,
      "truncated": false,
      "changed_node_ids": ["pelvis"],
      "clips": [
        { "clip": "wave", "first_time_s": 0.25, "last_time_s": 0.25, "change_count": 1, "node_ids": ["pelvis"] }
      ]
    },
    {
      "index": 1,
      "next_revision": 1,
      "change_count": 1,
      "truncated": false,
      "changed_node_ids": ["pelvis"],
      "clips": [
        { "clip": "wave", "first_time_s": 0.25, "last_time_s": 0.25, "change_count": 1, "node_ids": ["pelvis"] }
      ]
    }
  ],
  "sample": {
    "skin": "orbit",
    "clip": "wave",
    "pose": null,
    "times_s": [0, 0.25, 0.5],
    "difference_count": 1,
    "truncated": false,
    "times": [
      { "time_s": 0, "difference_count": 0, "truncated": false, "nodes": [], "slots": [] },
      {
        "time_s": 0.25,
        "difference_count": 1,
        "truncated": false,
        "nodes": [
          {
            "node": "pelvis",
            "world_changed": true,
            "fields": [
              { "field": "rotation_rad", "original": -0.02617993877991494, "first": 0.4, "second": 0.9 }
            ]
          },
          { "node": "chest", "world_changed": true, "fields": [] }
        ],
        "slots": []
      },
      { "time_s": 0.5, "difference_count": 0, "truncated": false, "nodes": [], "slots": [] }
    ]
  }
}
```

A node entry lists `rotation_rad`, `scale.x`, `scale.y`, `translation.x` and
`translation.y`; a slot entry lists `attachment_id`, `blend_mode`, `draw_order`,
`tint` and `visible`. Only channels where the proposals disagree are listed, so an
all-empty answer says they sample the same pose however far both are from the
original, and a proposal's own distance from the original is what its
`change_count` and `clips` entry report. `world_changed` without `fields` marks
a child one proposal moved through an edited ancestor. The comparison is bounded
by `VARIANT_LIMITS` in `preview.mjs`: 16 times, 32 nodes, 16 slots and 64 listed
fields, every time entry reports its own `truncated`, and `difference_count`
keeps counting what a bound cut.

Bridge mode forwards the same arguments to the editor, which runs the same
three-throwaway-store comparison through its WASM session and returns the same
envelopes, including `variant` on a refused batch and the indexed parse-error
message. The live document, revision, UI, undo/redo stacks and staged redo entry
stay untouched; `tests/preview-apply.mjs` covers the editor module over the
committed WASM package and `bridge-simulated-peer.mjs` checks verbatim
forwarding with its comparison and refusal envelopes echoed.

## Comparing a checkpoint

`animator_checkpoint { operation: "compare", name }` compares one saved
snapshot with the current document without writing the document, the revision
or the history. Optional `against` names a second checkpoint, so two named
snapshots can be compared without restoring either; unknown names are
`invalid_argument` with `unknown checkpoint <name>`. The response keeps the
snapshot list fields and adds `target` (`{kind: "document" | "checkpoint",
revision, name?}`), `change_count`, `truncated`, `changed_node_ids`, `clips`
and the same bounded `changes` list a preview returns. No document text is
included.

`changed_node_ids` collects node ids from skeleton entries, pose entries and
transform tracks in first-seen order. Each `clips` entry is
`{clip, first_time_s, last_time_s, change_count, channels, node_ids, detail}`:
times come from the `time_s` keys of transform, attachment, draw-order,
influence and deform tracks and from events, so a changed key reports the
touched span rather than the whole clip. `channels` names the affected
channels (`transform:rotation`, `attachment`, `events` and the rest) and
`detail` lists the positions in the bounded `changes` list that produced the
entry. A clip that changed without a timestamped key, such as an added whole
track, reports `null` times and still appears with its change count. The diff
uses the preview bounds and the summary caps node ids at 32, clips at 16,
node ids per clip at 32, channels per clip at 8 and detail references per clip
at 8; any cap sets `truncated`.
Bridge mode forwards the same comparison to the editor's checkpoint namespace,
so both owners answer the same schema.

A refusal is the store's own failure envelope at the live revision and the same
`isError` result a commit returns, so an invalid late command in a batch reports
the store's code and message (for example, `unknown_id` and the missing node name) without a diff, and a stale
`base_revision` reports `stale_revision` with `expected`/`actual`. Omitting
`preview` or passing `false` keeps the commit path byte-identical to before.

The browser bridge answers the same switch from the editor's own document store.
It forwards the request unchanged and the editor applies it to a throwaway copy
of the live snapshot, so the bridge commits nothing and the live revision,
document, UI and both history stacks stay untouched. Standalone and bridge
previews therefore share the validation, refusal envelopes and bounded diff
shape; only the store that runs the proposal differs.

## Inspecting, previewing, committing and rolling back

One edit session on the Orbit fixture, with the requests a client sends and the
envelopes it gets back. Work on a copy of
[`animator/editor/demo/orbit.json`](../editor/demo/orbit.json) and pass its text
to `animator_open`, which replaces the store at revision `0`; the example never
writes the fixture.

Read the rig with `animator_inspect { mode: "rig" }`. A small `limit` keeps the
reply short while every total still counts the whole document:

```json
{"mode": "rig", "limit": 3}
```

```json
{"ok": true, "revision": 0,
 "roles": [], "total_roles": 0,
 "symmetric_pairs": [], "total_symmetric_pairs": 0,
 "chains": [["root", "pelvis", "chest", "head"],
            ["root", "pelvis", "chest", "upper_arm.L", "forearm.L"],
            ["root", "pelvis", "chest", "upper_arm.R", "forearm.R"]],
 "total_chains": 5,
 "unknown": [{"kind": "node", "node": "root"},
             {"kind": "node", "node": "pelvis"},
             {"kind": "node", "node": "chest"}],
 "total_unknown": 12,
 "truncated": true}
```

The fixture authors no annotations and no pairs, so `roles` and
`symmetric_pairs` are empty and all twelve nodes are still `unknown`; the five
chains come from parent links alone. Reading changes nothing, so the same
`animator_inspect { mode: "snapshot" }` document text comes back before and
after it.

Propose the batch with `preview: true`. It retimes one head key and declares one
explicit arm pair:

```json
{"base_revision": 0,
 "commands": [
   {"type": "set_keyframe", "clip": "wave", "node": "head",
    "channel": "rotation", "time_s": 0.5, "value": 0.1,
    "interpolation": {"mode": "linear"}},
   {"type": "set_symmetric_pair",
    "left": {"kind": "node", "node": "upper_arm.L"},
    "right": {"kind": "node", "node": "upper_arm.R"}}],
 "preview": true}
```

```json
{"ok": true, "revision": 0, "next_revision": 1, "preview": true,
 "change_count": 3, "truncated": false,
 "changes": [
   {"path": "/clips/wave/transform_tracks/head/rotation/0.5/interpolation/mode",
    "change": "changed", "before": "\"stepped\"", "after": "\"linear\""},
   {"path": "/clips/wave/transform_tracks/head/rotation/0.5/value",
    "change": "changed", "before": "-0.12217304763960309", "after": "0.1"},
   {"path": "/symmetric_pairs", "change": "added",
    "after": "[{\"left\":{\"kind\":\"node\",\"node\":\"upper_arm.L\"},\"right\":{\"kind\":\"node\",\"node\":\"upper_arm.R\"}}]"}]}
```

The live revision stays `0` and the document text, undo stack and any staged
redo entry stay exactly as they were, so the proposal is safe to repeat or skip.
It runs through the real store, so it lists exactly the diff the commit then
makes; a stale `base_revision` or an invalid late command returns the commit's
own refusal and still writes nothing.

Send the same payload at the same revision without `preview`. The batch commits
as one revision and one history step and answers `{"ok": true, "revision": 1}`.
`animator_undo { base_revision: 1 }` answers `{"ok": true, "revision": 2}`,
and the snapshot that follows is byte-identical to the text captured before the
commit, so one history step is the whole rollback.

### Paired pose swap

The committed batch above leaves the explicit pair declared, so the same
session continues with the [Mirroring a pose](#mirroring-a-pose) swap. `{"mode":
"symmetry"}` reports the pair at the current revision:

```json
{"ok": true, "revision": 1,
 "pairs": [{"left": {"kind": "node", "node": "upper_arm.L"},
            "right": {"kind": "node", "node": "upper_arm.R"}}],
 "total_pairs": 1, "truncated": false}
```

One `animator_select` page reads the two locals — `animator/editor/demo/orbit.json`
authors `upper_arm.L` as `(-47, 60)` and `upper_arm.R` as `(47, 60)` with their
own rotations — and one `animator_patch` swaps them:

```json
{"base_revision": 1,
 "operations": [
   {"op": "update", "kind": "node", "id": "upper_arm.L",
    "fields": {"local": {"translation": {"x": 47, "y": 60},
      "rotation_rad": 0.8552113334772214, "scale": {"x": 1, "y": 1}}}},
   {"op": "update", "kind": "node", "id": "upper_arm.R",
    "fields": {"local": {"translation": {"x": -47, "y": 60},
      "rotation_rad": -0.47123889803846897, "scale": {"x": 1, "y": 1}}}}]}
```

It commits as one revision and one history step and answers `{"ok": true,
"revision": 2}`. `animator_undo { base_revision: 2 }` answers `{"ok": true,
"revision": 3}`, and reading the two nodes again returns the authored locals.
The swap is its own inverse: because the pair holds no axis or sign, sending the
same patch again at the revision it produced restores the original pose without
an undo.

The whole round trip, including the stale preview and both swap paths, is
exercised by `tests/standalone-preview-rollback.mjs` (see [Tests](#tests)).

## Reaching an IK target

`animator_reach { base_revision, chain, target, skin, time_s, clip?, pose?, pole?, iterations?, tolerance? }`
solves a parent-to-child IK chain to a document-space point at one sampled
pose. `target` is `{x, y}`, `pole` is an optional `{x, y}` hint or `null`,
`iterations` defaults to `32` in `1..=1024` and `tolerance` defaults to `0.001`
and must be positive. The request is closed and `chain` must name existing
nodes in parent-to-child order without duplicates; it may not include the
single skeleton root, because the new target node is parented to that root.

The tool is composed from the legacy tools only, so standalone and bridged
sessions share one path. It reads one `animator_inspect` snapshot, dry-samples
the root frame to convert the document-space target into the root's local
frame, then commits one atomic `animator_apply` `replace_document` adding the
new root-parented target node (the first free `ik_target`, `ik_target_2`, ...)
and one appended `ik` constraint (the first free `ik_reach`, `ik_reach_2`, ...).
It then samples the resulting pose with the runtime solver and returns:

```json
{"ok": true, "revision": 1, "base_revision": 0,
 "constraint": "ik_reach", "target_node": "ik_target_2", "node": "arm",
 "position": {"x": 1.5, "y": 2.0000000000000004},
 "target": {"x": 1.5, "y": 2},
 "residual": 4.440892098500626e-16, "reached": true,
 "tolerance": 0.001, "iterations": 32}
```

`position` is the evaluated tip world point (the tip node's world origin plus
its authored `length` along local `+X`) and `residual` is the Euclidean
distance from that point to `target`. `reached` is `residual <= tolerance`.
A reachable target lands inside the tolerance as above; an unreachable target
still commits the target node and constraint, reports the closest evaluated
tip and keeps `reached: false` with the positive residual, so a caller can
measure how far the chain fell short. The edit is one revision and one history
step: `animator_undo` at the returned revision removes both the target node and
the constraint.

Malformed target or pole objects, non-finite coordinates, empty or malformed
chains, unknown skin/clip/pose or chain ids, duplicate or non-contiguous chain
nodes, chains including the skeleton root, out-of-range iterations or tolerance
and unknown arguments fail before any write. A stale `base_revision` returns
`revision_conflict` with `expected`/`actual` and the current `revision`. The
tool's closed `tools/list` definition is budgeted separately at 2 KiB (measured
1095 B alone, 1094 B appended). Standalone, stdio and simulated-bridge coverage
lives in `tests/standalone-reach.mjs`:

```sh
node --test animator/mcp/tests/standalone-reach.mjs
```

## Modifier stack commands

Seven `Command` variants edit the constraint stack and per-clip influence through
`animator_apply`; any other command, `replace_document` included, goes the same
way. Fields, errors, rollback and versions are specified in
[`../crates/document/README.md#modifier-stack-constraints`](../crates/document/README.md#modifier-stack-constraints)
and
[`../crates/document/README.md#per-clip-influence-keys`](../crates/document/README.md#per-clip-influence-keys),
`kind` payloads in
[the format contract](../README.md#constraints-ik-and-the-modifier-stack),
baking in
[`../crates/document/README.md#baking-the-modifier-stack-into-one-clip`](../crates/document/README.md#baking-the-modifier-stack-into-one-clip).

| `type` | fields |
| --- | --- |
| `add_constraint` | `id`, `name?`, `enabled`, `blend?`, `kind` |
| `update_constraint` | `id`, and any of `name`, `enabled`, `blend`, `kind` |
| `move_constraint` | `id`, `direction` (`-1` earlier, `1` later) |
| `delete_constraint` | `id`; also drops that id's influence tracks from every clip |
| `set_influence_key` | `clip`, `constraint`, `time_s`, `value` (`0..=1`), `interpolation?` |
| `remove_influence_key` | `clip`, `constraint`, `time_s` |
| `bake_modifiers` | `clip`, `fps` (`1..=120`) |

`bone_path` is one of the `kind` payloads these commands carry, so creation,
update and removal need no dedicated tool: `add_constraint` with
`kind: {kind: "bone_path", chain, path, spacing, start, mode?}` appends it,
`update_constraint` with a complete `kind` replaces it, and `delete_constraint`
removes it in one revision. `chain` is a contiguous root-to-tip node chain of at
most 256 joints, `path` is `{start, segments, closed?}` with at least one
`{kind: "line", to}` or `{kind: "cubic", control1, control2, to}` segment and
at most 4096 segments, `spacing` is a positive finite length and `start` is a
finite arc length. Joint `i` sits at `start + i * spacing`; an open path clamps
and a closed path wraps with `rem_euclid`, and the world rotation follows the
path tangent. An optional `mode` of `"chain_scale"` pins the root joint to the
first sample and rotates and scales each non-terminal bone until its tip reaches
the next sampled point, while the terminal bone keeps its scale and follows the
tangent; omitting it keeps `"tangent"`, the field stays out of the serialized
document and no schema version changes. The same open or closed path is rejected
when it is finite-empty
or collapses to a single point, so validation never weakens for a closed cubic
that bulges out and back.

`weighted_path` is the schema v6 payload of the same three commands and needs
no dedicated tool. It is `{kind: "weighted_path", chain, path, spacing,
start, mode?}` where `path` is `{start: weighted_point, segments, closed?}` and a
`weighted_point` is `{point, influences?}` with `0..=16` distinct
`{node, weight}` entries whose weights sum to `1` within `1e-6`. Each point is
mapped through its drivers' bind-local frames, so the bind pose reproduces the
authored curve; the live curve is resolved before the chain is seated with the
same spacing, clamping and wrapping rules as `bone_path`. Unknown or duplicate
drivers, unnormalized weights, and a driver that is a chain member or a
descendant of one (a cycle) are all refused atomically without a revision.
`parameter_driver` is another payload of the same three commands, so a schema v3
driver is authored, replaced and removed without a new tool. It maps one sampled
local channel of `driver` onto one local channel of `target` over
`driver_from..driver_to`, holds at both ends instead of extrapolating, and
writes only `target_channel`. `driver_channel` and `target_channel` are one of
`translation_x`, `translation_y`, `rotation`, `scale_x` or `scale_y`, so no
world-space or derived value is addressable. The driver value is the sampled
local channel, keyed clip tracks included, and entries run in dependency order
before the constraint stack, so a multi-hop chain resolves the same sample after
`move_constraint` reverses the array. Validation requires v3, existing nodes, a
non-empty finite range and at most one writer per parameter, and rejects a
self-drive or an indirect cycle; such a request is refused as
`invalid_document` without writing a revision, so history and the document stay
put.

`commands` is one atomic batch committed as a single revision; `command` sends a
single one. A `two_bone_ik` kind advertises the same optional `stretch_limit`
(`>= 0`) and `squash_limit` (`0..=1`) the document crate validates, so agents
author bounded chain scaling directly and read the authored values back from
the `animator_inspect` snapshot; omitting both keeps the chain rigid and stays
absent on the wire, so legacy documents round-trip unchanged. Recorded against
the schema v1 fixture
[`../crates/schema/tests/fixtures/rig_v1.json`](../crates/schema/tests/fixtures/rig_v1.json):

```json
{"base_revision": 0, "commands": [
  {"type": "add_constraint", "id": "arm_copy", "name": "Arm Copy", "enabled": true, "blend": 0.5, "kind": {"kind": "copy_transform", "source": "body", "target": "ik_target", "coefficients": {"translation_x": 1, "translation_y": 0.5, "rotation": 0, "scale_x": 1, "scale_y": 1}}},
  {"type": "set_influence_key", "clip": "idle", "constraint": "arm_copy", "time_s": 0.5, "value": 0.75, "interpolation": {"mode": "linear"}},
  {"type": "bake_modifiers", "clip": "idle", "fps": 30}]}
```

returns

```json
{"ok": true, "revision": 1}
```

The whole batch is revision 1: the `copy_transform` kind upgrades the document to
schema v2, the influence key lands, and the baked `idle` clip ends with
`mask: null`, four transform tracks, 31 linear keys per channel and one
constant-zero influence track per stack entry. Sampling that clip reproduces the
live stack exactly at the bake's own sample times (`k / fps` plus the exact
endpoint) and linearly interpolates the solved keys between them, so a `0.25 s`
request deviates by about `1.8e-5` (measured); a request at exactly a looping
clip's duration samples time `0` and reports `time_s: 0`.

[`../editor/tests/stack-mcp.mjs`](../editor/tests/stack-mcp.mjs) is
the protocol regression for these commands (Node built-ins only, spawns the
bundled server, covers the seven variants plus a stale revision, atomic rollback,
undo/redo and export round-trip):

```sh
node animator/editor/tests/stack-mcp.mjs
```

Expected exit status `0`, output
`PASS: stdio MCP, 9 tools, v1 open, 7 modifier commands, stale revision, v2 influence, bake parity (mid-frame max deviation 1.77e-5)`.
Set `AVENGINE_ANIMATOR_MCP_BIN` to run the same client against an external bridge
binary instead of the bundled Node entry point.

`tools/list` advertises the apply shape instead of an opaque object: `command`
and every `commands[]` item are `$ref` to one shared `#/$defs/command`, which
lists all forty-four `type`-tagged variants, the nested `batch`
`commands`, and the ten `kind` payloads in `#/$defs/kinds`; `vec2`,
`transform2d`, `interp`, `coef`, `alpha`, `offset`, `unit`, `ch`, the shared
`parameter_channel` enum, the closed eleven-kind `objectRef` union, the nested
`path`/`path_segment` shapes, the closed `corrective_shape` payload and the
five bounded mesh shapes (`vertices`, `locks`, `optional_locks`,
`vertex_locks`, `bone_influences`) are compact shared definitions too,
together with the shared `u16` index range reused across commands. Field
names, required and optional fields, defaults (`name: ""`, `blend: 1`,
linear `interpolation`, unit `coefficients`) and the limits the document crate
enforces (`iterations 1..=1024` for `ik`, `fps 1..=120`, influence
`value 0..=1`, spring `capacity 1..=256`, `damping 0..=1`, optional
positive spring `mass` (default `1`), positive `tolerance`/`max_offset`,
optional `stretch_limit >= 0` and `squash_limit 0..=1` for `two_bone_ik`)
are visible there; the document crate remains the authority on validation. The
nine legacy tools keep one compact `$defs` block with every variant closed and
bounded, but the combined mesh weight, linked mesh, mesh vertex, sparse mesh
deformation, mesh diagonal, mesh triangle diagnostic, bone path constraint
with its authored path, pose corrective shape, two-bone IK/FK switch and
schema v3 parameter driver surface no longer fits the original 17 KiB
standalone projection. Sharing every repeated shape, shortening the internal
definition names and tightening the descriptions paid for most of that growth.
The merged surface carries both branches: the schema v3 parameter driver kind,
which reuses one channel enum on both sides and keeps its behaviour description
because that is what makes the mapping and the dependency order discoverable;
the closed `set_node_inheritance` command with the two inheritance boolean
fields it shares with `animator_patch`; the closed `set_node_parent` reparent
command that preserves sampled worlds and creates compensated keys when only
ancestors were animated; the two single-frame two-bone IK/FK switch variants
with their bounds; the two closed slot range mask command variants that add the
schema v4 authoring surface; the two closed contact point commands; the two
closed symmetric pair commands; the optional `variants` and `sample` fields
that compare two proposals without writing; and the closed `build_skeleton`
anchor and link operation in the additive patch schema. The slot blend mode
adds one shared `$defs.blendMode` reference to the slot create and update
schemas. The shared `objectRef` definition reused by `animator_inspect`'s
`symmetry` mode and the symmetric pair commands keeps that projection complete.
The merged standalone surface including order inspection, the jerk threshold,
limit inspection, the closed symmetric pair commands, the bounded symmetry and
rig summary inspection modes, the contact point commands and the variant
comparison arguments measures 31086 B, inside the 31 KiB ceiling (31744 B, 658 B
of headroom). Measured against main at be55e36, the identical additive and
checkpoint schema groups are unchanged at 10137 B and 1857 B, keeping their
10 KiB and 2 KiB limits. The legacy standalone group grew from 26503 B to
30691 B and the seventeen-name bridge group from 47343 B to 51531 B, each
exactly +4188 B from the closed symmetric pair and symmetry inspection surface;
main's 26/47 KiB ceilings cannot hold that surface, so the minimal increases
are 30 KiB and 51 KiB with no other limit changed and no extra slack added.
Compacting the shared descriptions absorbed the merge without dropping the
switch command names, the reparent variant, the mask fields, the annotation
operations, the jerk threshold, the limit reading, the pair or contact point
commands, the symmetry inspection fields, the variant comparison arguments,
the blend mode reference or the closed build_skeleton anchor and link shapes
from discovery. The additive tools keep their 10 KiB budget (measured 10210 B,
30 B of headroom). The shared `animator_checkpoint` tool is budgeted on its own
2 KiB increment (measured 1857 B alone, 1856 B appended, 191 B of headroom)
instead of being folded into either mode's ceiling, and the shared
`animator_reach` tool is likewise budgeted on its own 2 KiB increment (measured
1095 B alone, 1094 B appended, 953 B of headroom) and the shared
`animator_variants` tool on a third 2 KiB increment (measured 1667 B alone,
1666 B appended, 381 B of headroom) rather than growing the legacy, additive or
bridge ceilings, and the standalone-only `animator_motion` tool on a fourth
2 KiB increment (measured 1953 B alone). The closed motion-variant request, its channel and support
shapes and the `bake_motion_variant`/`bake_procedural_motion` commands add
1690 B to the shared apply schema, moving the legacy list to 32776 B, so the
legacy ceiling took one 1 KiB step from 31 to 33 KiB (33792 B, 1016 B of
headroom). The bridge projection, which repeats the
document, switch, mask, annotation, build_skeleton, preview, analyze threshold,
limit-reading, symmetry, contact point and variant schemas for the bridge-only
tools, measures 54312 B for its seventeen original names inside 55 KiB (56320 B,
2008 B of headroom); appending the same checkpoint definition makes the
eighteen-tool bridge list 56168 B and appending reach and the variant tool
makes the full twenty-tool list 58928 B, i.e. those 55 KiB plus the documented
2 KiB checkpoint, 2 KiB reach and 2 KiB variant incremental listing caps rather
than a raised blanket ceiling. The additive and checkpoint limits are unchanged
from main and reach keeps the same 2 KiB limit; the legacy
and bridge limits are the minimal 1 KiB steps above main's 26/47 KiB required
by the +4188 B symmetry surface; the later contact point and preview overlay
merges added 402 B and 696 B, so the bridge ceiling took further 1 KiB steps to
55 KiB while every closed variant stays discoverable and
the jerk threshold stays advertised on both surfaces. The
additive patch schema declares the nullable animator ID reference once as
`$defs.idOrNull` and reuses it for the parent, mask and default-attachment
fields instead of repeating that `anyOf` eight times.

A wrong `kind` field names the route in the parse error instead of only the
inner serde field:

```json
{"ok": false, "revision": 0, "error": {"code": "parse_error",
 "message": "parse arguments: command type `add_constraint` kind `copy_transform`: missing field `target`"}}
```

An array entry reports `commands[1] type ...` the same way. Only the declared
tags are echoed, each truncated to 32 characters and redacted from the serde
text, and the whole message is bounded to 512 characters, so a parse error
never repeats a document or a payload.

Single command and array batch requests, in the same route (both replay green
against the schema v1 fixture: revision `1` and `2`):

```json
{"base_revision": 0, "command": {"type": "move_constraint", "id": "upper_ik", "direction": 1}}
{"base_revision": 1, "commands": [{"type": "delete_constraint", "id": "target_follow"}]}
```

Empty `influence_tracks` are omitted from snapshots and exports, and
`animator_apply` failure envelopes carry the unchanged store revision.

### Evaluation order and inspection

An agent reads the effective order from `animator_inspect` instead of guessing
it: `document.constraints` is stored in evaluation order, so its ids are the
stack order, the summary mode reports its size as `constraint_count`, and the
`order` mode below reports the two phases the sampler actually runs. Every entry
also carries its `kind`, `enabled`, `blend` and any keyed influence in
`clips[].influence_tracks`, which is enough to explain a sampled pose.

The stack runs in array order and recomputes forward kinematics before each
entry, so a later constraint reads the pose an earlier one produced. Moving an
entry therefore changes the sample when the two write the same channel: a
`transform` after a `bone_path` can offset a pinned joint, while the same
`transform` before it is overwritten. `move_constraint` moves one step (`-1`
earlier, `1` later), commits one revision and clips at either end of the array
with `invalid_argument` rather than wrapping.

`parameter_driver` entries are the exception: they run before the stack in
dependency order, never in array order, so a consumer stored before its writer
still reads the driven value and `move_constraint` changes only the reported
order. A keyed influence weights a driver exactly like another entry, blending
from the value the target had before that entry. Sample after each change to
confirm the measured pose:

```json
{"base_revision": 2, "command": {"type": "move_constraint", "id": "copy", "direction": -1}}
```

returns

```json
{"ok": true, "revision": 3}
```

and a snapshot then lists the constraints as `copy`, then `path_pin`. A refused
move — an id already at that end (`invalid_argument`), an unknown id
(`unknown_id`) or a non-integer direction (`parse_error`) — leaves the revision
and the array unchanged, so history stays valid.

#### Effective order over `animator_inspect`

Array order alone does not describe the two phases the sampler runs, so
`animator_inspect { mode: "order" }` reports them. The adapter asks the runtime
for the same dependency resolution the sampler applies, so the answer cannot
drift from the sampled pose and needs no replay or inference:

```json
{"mode": "order"}
```

returns, for a document whose array reads `midToTip` (a consumer), `rootToMid`
(its writer) and a `transform`:

```json
{"ok": true, "revision": 2, "order": {
  "driver_prepass": [
    {"id": "rootToMid", "document_index": 1, "driver_depth": 0},
    {"id": "midToTip", "document_index": 0, "driver_depth": 1}
  ],
  "constraint_stack": [
    {"id": "pin", "document_index": 2}
  ]
}}
```

`driver_prepass` is the `parameter_driver` phase in the order the sampler writes
them: `driver_depth` counts driver links to a source entry that reads no driven
parameter, so `0` marks a source and each further link adds one. Independent
drivers keep document order. `constraint_stack` is every non-driver entry in
document order, which is the order the sampler then runs with forward kinematics
recomputed per entry; a driver never appears there because its pre-pass result
is final. `document_index` is each entry's position in
`document.constraints`, so a `move_constraint` reorder is visible without a
second snapshot.

The reply is static, bounded by the stack the snapshot already returns, and
read-only: the revision never changes and the envelope is byte-identical across
repeated calls. An entry disabled or weighted to zero at a given time is still
listed, because resolved influence depends on the clip and time, not on the
document. A document the sampler would reject for a duplicate writer or a
driver cycle fails with `code: "sample_error"` and the unchanged revision, so an
agent never reads an order the sampler cannot apply.

#### Effective rotation limits over `animator_inspect`

`rotation_limit` entries are authored intervals, and schema validation accepts
one that the solver then skips as nonrestricting, so an agent reads the
effective reading instead of the raw fields:

```json
{"mode": "limits", "node": "arm", "clip": "aim_cycle", "time_s": 0.5,
 "rotation_rad": 0.5}
```

returns the node's entries in `document.constraints` order:

```json
{"ok": true, "revision": 2, "node": "arm", "clip": "aim_cycle",
 "time_s": 0.5, "rotation_rad": 0.5, "limits": [{
   "constraint": "arm_limit",
   "document_index": 3,
   "min_rad": -1.5,
   "max_rad": 1.5,
   "enabled": true,
   "influence": 1.0,
   "keyed": true,
   "span_inside_one_turn": true,
   "enforced": true,
   "accepts": true
 }]}
```

`clip` and `time_s` must be supplied together: with both, a keyed influence
curve is resolved at that clip-local time; with neither, the reading is the
static one a sample without a clip resolves, and `keyed` is `false`. The fields
keep the four cases apart: `enabled` separates a disabled entry from a key that
resolves to zero, `span_inside_one_turn` marks a valid full-turn entry the
solver skips, `influence` separates a partial blend from a fully applied entry,
and `keyed` marks a clip curve instead of the constant `blend`. `enforced` is
true only at influence exactly `1.0` inside one full turn, and `accepts` appears
only when `rotation_rad` was supplied. `min_rad`, `max_rad` and `rotation_rad`
are raw authored radians, so a positive angle turns counter-clockwise; the
acceptance test is the sampler's own, so any `2*pi`-equivalent inside the
inclusive interval is accepted and a full-turn span accepts everything. An
unknown node returns an empty `limits` list rather than a failure. The reply is
read-only: the revision, document and history never change, and a `clip` or
`time_s` supplied alone fails with `invalid_argument` at the unchanged revision.
The manual **Local rotation limits** check in the editor is still typed by hand
and does not consume this reading yet.

## Independent inheritance flags

A node may opt out of its parent's rotation, scale, or both. Translation is
always inherited, so the node origin stays on the parent's world origin, and a
legacy document that omits both flags samples the exact legacy world. The flags
are schema fields `inherit_rotation` and `inherit_scale` on each skeleton node;
the schema omits either while it is `true`, which is what keeps older documents
byte-compatible.

The typed command sets both flags atomically in one revision, so no solve ever
sees a half-written pair; an unknown node is `unknown_id`:

```json
{"base_revision": 3, "command": {"type": "set_node_inheritance", "node": "forearm", "inherit_rotation": false, "inherit_scale": true}}
```

`animator_select` node targets report the resolved flags as booleans
(`inherit_rotation`, `inherit_scale`), so an omitted flag reads back as `true`
instead of disappearing. `animator_patch` accepts the same two booleans on node
`create` and `update` fields and writes them canonically: `false` is stored,
`true` removes the field again. The runtime semantics — the filtered parent
frame shared by the sampler, constraint solvers, bind and rest hierarchies —
are specified in
[`../crates/runtime/README.md`](../crates/runtime/README.md).

## Shear transforms and the shear channel

`transform2d` and the node `rest`/`local` objects of `animator_patch` accept an
optional `shear: { x, y }` beside translation, rotation and scale. Zero shear is
the identity slant and is written by omission, so a node that never shears
keeps its previous bytes. The same pair is a fourth transform channel:
`set_keyframe`, `move_keyframe`, `remove_keyframe`, `set_locked_keys` and
`apply_proposed_edits` accept `"channel": "shear"` with a `{ x, y }` value like
translation and scale, `animator_select` reads authored shear back only while
it is non-zero, and a shear key lock protects exactly that key without
touching the node's other channels. Sample semantics are specified in
[`../crates/runtime/README.md`](../crates/runtime/README.md).

## Slot range clipping masks

A schema v4 document may carry `slot_range_masks`, and the same
`animator_apply` route authors them: `set_slot_range_mask` inserts or replaces
one mask by id, `remove_slot_range_mask` deletes exactly that id and reports an
unknown id as `unknown_id`. Both are closed command variants in `tools.json`,
so discovery lists the fields, defaults and the three-point polygon minimum
without a new tool name:

```json
{"base_revision": 4, "command": {"type": "set_slot_range_mask", "id": "clip_body", "name": "Body", "bone": "pelvis", "polygon": [{"x": -1, "y": -1}, {"x": 1, "y": -1}, {"x": 1, "y": 1}], "first": "slot.chest", "last": "slot.head", "invert": false}}
```

The range is inclusive in document slot order, ranges may not overlap, and a
reversed range, an unknown bone or slot, or too few points is `invalid_document`
from the staged validation, so a refused mask writes no revision. Authoring a
mask upgrades the document to `schema_version: 4` in the same revision;
removing the last mask leaves it at v4. Inspection needs no dedicated tool: an
`animator_inspect` snapshot carries `schema_version` and `slot_range_masks`,
and `animator_sample` resolves `slot_clips` (outline already transformed by the
mask bone's world matrix) plus each drawable's `clip_mask`, which is where the
inheritance flags of that bone take effect. Semantics are specified in
[`../crates/document/README.md`](../crates/document/README.md) and
[`../crates/runtime/README.md`](../crates/runtime/README.md).

## Animated slot mask keys over MCP

A schema v9 mask may be keyed per clip. `animator_apply` carries the two closed
commands, and the mask itself is authored or retargeted through
`animator_patch`:

```json
{"base_revision": 2, "command": {"type": "set_mask_key", "mask": "clip_body", "clip": "wave", "time_s": 0.5, "active": true, "offsets": [{"x": 0.5, "y": 0.0}, {"x": 0.5, "y": 0.0}, {"x": 0.5, "y": 0.0}, {"x": 0.5, "y": 0.0}]}}
{"base_revision": 3, "command": {"type": "remove_mask_key", "mask": "clip_body", "clip": "wave", "time_s": 0.5}}
```

`set_mask_key` upserts by exact time; `active` defaults to `true` and is
stepped, `offsets` is empty or exactly as long as the polygon and is
interpolated linearly. A mismatched offset count or non-finite value is
`invalid_argument`, an unknown mask or clip is `unknown_id`, a time outside the
clip is `invalid_document`, and a time inside a locked time range is
`invalid_argument`. Authoring a key upgrades the document to
`schema_version: 9` in the same revision. `remove_mask_key` removes that key and
prunes the clip's track once its last key is gone; other clip tracks survive.

`animator_select { kinds: ["clip_mask"] }` reads the compact target
`{ kind, id, name, bone, polygon, range, invert, clip_tracks }`, where each
`clip_tracks` row is `{ clip, keys: [{ time_s, active, offsets }] }`.
`animator_patch` supports `clip_mask` `create`, `update` and `delete` with the
flat fields `id`, `name`, `bone`, `polygon`, `first`, `last` and `invert`; a
new mask upgrades the document to v4, a keyed track keeps it at v9, and a
polygon edit that no longer matches the keyed offsets is refused without a
revision. `animator_sample` still resolves `slot_clips` plus each drawable's
`clip_mask`, so activation and outline changes are visible in one sample.

## Contact and support points over MCP

The standalone server authors user-defined local contact and support points
through the ordinary `animator_apply` route. Both commands are closed and
version-neutral:

```json
{"base_revision": 0, "command": {"type": "set_contact_point", "id": "toe.R", "name": "Toe", "node": "shin.R", "kind": "contact", "local": {"x": 0.0, "y": -0.5}}}
{"base_revision": 1, "command": {"type": "remove_contact_point", "id": "toe.R"}}
```

`set_contact_point` inserts or replaces by `id`, keeps canonical id order and
defaults `name` to `""`; `node` must exist (`unknown_id`), `kind` is `contact`
or `support`, and `local` is finite in rig units in the node's local frame.
`remove_contact_point` deletes exactly that id and reports an unknown id as
`unknown_id`. Both commit one revision and one undo step, and a failed batch
rolls back.

`animator_inspect { mode: "contact_points", clip?, time_s? }` resolves every
point read-only to `{ ok, revision, clip?, time_s?, points }`, where each entry
is `{ id, node, kind, local, world }` in document order. `world` is the node's
sampled world matrix applied to `local` by the runtime's authored sampler
(before the modifier stack, with no active skin), so translation, rotation,
scale, mirrored scale, inheritance flags and clip tracks all apply. `clip` and
`time_s` must be supplied together; omitting both resolves the authored base
pose, and the document, revision and history stay unchanged.

`animator_inspect { mode: "contact_windows", clip, sample_count?,
max_slide_units?, limit? }` reports bounded temporal contact windows in clip
seconds for one requested clip. It reuses only existing metadata and analysis:
an `explicit` window is one authored `foot_lock` interval that lies inside the
clip and carries `constraint`, `node`, `enabled` and the authored `points` on
that node; an `inferred` window is a maximal run of at least two uniform
samples in which one authored contact or support point stays within
`max_slide_units` (default `0.0`, exact stationarity) of its run anchor. Points
are resolved through the same authored `sample_skeleton` and
`contact_points_in` path as `contact_points`, so no hidden skin or constraint
is applied. `sample_count` is `3..=4096` and defaults to `64`; `limit` bounds
`windows` and `unsupported` separately to `1..=256` and defaults to `64`.

A node carrying an authored `foot_lock` keeps only explicit windows, so its
points never double-report; those point ids appear in the window's `points`.
An entry that cannot produce a window is listed in `unsupported` as
`{ constraint?, point?, node, reason }` with `reason` `out_of_clip_range` or
`no_evidence`, never as a guessed interval. The reply is `{ ok, revision, clip,
duration_s, sample_count, max_slide_units, windows, total_windows, unsupported,
total_unsupported, truncated }`; totals stay complete when a list is cut. The
read is deterministic, preserves every annotation and contact point, and leaves
the document, revision and history unchanged.

## Slot blend modes

A slot may combine its source pixels with the framebuffer using `normal`
(legacy source-over, the default), `additive`, `multiply` or `screen`. The mode
is the schema field `Slot::blend_mode`; the schema omits `normal`, so a legacy
document keeps its exact RON and JSON bytes. Sampling carries the mode on each
resolved slot and drawable and omits it while it is `normal`; compositing the
pixels belongs to the renderer.

`animator_select` slot targets report the resolved mode as `blend_mode`
(`"normal"` when omitted), and `animator_sample` reports it on `slots` and
`drawables`. `animator_patch` accepts the same string on slot `create` and
`update` fields and writes it canonically: a non-default mode is stored,
`normal` removes the field again. Any other value is refused as
`invalid_value` before a revision is written, and the schema parser rejects it
in a whole-document replacement as well.

## Slot tint and color keys

A slot may carry a straight RGBA multiplier, `Slot::tint { r, g, b, a }`,
with every channel in `0..=1`; white with alpha 1 is the identity and is
stored by omission. `animator_patch` accepts `tint` on slot `create` and
`update`, and `null` or an identity white clears it. A tinted document is
upgraded to schema v7 by that patch in one revision. `animator_select` slot
targets report `tint` (`null` when absent) and clip targets report
`color_track_count`; `animator_sample` reports the evaluated multiplier on
`slots` and `drawables`, omitting it at the identity. Continuous keys are
authored through `animator_apply` with `set_slot_color_key` and
`remove_slot_color_key`; the last key removal prunes the track. Both commands
require schema v7 and upgrade an older document in the same revision. The
`animator_variants` slot comparison includes `tint`.

The optional dark end of the two-color palette map is authored on the same
surfaces. `animator_patch` accepts `dark_tint` on slot `create` and `update`
with the same closed channel shape as `tint`, and `null` clears it; a slot
target reports `dark_tint` (`null` when absent) and a clip target reports
`color_track_count` plus `dark_color_track_count`. `animator_sample` reports
the evaluated dark end on `slots` and `drawables` and omits it when the slot has
none. `animator_apply` accepts `set_slot_dark_tint { slot, dark_tint }` (with
`null` to clear), a `layer` of `light` or `dark` on `set_slot_color_key` and
`remove_slot_color_key`, `reset_slot_tint { slot }` to clear both ends and drop
every track of that slot in one undoable revision, and
`set_locked_color_keys { keys }` with `{ clip, slot, layer, time_s }` entries
that protect individual tint keys; the light and dark layers lock
independently. Any command that changes a locked tint key, including
`reset_slot_tint`, is refused as `invalid_argument` until the key is unlocked.
A patch that adds a dark end or a tint key upgrades the document to schema v7,
and a legacy document without either keeps its exact bytes.

## Keyed path position and spacing

A `bone_path` or `weighted_path` constraint places a chain at the constant arc
length `start + i * spacing`. A clip may key both values, and the sampler
interpolates them before it solves the path, so an open path still clamps and
a closed path still wraps the sampled distance. The format, validation and
sampling rules are specified in
[`../README.md#keyed-path-position-and-spacing-v8`](../README.md#keyed-path-position-and-spacing-v8).

`animator_apply` accepts the two closed commands with typed references, so no
dedicated tool is added and no legacy envelope changes:

- `set_path_key { clip, constraint, channel, time_s, value, interpolation? }`
  upserts one key in the `start` or `spacing` channel, creating the clip's
  path track for that constraint when absent. `interpolation` defaults to
  `linear`. A non-finite value, a `spacing` value at or below zero, a
  non-finite time and a constraint that is not a path constraint are
  `invalid_argument`; an unknown clip or constraint is `unknown_id`; a time
  outside the clip fails whole-document validation as `invalid_document`.
  Every refusal leaves the revision and the document untouched.
- `remove_path_key { clip, constraint, channel, time_s }` removes that key and
  prunes an empty channel and then the empty track. A missing track or key is
  `unknown_id`.

`set_path_key` requires schema v8 and upgrades an older document in the same
revision, so the keyed document keeps resolving after a reopen. `animator_select`
clip targets report `path_track_count`, the whole track is visible in an
`animator_inspect` snapshot under `clips[].path_tracks`, and a patch that would
leave a dangling, duplicate, empty or non-positive-spacing path track is
refused before it writes a revision.

## Keyed path knot and handle deformation

The same path track may carry sparse knot and handle keys. The format, the
topology binding and the sampling rules are specified in
[`../README.md#keyed-path-position-and-spacing-v8`](../README.md#keyed-path-position-and-spacing-v8)
and [`../crates/document/README.md`](../crates/document/README.md#keyed-path-knot-and-handle-deformation).
`animator_apply` accepts the two closed commands, and a `batch` of them with
placement keys is one revision and one undo step:

- `set_path_deform_key { clip, constraint, time_s, offsets, interpolation? }`
  upserts one key whose `offsets: [{ point, offset }]` list is sparse and is
  sorted by `point`. `point` indexes the authored path points in start,
  control and end order. `interpolation` defaults to `linear`. A non-finite
  offset, an out-of-range or repeated point, a non-finite time and a
  constraint that is not a path constraint are `invalid_argument`; a time
  outside the clip is `invalid_document`; a refusal writes no revision.
- `remove_path_deform_key { clip, constraint, time_s }` removes that key and
  prunes an empty `deform` block and then an empty track. Keyed `start` and
  `spacing` are untouched, so the three channels stay independent.

The first key binds the curve's authored points and wrap flag. An edit or a
constraint update that would change the curve while keys exist is refused
until the keys are removed, so a sparse index never points at a different
point. `animator_select` clip targets also report `path_tracks` rows
`{ constraint, start_key_times, spacing_key_times, deform }`, where `deform` is
`{ point_count, closed, keys: [{ time_s, offsets }] }` or `null`. The validator
refuses a deformation key outside the clip, out of order, naming a point
outside the curve, repeating a point, carrying a non-finite offset or bound to
a curve whose points or wrap flag changed.

## Symmetric pairs

Symmetric pairs declare that two existing objects mirror each other. The
format, typed `ObjectRef` references, validation and resolution order are
specified in [`../README.md#symmetric-pairs`](../README.md#symmetric-pairs);
the MCP and WASM surfaces expose the existing document commands and a bounded
read-only inspection without adding another tool or changing any legacy
envelope.

`animator_apply` accepts the two closed commands with typed references in
either order. `set_symmetric_pair` declares the pair, stores both ends in
`ObjectRef` order and keeps the pair list sorted; re-declaring the same pair in
either order succeeds without adding a second entry. An unknown end is
`unknown_id`; a self pair or an end already paired with another object is
`invalid_argument`, so an existing declaration is never silently replaced.
`remove_symmetric_pair` drops the pair joining the two objects in either order,
and removing an absent pair succeeds. Both commands are ordinary validated
store edits: a batch commits or rolls back atomically, undo/redo replay them as
one step, and writing a new object cannot leave a dangling pair because the
schema validator rejects it. A legacy document without pairs keeps its exact
RON and JSON bytes.

```json
{"base_revision": 2,
 "command": {"type": "set_symmetric_pair",
   "left": {"kind": "node", "node": "upper_arm.L"},
   "right": {"kind": "node", "node": "upper_arm.R"}}}
```

`animator_inspect { mode: "symmetry" }` reads the explicit pair list bounded by
an optional `limit` (default `64`, allowed `1..=256`), returning `pairs` in
document order with `total_pairs` and `truncated`:

```json
{"mode": "symmetry", "limit": 1}
```

returns

```json
{"ok": true, "revision": 2,
 "pairs": [{"left": {"kind": "node", "node": "upper_arm.L"},
            "right": {"kind": "node", "node": "upper_arm.R"}}],
 "total_pairs": 2, "truncated": true}
```

An optional `target` adds `target` and `resolution` to that envelope. The
caller may also supply `suffixes` (up to 32 `{ from, to }` objects accepted by
`infer_name_suffix_candidates`, for example `{"from": ".L", "to": ".R"}`) and
`candidates` (up to 256 explicit typed references). `resolution` is
`{ status, source, counterpart, candidates }`: an explicit pair always wins with
`status: "explicit"`, `source: "explicit"` and the paired `counterpart`;
otherwise the candidate references and suffix-inferred references form one
inferred pool filtered to objects that exist in the document and are not the
target, then sorted and deduplicated by `ObjectRef` order. One survivor is
`status: "inferred"` with `source: "inferred"` and that `counterpart`; two or
more are `status: "ambiguous"` with `source` and `counterpart` null and every
tied candidate in deterministic `candidates` order; none is
`status: "unpaired"` with empty `candidates` and null `source`/`counterpart`. A
candidate is never chosen silently. For example, with only `.L`/`.R` suffix
inference a single target resolves as:

```json
{"mode": "symmetry", "target": {"kind": "node", "node": "upper_arm.L"},
 "suffixes": [{"from": ".L", "to": ".R"}]}
```

returns `resolution: {"status": "inferred", "source": "inferred",
"counterpart": {"kind": "node", "node": "upper_arm.R"},
"candidates": []}`.

Supplying both the `.R` suffix result and another existing candidate produces
`status: "ambiguous"`, `counterpart: null` and candidates sorted by `ObjectRef`
order, regardless of request order. An unknown `target` fails with `unknown_id`
at the unchanged revision; malformed or unknown fields, missing suffix members
and unknown reference kinds are `parse_error`; `limit` outside `1..=256`, more
than 32 suffixes or more than 256 candidates are `invalid_argument`. Every
rejection and every read leaves the document, revision and both history stacks
untouched. In WASM the same inspection is `symmetry_json(request)`, with closed
request members and the same envelopes; pairing commands run through the
ordinary `apply_command_json` path.

## Rig summary inspection

`animator_inspect { mode: "rig" }` reads one unfamiliar rig without returning
the document body. The adapter reuses the existing schema and document
semantics: object annotation roles, explicit `symmetric_pairs`, maximal
root-to-leaf kinematic chains from parent references, authored contact and
support points, and the typed `ObjectRef` vocabulary for unknown nodes. Role
hints reuse the editor's own joint vocabulary from
`animator/editor/src/jointMap.ts` without writing it into the document, so no
new tool or document field is added, and the read never changes the document,
revision or history.

The request is closed to `{ mode: "rig", limit? }`; `limit` bounds each returned
list to `1..=256` entries and defaults to `64`. The reply carries every list
below, each sorted deterministically and each accompanied by its complete
total:

- `roles` is every role assignment from `annotations`, sorted by role label then
  `ObjectRef`; a target carrying several roles appears once under each role, and
  tags never create a role assignment. `total_roles` counts assignments.
- `symmetric_pairs` is the explicit pair list in document order.
  `total_symmetric_pairs` counts every pair.
- `chains` is the maximal root-to-leaf node-id chains in depth-first sibling
  order from the skeleton's `nodes` array, independent of node names or ids.
  `total_chains` counts every chain.
- `secondary_chains` is the subset of `chains` whose nodes carry no authored
  contact or support point, so follow-through appendages separate from the
  load-bearing limbs; a rig without contact points therefore reports every
  chain as secondary. `total_secondary_chains` counts them all.
- `contact_chains` has one entry per `contact_points` entry in document order:
  `{ point, node, kind, chain, depth }`, where `chain` is the unique structural
  root-to-node chain that carries the point and `depth` its length minus one.
  `total_contact_chains` counts every point. These are rig-structure chains, not
  clip time windows: the read never samples and never reads a clip. Temporal
  windows for one clip are a separate read, described under
  [Contact and support points over MCP](#contact-and-support-points-over-mcp).
- `role_hints` suggests `{ node, role, side, rank, basis, confidence }` for
  every skeleton node without an annotation role, in skeleton array order. The
  id is tried before the name (`basis: "id"` or `"name"`), and adjacent tokens
  before single tokens, matching the editor's joint mapping. `confidence` is
  fixed by that basis and pass: `1.0` id two-token, `0.9` id single token,
  `0.8` name two-token, `0.7` name single token. A hint never replaces an
  authored annotation. `total_role_hints` counts every hint.
- `ambiguous_role_hints` reports `{ node, candidates, basis }` for a node whose
  id or name fits two different roles at the strongest pass. The node is *not*
  also listed in `role_hints`, so no candidate is chosen silently.
  `total_ambiguous_role_hints` counts them.
- `unknown` is the `ObjectRef`s of skeleton nodes with no annotation role, in
  skeleton array order; a tag-only annotation does not classify a node. A node
  listed here that appears in neither hint list is unsupported, meaning its id
  and name say nothing the shared vocabulary knows. `total_unknown` counts
  every such node.

`truncated` is true when any of these lists was cut by `limit`. For example,
a rig with a two-role chest, a socket on `upper_arm.L`, one clip role and two
pairs returns:

```json
{"mode": "rig", "limit": 2}
```

```json
{"ok": true, "revision": 0,
 "roles": [
   {"role": "loop", "target": {"kind": "clip", "clip": "wave"}},
   {"role": "root_motion", "target": {"kind": "node", "node": "chest"}}],
 "total_roles": 4,
 "symmetric_pairs": [
   {"left": {"kind": "node", "node": "upper_arm.L"},
    "right": {"kind": "node", "node": "upper_arm.R"}},
   {"left": {"kind": "node", "node": "forearm.L"},
    "right": {"kind": "node", "node": "forearm.R"}}],
 "total_symmetric_pairs": 2,
 "chains": [["root", "pelvis", "chest", "head"],
            ["root", "pelvis", "chest", "upper_arm.L", "forearm.L"]],
 "total_chains": 5,
 "secondary_chains": [["root", "pelvis", "chest", "head"],
                      ["root", "pelvis", "chest", "upper_arm.L", "forearm.L"]],
 "total_secondary_chains": 5,
 "contact_chains": [],
 "total_contact_chains": 0,
 "role_hints": [
   {"node": {"kind": "node", "node": "root"}, "role": "root", "side": null,
    "rank": 0, "basis": "id", "confidence": 0.9},
   {"node": {"kind": "node", "node": "pelvis"}, "role": "torso", "side": null,
    "rank": 0, "basis": "id", "confidence": 0.9}],
 "total_role_hints": 10,
 "ambiguous_role_hints": [],
 "total_ambiguous_role_hints": 0,
 "unknown": [{"kind": "node", "node": "root"},
             {"kind": "node", "node": "pelvis"}],
 "total_unknown": 10,
 "truncated": true}
```

An empty or partial rig simply returns empty `roles`, `symmetric_pairs` or
`unknown` lists as applicable; an unnamed branching skeleton still enumerates
chains from its parent links and its hints from the ids alone. Unknown request
fields, cross-mode fields,
non-integer or out-of-range `limit` values and extra members fail as
`parse_error` or `invalid_argument` without writing. In WASM the same
inspection is `rig_summary_json(request)` with the same closed request and
envelope.

## Object annotations

An annotation attaches caller-owned `roles` and `tags` to one existing project
object. The document format, label grammar, canonical ordering and validation
rules are specified in
[`../README.md#object-annotations`](../README.md#object-annotations); the MCP
surface only exposes them through the two existing target tools, so no tool
name, argument envelope or protocol revision changes.

`animator_patch` accepts two atomic operations next to the structural ones.
`set_annotation` replaces the target's roles and tags; an empty pair removes the
entry. `remove_annotation` drops the entry and leaves the object untouched. The
target is addressed by `kind` and stable `id`, plus `clip` for an event, and
`kind` is one of the eleven closed object kinds:

```json
{
  "base_revision": 4,
  "operations": [
    { "op": "set_annotation", "target": { "kind": "node", "id": "chest" },
      "roles": ["socket"], "tags": ["upper_body"] },
    { "op": "set_annotation", "target": { "kind": "event", "clip": "walk", "id": "footstep" },
      "roles": ["contact"] },
    { "op": "remove_annotation", "target": { "kind": "texture", "id": "atlas" } }
  ]
}
```

A target that does not resolve is `dangling_reference`, an unknown kind is
`unknown_kind`, an event without `clip` is `invalid_argument`, `clip` on any
other kind is `unknown_field`, and a label outside the 1..=64 byte grammar or a
repeated label is `invalid_value`; none of them writes a revision. The whole
operation list is still one `replace_document`, so a mix of annotation and
structural edits commits or rolls back together. Deleting an annotated object
in the same patch drops its annotation, which keeps the resulting document
valid and matches the store, where deleting an object drops its annotation in
the same revision. The document stores one entry per target in canonical
`ObjectRef` order and omits `annotations` while it is empty, so a legacy
document keeps its exact bytes.

`animator_select` reads annotations as one bounded page. Request
`kinds: ["annotation"]` and optionally narrow by `role`, `tag`, `ids` or
`limit`; the reply uses the same `counts`, `returned` and `truncated` fields as
every other target page, and each entry carries the flat `target` an annotation
operation accepts plus the stored `roles` and `tags`:

```json
{ "kinds": ["annotation"], "role": "socket", "limit": 32 }
```

```json
{ "ok": true, "kinds": ["annotation"], "counts": { "annotation": 2 },
  "returned": 2, "truncated": false, "targets": [
    { "kind": "annotation", "id": "chest",
      "target": { "kind": "node", "id": "chest", "clip": null },
      "roles": ["socket"], "tags": ["upper_body"] } ] }
```

`role` and `tag` are only valid together with the `annotation` kind; a page
never materializes the whole list beyond `limit`. Filtering happens before the
page is cut, so a filtered traversal uses the same `next_cursor` and
`stale_cursor` rules as every other target page: pass the cursor back with the
same `role`, `tag` and revision to read the rest. The same annotations are
visible in the `animator_inspect` snapshot, which is the canonical whole
document, and the whole-document parser still rejects a dangling or duplicate
annotation on `animator_open` and on a raw `replace_document`.

## Multiple node pose targets

Posing several nodes in one undoable edit needs no new command or tool. Send one
`animator_patch` whose `operations` list contains one `update` with `kind: "node"`
per target, each with a complete `local` transform (and optionally `rest`). The
composed patch commits the whole list as one `replace_document` at the caller's
`base_revision`, so all targets apply together and one `animator_undo` restores
them; a stale revision or an invalid later target writes nothing and leaves the
document and history unchanged. `animator_select` node targets carry `local` and
`rest`, so the same two additive tools read and write multi-node poses in both
standalone and bridged sessions. The request shape and refusal rules are in
[tests/targets.md](tests/targets.md#patchtargets).

## Mirroring a pose

Mirroring a pose needs no new command or tool: it swaps the authored `local`
transforms of the document's explicit symmetric pairs. Read the pairs with
`animator_inspect { mode: "symmetry" }`, read their current node targets with
one `animator_select` page, and send one `animator_patch` whose `operations`
hold two `update` node operations per pair, each carrying its counterpart's
complete `local`:

```json
{ "base_revision": 4, "operations": [
  { "op": "update", "kind": "node", "id": "upper_arm.L",
    "fields": { "local": { "translation": { "x": 47, "y": 60 },
      "rotation_rad": 0.8552113334772214, "scale": { "x": 1, "y": 1 } } } },
  { "op": "update", "kind": "node", "id": "upper_arm.R",
    "fields": { "local": { "translation": { "x": -47, "y": 60 },
      "rotation_rad": -0.47123889803846897, "scale": { "x": 1, "y": 1 } } } } ] }
```

The whole list commits as one `replace_document` at the caller's
`base_revision`, so both ends swap in one revision and one `animator_undo`
restores both. Only nodes named by an explicit node pair are written: a node
that is unpaired, or whose pair joins a non-node object, keeps its authored
`local` and `rest`. Pairs carry no axis, sign or weight, so the operation
exchanges the two authored transforms instead of reflecting rotation or
translation across a mirror plane; `rest` is bind data and is left untouched.
The swap is its own inverse, so sending the same patch again restores the
original document exactly. A stale revision (`revision_conflict`), an unknown
id (`not_found`) or a malformed transform (`invalid_value`) refuses the whole
patch, writes no revision and creates no history entry. The read and the write
are two calls, so send the patch with the revision the read reported: the
composed tool queue serializes each call, and any write in between makes the
patch stale and it is refused without changing the document.

## Skeleton construction from anchors and links
`animator_patch` also accepts one `build_skeleton` operation that constructs
skeleton nodes from explicit rest-space anchors and parent/child links. It needs
no image, attachment geometry or recognition result, adds no tool name, and
compiles to ordinary node `create` operations before the patch is submitted as
one `replace_document` in either standalone or bridge mode.
```json
{
  "base_revision": 2,
  "operations": [{
    "op": "build_skeleton",
    "anchors": [
      { "id": "torso", "x": 2, "y": 0 },
      { "id": "arm_a", "x": 6, "y": 0 },
      { "id": "leg_a", "x": 2, "y": 4 }
    ],
    "links": [
      { "parent": "root", "child": "torso" },
      { "parent": "torso", "child": "arm_a" },
      { "parent": "torso", "child": "leg_a" }
    ]
  }]
}
```
`anchors` holds at most 256 `{id, x, y}` records and `links` at most 256
`{parent, child}` records; every field is closed. Each anchor creates one new
node with that id and name at its explicit document-space rest coordinate.
`parent` may name another anchor or an existing skeleton node, so a new branch
joins the existing root; `child` must name a new anchor. Parents may branch to
many children, but each anchor has at most one parent link. Nodes are emitted
parent before child, keep their rest transform as `local`, inherit the parent
rest linear part with local rotation `0` and scale `1`, and take the positive
Euclidean link distance as `length` (`null` for zero distance and roots).
A missing endpoint is `dangling_reference`; a child that names an existing node
is `invalid_argument`; a duplicate anchor id or collision is `duplicate_id`; a
self link, second parent link, cycle, empty anchor list or a result other than
exactly one skeleton root is `invalid_value`; unknown keys are `unknown_field`.
The annotation is compiled and validated before any operation runs, and the
whole list still commits or rolls back as one revision and one undo step. A
stale `base_revision` is refused before any write, as with every patch. The
full shapes, examples and error list are in [tests/targets.md](tests/targets.md).

## Mesh weight commands

Six `Command` variants edit the bone influences and the persistent lock set of
one existing mesh attachment through the same `animator_apply` route as every
other command. Fields, selection rules, lock semantics and errors are specified
in
[`../crates/document/README.md#mesh-weight-editing`](../crates/document/README.md#mesh-weight-editing).
Each call stages one document clone, commits one revision and one undo state,
and a rejected call leaves document, revision and history untouched; a `batch`
of them is still one revision.

| `type` | fields |
| --- | --- |
| `set_mesh_vertex_weights` | `slot`, `attachment`, `vertices`, `bone_influences` |
| `assign_automatic_mesh_weights` | `slot`, `attachment`, `chain`, `vertices`, `locks` |
| `normalize_mesh_weights` | `slot`, `attachment`, `vertices`, `locks` |
| `smooth_mesh_weights` | `slot`, `attachment`, `vertices`, `locks`, `iterations` (`0..=4294967295`, the Rust `u32`), `strength` (`0..=1`), `prune_threshold` (`0..=1`) |
| `prune_mesh_weights` | `slot`, `attachment`, `vertices`, `locks`, `threshold` (`0..=1`) |
| `set_mesh_weight_locks` | `slot`, `attachment`, `locks?` (defaults to `[]`, which unlocks the mesh) |

Shapes beyond a bounded list stay the document crate's job, while the schema
states what is already known: `vertices` is non-empty, distinct and inside the
`u16` index space `0..=65535`; `bone_influences` holds at least one row and each
row's `weights` is non-empty; every list is bounded at `maxItems: 65536`
(`MAX_MESH_VERTICES`). The advertised schema closes every variant and leaves
weight ranges, per-vertex sums, parallel-row lengths, lock conflicts and vertex
ordering to Rust. One request therefore cannot ask the server to scan an
unbounded target list, and the mesh weight payload is never walked by the Node
layer.

- `vertices` selects mesh vertex indices; every other vertex keeps its stored
  values bit for bit.
- `bone_influences` rows are parallel to `vertices`, not to the whole mesh: one
  row per supplied bone with its weights for that selection.
- `locks` is parallel to the mesh's current influence rows and to `vertices`.
  `true` pins that weight for `normalize_mesh_weights`,
  `smooth_mesh_weights` and `prune_mesh_weights`, so `mesh_locks` is a matrix of
  booleans; for `assign_automatic_mesh_weights` the locks (`mesh_optional_locks`)
  are parallel to `chain` and `vertices`, where a number in `0..=1` pins that
  exact weight and `null` lets geometry assign it, matching the Rust
  `Vec<Vec<Option<f64>>>` field.
- `set_mesh_weight_locks` replaces the complete persistent set stored as
  `bone_weight_locks` on the attachment: `[{ "bone": <node id>, "vertices":
  [<index>...] }]`, keyed by bone identity. Every mesh weight command combines
  those persistent locks with its per-call locks, so a locked cell stays
  bit-exact and a disagreeing `Some(weight)` is rejected atomically.

```json
{"base_revision": 4, "command": {"type": "normalize_mesh_weights", "slot": "body", "attachment": "body_mesh", "vertices": [0, 1, 2], "locks": [[true, false], [false, false], [true, false]]}}
```

That request shape is advertised and covered by the Rust command tests and the
standalone MCP suite in `tests/standalone-mesh-weights.mjs`. The committed
WebAssembly package is rebuilt through
[`../crates/wasm/build.sh`](../crates/wasm/build.sh), which is the only step
needed to serve new document variants from the standalone MCP process, since
the adapter already forwards whole command JSON to the document store.


## Bounded clip pages and the authorized layer scope

`document.clip_notes` is commentary anchored to one clip and
`document.clips[].transform_tracks` holds its keys; neither read changes a
pose, key or event. Two additive behaviours sit above the document owner in
[`scope.mjs`](scope.mjs) and work the same way in both modes.

### Reading a clip's notes

`animator_inspect { mode: "clip_notes", clip?, cursor?, limit? }` returns
`{ ok, revision, clip, total, returned, truncated, next_cursor, notes }`, where
each note is `{ index, time_s, text }` and `index` is its position in that
clip's own filtered list. Fields from another inspect mode are refused.

- `clip` defaults to the authorized layer clip (below). Without either an
  explicit clip or a scope the call is `invalid_argument`.
- `limit` is `1..=256` and defaults to `32`, matching the advertised schema.
  A page is also narrowed until the serialized notes fit 64 KiB, so a full
  `limit` of long notes returns fewer entries. A note is never split; one note
  larger than the budget is returned alone.
- `next_cursor` is opaque and names the last returned index with the clip and
  revision it was read at. Pass it back with the same `clip` and `limit`; an
  unknown clip is `unknown_clip`, a malformed or cross-clip token
  `invalid_cursor`, and a token from another revision `stale_cursor`.
- A note that does not belong to `clip` is never in the page, so reading is
  bounded by one clip rather than the whole commentary list.

### Reading a clip's transform keys

`animator_inspect { mode: "clip_keys", clip?, node?, channels?, cursor?, limit? }`
returns `{ ok, revision, clip, duration_s, total, returned, truncated,
next_cursor, channels, keys }`. It is the bounded replacement for the
document-sized `mode: "snapshot"` read: a caller sees the keys of one clip
without the rest of the document.

- Keys are enumerated in a fixed order — `transform_tracks` in document order,
  then `translation`, `rotation`, `scale` and `shear`, then the stored time
  order — so `index` and a cursor address the same key across calls.
- Each entry is `{ index, node, channel, time_s, value, interpolation, locked }`.
  `value` is `{ x, y }` for the two-dimensional channels and a number for
  `rotation` and `shear`. `locked` is true when a bone, track, key or time-range
  lock covers that key, so a caller knows which listed keys an edit cannot
  move before it proposes one.
- `channels` narrows the page to one or more of the four transform channels;
  `node` narrows it to one skeleton node and an unknown id is `unknown_node`.
- `channels` in the reply summarises each listed channel with `key_count`,
  `first_time_s`, `last_time_s` and `locked_key_count`, so the affected range of
  a clip is readable without paging its keys.
- `limit` is `1..=128` and defaults to `32`; a page is also narrowed until the
  serialized keys fit 16 KiB, and a key is never split.
- `clip` defaults to the authorized layer clip (below). The cursor works like
  the note cursor: `invalid_cursor` for a malformed or cross-clip token,
  `stale_cursor` for a token from another revision or one past the current key
  list because the traversal has to restart.

### Editing only on the authorized layer

The typed selected edit is the only scope-authorized write:

```json
{"base_revision": 4, "command": {"type": "apply_proposed_edits",
  "edits": [{"kind": "set", "clip": "wave", "node": "root",
             "channel": "rotation", "time_s": 0.5, "value": 0.1}],
  "selections": [{"clip": "wave", "node": "root",
                  "channels": ["rotation"], "start_s": 0, "end_s": 1}]}}
```

`edits` is bounded at 512 entries and `selections` at 128; the advertised
schema closes every field, and the document crate keeps interval, channel and
lock semantics. The gate resolves the authorized layer itself and refuses
before the store is touched, so a rejection changes neither document, revision
nor history:

- bridge mode reads `animator_view` and uses the clip the editor has selected
  (its animation layer), then reads the clip's mask from the document
  snapshot. A caller-supplied `clip` inside the command never authorizes
  itself.
- standalone stdio has no editor selection, so the host launcher sets
  `AVENGINE_ANIMATOR_MCP_SCOPE_CLIP` to the layer's source clip. Without it a
  scoped edit is refused with `scope_unavailable`.
- Every edit and every selection must name the scope clip, and every named
  node must be admitted by the clip mask (`nodes.includes(node) !=
  mask.invert`), matching the sampler and the mixer's clip-mask semantics.
  A different clip or node is `out_of_scope` with `path`, `expected` and
  `actual`.
- A scope clip the document no longer holds, or one whose mask is missing, is
  `stale_scope`.
- An `apply_proposed_edits` command may not share a `commands` batch with any
  other command: `mixed_batch`, because one authorization cannot cover a
  second independently addressed write. The batch is refused whole.
- A committed selected edit is one revision and one undo step, and the store's
  bone, track, key and time-range locks still apply inside the authorized
  layer (a locked target is refused as before).

#### Strict scoped editing

Strict scoped editing is the host's explicit opt-in, set with
`AVENGINE_ANIMATOR_MCP_SCOPED_EDITING=1` (`true` also works) on the server
process. It closes the direct-write limit: only the typed selected edit may
change the document. Every other write is refused with `unscoped_write` (or
`mixed_batch` for a batch) before the store is touched, so a refusal changes
neither document, revision nor history:

- `animator_apply` accepts exactly one `apply_proposed_edits` command. A direct
  command such as `set_keyframe`, a `replace_document` replacement, a batch of
  more than one command and a command mixed with a selected edit are refused.
- `animator_undo`, `animator_redo`, `animator_checkpoint` (including every
  restore), `animator_patch`, `animator_reach`, `animator_generate`,
  `animator_variants`, `animator_motion_library` and `animator_library` are
  refused as a whole. `animator_motion_library` writes snapshot files and
  inserts a reused clip, so the same name-based rule refuses its read-only
  `list` and `read` actions too.
  `animator_view` is refused because it can move the editor selection that
  authorizes the scope, so the caller cannot widen it. The gate is name-based,
  so `animator_motion` is refused as a whole with its read-only `catalogue` and
  `preview` operations too: use `animator_inspect` and `animator_select` for
  reads.
- `animator_project` keeps `context` available because it only reports the
  configured root and the open file, and refuses `save` with `unscoped_write`
  before the file is touched. A second `open` that would replace the loaded
  document is refused by the gate below; only the first load into an empty
  store passes.
- `animator_assets` keeps `list` available because it only reads headers, and
  refuses `bind`, `replace`, `unbind` and `convert` with `unscoped_write`
  before any file byte, declaration or revision changes. A byte replacement
  writes no document, so it needs this check in the asset owner itself.
- Reads stay available: `animator_inspect` (including `clip_notes`),
  `animator_select`, `animator_sample`, `animator_analyze`, `animator_export`,
  `animator_preview`, `animator_native_preview`, `animator_storyboard`,
  `animator_compare`, `animator_screenshot` and `animator_export_video`.
- A clip that the editor's mixer stack lists in several layers is still
  authorized by the selected clip and that clip's own document mask. The stack's
  layer masks are editor-local and can neither widen nor replace it.
- Strict refusals are reported before any snapshot, so they carry no
  `revision`; an accepted selected edit still commits one revision and one undo
  step, and the store's locks apply inside the authorized layer.

Without the variable, the previous behaviour is unchanged and the documented
scope limits apply.

Scope limits without strict mode, as verified by `tests/standalone-scope-notes.mjs`
and `tests/scope.test.mjs`:

- Only `apply_proposed_edits` is scope-checked. Direct commands such as
  `set_keyframe`, `replace_document`, the mesh weight family and `batch`
  containing them stay available and rely on the revision check, schema
  validation and authoring locks. An agent that must stay inside one layer
  should use the selected-edit command.
- The authorization is the editor's selected clip, not the mixer's weight or
  mode. The mixer stack is editor-local `localStorage`, so a stack that points
  several layers at the same clip is not visible over the bridge; the
  selection is the single trusted scope and the caller cannot widen it.
- There is no per-note edit command. The editor writes notes through
  `replace_document`, which remains a full-document write outside the scope
  gate.
- A refusal raised before any snapshot (an unknown argument or a mixed batch)
  reports no `revision`; refusals taken after the read report the unchanged
  revision.

## Reading targets in pages

`animator_select` lists targets in the requested kind order and each kind's
document order. When `limit` (`1..=512`, default `64`) or the serialized page
budget (`MAX_TARGET_PAGE_BYTES`, 64 KiB of `targets`) cuts the list, the reply
sets `truncated: true` and returns an opaque string `next_cursor`; pass it back
with the same `kinds` and the same `base_revision` to continue. Do not construct
or edit a cursor. A malformed token, or one for a kind that was not requested,
is `invalid_cursor`; a cursor read at another revision, or one naming a target
that no longer exists, is `stale_cursor` — restart from the first page instead
of trusting a shifted offset. A page never splits a target: one target larger
than the byte budget is returned alone.

```json
{"kinds": ["node"], "limit": 64, "base_revision": 4}
-> {"ok": true, "revision": 4, "returned": 64, "truncated": true,
    "next_cursor": "WyIxIiw0LCJub2RlIiwiYm9uZV82MyJd", "targets": [...]}

{"kinds": ["node"], "limit": 64, "base_revision": 4,
 "cursor": "WyIxIiw0LCJub2RlIiwiYm9uZV82MyJd"}
```

Measured on a synthetic 6000-node rig at `limit: 512`: 27 pages, 65061 average
reply bytes, every node returned once. A 1200-node rig takes 6 pages at 57825
average reply bytes; a full page carries 229 node targets.

## Reading weights and locks

`animator_select` doubles as the bounded reader for both command families. Any
query naming `slot`, `attachment`, `vertices` or an integer `cursor` is a mesh
weight page instead of a target list, and the store is only read:

| field | meaning |
| --- | --- |
| `attachment` | required attachment id; a `mesh` or a `linked_mesh` |
| `slot` | optional owning slot group; a mismatch is `not_found` |
| `vertices` | optional ascending vertex filter, at most `512` indices |
| `cursor` | optional inclusive lower bound of a continuation page |
| `limit` | vertices per page, `1..=512` (default `64`) |
| `base_revision` | optional; a stale value is `revision_conflict` without a read result |

```json
{"ok": true, "revision": 1, "kinds": [], "counts": {}, "returned": 2, "truncated": true,
 "targets": [],
 "mesh": {"slot": "body", "attachment": "body_link", "linked": true, "source": "body_mesh",
          "vertex_count": 4, "bone_count": 2, "locked_cell_count": 2,
          "vertices": [{"index": 0, "weights": [{"bone": "root", "weight": 1, "locked": false}, {"bone": "child", "weight": 0, "locked": false}]},
                       {"index": 1, "weights": [{"bone": "root", "weight": 1, "locked": false}, {"bone": "child", "weight": 0, "locked": false}]}],
          "next_cursor": 2}}
```

A page is narrowed until `vertices * bones` fits `8192` cells
(`MAX_MESH_BONE_CELLS`), so a large influence count returns more pages rather
than one unbounded reply; `truncated` and `next_cursor` describe the rest. A
concrete mesh reports `linked: false` and `source: null`. A `linked_mesh` reports
`linked: true` and the id of the canonical `source` attachment it shares,
because geometry, influences and locks live there; the link's own id stays in
`attachment`. A link that does not resolve one hop — a missing source, a link to
a link, or a source in another slot — is `dangling_reference` with the offending
id, so a broken document never reads as zeroed weights. Anything that is
neither a mesh nor a link is `invalid_value`.

## Linked mesh commands

Two `Command` variants share one concrete mesh's geometry across skins without
duplicating vertices, UVs, triangles or bone weights. Fields, validation and
sample-time resolution are specified in
[`../crates/schema/src/document.rs`](../crates/schema/src/document.rs) and
[`../crates/document/README.md`](../crates/document/README.md); like every other
command they commit one revision and one undo state through `animator_apply`.

| `type` | fields |
| --- | --- |
| `create_linked_mesh_attachment` | `source`, `skin`, `id`, `asset`, `name?` (defaults to `""`), `region?` (`[x, y, width, height]` pixels, four `u16`), `pivot?` (defaults to the source pivot) |
| `detach_linked_mesh_attachment` | `slot`, `attachment` |

- `create_linked_mesh_attachment` inserts a `linked_mesh` attachment in `skin`
  for the slot that owns the concrete mesh `source`. The link stores only its
  own `id`, `name`, `pivot`, `asset` and `region`; geometry, UVs, triangles,
  bone influences, weight locks and pose corrective shapes stay on `source`
  and are resolved one hop at sample time. `skin` may be any skin that references the source's slot,
  including the skin that owns the source; a skin with no entry for that slot
  gets an empty group first. A link needs schema v3, so a v1 or v2 document is
  upgraded in the same revision, and undo restores the previous version.
- `detach_linked_mesh_attachment` replaces one link owned by `slot` with an
  independent concrete mesh that copies the source's current vertices, UVs,
  triangles, influences, locks and corrective shapes. The attachment keeps its own id, name,
  pivot, asset and region, so nothing on screen moves at the moment of
  detaching; later source edits no longer reach it.

```json
{"base_revision": 0, "command": {"type": "create_linked_mesh_attachment", "source": "body_mesh", "skin": "alt", "id": "body_link", "name": "Body Link", "asset": "hero_body_alt", "region": [4, 8, 16, 16]}}
{"base_revision": 1, "command": {"type": "detach_linked_mesh_attachment", "slot": "body", "attachment": "body_link"}}
```

The advertised schemas close both variants: the optional pivot is a
`{ offset, rotation_rad }` object, and `region` is exactly four integers in
`0..=65535`. Unknown ids are `unknown_id`, a duplicate attachment id and a
non-mesh source are `invalid_argument`, and a stale `base_revision` is
`stale_revision` with `expected` and `actual`; every failure leaves the
document, revision and history untouched.

## Mesh deformation key commands

Three `Command` variants author sparse mesh deformation keys on a clip through
the same `animator_apply` route. A track is keyed by the document-unique mesh
attachment id, so the field is `attachment` and no slot is named; the owning
slot is resolved at sample time. Fields, merge rules, geometry binding and
errors are specified in
[`../crates/document/README.md#sparse-mesh-deformation-keys`](../crates/document/README.md#sparse-mesh-deformation-keys).
A track is keyed by the canonical concrete `mesh`, so one authored track deforms
its source and every `linked_mesh` that resolves it; addressing a link is
`invalid_argument` and names the source to key, and a detached link is a
concrete mesh that can own an independent track.
Each call stages one document clone, commits one revision and one undo state,
and a rejected call leaves document, revision and history untouched.

| `type` | fields |
| --- | --- |
| `set_mesh_deform_key` | `clip`, `attachment`, `time_s`, `offsets?`, `interpolation?` |
| `move_mesh_deform_key` | `clip`, `attachment`, `from_time_s`, `to_time_s` |
| `remove_mesh_deform_key` | `clip`, `attachment`, `time_s` |

`offsets` is a bounded sparse list of `{ vertex, offset }` entries, where
`vertex` is a `u16` index and `offset` is a `vec2` in attachment-local rig units,
advertised through `#/$defs/offset` with `maxItems: 65536`. The first write for
an attachment creates the clip's track and captures its geometry binding from
the current mesh, so later validation rejects a replaced or retriangulated mesh
instead of reinterpreting offsets. Mesh deformation tracks require schema v2, so
a v1 document is upgraded in the same revision.

- `set_mesh_deform_key` merges only the supplied vertices into the key at the
exact time: every other authored offset in that key, every other key and every
authored easing is preserved. A zero offset removes that vertex's sparse entry;
an absent vertex is the same authored state as a zero offset, so no zero is
stored.
- An empty `offsets` list at an existing time therefore changes nothing and
cannot erase previously keyed unselected offsets. At a new time it creates a
valid all-zero key, never an empty track.
- `move_mesh_deform_key` preserves offsets and easing and rejects an occupied
target time with `invalid_argument`; moving to the same time is a no-op.
- `remove_mesh_deform_key` prunes the whole track once its last key is gone,
because the schema rejects empty tracks; the next write creates a fresh track
and geometry binding. A missing key or track is `unknown_id`.

```json
{"base_revision": 0, "commands": [{"type": "set_mesh_deform_key", "clip": "wave", "attachment": "orbit.thigh.L", "time_s": 0.0, "offsets": [{"vertex": 1, "offset": {"x": 0.5, "y": 1.0}}], "interpolation": {"mode": "stepped"}}, {"type": "set_mesh_deform_key", "clip": "wave", "attachment": "orbit.thigh.L", "time_s": 1.0, "offsets": []}]}
```

[`tests/standalone-mesh-deform.mjs`](tests/standalone-mesh-deform.mjs) replays
this surface end to end against the committed WebAssembly package: batch apply as
one revision, later-command rollback, preservation of unselected offsets, the
all-zero versus explicit-zero cases, stale revisions, move/remove, undo/redo and
the serialized key order. It also covers sparse track remapping after a vertex
move, insert or removal, which rewrites the recorded rest geometry and the keyed
offsets in the same revision.

## Mesh vertex commands

Three more `Command` variants edit the rest geometry of one existing mesh
attachment through the same `animator_apply` route. Fields, topology rules,
deform-track updates, lock behavior and errors are specified in
[`../crates/document/README.md#mesh-vertex-editing`](../crates/document/README.md#mesh-vertex-editing).
Each call stages one document clone, commits one revision and one undo state,
and a rejected call leaves document, revision and history untouched; a `batch`
of them is still one revision. A direct edit on a `linked_mesh` is
`invalid_argument` and names the concrete `source` to edit, while an edit on the
source is visible to every link that resolves it.

| `type` | fields |
| --- | --- |
| `move_mesh_vertex` | `slot`, `attachment`, `vertex` (`0..=65535`), `position` (`vec2`) |
| `insert_mesh_vertex` | `slot`, `attachment`, `triangle` (`0..=4294967295`), `position` (`vec2`) |
| `remove_mesh_vertex` | `slot`, `attachment`, `vertex` (`0..=65535`) |

`vertex` stays inside the `u16` mesh index space and `triangle` inside the
`u32` index space; `position` is the shared `vec2` shape in attachment-local rig
units. The advertised schema closes every variant and leaves finiteness, open
triangle containment, positive winding, ring topology and lock conflicts to
Rust. Every bound `mesh_deform_tracks` entry is rewritten in the same revision,
so sampled deformation geometry stays valid through a move, insert or removal;
a lock keeps rejecting removal of the vertex it pins.

```json
{"base_revision": 6, "command": {"type": "move_mesh_vertex", "slot": "body", "attachment": "body_mesh", "vertex": 4, "position": {"x": 1.25, "y": 1.0}}}
```

`tests/standalone-mesh-vertices.mjs` replays move, insert and removal against
the committed WebAssembly package, including a stale revision, undo and redo.

## Mesh diagonal flips

One more `Command` variant flips an interior mesh diagonal through the same
`animator_apply` route. The quad rules, the rewritten binding and every error
are specified in
[`../crates/document/README.md#mesh-vertex-and-diagonal-editing`](../crates/document/README.md#mesh-vertex-and-diagonal-editing).

| `type` | fields |
| --- | --- |
| `flip_mesh_diagonal` | `slot`, `attachment`, `edge` (exactly two `u16` vertex indices) |

`edge` names the two endpoints of an existing interior edge shared by exactly
two oppositely wound triangles. The advertised schema closes the variant and
bounds both endpoints inside the `u16` mesh index space; the exactly-two
cardinality, boundary and non-manifold edges, inconsistent winding,
degenerate or non-convex quads, a new diagonal that crosses another mesh edge
and one that already exists elsewhere stay with Rust. A rejected flip leaves
document, revision and history untouched. An accepted flip replaces the two
triangles in place, keeps `vertices`, `uvs`, weights and locks, and rewrites
the recorded triangles of every bound `mesh_deform_tracks` binding while
leaving each sparse offset and key exactly where it was.

```json
{"base_revision": 6, "command": {"type": "flip_mesh_diagonal", "slot": "body", "attachment": "body_mesh", "edge": [3, 7]}}
```

`tests/standalone-mesh-diagonal.mjs` flips a grid diagonal and an independent
quad against the committed WebAssembly package, checks the preserved uvs,
weights, locks and sparse offsets, proves a rejected intersecting flip spends
no revision and pushes no undo state, and covers stale revisions, malformed
edges and undo/redo.

## Pose corrective shape commands

Two more `Command` variants author pose-driven corrective shapes on one mesh
attachment through the same `animator_apply` route. The blend arc, the sparse
offset encoding, the additive composition with keyed deformation and every
error are specified in
[`../crates/schema/src/document.rs`](../crates/schema/src/document.rs) and
[`../crates/document/README.md#pose-corrective-shapes`](../crates/document/README.md#pose-corrective-shapes).

| `type` | fields |
| --- | --- |
| `set_mesh_corrective_shape` | `attachment`, `shape` (`#/$defs/corrective_shape`) |
| `remove_mesh_corrective_shape` | `attachment`, `shape` (corrective shape id) |

A corrective is addressed by attachment and by its own id, so these commands
never name a slot or a clip: a driver reads the sampled local rotation of its
skeleton node, not a key, and the same mesh is corrected for every slot that
draws it. The advertised schema closes both variants and the nested
`corrective_shape` payload, bounds `from_deg` and `to_deg` to `-180..=180`
degrees and reuses the shared `#/$defs/offset` entry with `maxItems: 65536` for
the sparse list. The identifier grammar, a driver node missing from the
skeleton, a zero-span arc, out-of-range, duplicated, unsorted or non-finite
offsets, and non-mesh attachments stay with Rust. A present `shape.id` replaces
exactly that shape in place and keeps its blend position, so a blend order set
by earlier writes survives a later edit and every other shape stays untouched.

A corrective set belongs to the canonical concrete mesh, exactly like a
deformation track: a `linked_mesh` applies the source set once per draw and
stores none of its own, addressing a link here is `invalid_argument`, and
`detach_linked_mesh_attachment` copies the set into the new independent mesh so
the detached copy keeps its correction while later source edits no longer reach
it.

```json
{"base_revision": 4, "command": {"type": "set_mesh_corrective_shape", "attachment": "orbit.thigh.L", "shape": {"id": "knee.fold", "name": "Knee Fold", "driver": "thigh.L", "from_deg": -90, "to_deg": 0, "offsets": [{"vertex": 4, "offset": {"x": 0, "y": 0.5}}]}}}
```

`tests/standalone-mesh-correctives.mjs` creates and updates a shape against the
committed WebAssembly package, proves the shipped sampling path displaces only
the corrected vertex and does so linearly in the authored offset while a shape
at the start of its arc is bit-identical to no shape, removes one shape while a
missing one is `unknown_id`, rejects every invalid shape, arc and attachment
without spending a revision, and covers a stale revision, undo/redo, the
interpolated corrective offset a vertex insert appends, the index remap a vertex
removal applies and the rejection of removing a corrected vertex.

## Motion corrections

Three `Command` variants apply the shared runtime's deterministic transform-key
corrections through the same `animator_apply` route as every other command.
Fields, defaults, validation and error codes are specified in
[`../crates/document/README.md#motion-corrections`](../crates/document/README.md#motion-corrections).

| `type` | fields | metrics |
| --- | --- | --- |
| `filter_clip_motion` | `clip`, `passes?`, `strength?` (`0..=1`), `tolerance?`, `anchor_times?` | `filtered_keys` |
| `simplify_clip_motion` | `clip`, `tolerance?`, `samples_per_span?` (`1..=256`) | `keys_before`, `keys_after`, `removed_keys`, `max_error` |
| `repair_clip_loop_seam` | `clip` | `repaired_keys` |
| `correct_contact_drift` | `clip`, `skin`, `point?` or `node?`, `start_s`, `end_s`, `pose?`, `target?` | `point?`, `node`, `before_drift_units`, `after_drift_units`, `keys_written` |

The commands reuse `filter_clip_motion`, `simplify_clip_motion` and
`repair_clip_loop_seam` from the Rust runtime; no correction logic is duplicated
in JavaScript. A batch of them commits as one revision and one undo step, and an
invalid late correction rolls the entire batch back with the revision and both
history stacks unchanged. A stale `base_revision` is refused before any write.
The success envelope adds `metrics` only for correction commands, with one entry
per correction in execution order; ordinary commands keep the exact `{ok,
revision}` shape. `correct_contact_drift` persists the runtime contact-drift correction as
ordinary local translation keys on the named contact or support point's node
(using its authored `local` offset) or on an explicit node origin. The selected
interval is sampled at existing transform key times and up to 120 Hz; keys and
sampled motion outside the interval stay unchanged for linear clips, and the
successful metric reports endpoint drift before and after the bake plus
`keys_written`. The whole correction is one revision and one undo step, rolls
back with a failed batch, rejects an unknown point/node/clip/skin/pose/target,
invalid windows, mutually exclusive or missing point/node and clip masks that
exclude the node, and a stale revision writes nothing. Constraints applied after
the clip and non-linear interpolation at the right bridge boundary are not
re-solved; see [the document contract](../crates/document/README.md#motion-corrections)
for the exact limitations.

```json
{"base_revision": 0, "commands": [
  {"type": "filter_clip_motion", "clip": "noisy"},
  {"type": "simplify_clip_motion", "clip": "linear", "tolerance": 0.0001},
  {"type": "repair_clip_loop_seam", "clip": "noisy"}]}
```

returns

```json
{"ok": true, "revision": 1, "metrics": [
  {"type": "filter_clip_motion", "filtered_keys": 4},
  {"type": "simplify_clip_motion", "keys_before": 3, "keys_after": 2, "removed_keys": 1, "max_error": 0.0},
  {"type": "repair_clip_loop_seam", "repaired_keys": 2}]}
```

[`tests/standalone-motion-corrections.mjs`](tests/standalone-motion-corrections.mjs)
runs that batch against the committed WebAssembly package, proves sampled
motion changes and the reported metrics match, verifies one undo restores the
whole document and one redo replays it, and covers an invalid late correction
rollback, runtime option refusals, an unknown clip and a stale revision without
writing.

## Bounded motion repair

`animator_apply` also answers "try these corrections and keep what helps".
The candidate list is the same `command`/`commands` a plain apply takes, and
`motion_repair` names the measurement request plus the stop policy:

```json
{"base_revision": 0,
 "commands": [{"type": "correct_contact_drift", "clip": "sliding_plant",
               "skin": "bench", "node": "tip", "start_s": 0.3, "end_s": 0.9}],
 "motion_repair": {"sample_count": 65,
                   "thresholds": {"joint_break_units": 0.5, "speed_units_per_s": 500},
                   "contact_windows": [{"node": "tip", "start_s": 0.3, "end_s": 0.9,
                                        "max_slide_units": 1}],
                   "report": {"frame_rate": 24},
                   "max_steps": 1, "max_rejections": 1,
                   "checkpoint": "before-repair", "restore": "on_error",
                   "protected_nodes": ["tip"]}}
```

Each step is committed against the revision of the previous measurement, then
re-measured with the same `animator_analyze { mode: "report" }` read. The
verdict is severity-ordered and never a composite score: unaccepted errors
decide first, unaccepted warnings only break an error tie, and a rise in
either, a fall in measured check coverage or a newly truncated finding list is
a regression. A step that leaves every count unchanged stops the repair
instead of staying committed, and a rejected step is undone in the same call.
Accepted `report.exceptions` are sent on every measurement and stay in
`intentional_finding_count`, so a declared stylization is neither a defect nor
a reward. The reply reports the measured before/after counts per step and per
clip, the correction `metrics`, the `report_bytes` each surface actually read,
the unvisited `pending` steps and a bounded `unresolved` finding list with a
`report.findings[N]` detail each.

Stops are `exhausted`, `budget` (`max_steps` or `max_rejections`),
`regression`, `no_improvement`, `locked`, `stale_revision` and `error`. A clip
covered by a bone, track, key or time-range lock, or naming a node in
`protected_nodes`, is refused with `locked` and its blocker list before any
write, because a whole-track correction cannot prove a protected pose stays
untouched; nothing unlocks itself to make a repair fit. A `base_revision` that
is no longer current is refused before the first step rather than after a
partial run, and a `motion_repair` call is refused together with `motion_delta`,
`preview`, `sample` or `variants`. When `restore` covers the stop and a
`checkpoint` was saved, the snapshot is committed as one `replace_document`
revision and the reply reports `restored` with any `restore_error`; the restore
is itself undoable, so nothing is lost silently.

Measured on the committed `reference/motion-quality/flawed` fixture at 65
samples: the accepted `correct_contact_drift` step turned 1 unaccepted error
into 0 and added 2 warnings, reported 1544 B before and 1833 B after bridged
report evidence in a 1903 B reply, and the same request without `motion_repair`
was 87 B. A `correct_contact_drift` on `broken_loop` raised warnings from 3 to
4 with no error gain, so it was undone inside the reply at revision 2 and the
document stayed byte-identical. An `animator_checkpoint` restore after a
store-refused second step put the fixture back at revision 2 with the
pre-repair document. `node --test animator/mcp/tests/standalone-motion-repair.mjs`
covers those decisions, the lock and protected-node refusals, the stale
revision, the step budget and the restore; `node tests/motion-repair-bridge.mjs`
from `animator/editor` repeats the improvements, the rejection, the preserved
exception, the refusals and the restore through the real Chromium bridge.

## Intent-based timing and motion edits

Every intent listed here maps to a command or tool that already exists, so no
second MCP tool or duplicate motion solver is added:

| Intent | Existing operation |
| --- | --- |
| Smoothing | `filter_clip_motion` (runtime `filter_clip_motion`) |
| Key reduction | `simplify_clip_motion` (runtime `simplify_clip_motion`) |
| Retiming | `move_keyframe` commands inside one `animator_apply` batch |
| Pinning | `correct_contact_drift` on an authored contact point, or `animator_reach` for an IK target |
| Mirroring | `animator_inspect { mode: "symmetry" }`, `animator_select` and one `animator_patch` pose swap |
| Anticipation | `animator_generate { kind: "anticipation" }` |
| Follow-through | `animator_generate { kind: "follow_through" }` |

Smoothing and key reduction run as one correction batch, committed in one
revision and one undo step. The filter treats every listed `anchor_times`
entry and both endpoints as anchors, so an anchor key keeps its exact bits;
the simplify metric reports the largest sampled deviation (`max_error`),
which stays within its caller tolerance. Retiming moves existing keys instead
of rewriting values: motion before the first moved key and after the last one
survives, a key that moves into a protected time range or across a locked key
is refused, and unlock, retime and re-lock can share one batch. Pinning uses
the named support point's authored local offset and reports measured
`before_drift_units` and `after_drift_units`, so a correction that does not
improve the hold is visible. Mirroring exchanges the authored `local` of an
explicit symmetric pair and leaves `rest`, unpaired nodes and clip keys
untouched, as described under [Mirroring a pose](#mirroring-a-pose).

Mirroring is pose-only. It swaps the current posed `local` of one declared
pair and writes nothing else: the rest pose, the symmetric pair declarations,
unpaired nodes, mesh data and every clip key keep their authored values, so a
mirrored clip needs one patch per keyed pose rather than one call.

`correct_contact_drift` has prerequisites and refuses before writing when one
is missing. The request names an existing clip with a positive finite
`duration_s`, an existing `skin`, an optional `pose`, and a window with
`0 <= start_s < end_s <= duration_s`. Exactly one of `point` or `node` is
required: `point` names a contact point already authored with
`set_contact_point` (usually `kind: "support"`) and resolves both its node and
its authored `local` offset, while `node` uses the node origin. An optional
`target` must not be the contact node itself or its descendant. The window's
start sample is the hold target, so the point must already move inside the
clip; `animator_reach` is the alternative for an IK chain. A locked contact
window or a locked key in the interval refuses the correction, and the node
keeps its sampled motion when no correction is applied.

The merged motion report is the before/after measurement rather than a new
score. `animator_analyze { mode: "report" }` returns the same smoothness,
support and joint-limit checks before and after a batch; smoothing lowers the
reported smoothness peak, and the pin metric reports the contact gap it
closed. The report is read-only and leaves revision and history unchanged.

```json
{"base_revision": 0, "commands": [
  {"type": "filter_clip_motion", "clip": "noisy",
   "anchor_times": [0.5]},
  {"type": "simplify_clip_motion", "clip": "redundant",
   "tolerance": 1e-6},
  {"type": "move_keyframe", "clip": "retime", "node": "root",
   "channel": "translation", "from_time_s": 0.5, "to_time_s": 0.7}]}
```

A `preview: true` copy of that payload returns the bounded diff and writes
nothing. The committed batch is one revision; one `animator_undo` restores
the exact pre-batch document, and a late refused step, a locked key or a
locked contact window rolls the whole batch back. `animator_generate` adds
the generated clip as one `replace_document` revision, and its failures
(`procedural_error` for a rejected request, `stale_revision` for a
mismatched base) leave the document unchanged.

```json
{"base_revision": 2, "kind": "anticipation", "request": {
  "clip": "anticipation", "node": "arm.L", "duration_s": 0.8,
  "translation_units": {"x": -1.5, "y": 0.75}, "rotation_rad": -0.3,
  "easing": {"control1": {"x": 0.37, "y": 0},
             "control2": {"x": 0.63, "y": 1}}}}
```

```json
{"base_revision": 3, "kind": "follow_through", "request": {
  "clip": "follow_through", "node": "arm.R", "duration_s": 2.0,
  "lead_stop_s": 0.5, "translation_units": {"x": -1.5, "y": 0.75},
  "rotation_rad": -0.3, "oscillations": 2, "damping": 0.5,
  "easing": {"control1": {"x": 0.37, "y": 0},
             "control2": {"x": 0.63, "y": 1}}}}
```

[`tests/standalone-motion-intents.mjs`](tests/standalone-motion-intents.mjs)
drives the two one-shot generators and every composed edit above against the
committed WebAssembly package. It asserts a non-mutating preview, the measured
smoothness drop, the reduction `max_error` bound, exact anchor and outside-key
samples, a locked key and a locked contact window refusal, the pin drift
before and after, the mirrored pair swap, bad generator requests, and one
undo per committed revision.

### `animator_motion`: parametric discovery, preview and apply

`animator_motion` is the advertised operation for a rig that carries no clip
catalogue. One closed argument object takes `operation`:

- `catalogue` performs bounded discovery and never writes. It returns
  `format`, the closed `kinds` and `styles` lists, the eight templates with
  `id`, `kind`, `name`, `summary`, `base_duration_s`, `looping`, `requires`
  and `controls`, the 26 pose presets with their summaries, and - with a
  document loaded - the `rig` the resolver measured (`roles`, `lengths`,
  `proportions`, `capabilities`, `missing`, `warnings`) plus a per-template
  `supported` flag and the roles that template would still need.
- `preview` returns the resolved plan and never writes. It reports the clip
  identity, the `controls` it applied, the `phases` (`fraction`, absolute
  `time_s`, `preset`, `grounded`), the keyed `channels`, `track_count`,
  `key_count` and the real `key_times`, at an unchanged revision.
- `apply` writes one revision and one undo step. `template` inserts one new
  clip with its keys and one annotation tagging it (`roles: [kind]`,
  `tags: ["parametric", "template:<id>", "style:<style>"]`); `preset` writes
  the complete `local` transform of every bone the preset moves. Both are a
  single `replace_document` at `base_revision`, so a refusal leaves the
  document, the revision and the undo history untouched.

Exactly one of `template` or `preset` is required. A template takes `controls`
(`clip`, `name`, `looping`, `style`, `amplitude`, `bend`, `travel`,
`timing.tempo`, `timing.duration_s`, `timing.offset_s`, `phases`); a preset
takes `amplitude` and `bend`. `apply` requires `base_revision` and refuses a
clip id that already exists, so a generated clip never repoints another kind's
tracks and the four procedural generators keep their own kinds in
`animator_generate`.

A bone lock refuses the whole clip atomically, because the replaced document
is checked like any other edit; a track, key or time-range lock names an
existing clip and this operation never writes one. A rig without the roles a
template needs is refused as `missing_roles` with `details.missing`, and
`catalogue` reports that before any `apply`. The tool is standalone-only: it
needs the private document store, so bridge mode keeps `animator_generate`
and never advertises it, which leaves the bridge `tools/list` unchanged.

```json
{
  "operation": "preview",
  "template": "action_chop"
}
```

answers with the authored phrasing, so a caller can name the impact without
deriving it from a fraction: the chop strikes at `0.4598 s` and follows
through at `0.55955 s`, while `jump_in_place` lands at `0.9801 s` and absorbs
at `1.05975 s` and `jump_forward` lands at `1.1205 s` and absorbs at
`1.2195 s`.

The engine is [`parametric-motion.mjs`](parametric-motion.mjs), which the same
operation uses in-process. A client that wants the payloads rather than a
write can still import it:

- `resolveRigRoles(document)` reads the node role annotations first (the
  stored `target.node` reference, and the `target.id` spelling a composed
  document may carry) and falls back to a side-aware name grammar, then
  measures thigh, shin, leg and arm lengths from the rest pose. It returns
  `roles`, `lengths`, `proportions`, `capabilities` and the `missing` roles
  instead of guessing a substitute.
- `buildMotion(document, { template, controls })` returns `patch.operations`
  (one `create` clip plus its annotations) and `commands` (one `set_keyframe`
  batch). The eight templates cover jumps, actions and gestures as phase
  tables of the 26 pose presets, so a rig with other proportions, another
  naming scheme or an extra spine joint still receives keys at the same
  phrasing. An unknown template, role, style or control is refused before any
  write.
- `clipOf(built)` turns those commands into the schema clip object the
  one-revision `apply` inserts, so the two paths cannot disagree about the
  phrasing, the key times or the easing.
- `buildPose(document, { preset, amplitude, bend })` returns complete `local`
  node updates for one revision and one undo step.
- `applyMotion(server, base_revision, request)` drives `animator_patch` then
  `animator_apply` and reports which stage failed, so a refused key batch is
  never mistaken for an applied clip; that path is two revisions and leaves
  the created clip keyless when the batch is refused.

```js
const rig = resolveRigRoles(document);
const clip = buildMotion(document, {
  template: "jump_forward",
  controls: { timing: { tempo: 1.2 }, amplitude: 1.15, style: "snappy" },
});
await server.call("animator_patch", { base_revision, operations: clip.patch.operations });
await server.call("animator_apply", { base_revision: next, commands: clip.commands });
```

[`tests/standalone-motion.mjs`](tests/standalone-motion.mjs) is the check for
the advertised surface: it spawns the real stdio server and speaks JSON-RPC
itself, importing neither this layer, a helper client, a browser nor the
bridge. It covers `tools/list` discovery, the bounded catalogue, a preview
that leaves the revision and the document bytes unchanged, the measured key
times above, one-revision apply with one undo, stale and missing revisions, an
existing clip id, a bone lock, a rig that misses roles, the two-stage
`applyMotion` path including its `keys` stage failure, and measured reference
poses. `tests/parametric-motion.mjs` additionally drives the
`reference/humanoid`, marionette and chain rigs through the module APIs, and
`reference/parametric-previews.mjs` renders one sheet per template and per
selected pose through `animator_native_preview` under
`runs/parametric-motion/previews`, recording the key times, byte count and
SHA-256 of every capture. Template sheets sample every authored key in order,
including chop impact and follow-through, push extension and hold, and both
touchdown and absorption for each jump.

### Limitations

- Mirroring is a pose swap, not a reflection across an axis or a rewrite of
  clip keys. Pairs carry no axis, sign or weight, so a mirrored clip needs one
  patch or key batch per pose; `bake_motion_variant` and retarget keep their
  own separate mirror controls.
- Retiming addresses keys one `move_keyframe` at a time, so the caller
  enumerates keys and a key cannot cross or collide with another key. Clip
  time maps remain the editor's non-destructive retime and are not exposed as
  a raw command here.
- Pinning requires an authored contact or support point, or an IK chain for
  `animator_reach`. A node without either keeps its sampled motion; there is no
  implicit "pin this node" solver.
- Smoothing and key reduction are clip-wide. Anchor times and authoring locks
  are the only per-key protection; a partially locked clip may therefore need
  smaller batches.
- Anticipation and follow-through are one-shot clips for one bound node, not
  an in-place edit of an existing clip. Motion arcs and squash/stretch stay
  runtime requests with no MCP generator kind yet.

## Two-bone IK/FK switch commands

Two more `Command` variants move one two-bone chain between IK and FK at a
single frame through the same `animator_apply` route. The solver, the influence
resolution and the command contract are specified in
[`../crates/runtime/README.md`](../crates/runtime/README.md) and
[`../crates/document/README.md#two-bone-ikfk-switching`](../crates/document/README.md#two-bone-ikfk-switching).

| `type` | fields |
| --- | --- |
| `switch_two_bone_ik_to_fk` | `clip`, `constraint` (`two_bone_ik` id), `time_s` |
| `switch_two_bone_fk_to_ik` | `clip`, `constraint` (`two_bone_ik` id), `time_s` |

Neither command takes a node list: the root, mid, tip and target nodes come
from the constraint, so an agent never repeats the rig topology on the wire.
`switch_two_bone_ik_to_fk` bakes the sampled `root` and `mid` translation,
rotation and scale into ordinary `linear` keys at `time_s` and steps the entry's
influence to `0` there; the baked scale is whatever the bounded
`stretch_limit`/`squash_limit` solve produced, so a stretched or squashed IK
pose survives the switch instead of snapping back to the rest scale.
`switch_two_bone_fk_to_ik` places the target node on the FK tip bone end at
`time_s` and steps the influence to the entry's positive `blend`. Both commands
write only that frame, so every other frame keeps its authored samples; a frame
before the switch still samples the old state and only later frames follow the
new one.

Neither command re-solves a neighbouring frame, so the mode change is visible
between keys too. An IK to FK switch leaves the chain on its baked keys and
interpolates them toward the next authored key instead of tracking the target,
measured 1.59 rig units off the IK solve 0.2 s after the switch and 3.47 rig
units at 0.9 s in the `aim_cycle` fixture; an FK to IK switch pins the target
once, so every later frame holds that point (within `1.3e-15` rig units) while
the clip's own rotation keeps advancing, measured 0.21 and 0.52 rig units away
from the FK pose the clip would have taken. Samples strictly before the switch
keep their exact previous value, and a sample `1e-6` s past it moves `8.2e-6`
rig units, so each side is continuous. Key the following frame, or bake the
range, when that gap matters.

Refusals are `invalid_argument` with the revision and history untouched:

| refusal | cause |
| --- | --- |
| unknown constraint or clip | `constraint`/`clip` does not exist |
| `disabled` | the constraint entry is disabled |
| `not a two_bone_ik` | the named entry has another `kind` |
| `no influence` | IK to FK at a frame where the entry is already inert |
| `already has influence` | FK to IK at a frame where the entry is still active |
| `blend 0` | FK to IK with a zero `blend`, which cannot reproduce the pose |
| `still easing` | the influence segment is still interpolating into `time_s`; hold it with a stepped key first |
| `mask ... excludes` | the clip mask excludes a node the command has to key |
| `overwrite ... translation key` | an existing target key at `time_s` maps elsewhere |
| `moved ... above the ... tolerance` | the re-sampled world joints move more than `1e-9` rig units |

An exactly fully extended chain now round trips through both directions. The
runtime treats a target within a few ulps of the rest reach as full extension,
so the re-solved baked pose reproduces the straight extension exactly instead
of sweeping the elbow by `2.6e-8` rig units; the `1e-9` joint tolerance and
every other refusal above are unchanged. A folded chain with an on-line pole
still round trips, a bent pose with a pole on the other branch is still refused
with the measured move, and the neighbouring frames on each side stay
continuous.

A refused switch spends no revision and leaves the history entry count
unchanged, so the client can fix the influence or the mask and retry with the
same `base_revision`.

```json
{"base_revision": 3, "command": {"type": "switch_two_bone_ik_to_fk", "clip": "aim_cycle", "constraint": "switch", "time_s": 0.4}}
```

returns `{"ok": true, "revision": 4}`. [`tests/standalone-two-bone-switch.mjs`](tests/standalone-two-bone-switch.mjs)
drives both directions against the committed WebAssembly package with a bounded
stretch and a bounded squash constraint, measures the world root, mid and tip
origins and the tip bone end across the switch at the documented tolerance,
proves only the switch frame gains keys, and covers the mask, easing and stale
revision refusals together with undo, redo and a snapshot reopen.
## Optional browser bridge transport

The default process stays standalone offline stdio with a private in-process
store over the WebAssembly package. It opens no socket. Set
`AVENGINE_ANIMATOR_MCP_BRIDGE=1` to opt into a loopback WebSocket bridge to one
browser peer instead; in that mode `initialize`, `notifications/initialized`,
`ping` and `tools/list` remain local, while every `tools/call` is proxied to the
browser. The browser owns the sole authoritative WASM store. The MCP process never
creates a private store in bridge mode and never falls back to one on disconnect.

`tools/list` is local in both modes and advertises the same schemas, so the
optional `animator_analyze` `target` and `thresholds` members and the reported
`issues` / `truncated` fields need no bridge change: `tools/call` arguments and
results are forwarded verbatim, and the browser WASM adapter accepts the same
request shapes (`diagnose_motion_json`, `diagnose_mesh_triangles_json`).

The launcher starts this child for you; see the [launcher
contract](../launcher/server.md#bridge-child) for its command line, environment,
startup timeout and shutdown behaviour. `--mcp-bin <path>` or
`AVENGINE_ANIMATOR_MCP_BIN` replaces the bundled entry point with an external
custom bridge binary.

### Configuration and discovery

Bridge mode is enabled only by these environment variables:

- `AVENGINE_ANIMATOR_MCP_BRIDGE=1` — required opt-in. Unset, empty or `0` runs
  standalone stdio. Any other value fails startup rather than silently falling
  back.
- `AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN` — required exact browser `Origin`
  header value. It must be a local origin such as `http://127.0.0.1:5173`,
  `http://localhost:5173` or `https://[::1]:8443`, with no path, query,
  fragment or user info. The upgrade `Origin` header must equal this string
  byte-for-byte.
- `AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET` — required per-session random secret,
  at least 16 bytes (generate e.g. 32 random bytes encoded as hex/base64url for
  each MCP session and give the same value to the browser peer). It is never
  logged, printed or included in error messages.
- `AVENGINE_ANIMATOR_MCP_BRIDGE_PORT` — optional loopback port `0..=65535`;
  `0` or omitted selects an ephemeral port.

The listener binds `127.0.0.1` only. On startup it prints one non-secret
discovery line to stderr:

```text
avengine-animator-mcp: bridge listening on ws://127.0.0.1:<port>/mcp
```

### Wire contract (protocol `avengine-animator-mcp-bridge-v1`)

The transport is RFC 6455 WebSocket over TCP loopback with text (UTF-8 JSON)
messages only, no subprotocol and no negotiated extensions. The exact upgrade
request is:

```http
GET /mcp HTTP/1.1
Host: 127.0.0.1:<port>
Upgrade: websocket
Connection: Upgrade
Sec-WebSocket-Key: <base64 nonce>
Sec-WebSocket-Version: 13
Origin: <exact AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN>
```

Wrong/missing/duplicate `Origin` or a non-exact value gets `HTTP/1.1 403
Forbidden`; other malformed upgrade requests get `400 Bad Request`. A valid
upgrade returns `101 Switching Protocols` with the standard
`Sec-WebSocket-Accept`. A rejected handshake does not consume the single peer
slot.

1. **Browser → server first message (authentication).** The first WebSocket text
   message must be exactly this JSON object, with no unknown fields:

   ```json
   {
     "type": "bridge_auth",
     "protocol": "avengine-animator-mcp-bridge-v1",
     "secret": "<AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET>"
   }
   ```

   Wrong type/protocol, malformed JSON or a different secret (including any
   wrong length) receives WebSocket close code `1008` and no acknowledgement;
   the secret is never echoed or logged. A wrong-token attempt does not consume
   the single peer slot. On success the server sends:

   ```json
   {
     "type": "bridge_auth_ok",
     "protocol": "avengine-animator-mcp-bridge-v1"
   }
   ```

   Only after this acknowledgement is the connection the single browser peer.
   Later connections are not accepted; reconnect is not part of v1.

2. **Server → browser tool request.** Each MCP `tools/call` for a known tool
   with an object `arguments` value sends one message with a server-generated
   string correlation id (monotonic decimal string):

   ```json
   {
     "type": "tool_request",
     "id": "1",
     "name": "animator_open",
     "arguments": { "content": "<same MCP tools/call arguments object>" }
   }
   ```

   `name` and `arguments` are exactly the existing MCP tool name and argument
   object (`arguments` omitted or `null` in MCP is normalized to `{}`); the
   browser must validate and execute them through its WASM shared store with
   the same document-store contract and canonical envelopes as standalone mode.
   Only one request may be pending at a time. `initialize` and `tools/list`
   never produce bridge messages.

### Browser execution of `animator_generate`

The bridge forwards `animator_generate` exactly like the other standalone
tools; the browser owns the shared WASM store and must execute this request
itself. The forwarded `tool_request` message is:

```json
{
  "type": "tool_request",
  "id": "7",
  "name": "animator_generate",
  "arguments": {
    "base_revision": 2,
    "kind": "breathing",
    "request": {
      "clip": "breath_loop",
      "name": "Breathing",
      "torso": "spine",
      "duration_s": 2.4,
      "torso_translation_units": { "x": 0.0, "y": 0.5 },
      "torso_rotation_rad": 0.04,
      "easing": {
        "control1": { "x": 0.37, "y": 0.0 },
        "control2": { "x": 0.63, "y": 1.0 }
      }
    }
  }
}
```

The walk-cycle form uses `"kind": "walk_cycle"` and this request object:

```json
{
  "clip": "walk_loop",
  "name": "Walk",
  "bindings": {
    "left_leg": "thigh.L",
    "right_leg": "thigh.R",
    "left_arm": "upper_arm.L",
    "right_arm": "upper_arm.R",
    "torso": "spine"
  },
  "duration_s": 1.0,
  "leg_swing_rad": 0.5,
  "arm_swing_rad": 0.3,
  "torso_bob_units": { "x": 0.0, "y": 0.15 },
  "phases": {
    "leg_phase_offset_cycles": 0.5,
    "arm_phase_offset_cycles": 0.5,
    "torso_phase_offset_cycles": 0.0
  },
  "easing": {
    "control1": { "x": 0.37, "y": 0.0 },
    "control2": { "x": 0.63, "y": 1.0 }
  }
}
```

The anticipation and follow-through kinds use the same envelope with
`"kind": "anticipation"` or `"kind": "follow_through"` and these requests:

```json
{
  "clip": "anticipation",
  "node": "upper_arm.L",
  "duration_s": 0.8,
  "translation_units": { "x": -1.5, "y": 0.75 },
  "rotation_rad": -0.3,
  "easing": {
    "control1": { "x": 0.37, "y": 0.0 },
    "control2": { "x": 0.63, "y": 1.0 }
  }
}
```

```json
{
  "clip": "follow_through",
  "node": "upper_arm.R",
  "duration_s": 2.0,
  "lead_stop_s": 0.5,
  "translation_units": { "x": -1.5, "y": 0.75 },
  "rotation_rad": -0.3,
  "oscillations": 2,
  "damping": 0.5,
  "easing": {
    "control1": { "x": 0.37, "y": 0.0 },
    "control2": { "x": 0.63, "y": 1.0 }
  }
}
```

The browser implementation must, in this order: read the current shared-store
revision and reject a mismatched `arguments.base_revision` with the canonical
`stale_revision` error and no mutation; call the runtime
`generate_breathing_clip`/`generate_walk_cycle_clip`
(`generate_anticipation_clip`/`generate_follow_through_clip` for the two
one-shot kinds) with that request against
the current document; on success append the returned clip to a cloned document
and apply one `replace_document` command to the shared store at the same
`base_revision`; then reply with the compact generated envelope (never the
document). On any runtime `ProceduralError` or parse failure, reply with the
canonical failure envelope and leave revision and history untouched.
The browser bridge applies the same shared rule in `client.ts`, so a walk-cycle
reply carries the identical `feedback` array in both modes;
`animator/editor/tests/generate-feedback-bridge.mjs` compares the whole
envelope over the real loopback bridge in Chromium.

Successful `tool_result` text for the breathing example:

```json
{
  "ok": true,
  "revision": 3,
  "clip": "breath_loop",
  "kind": "breathing",
  "name": "Breathing",
  "duration_s": 2.4,
  "looping": true,
  "node_ids": ["spine"],
  "track_count": 1,
  "key_count": 6
}
```

Failure text for a colliding clip id:

```json
{
  "ok": false,
  "revision": 2,
  "error": {
    "kind": "duplicate_clip",
    "clip": "breath_loop",
    "code": "procedural_error",
    "message": "clip \"breath_loop\" already exists"
  }
}
```

3. **Browser → server correlated result.** The browser replies with exactly:

   ```json
   {
     "type": "tool_result",
     "id": "1",
     "result": {
       "content": [ { "type": "text", "text": "{\"ok\":true,\"revision\":0}" } ],
       "isError": false
     }
   }
   ```

   `id` must match the pending `tool_request` id. `result` is the standard MCP
   `tools/call` result object: `content` is an array of `{ "type": "text",
   "text": "..." }` items (the WASM/JS envelope text) and `isError` is a
   boolean. Tool-level failures use `isError: true` with the canonical
   `{ "ok": false, "revision": ..., "error": ... }` text envelope, exactly like
   standalone mode. The server passes the result through as the MCP JSON-RPC
   result. For `animator_preview` a successful result additionally carries one
   standard MCP image item `{ "type": "image", "data": "<base64 PNG>",
   "mimeType": "image/png" }` next to the compact text item; the server
   validates that shape, the text envelope (`ok`, `revision`, `times_s` matching
   the request) and a base64 PNG signature before accepting it. Unknown fields,
   unsolicited/wrong ids, binary frames, malformed JSON or a malformed result
   are protocol errors: the server sends close `1002` and marks the bridge
   disconnected.

### Standalone native preview

`tools/list` advertises `animator_native_preview` only in standalone mode. It
renders the exact document JSON and revision the private store holds, including
unsaved edits, through the prebuilt Rust sidecar in
[`consumers/native-preview`](../../consumers/native-preview/README.md). The
renderer stays engine-neutral; the sidecar host owns the wgpu adapter, device,
target, pass, readback and PNG encoding.

The closed schema takes `project` (required, relative to
`AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT`), optional `clip` and `skin`, exactly
one of `times_s` or `frames`, optional `cell_width`, `cell_height` and
`columns`, and optional `framing`. `times_s` holds 1..12 finite nonnegative
seconds; `frames` holds 1..12 integers 0..1000000 at 24 fps and the success
text echoes the resolved `times_s`. Cells are 64..512 pixels per side (default
256), columns are 1..6 (default `min(4, sample count)`), and the sheet never
exceeds 12 * 512 * 512 pixels. `framing` `clip` (the default) fits the camera
to the samples the request names; `document` fits one camera over the phase
grid of every clip, so two preview calls on one document share a camera and a
scale. `overlays`, `bones` and `node` are refused with an explicit
`invalid_argument` because the native renderer has no editor overlay pass.

Success returns the bridge preview's two-item shape: compact text
`{ "ok": true, "revision": N, "times_s": [...], "framing": "clip" }` and one
standard MCP PNG image. The tool never calls `animator_apply`, `animator_undo`
or `animator_redo`, so the revision, document and history are unchanged. A
missing sidecar, root or adapter, or a render failure, is one canonical
failure envelope with `native_preview_unavailable` or `native_preview_failed`;
an absolute project or a symlink that resolves outside the allowed root is
`unsafe_asset` and the sidecar never starts. There is no Chromium fallback in
a private session.

The same sidecar backs `animator_storyboard` and `animator_compare`, because
their planners forward to whichever preview owner the mode already has. A
sidecar found by discovery is used by all three, so one build serves a
standalone sheet, a comparison and a storyboard without per-tool
configuration.

Build the sidecar once from the repository root (it is not built implicitly by
the Node server, which never runs Cargo). Once it exists at
`runs/target/debug`, no binary variable is needed:

```sh
export CARGO_TARGET_DIR="$PWD/runs/target" CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0
cargo build --offline --manifest-path consumers/native-preview/Cargo.toml
AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT="$PWD/examples" \
  node animator/mcp/server.mjs
```

### Standalone motion library

`tools/list` advertises `animator_motion_library` only in standalone mode. It is
the private-session counterpart of the bridged `animator_library`: a connected
editor keeps motions in its own browser database, while a private session keeps
them as files below one host-configured root. There is no bundled catalog, so
`source` is fixed to `saved` and the tool never reads an example project.

The whole opt-in is one environment variable, the same root the standalone
project files use, with the same absolute-path, existing-directory and
canonical-`realpath` checks:

```sh
AVENGINE_ANIMATOR_MCP_PROJECT_ROOT="$PWD/my-project" node animator/mcp/server.mjs
```

Unset, empty or relative leaves every read and write off and answers
`library_unavailable`; starting the server is unaffected. Inside that root the
store owns `.animator/motion-library/index.json` plus one
`.animator/motion-library/payloads/<id>.json` per entry, so listing never reads a
snapshot body. The library directory is canonicalized once per call and must
still resolve inside the canonical root, and an entry id must match
`[a-z0-9][a-z0-9_-]{0,127}`, so no argument can name a file or climb out.

One entry keeps the selected clip id together with the whole source document
text it was authored in, as opaque RON, plus the label, category, source file
name, byte count, clip summary and timestamps. The snapshot is never rewritten:
`read` returns the exact bytes `save` wrote, with every node, clip, key, event,
mask, contact point and constraint intact. No image or attachment pixel is
stored.

| Action | Arguments | Result |
| --- | --- | --- |
| `context` | none | entry count, stored bytes, limits, actions |
| `list` | optional `query`, `category`, `offset`, `limit` | newest-first metadata page and `total` |
| `read` | `id`, optional `updated_at`, `include_document` | metadata and provenance; the RON text on request |
| `save` | `base_revision`, `label`, `clip`, optional `category`, `file_name`, `id`, `overwrite`, `expected_updated_at` | the stored entry, `created`, `replaced_id` and the index `library_revision` |
| `apply` | `base_revision`, `id`, `target_clip`, optional `updated_at`, `node_map`, `included_nodes`, `bake_fps`, `target_stack` | new clip id, duration, mapped and unmatched joints, `included` and `partial` for a selected subset |
| `remove` | `id`, optional `expected_updated_at` | the removed id and the index `library_revision` |

`save` requires the open document's exact revision and stores the RON text that
`animator_export` produced at that revision, so a stale caller is refused with
`stale_revision` instead of naming a newer document. Collisions are refused
rather than resolved: a second entry for the same label is `duplicate_label`
with `existing_id`, an existing id is `duplicate_id`, and an
`expected_updated_at` pin that no longer matches is `conflict`. `overwrite`
replaces exactly the entry that owns the label and keeps its id, so a handle
already held by a caller keeps working. Every write replaces one file by an
atomic rename, and the index keeps `record_version` for a future migration.

Two stdio servers may share one store, so a mutation is never a blind index
overwrite. Each `save` and `remove` takes one exclusive `index.lock`, reads the
index inside it, and only then writes. Waiters retry for about five seconds and
then answer `library_busy`; a lock older than thirty seconds belonged to a
process that died and is broken, so a crash cannot wedge the library. The index
carries a monotonic `revision` and leaves it in the mutation result as
`library_revision`; the rename is refused with `conflict` if the on-disk index
no longer matches the revision that was read. Two saves that start together
therefore serialize instead of one silently dropping the other's entry, and a
concurrent save and remove leave exactly one coherent outcome. If the index
write fails after its payload was written, the previous payload is restored or
the new one removed, so a retried save and a reopened store see one state.

See [`tests/standalone-project-library.mjs`](tests/standalone-project-library.mjs)
for the shared-root check: one process opens a real project, saves one clip and
the project file, a second process reopens both and transfers the stored clip
into the reopened project, and a third process reopens the saved file and finds
the transferred clip.

`included_nodes` mirrors the editor's partial transfer: the listed source
joints and their ancestors take part in the joint map, only the listed joints
contribute transform tracks, source tracks outside the selection may stay
unmapped instead of failing, and slots, attachments, draw order and events are
not transferred. An empty list, an unknown id or a duplicate is refused by the
runtime with its own `kind`, and a `node_map` entry for a source joint outside
the selection is `invalid_argument`.

`apply` is the editor's own transfer: it reads the stored snapshot, suggests a
source-to-target joint map by exact id, then normalised name, then limb role and
side, lets `node_map` override any row, and retargets through the same Rust
runtime. The returned clip is committed as exactly one `replace_document` at
the caller's `base_revision`, so it is one undo step and a stale or refused call
writes nothing. `unmatched` lists the source joints no target accepted; the
runtime then refuses an unmapped transform track instead of dropping it. An
active source modifier stack needs `bake_fps`, which bakes a scratch copy at that
rate, and an enabled target stack needs `target_stack` (`live` or `suppress`),
exactly as in the bridged tool. Both cases report `retarget_error` with the
runtime's own `kind` when the caller leaves them out.

The end-to-end cross-rig acceptance is `tests/standalone-cross-rig.mjs`. It
spawns the real stdio server with a temporary `AVENGINE_ANIMATOR_MCP_PROJECT_ROOT`,
regenerates the parametric preset and walk intent on three uniform scales, saves a
generated clip, retargets it with `animator_motion_library.apply`, checks
contacts, the authored knee limit, translation scaling and the refusal cases,
then runs one measured `motion_repair` and undoes it. Its uniform control
scales bone lengths, rest translations, sprite pivots and sizes, and authored
contact points together, and the walk request alternates its legs, so a joint
seam or a support foot off the ground in a sheet is a motion defect rather than
a fixture artefact. Uniform scaling is also the control that proves the confound:
the 0.7x, 1x and 1.4x sheets are one picture, because the sidecar fits one
camera per project and rescales the only difference away, while the documents,
keys and sampled contacts differ in units. One antialiased ink-threshold pixel in
one cell can fall on either side at 1.4x, so the check compares the painted
bounds exactly and allows at most two differing pixels. The same file therefore
builds proportion rigs that trade leg length for torso length at one figure
height, derive every sprite from its own bone, and hold one rest ankle height,
one constant arm length and one absolute step. Their planted legs are solved
from each leg's own thigh joint, so the ankle lands on its target and the
horizontal extreme is the scaled thigh bar and foot box: the fitted zoom and
vertical centre coincide (asserted to 0.2 percent and a quarter of a unit), the
sidecar centres the ink it paints, and their sheets must differ. A nonuniform
transfer onto the long-legs
rig goes through an explicit `node_map`, keeps every mapped rotation and takes
the target rest plus the unscaled source delta as its documented translation
rule. Representative native sheets are written under `runs/cross-rig-native/`
with an index of clips, times, byte counts, SHA-256 values, the fitted camera and
the painted box of every cell for separate visual review. No browser, bridge or
direct WebAssembly import is involved:

```sh
node --test animator/mcp/tests/standalone-cross-rig.mjs
```

Check discovery, the override and the live capability of one host without
rendering a frame or reading a project:

```sh
node animator/mcp/native-preview-discovery.mjs
node animator/mcp/native-preview-discovery.mjs --no-probe
```

The command prints one JSON object: `sidecar` (`binary`, `source` of
`override`, `build` or `path`, and the paths that were searched), then
`configuration` (whether an override was set, the root and whether it is a
readable directory, the timeout and its error, and the backend family), then
`capabilities` with the sidecar's protocol revision, limits, framings and the
adapters the configured backend enumerates without creating a device. `--no-probe`
answers `capabilities: null`; the exit code is `0` only when a sidecar was
found and answered. The probe request is the trusted
`{"capabilities": true}` body on the sidecar's stdin, so it never renders and
never starts a browser, a launcher server or Playwright.

### Project assets without a browser

Standalone `animator_assets` binds texture bytes to project files instead of a
browser registry. It shares the tool name and schema with the bridge, and needs
both host variables the project tool already uses:

```sh
export AVENGINE_ANIMATOR_MCP_PROJECT_ROOT=/absolute/project/root
node animator/mcp/server.mjs
```

A document declares each texture in `document.textures` as a document-relative
`parts/body.png` or `parts/body.webp` path. The native preview sidecar resolves
those paths against its project root, so a byte replacement on disk is what the
next render shows. Every path the asset tool takes is relative and is resolved
through the same guards as `animator_project`: absolute paths, drive prefixes,
backslashes, `..` segments, symlink escapes and missing files are refused
before any byte is read or written.

1. `{"action":"list"}` returns `{ok, revision, project, assets, total,
   returned, truncated, limits, unsupported}`. Each entry carries the declared
   `asset`, its document-relative `path`, `root_path`, `bound`, byte `size`,
   `references` (attachments that name it), and, when the header is readable,
   `mime`, `width`, `height` and `native_preview`. Add `include_sha256: true` to
   hash each file. A PNG is `native_preview: true`; a WebP entry carries a
   `note` saying the sidecar decodes PNG only. List reads exactly one document
   snapshot and never decodes pixels.
2. `{"action":"bind", base_revision, asset, path}` declares an existing
   project image as that asset and commits the change as one
   `replace_document`, so it is a normal revision and one undo step. The path
   is stored relative to the document, so a document in a subfolder keeps
   portable paths; a file outside the document directory is refused with
   `outside_document`. Binding an asset that is already declared needs
   `rebind: true`, and the new image must still hold every explicit region
   that names the asset. An identical binding changes nothing.
3. `{"action":"replace", base_revision, asset, source}` swaps the bound
   file's bytes from another project image and keeps the asset id, every
   attachment, the document revision and the undo history. A replacement that
   cannot hold an explicit `image`, `mesh` or `linked_mesh` region is refused
   with `region_out_of_bounds` and the owning `slot / attachment`, the region
   and the new image size; the failure happens before the target is touched,
   so the previous bytes stay exactly as they were. The write itself is a
   temporary sibling, `fsync` and `rename`, so a reader sees the old or the new
   image, never a partial one. `changed: false` means the bytes were already
   identical.
4. `{"action":"unbind", base_revision, asset, remove_file?}` removes the
   declaration. `remove_file: true` also deletes the image, but refuses a path
   another declared asset shares (`shared_path`) and reports
   `file_removed: false` if the unlink fails; undo restores the declaration, not
   the deleted file.
5. `{"action":"convert", base_revision, slot, attachment, threshold?,
   grid_step?}` replaces one image attachment with a textured mesh. The alpha
   coverage is read from the declared PNG by `image-alpha.mjs` with
   `node:zlib`, independently of the browser, and the edit is one
   `convert_image_attachment_to_mesh` command at `base_revision`, so the
   revision check, the atomic replacement and undo are the store's own. A
   failed conversion leaves the document, the history and the file bytes
   untouched. The reply reports the mask size, the source region, the new
   `revision` and the stored `vertices` and `triangles` counts.

Under strict scoped editing (`AVENGINE_ANIMATOR_MCP_SCOPED_EDITING=1`) the
asset tool keeps `list` and refuses `bind`, `replace`, `unbind` and `convert`
with `unscoped_write` before any file byte or revision changes; see
[Strict scoped editing](#strict-scoped-editing).

Alpha extraction accepts 8-bit, non-interlaced PNG color types 0, 2, 3, 4 and
6. The shared image limits apply before any allocation: 8192 pixels per side,
16 777 216 pixels per image, and 1 048 576 pixels for the effective conversion
region. A WebP header is measured for the listing, but conversion refuses it
with `unsupported_format` because the sidecar and the standalone decoder read
PNG only.

The bridge `revision`/`state` transfer actions stay bridge-only and answer
`unsupported_operation` with the standalone `supported` list: `export`,
`import`, `reference`, `clear_reference`, `read`, `write`, `finish` and
`cancel`. A ZIP import or export, a ghost reference image and one chunked
transfer all need the connected editor's browser session.

### WebP, reference media and bridge retirement

Standalone asset support is the durable path once the browser bridge is
retired, so its limits are explicit rather than implied:

- `bind` and `replace` accept a document-relative `.png` or `.webp` file.
  `list` measures a WebP `VP8X` header for width and height and reports
  `native_preview: false` with a note. `convert` and the native preview need
  PNG bytes, so a WebP declaration keeps the existing image attachment and
  reports `unsupported_format` instead of writing an approximate mesh.
- A WebP texture is preserved byte for byte by `replace` and by a project save;
  converting it to PNG is a file step the host performs outside the tool.
- `reference` and `clear_reference` (ghost reference media held in the editor
  registry), ZIP `import`/`export` and the chunked `read`/`write`/`finish`
  transfer have no standalone owner: they are refused with
  `unsupported_operation`, and they will disappear with the bridge rather than
  move into the filesystem tool. A host that needs to import or export an asset
  writes the image file itself and then calls `bind` or `replace`.
- The portable package ships `project.mjs`, `assets.mjs` and `image-alpha.mjs`
  with the other MCP modules, so a freshly extracted folder can open a project,
  bind or replace a texture and reopen the saved file in a later process.

`node --test animator/mcp/tests/standalone-assets.mjs` covers the tool,
including one actual native preview render before and after a byte
replacement when `AVENGINE_ANIMATOR_NATIVE_PREVIEW` names a built sidecar,
and `node --test animator/mcp/tests/image-alpha-standalone.mjs` covers the
independent alpha extraction on its own.
### Bridge-only preview tool

`tools/list` advertises `animator_preview` only when the server runs in bridge
mode. The browser callback receives a validated request with defaults resolved:
`{ clip?: string, skin?: string, times_s: number[], frames?: number[],
cell_width: number, cell_height: number, columns: number, bones: boolean,
overlays?: string[], node?: string }`. The tool arguments are validated by the
browser client and server:

- `times_s` or `frames` is required (`1..=12` samples, never both); `times_s`
  holds finite nonnegative seconds while `frames` holds integers `0..=1000000`
  converted at 24 fps, and the success text echoes the resolved `times_s`.
- `clip` and `skin`, when present, are strings.
- `cell_width` and `cell_height` are integers `64..=512` (default `256`).
- `columns` is an integer `1..=6` (default `min(4, sample count)`).
- `bones` is a boolean (default `false`).
- `overlays`, when present, holds `1..=4` unique closed names from `bones`,
  `motion_path`, `speed_path`, `speed`, `silhouette_balance`, `silhouette` and `balance`;
  omitting it keeps the clean preview unchanged. `node` is an optional `1..128`
  character joint id for a motion path, defaulting to the selection or first
  skeleton node.
- No other fields are accepted.

Success returns two MCP content items: compact text
`{ "ok": true, "revision": N, "times_s": [...] }` and the standard MCP image
item with the callback's raw base64 PNG in `data`. Tool failures return one
text item with the canonical `{ "ok": false, "revision": ..., "error": ... }`
envelope (for example `parse_error` for invalid arguments, `invalid_argument`
for a missing `onPreview` callback or a rejected callback result). The same
`8388608`-byte message bound applies to the complete `tool_result` frame,
including the base64 image; oversized outbound requests fail locally, an
oversized inbound frame closes with `1009`, and the browser rejects an oversized
preview result with a compact `invalid_argument` tool failure. A malformed
preview result closes with `1002`.

The editor side of this tool is described in the [editor
guide](../editor/README.md#local-mcp-connection).

### Bridge-only video export tool

`tools/list` advertises `animator_export_video` only in bridge mode. It is one
bridge-only tool with four action-discriminated argument shapes, so the bounded
transport stays a single name with a single schema:

```json
[
  { "action": "begin", "options": { "clip": null, "skin": "default",
    "format": "webm", "preset": "compact",
    "background": "#20242c", "repeats": 1, "maxBytes": 4000000 } },
  { "action": "begin", "options": { "clips": ["walk", "run"],
    "skin": "default", "format": "webm", "preset": "compact",
    "background": "#20242c", "repeats": 1 } },
  { "action": "status", "id": "<32 lowercase hex>" },
  { "action": "chunk", "id": "<32 lowercase hex>", "offset": 0 },
  { "action": "end", "id": "<32 lowercase hex>" }
]
```

`options` is the editor `VideoOptions`: `clip` and `skin` are a string or
`null` (`null` clip exports every clip as one reel in document order, `null`
skin uses the document default), `format` is `mp4`, `webm`, `gif` or `webp`,
`preset` is
`compact` (360 px, 24 fps), `standard` (512 px, 30 fps) or `high` (720 px,
60 fps), `background` is `#RRGGBB` or `transparent` (rejected for `mp4`),
`repeats` is an integer `1..=10` per clip, and the optional `maxBytes` is an
integer `1..=67108864`. All options except `maxBytes` are required and no other
field is accepted. The bridge never receives a path, never writes a file and
never uploads anything; the browser owns the job and the resulting `Blob`.
A `begin` may carry `clips` instead of `clip`: one to eight unique clip ids that
reuse every other option. That is one `tools/call` answering with one separate
result per clip in a single text item:
```json
{ "state": "batch", "started": 1,
  "clips": [ { "clip": "walk", "id": "<hex>", "state": "running", "progress": 0.1 } ],
  "failures": [ { "clip": "run", "error": { "code": "encode_failed", "message": "..." } } ] }
```
`failures` is omitted when every clip started. The bridge reuses the ordinary
single-clip `begin` request internally, once per clip and in order, so the
editor contract, the closed option schema and every per-transfer check stay as
they were; a clip the browser refuses is reported in `failures` while the
remaining clips still start. A clip or skin id the document does not have is
refused by `begin` itself (`unknown_clip`, `unknown_skin`), so that clip is one
`failures` entry instead of a job that dies later. Each started clip keeps its
own `id` for the usual `status`, `chunk` and `end` steps, so one clip's bytes
never travel in another clip's transfer. The browser holds at most `8`
unfinished jobs per connection and encodes them one at a time in order: a
queued clip answers `status` with `running` and progress 0 until its turn. A
batch counts against the same bound of `8` unfinished transfers per connection:
it is refused locally with `invalid_argument` when it would not fit, and invalid
batch arguments (an empty list, a duplicate id, `clip` together with `clips`,
an unknown option) are refused the same way without reaching the browser.
The agent CLI writes the same batch as one derived file per clip (`--out
reel.webm` gives `reel.<clip>.webm`), so `clips` is how one MCP caller asks for
separate results and the path names stay a CLI concern (see
[Private IPC and the CLI](../launcher/server.md#private-ipc-and-the-cli)).

The tool never mutates the document and never captures the UI. Successful
results are one text item holding exactly one of these compact objects:

```json
{ "id": "<hex>", "state": "running", "progress": 0.42 }
{ "id": "<hex>", "state": "ready", "size": 400000, "sha256": "<64 lowercase hex>", "mime": "video/webm" }
{ "id": "<hex>", "state": "chunk", "offset": 0, "data": "<standard base64>" }
{ "id": "<hex>", "state": "ended" }
```

`begin` answers `running`; `status` answers `running` until the browser reports
`ready` with `mime` exactly `video/mp4`, `video/webm`, `image/gif` or
`image/webp`, then
repeats `ready`; `chunk` answers `chunk`; `end` answers `ended` and frees the
browser buffer. `progress` is a finite number in `0..=1`, `id` is exactly 32
lowercase hex characters, `sha256` is exactly 64 lowercase hex characters and
`size` is an integer `1..=67108864`.

`chunk` is the bounded transfer path: `offset` is an integer byte offset in
`0..size` and `data` must be the standard padded base64 text of exactly
`min(393216, size - offset)` raw bytes (`393216` raw bytes, at most `524288`
base64 characters). The server validates the offset echo, the base64 alphabet
and that exact decoded length against the size it recorded from the `ready`
result, so a truncated or spliced transfer is a protocol error rather than a
silently corrupt file. The bridge tracks at most `8` transfers per connection
and forgets them on `end`, disconnect or shutdown; `chunk` and `end` for an
untracked id are rejected. `offset` values outside the recorded size are
rejected before the browser sees them.

Tool failures use `isError: true` with one text item holding the compact video
envelope `{ "ok": false, "error": { "code": ..., "message": ... } }`. Any other
`error` fields are allowed, `code` is a non-empty lowercase snake-case token
(for example `invalid_argument`, `byte_cap_exceeded`, `encode_failed`,
`unsupported_environment`, `wrong_format`, `abort`, `unknown_transfer`) and
`message` is non-empty. Invalid arguments are reported by the browser this way;
a successful video result for arguments the server could not validate is a
protocol error (`1002`), exactly like a malformed preview result.

### Bounds, timeouts and failures

- Maximum HTTP upgrade header block: `8192` bytes.
- Maximum WebSocket message and outbound request payload: `8388608` bytes
  (8 MiB), including the complete preview text-plus-image result. Incoming
  oversized frames get close `1009`; an oversized outbound request fails
  without sending.
- Video export: maximum one file `67108864` bytes (64 MiB), maximum one chunk
  `393216` raw bytes, at most `8` tracked transfers per connection. A `clips`
  batch starts one transfer per clip, so it is bounded at `8` clips and is
  refused locally when it would not fit with transfers that are still open. The
  transport limits above are unchanged by the chunk size.
- Handshake timeout: `5 s`; first-message auth timeout: `5 s`; correlated
  `tool_result` timeout: `30 s`; each outbound WebSocket write: `5 s`.
- Client frames must be masked; server frames are unmasked. Ping is answered
  with pong; fragmented text messages are accepted up to the payload bound.
- Before a peer connects/authenticates, or after the peer disconnects/times
  out, `tools/call` returns a JSON-RPC error with code `-32603` and a
  `bridge unavailable:` / `bridge timeout:` / `bridge protocol error:` /
  `bridge error:` message.
  There is no private-store fallback. `initialize`, `ping` and `tools/list`
  still work locally. Disconnect while a request is pending fails that request
  immediately.
- On MCP stdin EOF (or input failure) the server sends WebSocket close `1000`
  to the peer, closes the socket and exits `0`. On clean shutdown without a
  peer it also exits `0`. Normal browser disconnect closes the socket and leaves
  MCP available only for local protocol methods and bridge-unavailable tool
  errors until stdin EOF.

## Tests

Every suite runs on Node builtins and needs neither a browser nor a Rust
toolchain. Run them from the project root.

```sh
node --test animator/mcp/tests/protocol.test.mjs      # stdio framing, errors, EOF
node --test animator/mcp/tests/protocol-tools.mjs     # tools.json shape and bounds
node --test animator/mcp/tests/standalone.mjs         # standalone tool surface
node --test animator/mcp/tests/standalone-validation.mjs # malformed requests and stale revisions over the JSON-RPC loop
node --test animator/mcp/tests/standalone-checkpoint.mjs # checkpoint save, restore, compare, isolation over real WASM
node --test animator/mcp/tests/standalone-motion-library.mjs # snapshots, collisions, partial transfer, shared-store serialisation and reopen
node --test animator/mcp/tests/standalone-cross-rig.mjs      # regeneration, proportions, retarget, limits, repair and native sheets
node --test animator/mcp/tests/standalone-variants.mjs # two-proposal sample comparison over real WASM
node --test animator/mcp/tests/standalone-mesh-weights.mjs  # mesh weight commands over real WASM
node --test animator/mcp/tests/standalone-mesh-correctives.mjs # corrective shapes over real WASM
node --test animator/mcp/tests/standalone-linked-mesh.mjs   # linked mesh commands over real WASM
node --test animator/mcp/tests/standalone-bone-path.mjs     # bone path constraint over real WASM
node --test animator/mcp/tests/standalone-weighted-path.mjs # weighted path drivers and chain-scale placement over real WASM
node --test animator/mcp/tests/standalone-shear-path-tint.mjs # combined shear, path deformation and two-color tint over real WASM
node --test animator/mcp/tests/standalone-combined-acceptance.mjs # all four features in one project, refinement, undo, versions and export over real WASM
node --test animator/mcp/tests/standalone-two-bone-switch.mjs # IK/FK switch commands over real WASM
node --test animator/mcp/tests/standalone-inheritance.mjs   # inheritance flags over real WASM
node --test animator/mcp/tests/standalone-reparent.mjs      # set_node_parent over real WASM
node --test animator/mcp/tests/standalone-slot-range-masks.mjs # v4 slot range masks over real WASM
node --test animator/mcp/tests/standalone-contact-points.mjs # contact and support points over real WASM
node --test animator/mcp/tests/standalone-blend-mode.mjs    # slot blend modes over real WASM
node --test animator/mcp/tests/standalone-rig-from-annotations.mjs # anchor/link build_skeleton over real WASM
node --test animator/mcp/tests/standalone-parameter-driver.mjs # parameter driver constraint over real WASM
node --test animator/mcp/tests/standalone-constraint-order.mjs # constraint order, influence, drivers over real WASM
node --test animator/mcp/tests/standalone-symmetry.mjs # pairing commands and bounded symmetry inspection over real WASM
node --test animator/mcp/tests/standalone-rig-summary.mjs # bounded rig summary roles, pairs, contact chains and unknown nodes over real WASM
node --test animator/mcp/tests/standalone-contact-windows.mjs # explicit, inferred and unsupported contact windows over real WASM
node --test animator/mcp/tests/standalone-motion-report.mjs # aggregated report checks, absent evidence, refusals and measured bytes over real WASM
node --test animator/mcp/tests/standalone-walk-cycle-gait.mjs # walk-cycle gait: authored roles, planted feet, proportions, style, locks, undo and unsupported rigs
node --test animator/mcp/tests/standalone-walk-phase-defaults.mjs # walk-cycle phases: alternating default, explicit overrides, drift, seam and undo over stdio
node --test animator/mcp/tests/standalone-walk-sheets.mjs # native walk sheets: full-figure framing, shared camera, contact phases and straight-arm overlap (needs the built sidecar, skips without it)
node --test animator/mcp/tests/standalone-motion-intents.mjs # composed smooth, reduce, retime, pin, mirror, anticipation and follow-through over real WASM
node --test animator/mcp/tests/standalone-preview-rollback.mjs # documented inspect, preview, commit and rollback round trip
node --test animator/mcp/tests/standalone-native-preview.mjs # native preview arguments, containment, failures, immutable store and stdio dispatch
node --test animator/mcp/tests/native-preview-discovery.mjs # sidecar discovery, explicit override, capability diagnostics and a real textured PNG through stdio (needs the built sidecar for its render step)
node --test animator/mcp/tests/standalone-storyboard.mjs # storyboard frames, budgets, event/issue sampling and handle expiry
node --test animator/mcp/tests/standalone-storyboard-detail.mjs # detail crop, poses and onion from a stored sheet, staleness and bounds
node --test animator/mcp/tests/standalone-storyboard-representative.mjs # representative selection, context reservation, categories and budgets over real WASM
node --test animator/mcp/tests/storyboard-native-preview.mjs # real sidecar sheet: cells, camera, frame map, handles and budgets (needs the built sidecar, skips without it)
node --test animator/mcp/tests/standalone-compare.mjs # comparison arguments, seconds/phase planning, budgets, composition and discovery
node --test animator/mcp/tests/standalone-compare-native.mjs # real sidecar comparison: labelled rows/columns and samples under runs/compare-native (needs the built sidecar, skips without it)
node --test animator/mcp/tests/standalone-export-json.mjs # JSON export reopens with the same sampled poses
node --test animator/mcp/tests/image-alpha-standalone.mjs # independent PNG alpha coverage, regions and bounds without a browser
node --test animator/mcp/tests/standalone-assets.mjs # project asset list/bind/replace/unbind/convert, region refusals, save/reopen and one real native preview render (needs AVENGINE_ANIMATOR_NATIVE_PREVIEW for the render)
node --test animator/mcp/tests/targets-select-mesh.test.mjs # mesh weight pages through select
node --test animator/mcp/tests/bridge-simulated-peer.mjs  # bridge wire and peer
```

`protocol.test.mjs` drives the real entry point through injected stub owners and
covers `initialize` negotiation, the full JSON-RPC error set, notification and
blank-line silence, framing across chunk boundaries, the opt-in request bound
and a clean EOF exit with stdout carrying JSON-RPC only. `standalone.mjs`
exercises the factory directly, asserting on the rendered `CallToolResult` text,
envelope shape and revision behaviour, including a batch that fails on its last
command: the document and revision stay put, a redo staged before the failure
still applies, and a committed batch is one undo step. Its preview checks cover
the proposal-versus-commit comparison (the reported diff equals the difference
the commit actually makes), a stale revision and an invalid late command
returning the commit's own refusal, a staged redo surviving any number of
previews, the `preview.mjs` bounds and key alignment, and the unchanged commit
path when the switch is omitted. `standalone-validation.mjs` drives the real
framing loop against isolated stores: malformed JSON-RPC lines never reach the
document, malformed tool arguments and stale apply, undo or redo revisions
leave the document text, revision and history unchanged, and only the refusal
envelope changes. `standalone-variants.mjs` covers the two
proposal comparison over the same real stores: both batches applied to
independent copies of one original animation, the three-way sampled values and
world propagation to a child that kept its own locals, a node filter, identical
proposals agreeing at every time, a stale revision and a refused or unparsable
second batch carrying their own error and `variant`, argument validation, and
the document, revision, undo, redo and checkpoints staying put on success and on
every refusal, plus the `VARIANT_LIMITS` bounds. `standalone-preview-rollback.mjs`
runs the guide's own round trip on the Orbit fixture: the rig summary, a
preview whose reported diff the commit then makes, the unchanged revision and
document text during that preview, the byte-identical document after undo, and
the paired pose swap with its undo and its own-inverse repeat. `bridge-simulated-peer.mjs` runs one
ephemeral listener with a simulated browser peer: exact-Origin and secret
authentication, verbatim `animator_generate` forwarding and result passthrough,
a batch `animator_apply` forwarded as one request with its refusal echoed back,
a `preview` request refused instead of forwarded as a write, a two-variant
comparison forwarded verbatim with its comparison and variant refusal envelopes
echoed, correlated success
and `isError` proxying, preview text-plus-image results,
checkpoint comparison envelopes accepted and malformed ones refused,
invalid and oversized results, the full `animator_export_video`
begin/status/chunk/end lifecycle with bounded chunks, one batch `begin` that
answers with a started clip and a refused one under the same text item, a batch
refused locally when it cannot fit the transfer bound or when its arguments are
not closed, rejected argument and
result shapes, the outbound payload cap, wrong-origin HTTP 403, wrong-token close
`1008`, pending/disconnected tool-call failure without local fallback, and a
clean stdin-EOF shutdown with WebSocket close `1000`.
`standalone-export-json.mjs` closes the export round trip over the real
store: it samples reference poses at several clip times, exports the document
as JSON with `animator_export`, reopens that exact text with `animator_open`
and compares the sampled poses again for the shipped Orbit project and for an
authored rig with constraints, a mask, an additive slot, a spring history and
an inheritance flag. Each case also checks the reopened summary, that a second
export is byte-identical, that omitted defaults stay omitted and that the
exported text is still a closed schema: an appended unknown member is refused
as `parse_error` with the loaded document and revision unchanged, while unknown
export argument fields and formats stay refused as before.

`standalone-shear-path-tint.mjs` authors shear, keyed path deformation and both
tint ends in one `animator_apply` batch on an in-memory v8 fixture: one revision
and one measured reply, an off-chain bone and a constrained chain joint that
both keep their sampled shear while the chain stays on its arc-length samples,
one undo and redo step, a save and reopen with the same document and pose, a
legacy v1 document that keeps its bytes and rises to v7 and then v8 one feature
at a time, and a v7 document refused for its v8 path tracks.

`standalone-combined-acceptance.mjs` puts all four animated features in one
project built from [`tests/combined-project.mjs`](tests/combined-project.mjs):
an animated range mask over a tinted slot, keyed shear on an off-chain bone and
on a constrained chain joint, keyed path placement and deformation, and both
tint ends. It checks the compact reply sizes, the sampled pose and outline, two
manual refinement edits as their own undo steps, a save and reopen in RON and
JSON with the same bytes and pose, and the version boundaries in both
directions: a legacy v1 document gains one minimum version per feature, a v8
document refuses the v9 mask keys, and the same project without them still
loads as v8 with its shear, path tracks and tint. The browser twin
`animator/editor/tests/combined-stage.mjs` renders that exported project on
WebGPU and on the WebGL2 fallback and judges mask activation, the keyed
offset, the interpolated tint, the path and shear silhouettes and the PNG and
sprite-sheet exports as text probes.

Parity with the removed Rust implementation is checked differentially against
an externally built binary. The Rust binary is a read-only oracle: it is spawned
through stdio, never written to, and no runtime code imports or spawns it:

```sh
ANIMATOR_MCP_ORACLE="${CARGO_TARGET_DIR:-runs/animator/target}/debug/avengine-animator-mcp" \
  node --test animator/mcp/tests/standalone.parity.mjs
```

Both surfaces start from nothing and receive an identical request sequence; every
tool result text and `isError` flag must match byte for byte, except for the
documented gaps against the frozen oracle. The Rust implementation was retired
when the Node surface replaced it, so it cannot report what was added after:
the `order`, `limits`, `symmetry`, `contact_points` and `rig` inspect modes, the
`preview`, `sample` and `variants` apply arguments, later command variants and
the jerk, path turn and segment stretch diagnostics. Only those gaps are
reconciled, and only by growth: an unknown mode may list only the documented
modes prefix-first, apply arguments likewise, command lists may only add
variants before the Node reply's abbreviation cut, and an added diagnostic is
dropped only when the oracle reply lacks it. A removed, renamed or reordered
entry still fails. Without `ANIMATOR_MCP_ORACLE` the check is skipped, so a
checkout without a Rust build still passes. The dedicated parity test
`the frozen oracle predates the added animator_inspect modes and diagnostics`
exercises each gap and its limits directly. `tests/protocol-tools.mjs`
additionally keeps `tools.json`
structurally valid, keeps the shared `$defs` block resolvable and bounded,
checks that every mesh weight command variant is closed, bounded and matches
the Rust field types (boolean locks, optional numeric automatic locks, non-empty
selections and influences, the `u16` vertex ceiling and the `u32` smoothing
iteration range), checks the two linked mesh, the three mesh vertex,
the three sparse mesh deformation and the mesh diagonal variants the same way,
the diagonal keeping its exact `edge` pair closed and bounded, keeps the
two two-bone IK/FK switch variants and the parameter driver closed and
complete, keeps the bone path constraint closed over a contiguous chain, an
authored open or closed path, positive spacing and a finite start, keeps the
corrective shape variants and their closed `corrective_shape` payload bounded
to the authored degree range and the `u16` offset ceiling, keeps the two slot
range mask variants closed over an id, one bone, an inclusive `first`/`last`
pair and a three-point `vec2` polygon, keeps `set_node_parent` closed over a
node, a nullable parent and nothing else, keeps the annotation patch operations
closed over their exact fields, keeps both symmetric pair commands closed over
their typed `objectRef` references and the closed eleven-kind `objectRef` union
complete, keeps the `animator_inspect` symmetry fields bounded, keeps the
`build_skeleton` anchor and link shapes closed and bounded, keeps the contact
point and two-variant comparison arguments covered, exercises the documented
mirror-pose swap as one symmetry read plus one atomic patch in both standalone
and bridge modes, and keeps the size budgets
— 33 KiB legacy standalone, 10 KiB additive, 2 KiB shared checkpoint, 2 KiB
shared reach, 2 KiB shared variants and 55 KiB bridge for its seventeen
original names, plus the documented 2 KiB incremental caps that cover the
shared checkpoint, reach and variants entries in bridge mode.
Against main's 26/47 KiB standalone and bridge ceilings, the identical additive
and checkpoint groups are unchanged and the +4188 B from the symmetry surface
makes 30/51 KiB the minimal no-slack increases; the later contact point and
preview overlay merges add 402 B and 696 B, so the current 31/52 KiB ceilings
carry the merged lists with 1016 B and 2008 B of headroom. When
`AVENGINE_ANIMATOR_MCP_BIN` points at a server

binary, it keeps the advertised definitions byte-for-byte identical to the
previous server. The end-to-end editor
clients live in [`../editor/tests`](../editor/README.md#local-mcp-connection).

A measured audit of one private stdio session on a biped, a nonhuman and a
mechanical rig — step timings, response bytes, token estimates and the gaps it
found — is in [the motion authoring baseline](../../docs/motion-mcp-baseline.md).

## Rebuilding the Rust reference

The editor, the launcher and this server are Node-only; no user task needs Rust.
The Rust workspace still holds the authority for parsing, validation,
revisioning and sampling, and the WebAssembly package that this server loads is
its build product. Rebuild it, or the batch CLI, only when changing those crates:

```sh
# WebAssembly package the editor and this server import
CARGO_TARGET_DIR="$PWD/runs/animator/target" \
  bash animator/crates/wasm/build.sh animator/crates/wasm/pkg

# Batch CLI (validate, inspect, sample, convert, apply)
export CARGO_TARGET_DIR="$PWD/runs/animator/target"
cargo build --manifest-path animator/Cargo.toml -p avengine-animator-cli
```

The Rust MCP crate (`avengine-animator-mcp`) is no longer part of this
workspace; supply its binary externally through `ANIMATOR_MCP_ORACLE` when
differential parity has to be re-run. `animator/crates/wasm/pkg` ships five
committed files so a clean clone runs the Node-only studio with no Rust
toolchain; see the [repository guide](../../AGENTS.md#conventions).
