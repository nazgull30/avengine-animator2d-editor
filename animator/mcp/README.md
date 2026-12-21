# animator MCP

Local Model Context Protocol (MCP) server for the animator editor, written in
Node ESM as `server.mjs`. One process owns exactly one optional document store,
performs no network, no shell and no file access of its own, and keeps no state
between processes. Filesystem features are opt-in: calls that read or write
project files, image assets, atlas records, PSD imports, motion-library files or
Review Player HTML require a host-named allowed root
(`AVENGINE_ANIMATOR_MCP_PROJECT_ROOT`, or the tool's own root where documented);
without it they answer `project_unavailable` or `no_project` and touch no file.
It needs Node 22.12+ and nothing else: the document store and runtime sampler
arrive as the prebuilt WebAssembly package in
[`../crates/wasm/pkg`](../crates/wasm/README.md), so running the editor and its MCP
server requires no Rust toolchain.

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
There is no editor selection in a standalone session.
`AVENGINE_ANIMATOR_MCP_SCOPED_EDITING=1` (or `true`) is the host's explicit
opt-in to strict scoped editing: every write that cannot be proven inside that
clip and mask is then refused before the store is touched.
`AVENGINE_ANIMATOR_MCP_PROJECT_ROOT` is the absolute allowed root shared by the
standalone file-backed tools: [`animator_project`](#filesystem-projects),
[`animator_assets`](#project-assets-without-a-browser), [`animator_atlas`](#atlas-pages-without-a-browser),
[`animator_psd`](#photoshop-layers-without-a-browser), [`animator_export_html`](#review-player-html-export)
and the motion-library store. When it is set, these tools read and write relative
paths below it; when it is unset or not absolute those calls answer
`project_unavailable` or `no_project` and no file is touched.
`AVENGINE_ANIMATOR_NATIVE_PREVIEW` optionally names the absolute locally built native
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
| `generate-feedback.mjs` | Structured feedback for `animator_generate` walk cycles: the one rule the standalone layer shares, naming each binding whose generated track an enabled IK constraint re-solves so the clip stays generated and one target key is the correction (`ik_overrides_generated_binding`) |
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
| `image-alpha.mjs` | Independent PNG and static WebP alpha coverage for standalone conversion and atlas sheets: header bounds, row-major PNG decoding with `node:zlib`, shared WASM WebP decoding, explicit-region checks and the conversion cap |
| `assets.mjs` | Standalone `animator_assets`: project-relative listing, binding, byte replacement, region checks, unbinding and alpha-extracted image-to-mesh conversion over the shared project guards |
| `atlas.mjs` | Standalone `animator_atlas`: bounded summaries, region pages, search, one labelled PNG preview, a read-only bidirectional region-to-attachment join across skins, and version-safe region authoring (`create`, `crop`, `rename`, `adjust`, `import`) over project atlas records and their document attachments, with the shared project guards, trim and quarter-turn reconstruction, measured alpha, an in-memory state-by-state record journal that keeps `animator_undo`, `animator_redo` and a paired `animator_checkpoint` restore in step, and `lock`/`unlock` of attachment authoring locks in the same batch |
| `atlas-segmentation.mjs` | Shared deterministic alpha segmentation of one atlas page: connected components, sparse and clipped proposals, a confidence per proposal, the area, region and pixel caps, and the merge, split, rectangle, accept and reject corrections the editor and an evaluation reuse |
| `atlas-region-eval.mjs` | Evaluation-only comparison of blind segmentation with authored rectangles: per-part ink ownership, padding and two quarter-turn anchorings, matched, split, merge, miss and undeclared classification with ambiguity codes, pixel coverage kept apart from exact rectangle matches, page-qualified identity across a page list with repeated coordinates, explicit bound corrections, a confidence aggregate and a minimum-area recovery ladder; it imports nothing outside the two atlas modules, so it never runs in the editor, the server or a build |
| `psd.mjs` | Standalone `animator_psd`: a bounded Node decoder for 8-bit RGB PSD with explicit PSB, 16-bit and CMYK refusals, the slot, attachment and texture document shape preview or one revisioned replacement applies, and atomic layer PNG writes under the shared project guards; `tests/standalone-psd.mjs` checks it over real stdio. |
| `review-export.mjs` | Standalone-only `animator_export_html`: interactive live-WASM Review Player HTML export over the current snapshot or ordered relative project files, guarded path and overwrite checks, atomic temporary-sibling publish and compact results; assembly is injectable and defaults to the shared `animator/review` core and builder |
| `review-jobs.mjs` | Bounded review export jobs: concurrency and runtime limits, terminal TTL with expired-id tracking, cooperative cancellation, progress merging and session-close cleanup |
| `frame-selection.mjs` | Representative frame selection for `animator_storyboard`: category mapping over summary peaks, motion-report findings and contact windows, an even-context reservation and a bounded cell budget |
| `tools.json` | The single copy of the twenty-six `tools/list` definitions, the canonical inventory in [Tools](#tools) |
| `tests/` | Node test suites, including the optional external-oracle parity check |

The owner factory resolves to `{ call(name, args), close() }`, where
`await call` returns an MCP `CallToolResult` (`content`, optional `isError`) and
`close` may be async. `server.mjs` imports the factory lazily, so the stdio
layer, the store and any external oracle binary stay independent.

Module resolution is Node builtins only, so no dependency is needed; if one is
ever declared it belongs in an `animator/mcp/package.json` pair with its
lockfile, must be pure JavaScript with no native addon, and is shipped from
`animator/mcp/node_modules` by the [portable packer](../../scripts/portable.md).

## Tools

`tools/list` advertises all twenty-six definitions, every one
of them served by the standalone store: the nine original document tools,
`animator_select` and `animator_patch`, `animator_checkpoint`,
`animator_reach`, `animator_variants`, `animator_native_preview`,
`animator_motion_library`, `animator_motion`, `animator_storyboard`,
`animator_compare`, `animator_project`, `animator_assets`,
`animator_atlas`, `animator_psd`, `animator_rig`, `animator_mesh` and
`animator_export_html`.
The nine
original tools keep their names, arguments, results and error codes; the
additions need no protocol revision change and no mode switch. The one additive
argument is `animator_apply`'s optional `preview` switch, together with the
`variants` and `sample` members that compare two proposals; each changes
nothing when it is omitted. See [Previewing a batch](#previewing-a-batch) and
[Comparing two proposals](#comparing-two-proposals).

`animator_select` and `animator_patch` are composed in `server.mjs` from the
legacy tools: one `animator_inspect { mode: "snapshot" }` read, then a local
`selectTargets`/`patchTargets` call from `targets.mjs`, then at most one
`animator_apply { command: { type: "replace_document" } }` at the caller's
`base_revision`. A refused operation or a stale revision therefore writes
nothing, and the store only ever sees the two legacy calls. The composed calls
are serialized with every other tool call, so no request can land between the
read and the write. See [tests/targets.md](tests/targets.md) for the shapes.

`animator_reach` is composed in `server.mjs` from legacy calls too: one
`animator_inspect { mode: "snapshot" }` read, one dry `animator_sample` of the
root frame, one atomic `animator_apply` `replace_document` that adds the target
node and IK constraint, and one `animator_sample` that evaluates the solved
tip. The store therefore sees only legacy tool names.

`animator_checkpoint` keeps its snapshots in the MCP process,
beside the document store they capture. The owner applies fixed bounds
(8 snapshots, 64-character names, 4 MiB of document text) and one revision
guard: `save` records the revision it captured, and `restore` commits the
snapshot as one `replace_document` at the caller's `base_revision`, so a stale
request writes nothing and a successful restore stays one undo step. A save
never replaces a name without `replace: true` and never drops another snapshot
to make room, so a refused save leaves the old snapshot and both history stacks
intact.

`animator_assets` serves project files and needs no browser: it lists
declared textures with their file state, binds a project-relative PNG or WebP,
replaces bound bytes while holding every declared region, unbinds a declaration
and converts one image attachment to a mesh from the bound PNG or static WebP
pixels (static lossy and lossless WebP where PNG pixels are accepted; animated
WebP is refused). See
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
  Explicit `mode: "landmarks"` returns bounded, deterministic
  layer-to-landmark proposals read from document slots and rest-pose skeleton
  nodes, described in [Landmark proposals](#landmark-proposals).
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
  [Bounded clip pages and the authorized layer scope](#bounded-clip-pages-and-the-authorized-layer-scope), the six skeleton and part commands in
  [Skeleton and part commands](#skeleton-and-part-commands), `batch`)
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
  warnings and reported 1544 B before and 1833 B after report evidence in a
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
  in-session snapshots. `operation: "save"` captures the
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
  Snapshots belong to the loaded document: the store starts an empty namespace
  after a successful `animator_open` (a failed open keeps it), and no snapshot
  outlives that open or shares revisions or history with another document. Typical
  reset. Two surfaces never share snapshots, revisions or history. Typical
  recovery: save `initial` right after `animator_open`, edit freely, then
  `restore` `initial` at the current `base_revision`. The operations do not
  ride on `animator_undo` or `animator_redo`: both are legacy parity names
  whose schemas must stay byte-identical to the previous server. The separate
  tool is therefore the compatible shape, and its measured incremental cost is
  1856 B (1855 B of definition plus its list separator) inside a dedicated
  2 KiB budget instead of a raised legacy ceiling.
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
- `animator_rig { operation, anchors, links?, slots?, constraints?, locked?,
  selection?, base_revision? }` — turn confirmed or inferred landmarks into
  one editable rig plan. `operation: "preview"` returns
  `{ ok, revision, plan }` and writes nothing; `operation: "apply"` commits
  the same plan as one revisioned batch at the required `base_revision`, so a
  stale request writes nothing and one `animator_undo` removes it. A locked
  node keeps its authored pivot, rest transform and length across a rerun,
  and an explicit `selection` accepts only the named chains and their
  descendants. See
  [Automatic rig from landmarks](#automatic-rig-from-landmarks).
- Recovery has both paths: the checkpoint tool above, whose snapshots live
  in the MCP process, and the tool-free path where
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

  `target: "pose"` runs the shared runtime `diagnose_pose_defects` over a
  serialized `PoseDiagnosticRequest` through the WebAssembly adapter's
  `pose_diagnostics_json`, so the MCP surface derives no geometry of its own.
  `mode: "summary"` returns complete per-kind counts (`gap_count`,
  `detached_part_count`, `clipping_count`, `inverted_triangle_count`,
  `unstable_weights_count`), `finding_count`, `findings_truncated` and the
  runtime `healthy` verdict; `mode: "full"` returns the complete bounded
  runtime report; `mode: "issues"` returns one bounded page of its ordered
  findings. Each page entry names a stable `detail` index
  (`report.findings[N]`), the finding's stable `id` and sample `time_s`, its
  `kind`, `slot`/`attachment`, and the affected `vertices`, `islands`,
  `triangles` or `triangle` index with the measured `value`, crossed
  `threshold` and `unit` — exactly the addresses an existing `animator_mesh`
  `paint`/`correct` or `animator_apply` weight command needs, so a reviewer
  corrects one reported location instead of re-deriving it. `limit` is 1 to
  64 (default 16) and the page is a prefix of the runtime's fixed
  time/kind/geometry order. Pose diagnostics accept the five
  `PoseDiagnosticThresholds` members (`max_gap_units`,
  `max_detachment_growth_units`, `min_overlap_area_units2`,
  `max_stretch_ratio`, `max_weight_gradient`) and reject `contact_windows`,
  `joint_limits` and `report`. Runtime failures use
  `error.code = "pose_error"` with the runtime `kind` and fields
  (`unknown_clip`, `unknown_skin`, `unknown_pose`, `invalid_duration`,
  `invalid_sample_count`, `invalid_threshold`, `binding`, `sampling`). The
  reported times are ordinary clip times, so `animator_storyboard { times_s }`
  or `animator_native_preview` renders the existing contact sheet for the bend,
  twist and extreme clips instead of a second sheet format. With the sidecar
  configured, `tests/standalone-pose-sheets.mjs` pages each clip's findings,
  hands their unique `time_s` values (or the evaluated grid for a healthy
  control) to `animator_native_preview` unchanged, and writes one PNG per case
  plus a numeric manifest below `runs/pose-diagnostics/`; it reads only PNG
  header sizes, never pixels:

  ```sh
  AVENGINE_ANIMATOR_NATIVE_PREVIEW=/abs/path/avengine-animator-native-preview \
  AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT=$PWD \
  node --test animator/mcp/tests/standalone-pose-sheets.mjs
  ```

  Pose and mesh diagnostics accept 1 to 512 samples at runtime; the pose schema
  branch narrows the shared advertised floor to 1 for pose requests only,
  without changing the motion or mesh bounds. `sample_count: 1` evaluates
  exactly the clip's `t = 0` pose,
  reports `samples_evaluated: 1` and `sample_dt_s: 0`, and adds no padded
  duplicate, while a two-sample non-looping clip covers `t = 0` and
  `t = duration_s`. Reads never mutate the document, revision, weight locks
  or undo history.
  reports `samples_evaluated: 1` and `sample_dt_s: 0`, and adds no padded
  duplicate, while a two-sample non-looping clip covers `t = 0` and
  `t = duration_s`. Reads never mutate the document, revision, weight locks
  or undo history.


  [`tests/fixtures/mesh-defects/`](tests/fixtures/mesh-defects/) is the weighted
  regression fixture for these two diagnostics and for the shape of mesh
  workflow output. One RON document isolates a bend, a twist, an extreme pose,
  a seam gap, a clipped part, a detached island, a folded triangle and a hard
  weight split, each with a healthy control in the same pose, and pins stable
  ids. Its [README](tests/fixtures/mesh-defects/README.md) records the measured
  baselines and the gaps the existing checks cannot report;
  `tests/standalone-mesh-defects.mjs` runs them over the committed package.
  `tests/standalone-pose-diagnostics.mjs` drives the pose target over the real
  stdio server on the same fixture: the stable ids and sample times for the
  gap, detached, clipped, folded and unstable-weight cases, the healthy
  controls, bounded pages and complete counts, relaxed thresholds, explicit
  refusals that write nothing, persistent locks that keep a hard split through
  a correction, two undos that return the baseline report, a locked and a
  stale write refused before one selective key edit resolves a clip while its
  sibling stays unchanged and one undo restores the baseline exactly, one- and
  two-sample evaluations without padding, and finding times that plan and
  render the existing native contact sheets for the bend, twist and extreme
  clips.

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
node --test animator/mcp/tests/standalone-walk-phase-defaults.mjs # walk-cycle phases: alternating default, explicit overrides, drift, seam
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
argument; it is the only way the tool is enabled.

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
text that would be written, so a concurrent edit is `revision_conflict`. This
tool and `animator_rig` report the same pair as the store's `stale_revision`:
`expected` is the revision the caller requested and `actual` is the current
revision, so a client reconciles every refusal one way.
Unreadable input is `file_not_found`, `read_failed`, `not_text` or
`file_too_large`; an invalid root is `project_unavailable`; and any filesystem
write error is `write_failed`. Under strict scoped editing
(`AVENGINE_ANIMATOR_MCP_SCOPED_EDITING=1`) a save is refused with
`unscoped_write`, because a whole-project file write cannot be proven to address
the authorized clip and mask, while `open` still passes through the same store
load the scope layer already gates.

The tool never opens a browser or a socket: it reads and writes the one file
and delegates every document operation to the owner below it, so no launcher
or port is involved. See
[`tests/standalone-project.mjs`](tests/standalone-project.mjs) for the disk
reopen, overwrite, external-edit, failed-write and browser-free checks.

The same folder is the handoff between a person and an agent, and
[`tests/standalone-human-handoff.mjs`](tests/standalone-human-handoff.mjs)
checks both directions on one project file. An agent rigs from confirmed
landmarks and saves; the person's own save corrects a joint and locks it; a
fresh session reopens the file, reanalyses the corrected landmarks and saves
again. That run pins the folder's preservation contract: the locked joint
keeps its pivot, rotation, scale and length byte for byte, a moved landmark
moves exactly one joint, a preview writes nothing, and one undo restores the
reopened document. A save made after the person's edit is `external_edit` and
leaves their bytes on disk, and reopening that edit and saving it is
byte-identical to the reopened export. Both revision refusals are covered
there with the shared convention: `expected` is the requested revision and
`actual` is the current one, whether the refusal comes from `animator_rig` or
from a project save. The same run covers an agent-authored contour mesh: its
selective weights and locked vertices survive a person's one-vertex save, a
reanalysis keeps every weight and lock, a stale mesh paint is refused with the
same pair, and one undo restores the reopened mesh while a fresh reopen and
save stays byte-identical. The browser-side half of the same handoff is
[`../editor/tests/agent-handoff.mjs`](../editor/tests/agent-handoff.mjs), which
opens the saved folder in Chromium, makes a joint correction and lock through
the Setup panel, edits one mesh weight and locks that vertex, saves, and lets
a fresh stdio session reopen, reanalyse and paint one vertex before the
editor reopens and verifies both.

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
base64 ceiling one MCP text item can carry, so a budget can never ask for a
reply the session would drop.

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
looping) rendered by the native preview sidecar over wgpu/Metal. A four-cell
256 px sheet of real artwork measures:

```text
native:  1024x296 4 cells, artwork 1024x256, 40 px captions, PNG 74,074 B, text 1,794 B, base64 98,768 B
native discovery:  inspect 458 B, analyze 971 B, 1-32 ms per warm read
snapshot:         21,893 B for the same document
handle replay:    one inspect summary read, no render, no analyze
native detail:    192x232 crop 14,180 B PNG, 29,374 B strip, 21,483 B onion, no sidecar spawn
labels:           caption band 40 px below 256 px artwork, scale 2, 20:1 contrast, no extra image
```

So one sheet costs one to two bounded metadata reads between 0.8 KB and 1.4 KB
and one render whose PNG is returned once as base64. A detail request costs
less: one inspect summary read and no render, because it copies cells the sheet
already paid for. The byte counts are stable; wall-clock figures vary with host
load and a first analyze on a cold process also pays the WebAssembly start.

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
document-framed render at the same times, with one shared camera and framing.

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

The standalone tool runs the same three-throwaway-store comparison through its
WASM session and returns the same
envelopes, including `variant` on a refused batch and the indexed parse-error
message. The live document, revision, UI, undo/redo stacks and staged redo entry
stay untouched; `tests/preview-apply.mjs` covers the editor module over the
committed WASM package.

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
The same comparison is available from the snapshot store's checkpoint action.

A refusal is the store's own failure envelope at the live revision and the same
`isError` result a commit returns, so an invalid late command in a batch reports
the store's code and message (for example, `unknown_id` and the missing node name) without a diff, and a stale
`base_revision` reports `stale_revision` with `expected`/`actual`. Omitting
`preview` or passing `false` keeps the commit path byte-identical to before.

The standalone tool applies the request to a throwaway copy of the private
snapshot, so nothing is committed and the live revision and document stay
untouched.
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
exercised by `node --test animator/mcp/tests/standalone-preview-rollback.mjs`.

## Reaching an IK target

`animator_reach { base_revision, chain, target, skin, time_s, clip?, pose?, pole?, iterations?, tolerance? }`
solves a parent-to-child IK chain to a document-space point at one sampled
pose. `target` is `{x, y}`, `pole` is an optional `{x, y}` hint or `null`,
`iterations` defaults to `32` in `1..=1024` and `tolerance` defaults to `0.001`
and must be positive. The request is closed and `chain` must name existing
nodes in parent-to-child order without duplicates; it may not include the
single skeleton root, because the new target node is parented to that root.

The tool is composed from the legacy tools only, over one private store path. It reads one `animator_inspect` snapshot, dry-samples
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
1095 B alone, 1094 B appended). Standalone and stdio coverage lives in
`tests/standalone-reach.mjs`:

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
Set `AVENGINE_ANIMATOR_MCP_BIN` to run the same client against an externally
built server binary instead of the bundled Node entry point.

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
The advertised standalone surface, including order and limit inspection, the
closed symmetric pair commands, the bounded symmetry and rig summary modes, the
contact point commands, the variant comparison arguments and the parametric
motion tool, is budgeted in blocks: a 43 KiB legacy ceiling, a 12 KiB additive
patch group, and 2 KiB increments for the checkpoint, reach, variant, native
preview, motion and comparison owners, each measured on its own.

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

## Skeleton and part commands

Six closed commands cover the editor's rig and slot edits. Each is one
revision and one undo step; a refusal leaves the document, the revision and
both history stacks untouched.

- `add_node { id, parent, local, rest?, length?, name?, inherit_rotation?,
  inherit_scale? }` — place one joint under an existing parent. `id` must be
  new, `rest` defaults to `local`, both inheritance flags default to `true`,
  an unknown parent is `unknown_id`, and a taken id, a non-finite transform, a
  non-positive length or a locked parent is `invalid_argument`, so a bone lock
  protects additions below the bone.
- `set_node_pose { node, local?, rest?, length?, keep_world? }` — rewrite one
  joint's authored fields and nothing else. An omitted field stays as it is,
  and an explicit `null` length clears the authored length. `keep_world`
  re-solves every direct child so its sampled world does not move at the base
  pose, the bind pose and every reference time of every clip through the tracks
  its mask allows, including a clip whose mask excludes the edited joint. A
  frame that would need shear, a singular parent frame or a key on a joint its
  clip mask excludes refuses atomically. A locked bone or track still refuses.
- `set_node_parent { node, parent, keep_world? }` — `keep_world` defaults to
  `true`; `false` keeps the authored locals and clip keys and only changes the
  parent, which is the editor's unbound parent change.
- `mirror_nodes { axis, nodes?, rest? }` — `axis` is `x` or `y`; an empty
  `nodes` list selects every joint. `rest` defaults to `keep`, which leaves
  every bind pose and clip key byte-identical, while `local` re-binds the
  mirrored pose. The rule matches the editor's rig mirror: a root takes the
  axis reflection directly, a joint that inherits both flags follows its
  reflected parent and keeps its local, and a joint that drops inheritance
  gets the reflection its flags allow. A locked bone refuses the whole edit.
- `set_attachment_pivot { slot, attachment, pivot }` — rewrite one
  attachment's `{ offset, rotation_rad }` pivot and nothing else, so the region,
  size, asset, name and every node keep their bytes. An unknown slot or
  attachment is `unknown_id`, a non-finite pivot is `invalid_argument`, and a
  locked attachment or locked asset refuses.
- `set_slot_default_attachment { slot, attachment, skin? }` — select which part
  one slot draws. `skin` defaults to the document's default skin and the part
  must be one that skin places in the slot; an unknown slot or skin is
  `unknown_id` and a part the skin does not place there is `invalid_argument`.

`animator_patch` reaches the same store for parts: `create` accepts
`{ slot, id, name?, asset, region?, pivot?, size }` and `update` accepts
`{ name?, region?, pivot?, size?, slot? }` on `kind: "attachment"`. A node
create or update through the patch remains one `replace_document`, and a typed
`add_node` or `set_node_pose` is the narrower route when a caller wants the
shared lock and keep-world rules without rewriting unrelated document bytes.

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

## Landmark proposals

`animator_inspect { mode: "landmarks" }` proposes one skeleton landmark for each
assembled layer without editing the document. A layer is one document slot in
document order: its stable id, its name (falling back to its default
attachment's name) and the reference-pose anchor of that attachment's pivot.
Landmarks are the skeleton nodes as the authored rest pose places them, so no
clip, sample time or packed cell is ever read as a placement.

The request is closed to
`{ mode: "landmarks", hints?, max_distance?, tie_epsilon?, limit? }`:

- `hints` are at most 256 explicit `{ layer, landmark }` assignments. A hint
  that names an unknown layer or landmark, repeats a layer, or touches a locked
  attachment or locked bone is refused in `rejected_hints` instead of applied.
- `max_distance` is the finite non-negative radius geometry may propose inside,
  in rig units; `0`, the default, disables the geometry tier so an unassigned
  layer is reported as missing instead of snapped to a bone. `tie_epsilon`
  defaults to `1e-9` and is the distance under which two candidates are equal.
- `limit` bounds each returned list to `1..=256` entries and defaults to `64`;
  totals stay complete and `truncated` reports a cut.

Evidence is decided in a fixed tier order: a manual assignment, the layer name,
the shared limb role, then opt-in geometry. A decided layer is not revisited,
and a layer whose name names a side is only proposed onto a landmark of the same
side, so an asymmetric rig cannot silently cross `right_wing` onto the only
`left_wing` it has. Every confidence is fixed by its tier: manual `1.0`, name
`0.9`, role `0.8`, geometry `0.6`. Equal-strength ties are reported in
`ambiguous` with stable node ids in document order and are never settled by
table order.

The reply is
`{ ok, revision, proposals, total_proposals, ambiguous, total_ambiguous, missing, total_missing, rejected_hints, total_rejected_hints, truncated }`.
Each proposal carries `{ layer, slot, attachment, name, role, landmark, basis,
confidence, candidates, hint_source, layer_locked, landmark_locked }`; `missing`
entries carry `{ layer, slot, reason, layer_locked }` with reason
`no-placement`, `geometry-disabled` or `no-landmark`; and `rejected_hints`
entries carry `{ layer, landmark, reason }` with reason `unknown-layer`,
`unknown-landmark`, `duplicate-layer` or `locked`.

A manual assignment is written by the ordinary undoable annotation command:
patch one slot target with the role `landmark:<node id>`.

```json
{"base_revision": 0, "operations": [
  {"op": "set_annotation", "target": {"kind": "slot", "id": "slot.head"},
   "roles": ["landmark:joint_2"]}]}
```

The slot then proposes `basis: "manual"`, `confidence: 1.0` and
`hint_source: "annotation"`, survives a reopen because it is document data, and
undo removes it as one revision. A request hint wins over the same persisted
annotation and reports `hint_source: "request"`. A locked attachment or locked
bone refuses either source with reason `locked`, while the read still reports
`layer_locked` and `landmark_locked` for the evidence it did use.

Every read is deterministic for the same bytes, borrows the document and never
changes the revision, the history or the annotations. In WASM the same read is
`rig_landmark_proposals_json(request)` with the same closed request and envelope.
See
[`tests/standalone-landmark-proposals.mjs`](tests/standalone-landmark-proposals.mjs).

## Object annotations

An annotation attaches caller-owned `roles` and `tags` to one existing project
object. The document format, label grammar, canonical ordering and validation
rules are specified in
[`../README.md#object-annotations`](../README.md#object-annotations); the MCP
surface only exposes them through the two existing target tools, so no tool
name, argument envelope or protocol revision changes. A slot role of the form
`landmark:<node id>` additionally supplies manual landmark evidence, described
in [Landmark proposals](#landmark-proposals).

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
private-session reads and writes. The request shape and refusal rules are in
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
one `replace_document` in the private store.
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

## Automatic rig from landmarks

`animator_rig` turns confirmed landmarks into an editable skeleton plan and,
on request, one undoable rig revision. It is served by the standalone owner
over the shared document planner behind `rig_from_landmarks_preview_json` and
`rig_from_landmarks_apply_json` in `crates/wasm`, so nothing in this layer
decides hierarchy, pivots, lengths, bindings or constraints, and there is no
browser counterpart.

The request is closed to
`{ operation, anchors, links?, slots?, constraints?, locked?, selection?, base_revision? }`:

- `anchors` is required and holds 1 to 128 `{ id, x, y, rotation_rad?, scale? }`
  landmarks in document space. `rotation_rad` defaults to `0` and `scale` to
  `{ "x": 1, "y": 1 }`. Each anchor id becomes one skeleton node pivoted on the
  anchor point.
- `links` holds at most 256 confirmed `{ parent, child }` pairs. When it is
  omitted or empty, one parent per anchor is inferred from the shared
  joint-role vocabulary and the document's single root: a hand joins the
  forearm before the upperarm, a foot the shin before the thigh, and every limb
  joins the strongest chest or lowest pelvis of its own side. A role that
  resolves to neither a chain nor a side, and any id outside the vocabulary,
  falls back to the document root. Inference is deterministic for the same
  request and is marked per node in `inferred_parent`, so a client can ask for
  confirmation of inferred parents without ever guessing a different limb.
- `slots` holds at most 32 `{ slot, bone }` bindings written in the same batch.
- `constraints` holds at most 32 entries with the same shape `animator_apply`
  accepts for `add_constraint`, including `two_bone_ik` over a generated chain.
  A constraint naming a landmark this run does not create, or a node that is
  neither planned nor in the document, is dropped and reported in `omissions`
  instead of refused, so an asymmetric rig keeps its surviving IK.
- `locked` names at most 128 nodes whose authored pivot, rest transform and
  length a rerun must keep. They are planned with `action: "preserve"` and are
  never rewritten, so a manual correction survives regeneration.
- `selection` names at most 128 chain roots. Every selected node and its
  descendants are written, and everything else is planned but omitted with
  reason `unselected`. Omit the field to accept every chain; an explicitly
  empty list is refused with `invalid_argument` and message `selection must
  name at least one chain when the field is present`.

The reply is `{ ok, revision, plan }`, where `plan` is
`{ nodes, slot_bindings, constraints, omissions }`:

- `nodes` are parent before child and carry
  `{ id, name, parent, pivot, rest, length, action, selected, inferred_parent }`.
  `pivot` is the document-space joint origin, `rest` the transform to author
  (always equal to the local pose the planner builds), `length` the Euclidean
  link distance (`null` for a root or a zero-distance link), `action` one of
  `create`, `update` or `preserve`, and `selected` whether the node lies inside
  the requested chains.
- `slot_bindings`, `constraints` (`action: "create" | "update"`) and
  `omissions` report every write and every dropped entry. An omission is
  `{ kind: "node" | "slot" | "constraint", id, reason }` with reason
  `locked`, `unselected`, `missing_landmark`, `unknown_node` or
  `unknown_slot`.

`operation: "apply"` requires `base_revision` and re-plans against the current
document, so a preview is never trusted blindly: a mismatched revision returns
`stale_revision` with `expected` and `actual` and writes nothing. Only selected
nodes, slot bindings and constraints are written, all of them in one atomic
batch, so a success is exactly one revision and one `animator_undo` step, and
every refusal leaves the document, revision and both history stacks unchanged.

```json
{"operation": "preview",
 "anchors": [{"id": "torso", "x": 0, "y": 40},
             {"id": "hand_l", "x": 52, "y": 32}],
 "links": [{"parent": "root", "child": "torso"},
           {"parent": "torso", "child": "hand_l"}],
 "selection": ["hand_l"]}
```

Malformed arguments are `parse_error` with serde's wording; an oversized list,
a negative `base_revision` or a non-string id is refused by the same closed
schema `tools/list` advertises. The planner's own refusals keep their store
codes: `duplicate_id` for an anchor that collides with an existing node,
`invalid_argument` for a link cycle or an empty selection, `unknown_id` for a
selection or slot that names nothing. The committed landmark fixtures under
[`tests/fixtures/rig-from-landmarks/`](tests/fixtures/rig-from-landmarks/) are
replayed against the real WebAssembly package and the real stdio server by
[`tests/standalone-rig-from-landmarks.mjs`](tests/standalone-rig-from-landmarks.mjs).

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


## Mesh weight workflow

`animator_mesh` is the concise authoring surface over the same six weight
commands. It addresses one selected part by `slot` and `attachment`, requires
`base_revision` on every call, and resolves every vertex index and bone id
from the private document instead of asking the caller to enumerate a mesh.
Each workflow is at most one command batch, so it commits one revision and one
undo step; a refusal writes nothing and leaves the history untouched.

| `operation` | extra fields | result |
| --- | --- | --- |
| `rigid` | `bone` | one weight of 1 on `bone` for every mesh vertex; a persistently locked cell keeps its stored share, so `bone` receives only the budget the locks leave over and a vertex already filled by them keeps its state; a locked cell on `bone` that stores a different value is refused atomically; an image attachment is already rigid on its slot bone and is returned unchanged with `changed: false` |
| `contour` | `alpha`, optional `chain` | converts an image part to a textured contour mesh; with `chain` it also spreads automatic weights over the new vertices in the same revision |
| `paint` | `vertices`, `bone_influences` | replaces those vertices with hand-authored rows; a conflicting persistent lock is refused atomically |
| `correct` | optional `mode` (`smooth` or `prune`, default `smooth`), `vertices`, `iterations`, `strength`, `prune_threshold`, `threshold` | smooths or prunes the selection and normalizes it in the same batch |
| `normalize` | optional `vertices` | normalizes the selection with persistent locks pinned |
| `locks` | `locks` (default `[]`) | replaces the persistent `{ bone, vertices }` set; an empty list unlocks the mesh |

A mesh with no bone influences is the rigid baseline: it follows its slot
bone, exactly like an image sprite. `rigid` on an image therefore writes
nothing and keeps the sprite, while `contour` without `chain` converts the
image but leaves the new mesh unweighted. Only `contour` with `chain` (or a
later `rigid`, `paint` or `correct`) commits weights.

`rigid` on a mesh is lock-aware and matches the editor panel's rigid bind
exactly. Per vertex it sums the stored weight of every persistently locked
cell whose bone is not `bone`, gives `bone` the remaining budget
`max(0, 1 - locked_sum)` and writes `0` to every other unlocked cell. Locked
cells keep their exact stored bits, so a vertex whose locked shares already
reach 1 sends `bone` a `0` instead of an impossible sum, and a partially
locked vertex is renormalized around the lock rather than refused. A locked
cell on `bone` itself is authoritative too: it is accepted only when the
document already stores that budget there, and any other value refuses the
whole batch with `invalid_argument` before the store writes, because the
alternative is silently rewriting a lock. The batch sends one row for every
current influence in document order plus `bone` when the mesh does not name
it yet, so a successful bind is exactly the state the editor computes and
still one revision and one undo step.

The contour conversion produces its vertex count only after the store traces
the mask, so a chain-weighted `contour` first runs that one command on a
scratch store loaded from the live snapshot. The recorded count then builds
the conversion and the automatic weights as one batch for the live store; the
live document, revision and history are only read until that single commit.
`alpha` is the same row-major `{ width, height, threshold?, grid_step?,
coverage }` mask `animator_apply` advertises, required when the selected part
is an image and refused on an existing mesh. `chain` is bounded to 32 bones.

Persistent locks are the store's: `paint` refuses a conflicting cell with
`invalid_argument`, and `correct` and `normalize` keep every locked cell
bit-exact. `vertices` is optional on `correct` and `normalize` and defaults to
every vertex; `paint` requires at least one. A `linked_mesh` is refused with
`invalid_argument` naming its concrete source, because geometry and weights
live on the source. An unknown part is `unknown_id` and a stale revision is
`stale_revision` with `expected` and `actual`.

A successful reply is bounded and does not repeat the weight payload:
`{ ok, revision, operation, changed, slot, attachment, kind, vertex_count,
triangle_count, bones, locked_cells }`. `bones` lists the influence rows in
document order, and `locked_cells` counts the persistent locked cells.

```json
{"operation": "contour", "base_revision": 2, "slot": "body_slot", "attachment": "probe.body", "alpha": {"width": 4, "height": 4, "threshold": 0.5, "coverage": [0, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 0]}, "chain": ["torso", "chest"]}
-> {"ok": true, "revision": 3, "operation": "contour", "changed": true, "slot": "body_slot", "attachment": "probe.body", "kind": "mesh", "vertex_count": 21, "triangle_count": 24, "bones": ["torso", "chest"], "locked_cells": 0}
```

[`tests/standalone-mesh-workflow.mjs`](tests/standalone-mesh-workflow.mjs)
drives the tool over the real stdio server on auto-rig output: the image
sprite stays rigid, one contour call converts and weights, one undo restores
the sprite, a contour without a chain followed by `rigid` still gives one
rigid row, a bind over locked shares keeps them and refuses a locked target
without a write, locks survive and protect a paint, a correction stays
normalized, and stale or malformed requests write nothing.


## Bounded clip pages and the authorized layer scope

`document.clip_notes` is commentary anchored to one clip and
`document.clips[].transform_tracks` holds its keys; neither read changes a
pose, key or event. Two additive behaviours sit above the document owner in
[`scope.mjs`](scope.mjs) and run over the private store.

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

- The host sets `AVENGINE_ANIMATOR_MCP_SCOPE_CLIP` to the layer's source clip.
  Without it a scoped edit is refused with `scope_unavailable`. A
  caller-supplied `clip` inside the command never authorizes itself.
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
  `animator_variants` and `animator_motion_library` are refused as a whole. `animator_motion_library` writes snapshot files and
  inserts a reused clip, so the same name-based rule refuses its read-only
  `list` and `read` actions too.
  The gate is name-based, so `animator_motion` is refused as a whole with its
  read-only `catalogue` and `preview` operations too: use `animator_inspect`
  and `animator_select` for reads.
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
  `animator_native_preview`, `animator_storyboard` and `animator_compare`.
- The configured clip is authorized by its own document mask. No other mode or
  stack setting can widen or replace that scope.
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
mode. The configured clip is the single trusted scope and the caller
cannot widen it.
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

## Reading attachments in pages

`animator_select` kind `attachment` is the compact attachment reader. It
replaces a whole-document snapshot for placement questions: each row names
the owning `slot` and `skin`, the attachment `type` (image, mesh, rect...),
the `asset` it samples, its `region` (null for a whole image), its displayed
`size`, its `pivot` and the four `quad` corners in rig units. `asset` narrows
to one texture and `slot` to one slot; both are only meaningful with kind
`attachment`. `ids` addresses one attachment document-wide. Pages, `limit`,
`next_cursor` and `base_revision` behave exactly like the other target pages,
so a large assembly reads in bounded replies and a read writes no revision.

```json
{"kinds": ["attachment"], "slot": "head", "limit": 1, "base_revision": 4}
-> {"ok": true, "revision": 4, "kinds": ["attachment"], "counts": {"attachment": 1},
    "returned": 1, "truncated": false, "next_cursor": null,
    "targets": [{"kind": "attachment", "id": "char.head", "name": "Head",
                  "slot": "head", "skin": "default", "type": "image",
                  "asset": "character", "region": [5, 4, 16, 14],
                  "size": {"x": 16, "y": 14},
                  "pivot": {"offset": {"x": 0, "y": 0}, "rotation_rad": 0},
                  "quad": [{"x": 8, "y": 7}, {"x": -8, "y": 7}, {"x": -8, "y": -7}, {"x": 8, "y": -7}]}]}
```

## Assembling layered attachments

`animator_patch` creates and edits image attachments, so a caller that is not
importing a sheet can still add and place artwork. `create` kind `attachment`
takes `slot`, `id`, `asset`, `size` and optional `name`, `region` and `pivot`:
`region: null` is a whole image and needs no atlas record, and a `[x, y, w, h]`
region samples one packed cell. `update` kind `attachment` takes any of
`region`, `pivot`, `size` and `name`, plus `slot` to move the record unchanged
to another slot of its owning skin; the id, geometry, clip tracks,
annotations and lock list keep working. Clearing a cropped region needs an
explicit `size`, exactly like `set_image_attachment_region`.

`set_slot_order` takes one ordered list of every slot id. The first id becomes
the lowest draw order and the last the highest; an unknown id is `unknown_id`,
a repeated or missing slot is `invalid_argument`. Only `draw_order` changes, so
no attachment byte moves. One patch is one revision and one undo step, and a
locked attachment refuses the whole batch before anything is written.

For a whole packed record, `animator_atlas` `apply` accepts `changes: []` when
`placements` name the attachments, so a record is applied exactly as read
without a no-op `adjust` per region. The record bytes are written back
unchanged, and `preview: true` proves the same batch without writing either
side. `set_image_attachment_placement` is the single-region form: it derives
the displayed size and pivot offset from the untrimmed `source` size, the
record `pivot`, the clockwise `turns` and the `scale`, so trimming, turning and
a new pivot leave the visible artwork where it is.

## Reading weights and locks

`animator_select` doubles as the bounded reader for both command families. A
query naming `attachment` together with `vertices` or an integer `cursor` is a
mesh weight page instead of a target list (merely naming `slot` narrows the
attachment page above), and the store is only read:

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
[`../crates/document/README.md#mesh-vertex-and-diagonal-editing`](../crates/document/README.md#mesh-vertex-and-diagonal-editing).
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
the clip and non-linear interpolation at the correction boundary are not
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
into 0 and added 2 warnings, reported 1544 B before and 1833 B after report
report evidence in a 1903 B reply, and the same request without `motion_repair`
was 87 B. A `correct_contact_drift` on `broken_loop` raised warnings from 3 to
4 with no error gain, so it was undone inside the reply at revision 2 and the
document stayed byte-identical. An `animator_checkpoint` restore after a
store-refused second step put the fixture back at revision 2 with the
pre-repair document. `node --test animator/mcp/tests/standalone-motion-repair.mjs`
covers those decisions, the lock and protected-node refusals, the stale
revision, the step budget and the restore.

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
needs the private document store, so `animator_generate` stays the procedural
counterpart.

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
session. It covers `tools/list` discovery, the bounded catalogue, a preview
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
[`../crates/document/README.md#switching-a-two-bone-chain-between-ik-and-fk`](../crates/document/README.md#switching-a-two-bone-chain-between-ik-and-fk).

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
### Standalone native preview

`tools/list` advertises `animator_native_preview` only in standalone mode. It
renders the exact document JSON and revision the private store holds, including
unsaved edits, through the prebuilt Rust sidecar in
[`consumers/native-preview`](../../consumers/native-preview/README.md). The
renderer stays engine-neutral; the sidecar host owns the wgpu adapter, device,
target, pass, readback and PNG encoding.

Textures resolve under the project root as PNG or `.webp`. Static WebP (lossy VP8,
lossless VP8L and extended VP8X with straight alpha) decodes through the shared
bounded decoder, whose limits are 8192 pixels per side, 16,777,216 pixels and
32 MiB of encoded WebP input; PNG textures decode through the sidecar's PNG
reader. The renderer then accepts uploaded textures at most 2048 px per side
(`MAX_TEXTURE_DIMENSION`), so a PNG or WebP wider or taller than 2048 px fails
with `native_preview_failed` even though the decoder allows up to 8192. Animated,
truncated, malformed or oversized WebP textures are refused before rendering as
`unsafe_asset`, with the decoder's stable code (`animated`, `truncated`,
`malformed`, `input_too_large`, `dimensions_too_large`, `unsupported`, `empty`)
in the message; re-encode or resize them as static PNG or static WebP within the
renderer limit. The sidecar is built locally with the command below; no prebuilt native
binary is downloaded.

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

Success returns the native preview's two-item shape: compact text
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

Build the sidecar once locally from the repository root (it is not built
implicitly by the Node server, which never runs Cargo, and no prebuilt binary is
downloaded). Once it exists at `runs/target/debug`, no binary variable is needed:

```sh
export CARGO_TARGET_DIR="$PWD/runs/target" CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0
cargo build --offline --manifest-path consumers/native-preview/Cargo.toml
AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT="$PWD/examples" \
  node animator/mcp/server.mjs
```

### Standalone motion library

`tools/list` advertises `animator_motion_library`. It keeps editable motion
snapshots as files below one host-configured project root. There is no bundled catalog, so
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
exactly as in the motion library tool. Both cases report `retarget_error` with the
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
the painted box of every cell for separate visual review. No browser, launcher or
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
browser registry. It needs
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
   hash each file. `list` reads only the 30-byte header (or the whole file for
   `include_sha256`) and never decodes pixels: a readable PNG or static WebP
   header reports `mime`, `width` and `height`. `native_preview` is `true` for
   PNG and static WebP, the formats the native preview sidecar renders, and no
   PNG-only conversion note is produced. A malformed or over-limit header
   reports its `error` message instead of dimensions.
   List reads exactly one document snapshot.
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
   so the previous bytes stay exactly as they were. A target listed in
   `document.locked_assets` is refused with `invalid_argument` before the source
   is read, and so is every other asset id whose declared path resolves to the
   same file, so an alias cannot rewrite locked bytes. The refusal leaves the
   bytes, the revision and both history stacks exactly as they were. The write
   itself is a temporary sibling, `fsync` and `rename`, so a reader sees the old
   or the new image, never a partial one. `changed: false` means the bytes were
   already identical.
4. `{"action":"unbind", base_revision, asset, remove_file?}` removes the
   declaration. `remove_file: true` also deletes the image, but refuses a path
   another declared asset shares (`shared_path`), refuses a file any locked
   asset declares on the same resolved path (`invalid_argument`), and reports
   `file_removed: false` if the unlink fails; undo restores the declaration, not
   the deleted file.
5. `{"action":"convert", base_revision, slot, attachment, threshold?,
   grid_step?}` replaces one image attachment with a textured mesh. The alpha
   coverage is read from the declared PNG or static WebP by the standalone pixel
   decoder, independently of the browser, and the edit is one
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
6, and static WebP (lossy VP8, lossless VP8L and extended VP8X with alpha)
wherever PNG pixels are accepted. `bind`, `replace` and `convert` refuse asset
files over 16 MiB with `file_too_large` before decoding; the shared header and
decoder limits are 8192 pixels per side, 16,777,216 pixels per image and, for
the shared WebP decoder, 32 MiB of encoded input (the 16 MiB asset ceiling is
reached first on MCP asset paths; direct `decodeWebp` and `readAlphaMask` answer
`input_too_large` above it). The effective conversion region is additionally
capped at 1,048,576 pixels (`conversion_too_large`). On these pixel paths
animated, malformed, truncated and over-limit WebP keeps the decoder's stable
codes (`animated`, `truncated`, `malformed`, `dimensions_too_large`,
`unsupported`); direct `decodeWebp` also answers `empty` and `input_too_large`,
and `readAlphaMask` answers `input_too_large` above 32 MiB; invalid
regions answer `invalid_region` or `region_too_large`, a region outside the
decoded image answers `region_out_of_bounds`, and a missing shared WASM decoder
or non-PNG/WebP alpha input answers `unsupported_format`. Re-encode the source as a still PNG or static WebP within the
limits before retrying.

### Atlas pages without a browser

A packed atlas is a sheet plus one `avengine.texture-atlas` JSON record. The
editor downloads that pair from the Project menu; standalone `animator_atlas`
reads the same record from project files, under the same
`AVENGINE_ANIMATOR_MCP_PROJECT_ROOT` guard and the same relative-path rules as
`animator_project` and `animator_assets`. `pages`, `regions`, `suggest` and
`preview` are read-only: no document is opened, no revision moves, and no rig
snapshot is returned. `links` reads the already-open document with one read-only
`animator_inspect` snapshot and never writes a revision either. `apply` authors
one record and, when `placements` name attachments, writes them through the
shared command layer at the caller's `base_revision`.

A region is identified by its asset id inside one sheet, never by a file name,
index or coordinate, so a region id is `<record path>#<asset>` and survives a
repack that moves the pixels. One sheet may hold two records that name the
same rectangle; only the asset id tells them apart.

1. `{"operation":"pages", path}` or `paths: [...]` summarizes one to 24
   records: `page`, `format`, `version`, `size`, `padding`, region, trimmed,
   rotated and asset counts, and the sheet's measured `image` header (`path`,
   `bytes`, `format`, `width`, `height`, optional `sha256`). A sheet that is
   missing or unreadable is reported on that row as `readable: false` with its
   error code instead of failing the listing, because the metadata is still
   true.
2. `{"operation":"regions", paths, page?, query?, asset?, trimmed?, rotated?,
   cursor?, limit?, include_alpha?}` returns one bounded page of compact rows:
   `id`, `page`, `asset`, `x`, `y`, `width`, `height`, `source`, optional
   `path`, `trim`, `rotated` and `pivot`, plus a measured `alpha` block
   (`covered`, `opaque`, `coverage`, `bbox` in source pixels). Filters combine;
   `query` is a case-insensitive substring of the asset id, and `page` must be
   one of the named records. Default `limit` is 16, the maximum 64, and
   `cursor`/`next_cursor` walk the filtered list, so a 512-region sheet is
   never returned at once.
3. `{"operation":"suggest", path or paths, page?, cursor?, limit?,
   corrections?, alpha_cutoff?, solid_alpha?, connectivity?, min_area?,
   sparse_coverage?, max_regions?, asset_prefix?, include_dropped?}` proposes
   regions for exactly one record from that sheet's own pixels. The geometry is
   the shared deterministic alpha segmentation the editor and the evaluation
   read, so a proposal is a connected component: `id` (`rg` and eight hex
   characters of a content hash of the rectangle, the pixel count, the part list
   and a pixel signature), `rect` in page pixels, `pixels`, `coverage`,
   `confidence` and, when present, `ambiguities` as codes only (`touching`,
   `adjacent`, `diagonal_contact`, `fragmented`, `faint`, `clipped`, `hairline`),
   plus `manual: true` once a correction touched it. A repeated run over the same
   pixels returns the same ids in the same reading order, so an id stays
   addressable between two calls.
   `corrections` is an ordered list of at most 32 explicit steps applied before
   paging: `merge` (`ids` or `parts`, two or more), `split` (`ids`/`parts` plus
   `axis` `x` or `y` with `at`, or a `rect`), `rect` (one proposal plus explicit
   `rect` bounds inside the sheet; the proposal keeps only the ink inside and
   reports that rectangle, so an authored, padded or rotated box replaces a
   fitted one), `accept` (keeps a component `min_area` would drop) and `reject`
   (drops one, recorded in `dropped` as `manual_reject`). `ids` names a proposal
   in the state at that point and `parts` names any component it was built
   from, so a group stays addressable after its geometry changed. An id that
   names nothing is `unknown_region`, a split side with no pixel becomes a
   `split_empty` drop and a rectangle with no ink a `rect_empty` drop. The
   reply carries `sheet`, the resolved `settings`, `stats` (`pixels`,
   `foreground`, `partial`, `background`, `components`, `kept`, `dropped`,
   `corrections`), `rows`, `total`, `returned`, `cursor`, `next_cursor`,
   `truncated`, a compact `dropped` summary (`count`, `reasons`, `truncated`,
   plus the bounded `rows` only with `include_dropped: true`), the `limits`
   block and its own serialized `bytes`. `limit` defaults to 8 and caps at 24,
   and a page also stops at 8 KiB of serialized rows. When `asset_prefix` is
   given, each row also carries `asset` — the prefix plus the proposal's
   content hash — and the `change` object `apply` already validates, so
   accepting a suggestion is one copy; without a prefix no region name is
   invented. A suggestion never reads a document, binds a bone, infers a pose or
   writes a record, a lock or a revision.
4. `{"operation":"preview", paths, regions?, ...}` copies up to 12 selected
   regions — named by id, or the same filter paged from `cursor` — into one
   labelled RGBA PNG returned as the second content item. `cell_width` and
   `cell_height` are 32..256 pixels and `columns` is 1..4. Each cell carries the
   fitted artwork at its own alpha on a transparent backdrop, and its caption
   band carries `#<cell> <asset>`, `<x>:<y> <w>x<h>` and `src <w>x<h>` with
   `r<quarter turns>` and `t<trim w>x<h>` markers. The text envelope repeats
   those labels with each cell's chip rectangle, art size, alpha block and the
   sheet's `width`, `height`, `bytes` and `sha256`; it never carries pixels.
   `save_path` writes that same PNG to one project-relative path instead and
   the reply carries `sheet.saved` (`path`, `bytes`, `sha256`) with no image
   item at all, so a reviewer opens the file and no image bytes enter a model
   conversation; a target that already exists is `save_target_exists` instead
   of being replaced, and a missing parent directory is `file_not_found`. A
   target that is project art is refused before any byte is written: a page's
   own sheet, or a texture the open document declares, answers
   `save_target_source_image` with the records or asset ids that name it, and a
   path shared with a locked texture answers `save_target_locked` with the
   `aliases` that hold the lock, so a review copy never replaces a source
   image or the bytes behind a lock.
5. `{"operation":"links", paths, page?, query?, asset?, regions?, slot?,
   bone?, attachment?, unused?, cursor?, limit?}` joins the records with the
   open document's skins in both directions. A row carries a compact `region`
   side (`id`, `page`, `asset`, `x`, `y`, `width`, `height` and the
   `shared_rect` count of loaded regions at exactly that rectangle) and a
   compact `usage` side (`id`, `skin`, `slot`, `bone`, `attachment`, `kind`,
   `asset` and the attachment's declared `region`), plus `match`. One usage id
   is `<skin>/<slot>#<attachment>`, because an attachment id may repeat across
   slot groups, and the record's declared `path` bridges a region whose asset
   id differs from the rig's (`match: "path"`), after the document's own
   `textures` declaration. Identity is only half of a match: when the usage
   declares a `region`, only the loaded region at exactly that page rectangle
   is drawn, so one sheet's 40 rectangles never all answer to each of its 78
   attachments; a usage without a `region` covers the whole page and matches
   by identity alone. Without `slot`, `bone` or `attachment` the traversal
   starts at regions and each selected region reports every attachment that
   draws it, or one `unused: true` row when nothing does; with one of those
   filters it starts at usages and each selected attachment reports the
   regions it draws, or one `unresolved: true` row when no loaded record holds
   a match. `unused: true` keeps only unused regions and `unused: false` drops
   them; a geometric attachment draws no region and is never a candidate. The
   reply adds `direction`, `document.revision`, `summary` (`regions`,
   `usages`, `matched_regions`, `matched_usages`, `unused_regions` and
   `unresolved_usages`) and the same `total`, `returned`, `cursor`,
   `next_cursor` and `truncated` paging fields as `regions`. `limit` defaults
   to 12 and caps at 32 rows, and a page also stops at 16 KiB of serialized
   rows, so a 78-attachment rig never returns its full join at once. A
   `slot`, `bone` or `attachment` filter that selects no image attachment is
   `not_found`, and `links` without an open document is `not_loaded`.


6. `{"operation":"apply", path, base_revision, preview?, changes, sheet?,
   sheet_path?, skin?, placements?, lock?, unlock?}` edits one record in place
   and, when placements are named, the attachments that sample its sheet.
   `changes` is an ordered 1..32 list of `create` (`asset`, `x`, `y`,
   `width`, `height`, optional `path`, `source`, `trim`, `rotated`, `pivot`),
   `crop` (`asset`,
   `rect` or `null` to clear the trim), `rename` (`from`, `to`, optional
   `document: true` to move the same asset id across textures and attachments),
   `adjust` (`asset` plus any of `x`, `y`, `source`, `rotated`, `trim`,
   `pivot`) and `import` (`from` another packed record, replacing the whole
   record). Each step is validated against the same contract the reader
   applies, so a record the tool would refuse to read is never written. A
   `create` or `adjust` re-derives the cell from the source and its quarter
   turn, exactly like the schema's own rotation edit, and a rename keeps the
   region key and the page `assets` index in step. `lock` and `unlock` name up
   to 32 attachment ids each to authoring-lock or unlock in the same batch, so
   one call can unlock, edit and re-lock without leaving a window open.

The advertised `limit` property keeps one schema range, 1..64, so a client that
validates its own arguments against `tools/list` still reaches every operation.
The schema description and each reply's `limits` block state the operation's
own default and cap: `default_link_limit` 12, `max_link_limit` 32 and
`max_link_page_bytes` 16 KiB for `links`, and `default_suggest_limit` 8,
`max_suggest_limit` 24, `max_suggest_page_bytes` 8 KiB and
`max_suggest_corrections` 32 for `suggest`. Both refuse a value above their cap
with `invalid_argument` instead of silently clamping it.

Trim and rotation are reconstructed from the record alone: `rotated` quarter
turns are undone counter-clockwise, then `trim` is cropped from the
reconstructed source. The record is validated before any pixel buffer
allocates: `format` and `version` 1..2, integer sheet bounds inside 8192
pixels per side and 16 777 216 pixels, unique asset ids, region rectangles
inside the sheet, `trim` inside `source`, one of 0/90/180/270 quarter turns,
and rotated cells whose page extents match the rotated source. The sheet path
is resolved relative to the record that names it, so one atlas folder can move
without rewriting the record, and a path that leaves the project root is
refused at load time.

```sh
export AVENGINE_ANIMATOR_MCP_PROJECT_ROOT=/absolute/project/root
printf '%s\n%s\n%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"animator_atlas","arguments":{"operation":"pages","path":"atlas/hero.json"}}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"animator_atlas","arguments":{"operation":"regions","path":"atlas/hero.json","query":"arm","limit":5}}}' \
  '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"animator_atlas","arguments":{"operation":"preview","path":"atlas/hero.json","regions":["atlas/hero.json#arm.L"],"cell_width":128,"cell_height":128}}}' \
  '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"animator_atlas","arguments":{"operation":"apply","path":"atlas/hero.json","base_revision":0,"preview":true,"sheet":"hero","skin":"default","sheet_path":"atlas/hero.png","changes":[{"kind":"crop","asset":"leg.R","rect":{"x":2,"y":2,"width":6,"height":6}}],"placements":[{"attachment":"body_image","slot":"body","asset":"leg.R"}]}}}' \
  '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"animator_atlas","arguments":{"operation":"suggest","path":"atlas/hero.json","limit":8,"asset_prefix":"hero_"}}}' \
  | node animator/mcp/server.mjs
```

`apply` answers to the document's attachment locks. Every reply states
`guard.lock_kinds`, the `locked_attachments` it found on the placements the
edit names, and whether the caller asked for a lock: a locked attachment
refuses any image-side change with `invalid_argument` and the store's own
message, so the batch writes neither side, while an unlocked attachment of the
same slot, asset or sheet stays editable. When no attachment the edit names is
locked, `guard.lock_kinds` is `"none"` and the `base_revision` check plus the
atomic batch are the guard. `placements` need both `sheet` (the asset id the
attachments sample) and `skin`, and one batch creates or re-points every one of
them: a `create` change adds the region and its placement creates the
attachment, a `crop` or `adjust` re-points an existing attachment to the moved
cell, and `import` applies every named placement in one revision. Regions no
placement names stay in the record untouched and gain no attachment. Only a readable sheet whose
measured size matches the record is edited, so a record can never point at the
wrong pixels; a sheet that is missing stays authorable and is reported as
`readable: false`.

`preview: true` runs the identical record edits and the identical document batch
on a throwaway store, so it refuses with the same codes as the commit and writes
neither side. A commit proves the document batch against the live revision
first, re-reads the record and compares its digest with the bytes the edit was
planned against, writes the record through the same atomic step as a project
save, and then commits one revision; a refusal before the write leaves both
sides untouched, and a store refusal afterwards restores the previous record
bytes. A record another editor wrote between the read and the write is refused
with `atlas_changed` and both sides keep the newer bytes, because overwriting an
authored record is data loss even when the document revision still matches.

The record file is not part of the store's history, so `animator_atlas` keeps
one journal state per document state, each carrying the record bytes authored
with it, and `animator_undo` and `animator_redo` move the record with the
attachments they restore. The journal mirrors the store's history state by
state, so an unrelated edit between two atlas edits keeps its place on the
timeline and two edits that leave identical placements stay distinct. A step is
planned from the state it returns to before the document moves: the history
reply gains an `atlas_record` block per page with `restored`, `written`, `bytes`
and `sha256`, and a record written outside the session refuses the step with
`atlas_changed`, while a state the journal cannot pair refuses with
`atlas_unreconciled` instead of guessing. A record-only edit commits no
revision, so it is outside document history and reports `record.undo: false`,
but a supplied `base_revision` is still checked before any file changes: a
stale value answers the same `stale_revision` envelope as a placement edit,
with `error.document.base_revision`, `expected` and `actual`, and a value
supplied with no document open is refused with `document_unavailable` because
that precondition cannot be verified. An edit that omits the revision is a
file-only write and keeps its record digest check instead. When its page is
already journaled its bytes become the current state, so
a later step restores the bytes before it and redo restores it. A paired
`animator_checkpoint` restore is a forward revision: it is planned like a new
edit, restores the record bytes it was saved beside, and afterward undoes and
redoes like any other step; a checkpoint saved before the journal paired its
bytes refuses the restore with `atlas_unreconciled` before the document moves.
The journal is in memory, covers this session only, and keeps 64 states, so a
page older than that reports `restored: false` with its reason. Version 1 records
written by the planner import unchanged — a missing `source` means the cell
extents, a missing `padding` means the default, and neither is written back, so
a legacy record round-trips member for member. Strict scoped editing
(`AVENGINE_ANIMATOR_MCP_SCOPED_EDITING=1`) refuses the batch with
`unscoped_write`, because an image edit cannot be proven inside one layer's
clip.

Bounds, all reported in `limits`: 24 records per call, 8 MiB of metadata and
16 MiB per sheet, 512 regions per record, 64 region rows, 12 preview cells and
12 named link regions per reply, 32 link rows within 16 KiB of serialized rows,
a preview PNG under 4 718 592 bytes, 32 changes (or none beside a `lock` or
`unlock`), 32 placements and 32 ids per `lock` or `unlock` in one `apply`; a
request over a bound is
refused rather than truncated silently. `pages` measures a PNG or static WebP
sheet header without decoding pixels (`file_too_large` over 16 MiB, otherwise
`image_unreadable` for a malformed or over-8192-side / over-16,777,216-pixel
header). `regions`, `suggest` and `preview` decode PNG sheets with the local
label decoder and static WebP sheets through the shared committed WASM decoder,
so alpha coverage, segmentation and labelled previews read the same straight-alpha
pixels for both formats. Animated, malformed, truncated or over-limit WebP
sheets, and sheets over 16 MiB, answer `image_unreadable` or `file_too_large`,
with the decoder's reason named in the message; a sheet size that disagrees with
the record answers `sheet_size_mismatch`. The
[character assembly audit](../../docs/character-assembly-atlas-audit.md)
records why a bounded page exists: the same Spineboy rig costs 1 259 214 B as
one snapshot and 2 287 B as a five-region atlas page.

### Blind suggestions against authored rectangles

`atlas-segmentation.mjs` proposes regions from pixels alone. The `suggest`
operation of `animator_atlas` serves that pass through the standalone server,
so a caller pages proposals, corrects them and copies the `create` change it
emits straight into `apply`; the same module is what the editor and this
evaluation share. `atlas-region-eval.mjs` is the other side: a check or a
receipt feeds it the same decoded plane `segmentAlpha` saw, plus an authored
rectangle list, and reads numbers. It never ships, because no shipped module
imports it and `MCP_FILES` leaves it out, and nothing it does writes a project.
On the shipped Spineboy page the blind pass finds
59 proposals against 40 distinct authored rectangles (78 attachments, so the
evaluation de-duplicates them): 38 matched, 2 split, 0 missed, 0 merged, with
a declared-ink coverage of 0.9995 and a proposal confidence from 0.05 to 0.99
(mean 0.681, 18 proposals below 0.5). Both splits belong to the least
confident proposals, which is the signal a caller acts on: the 68x38 and
125x125 authored parts each break into four proposals rather than one.
At `minArea` 16 the pass drops 42 components totalling 100 px, but the
baseline lists only 32; the recovery helper enumerates every one, classifies
all 42 as antialiasing fragments inside an authored part and none as
undeclared ink, and measures the halving ladder down to one pixel, where
nothing is dropped and coverage reaches 1.

Pixel coverage is not a rectangle match. `coverage` counts ink pixels a kept
proposal holds, `rectangleMatches` counts authored boxes whose best proposal
is the authored box exactly and `inkBoxMatches` counts those whose best
proposal is the tight ink box; a sheet can reach full coverage with no
rectangle match at all, and a matched part whose proposal has other bounds
carries `pixel_coverage_only`. Rotation is reported, never inferred: a
non-square box scores two quarter-turn anchorings (`top-left`, which keeps the
authored corner, and `centered`, which keeps the authored centre), a winning
transposed candidate carries `rotation_not_inferable` because alpha does not
say which way the sprite was turned, and fits inside `rotationMargin` carry
`rotation_ambiguous`. Clipped, padded, outside-the-page and low-confidence
splits carry their own codes. Authored bounds are replaced only by an explicit
`corrections` entry (`rect`, `add` or `replace`) that keeps the declared box
beside the corrected one and fails with `unknown_authored` when its target
matches nothing; thresholds are never touched by a correction.

Two more bundled sheets pin packing the shipped page does not show. `shelf`
packs three rows of unequal heights with an edge-sharing pair, one box the
page clips and one padded box: 8 matched, 0 splits, 1 merge, 1 drop of 4 px
inside a declared part, coverage 0.9878 with 3 exact rectangle matches.
`grid` packs six identical squares on a wide uniform gutter with one
undeclared block: 6 matched, 6 exact matches, coverage 1, no drops and one
false positive. `pages` paints two pages with the same authored coordinates,
so the same rectangle reports a merge and a false positive on one page and a
clean match on the other; every identity is page-qualified (`left:a1`,
`right:a1`, `left:rg…`), the report repeats each shared coordinate with its
per-page status, and each page keeps its own filtered-fragment recovery.

The diagnostic receipt writes sheets to disk and prints numbers only; no
image is read back into a model:

```sh
node animator/mcp/tests/atlas-region-sheets.mjs runs/atlas-suggestions
```

It writes `spineboy-authored.png`, `spineboy-suggested.png`,
`spineboy-coverage.png`, one sheet per deterministic fixture
(`fixture-touching.png`, `fixture-fragmented.png`, `fixture-oriented.png`,
`fixture-shelf.png`, `fixture-grid.png`), `fixture-pages-left.png` and
`fixture-pages-right.png`, and `summary.json` plus `summary.md` beside them.
The fixture, page and correction numbers are asserted by
`atlas-region-eval.test.mjs`; the sheets already under
`runs/atlas-suggestions` stay byte-identical, since the new fixtures write new
file names.

## Photoshop layers without a browser

`animator_psd { operation, path }` is standalone-only and, like
`animator_project`, `animator_assets` and `animator_atlas`, off until
`AVENGINE_ANIMATOR_MCP_PROJECT_ROOT` names an absolute folder. `path` is
project-relative under the same containment rules, so an escape answers
`path_escape` and an unset root is `no_project`.

The decoder is a bounded Node port of `animator/editor/src/psd/read.ts`, and
`psdDocument` a port of `animator/editor/src/psd/project.ts`, so a standalone
import and a browser import produce the same shape: one slot and one image
attachment per importable layer, in a schema v2 document that keeps each
layer's bounds, opacity, blend key, visibility and stacking order.

- `preview` reports the canvas, every importable layer, the texture each would
  become, the document `apply` would commit, and the `gaps` the document cannot
  express, counted per code: `adjustment`, `effects`, `mask`, `clipping`,
  `group`, `hidden`, `empty`, `compression` and `blend`. It writes nothing and
  never changes the revision.
- `apply` writes the layer PNGs atomically and then commits the document as one
  `animator_apply` `replace_document` at `base_revision`, so one undo restores
  the previous document. A document that already carries slots, clips or
  textures is replaced only with `replace: true`; without that consent the call
  is refused with `confirmation_required` before the PSD is decoded or a byte is
  written, and a stale `base_revision` is `revision_conflict` with `expected` and
  `actual`.
- An existing texture file with different bytes is `file_exists` before any
  byte is written, a locked asset is `invalid_argument` naming the asset to
  unlock, and a byte-identical file is reused instead of rewritten. A failure
  part-way through the file writes is rolled back, and an unwritable target is
  `write_failed`.
- `animator_undo` restores the document but the written layer PNGs stay on disk,
  because a document step never owns file bytes; a redo re-declares those same
  textures without rewriting them, and neither removes a texture the previous
  document declared.
- Strict scoped editing (`AVENGINE_ANIMATOR_MCP_SCOPED_EDITING=1`) refuses
  `apply` with `unscoped_write` before the file or the store is touched; a
  preview stays available because it only reads.

Accepted input is 8-bit RGB or RGBA with raw or PackBits channels. PSB, 16-bit,
CMYK, greyscale, a non-PSD file and a canvas beyond the pixel bounds all answer
`unsupported_format`, a truncated or damaged file is `malformed_psd`, and a file
with no importable layer is `no_layers`. Limits: 64 MiB per file, 512 layers,
8192 pixels per side, 16 777 216 pixels on the canvas and the same total across
the imported layers, and an optional `name` of at most 128 characters, refused
as `invalid_argument` above that.
`tests/standalone-psd.mjs` covers the round trip over real stdio against an
independently built fixture, and the browser side stays in `animator/editor/tests`.

## Review Player HTML export

`animator_export_html` is a standalone MCP tool that publishes one self-contained,
offline, interactive live-WASM Review Player HTML file for an ordered deck of one
or more characters and clips. Its only mode is `interactive`; the request alias
`wasm` maps to the same mode, and `gif` or any other mode answers
`unsupported_mode` immediately. There is no GIF mode, metadata, payload, codec or
native sidecar in this path. The existing `animator_export` JSON/RON document-text
tool is untouched. Interactive HTML embeds the rig document and every declared
texture, so recipients can extract the rig, animations and artwork; every
`capabilities` and export result carries the `interactive_extractable` warning.
The Review Player's Bones overlay draws connected bone segments, using an explicit
bone length when present and otherwise connecting the node to its parent joint
(inferred length); its Meshes and IK-target overlays sit beside it.
The browser editor's GIF, WebP, video and PNG sequence export stays a separate
browser feature; multi-character decks come from this standalone tool.

### Quick verified example: two ordered characters

Prerequisite for a clean source checkout: the WebGL2 renderer package must exist
(`npm --prefix animator/editor run build`; see [Runtime packages and discovery](#runtime-packages-and-discovery)).
A portable package already ships it. Set the host root to an absolute directory
containing the project folders and an existing output directory, then start the
stdio server. From this repository checkout:

```sh
export AVENGINE_ANIMATOR_MCP_PROJECT_ROOT="$PWD"
mkdir -p out
node animator/mcp/server.mjs
```

After `initialize`, send one MCP `tools/call` for `animator_export_html` with
these `arguments`:

```json
{
  "operation": "export",
  "source": "projects",
  "mode": "interactive",
  "projects": [
    {
      "path": "examples/ribbon/animator.ron",
      "id": "ribbon",
      "name": "Ribbon",
      "clips": [
        {"id": "travel", "label": "Travel review", "holdMs": 200, "looping": false}
      ]
    },
    {
      "path": "examples/fabric/animator.ron",
      "id": "fabric",
      "name": "Fabric",
      "clips": [
        {"id": "gust", "label": "Gust review", "holdMs": 150, "looping": false},
        "breeze"
      ]
    }
  ],
  "title": "Review acceptance",
  "language": "en",
  "background": "#101820",
  "capture": {
    "width": 640, "height": 480, "fps": 10,
    "camera": {"scope": "project", "fit": "artwork"}
  },
  "player": {"defaultProject": "fabric", "defaultClip": "gust", "loopDefault": false},
  "output": "out/ribbon-fabric.html",
  "overwrite": true,
  "wait_ms": 60000
}
```

One verified run (with the fixture copies of those two example folders, a clean
`out/` directory and a built WebGL2 package) returned:

```json
{
  "ok": true,
  "job_id": "rv-60f0da3f44e5a6183d",
  "state": "done",
  "format": "avengine.animator.review",
  "version": 1,
  "mode": "interactive",
  "output": {
    "path": "out/ribbon-fabric.html",
    "bytes": 20493924,
    "sha256": "625a9d20caa7f4ec859235c0d92a519e03bc188770198aa8f89e1d6192201b7d"
  },
  "projects": [
    {"id": "ribbon", "name": "Ribbon", "revision": 0, "clipCount": 1, "textures": 3,
     "documentSha256": "ebbaf32b5c3d8b85e6067dbb9ec61d4a2b6a2cb87ffecb0f2b86d68089cf567e"},
    {"id": "fabric", "name": "Fabric", "revision": 0, "clipCount": 2, "textures": 1,
     "documentSha256": "187e8bb0b8e8ad336ccd347d77a9d96b072c485ae55a261c1488cc7b319ffbbf"}
  ],
  "counts": {"projects": 2, "clips": 3, "frames": 0, "textures": 4},
  "capture": {
    "width": 640, "height": 480, "fps": 10, "stepMs": 100,
    "camera": {"scope": "project", "fit": "artwork", "paddingPx": 16, "explicit": null}
  },
  "durations": [
    {"projectId": "ribbon", "clipId": "travel", "label": "Travel review",
     "durationMs": 4000, "holdMs": 200, "looping": false, "still": false,
     "camera": {"scale": 1.6, "originPx": [320, 240]}},
    {"projectId": "fabric", "clipId": "gust", "label": "Gust review",
     "durationMs": 1000, "holdMs": 150, "looping": false, "still": false,
     "camera": {"scale": 2.75725094542878, "originPx": [320, 35.30075661800146]}},
    {"projectId": "fabric", "clipId": "breeze", "label": "Breeze",
     "durationMs": 2000, "holdMs": 0, "looping": true, "still": false,
     "camera": {"scale": 2.75725094542878, "originPx": [320, 35.30075661800146]}}
  ],
  "warnings": [{
    "code": "interactive_extractable",
    "message": "Interactive review player embeds rig data and textures that recipients can extract."
  }],
  "runtime": {"profile": "webgpu-then-webgl2", "jsonAdapter": "committed-pkg",
    "packages": ["adapter", "render-webgl2"], "glue": "rt-glue-js"},
  "durationPage": {"cursor": 0, "limit": 50, "total": 3, "nextCursor": null}
}
```

The deck keeps project order `ribbon` then `fabric` and clip order `travel`,
`gust`, `breeze`; labels and holds are preserved. The written file matches
`output.bytes` and `output.sha256`, is one offline HTML file with a strict CSP and
no network requests, and the compact reply contains no HTML, base64 or host path.
Generated ids, bytes and hashes vary with the input bytes and runtime package; the
field names, ordering and invariants do not.

### Setup, project root and write permissions

Run `node animator/mcp/server.mjs` (or `npm run mcp`) and speak JSON-RPC 2.0 over
stdin/stdout, one message per line. The host sets
`AVENGINE_ANIMATOR_MCP_PROJECT_ROOT` to an absolute existing directory; relative
input and output paths are resolved below it with realpath containment. The root is
shared with the other file-backed standalone tools; keep it narrow. Paths use `/`,
may not be absolute, contain `\` or `..`, and may not escape through symlinks; the
output parent directory must already exist. An existing target is replaced only
with `overwrite: true`; otherwise the call answers `target_exists` before a job
starts. Writing over an input document or texture answers `output_conflict`.
Publication is atomic through a temporary sibling, `fsync` and `rename`, so
refusals, failed jobs and cancellation leave the previous target and every input
file byte-identical and leave no staging file behind.

Call `capabilities` (`{ "operation": "capabilities" }`) once before exporting. It
has no side effects, never returns the absolute root, and reports:

- `tool`: `animator_export_html`; `operations`: `capabilities`, `export`, `status`,
  `cancel`, `result`.
- `modes`: `{ "interactive": true, "gif": false, "wasmAlias": "interactive" }`.
- `write`: `{ enabled, configured, strictScopedEditing }`; when disabled it adds
  `code` (`project_unavailable` for an unset/invalid root, `unscoped_write` under
  strict scoped editing).
- `limits`: every resolved limit, including any host override through
  `AVENGINE_ANIMATOR_REVIEW_LIMITS` JSON or `AVENGINE_ANIMATOR_REVIEW_*` variables.
- `options`, `format`, `warnings` and `runtime` (`profile: "webgpu-then-webgl2"`,
  `webgl2Required: true`, package ids, byte lengths and SHA-256 when available).

Strict scoped editing (`AVENGINE_ANIMATOR_MCP_SCOPED_EDITING=1` or `true`) sets
`write.enabled: false` with `code: "unscoped_write"`: `capabilities` and reads still
work, but `export` refuses with `unscoped_write` before creating a job because a
whole HTML file cannot be proven inside the authorized clip and mask.

### Runtime packages and discovery

The HTML embeds two live Rust/WASM packages: `adapter` (the committed JSON adapter
at `animator/crates/wasm/pkg`, tracked in the repository and shipped by portable
packages) and `render-webgl2` (the production WebGL2 renderer). The player shell
and scripts come from `animator/review/assets`; both the browser editor and this
server use the same shared builder. The recipient browser must support WebGL2; if
it does not, playback fails rather than silently switching mode. There is no GIF
fallback.

`animator/review/builder/assets.node.mjs` resolves the WebGL2 package in this order:

1. `AVENGINE_ANIMATOR_REVIEW_WEBGL2_PACKAGE` when non-empty: a trusted host
   override naming a directory with the package manifest, JavaScript glue and WASM
   bytes, relative to the server process or absolute. It is strict: missing or
   incomplete files fail with `wasm_package_unavailable` and do not fall through.
2. `animator/editor/dist/webgl2`: the production editor build. A portable package
   ships this directory (the packer refuses a bundle without its manifest, glue,
   WASM and ESM marker).
3. `animator/crates/wasm-render/pkg-webgl`: a local Rust renderer build output.

A clean source checkout has the committed JSON adapter but not a tracked WebGL2
renderer package. Before using this tool there, either build the editor once
(`npm --prefix animator/editor ci` if needed, then
`npm --prefix animator/editor run build`, which emits `dist/webgl2` and `dist/webgpu`),
run `animator/crates/wasm-render/build-webgl.sh`, or set
`AVENGINE_ANIMATOR_REVIEW_WEBGL2_PACKAGE` to a prebuilt package directory. Without
one, `capabilities` reports `runtime.available: false` with
`runtime.code: "wasm_package_unavailable"` and export fails with the same code;
it never falls back to another renderer, mode or GIF. Test commands may inject a
trusted prebuilt package through the same environment variable.

### Sources and exact request properties

`source` chooses the input mode:

- `source: "current"` exports the loaded document snapshot including unsaved
  edits. It requires `base_revision` (non-negative integer); a mismatch fails the
  job with `stale_revision` and `expected`/`actual` and writes nothing. Open the
  document first with `animator_project { "operation": "open", "path": ... }` so
  its folder is bound and declared textures resolve, or with `animator_open` when
  no textures are needed. There is one character per current snapshot; its
  project id is `p0`. The export itself changes no document, revision, history,
  playhead, locks, dirty state or input file.
- `source: "projects"` reads an ordered, non-empty `projects` array of relative
  paths below the root. Each `path` may name a RON/JSON document or a folder
  containing `animator.ron` or `animator.json`. Each entry takes optional `id`
  (unique, default `p0`, `p1`, ...), display `name` (may repeat) and `clips`
  selection. Project and clip order are preserved; each loaded project reports
  revision `0`. Declared textures resolve relative to that document's folder; a
  missing texture fails the job with `missing_texture` naming `projectId` and
  `asset`.

Exact `export` properties (unknown keys answer `invalid_argument`):

- `operation`: `"export"`; `source`: `"current"` or `"projects"`; `mode`:
  `"interactive"` or alias `"wasm"` (omitted means `interactive`).
- `clips`: only with `source: "current"`; omit to select every clip. Non-empty
  ordered array of clip id strings or objects with exact keys `id`, `label`,
  `holdMs`, `looping`; duplicate ids are refused.
- `projects`: only with `source: "projects"`; non-empty ordered array of objects
  with exact keys `path`, optional `id`, `name`, `clips` (same clip-selection
  shape per project).
- `base_revision`: only with `source: "current"`, required.
- `capture`: object with exact keys `width`, `height`, `fps`, `camera` (all
  optional). Defaults: width `1280`, height `960`, fps `50`; `width` and `height`
  are integers in 1..2048 with `width * height <= 4194304`; `fps` is 0.1..1000 and
  sets `stepMs = 1000 / fps`. `camera` has `scope`: `"clip"` (default) or
  `"project"`; `fit`: `"artwork"` (default), `"document"` or `"explicit"`;
  `paddingPx` (default `16`, 0..4096); and, when `fit: "explicit"`, required
  `explicit: { "scale", "originPx": [x, y] }` (`scale` 1e-6..1e6; each origin
  coordinate -1e7..1e7).
- `player`: object with optional `defaultProject` (default first project),
  `defaultClip` (default first clip of the default project), `loopDefault`
  (boolean, default `true`) and `speeds` (non-empty unique array; default
  `[0.25, 0.5, 1, 2]`, at most 12 entries in 0.01..1000).
- `title` (default `"Animation Review"`, at most 200 characters), `language`
  (default `"en"`, 1..64 characters; built-in UI strings are English and Russian),
  `background` (`#RRGGBB`, default `#F1EEE6`).
- `output`: required relative path, at most 1024 characters; `overwrite`: boolean,
  default `false`; `wait_ms`: integer 0..600000, default `0`.

Clip labels default to the document clip's name; ids stay the document's stable
clip ids. `holdMs` defaults to `0` and accepts 0..86400000; it is the pause on the
last pose after the clip ends before the next repeat while the player's Repeat
control is on, and it adds no sampled camera pose. `looping` defaults to the
document clip's loop flag; it controls the clip's loop metadata and whether camera
sampling evaluates just before the wrap (looping) or at the exact end
(non-looping). `player.loopDefault` is the initial Repeat state. Clips whose
`durationMs` is 0 or marked `still` sample one pose.

### Framing, holds and expected summary

A fitted camera maps document space to capture pixels with
`screenX = originPx[0] + worldX * scale` and
`screenY = originPx[1] - worldY * scale`, where `originPx` is the world origin in
capture pixels. `scope: "clip"` computes one fixed camera per clip; `scope:
"project"` computes one fixed camera for every clip of that project from the union
of the sampled bounds. `fit: "artwork"` frames visible drawable geometry and
visibly drawn IK targets, falling back to skeleton origins when there is no such
artwork; `fit: "document"` unions every skeleton node origin as well. `paddingPx`
insets fitted artwork/document cameras; `fit: "explicit"` uses the given `scale`
and `originPx` for every clip without sampling bounds. Camera sampling uses the
capture `stepMs`; per-clip camera values appear in `durations[].camera` as
`{ scale, originPx }`.

A completed export reply has this compact shape:

- `ok: true`, `job_id`, `state: "done"`, `format: "avengine.animator.review"`,
  `version: 1`, `mode: "interactive"`.
- `output`: `{ path, bytes, sha256 }` for the written HTML file; `path` is the
  normalized relative output path.
- `projects`: ordered `{ id, name, revision, documentSha256, clipCount, textures }`.
- `counts`: `{ projects, clips, frames, textures }` (`frames` is `0` for this
  interactive player export).
- `capture`: resolved `{ width, height, fps, stepMs, camera: { scope, fit, paddingPx,
  explicit } }`.
- `durations`: ordered per-clip `{ projectId, clipId, label, durationMs, holdMs,
  looping, still, camera: { scale, originPx } }`.
- `warnings`: includes `{ code: "interactive_extractable", message: ... }`.
- `runtime`: `{ profile: "webgpu-then-webgl2", jsonAdapter: "committed-pkg",
  packages: ["adapter", "render-webgl2"], glue: "rt-glue-js" }`.
- `durationPage`: `{ cursor, limit, total, nextCursor }` when returned by an export
  wait, `status` or `result`.

No reply contains HTML, base64 or a host path; the HTML itself is the only output.
An export reply never includes the file body.

### Status, result and cancel

With `wait_ms: 0` (default) `export` returns as soon as the bounded job starts:
`{ ok: true, job_id, state: "queued" | "running", progress }`. With `wait_ms > 0`
it waits up to that many milliseconds: if the job finishes, the reply is the
completed summary above; if it fails or is cancelled, the tool result is
`isError: true` with `{ ok: false, job_id, state, error }`; if still running, the
reply has `job_id`, `state` and `progress`. `progress` carries `phase`, project
and clip indices/counts, frame indices/counts and `fraction`.

Terminal states are `done`, `failed` and `cancelled`. Use the job operations:

- `{ "operation": "status", "job_id", "wait_ms" }` returns `{ ok: true, job_id,
  state, progress }` while active; when `done` it adds `result` with the compact
  summary (`durations` paged at cursor 0, limit 50); when `failed` or `cancelled`
  it adds `error` (`code`, `message`, details). `wait_ms` is optional (0..600000).
- `{ "operation": "result", "job_id", "cursor", "limit" }` returns the current
  snapshot without waiting. `cursor` is a non-negative integer (default 0) and
  `limit` is 1..200 (default 50). For `done` it returns `result` with `durations`
  sliced to that page and `result.durationPage: { cursor, limit, total, nextCursor }`
  (`nextCursor` is `null` on the last page). For active jobs `result` is `null`;
  for `failed`/`cancelled` it returns `state` and `error` (the lookup envelope is
  still `ok: true`; check `state` and `error`). It never returns HTML or base64.
- `{ "operation": "cancel", "job_id" }` cooperatively aborts an active job, cleans
  its staging file and waits up to the cancel grace for cleanup. It returns
  `{ ok: true, job_id, state, cancelled }`; `cancelled` is `true` only when the
  terminal state is `cancelled`. Cancelling a terminal job is idempotent and
  returns its state unchanged; an in-flight commit is allowed to finish and can
  still end `done`. A repeated cancel of a cancelled job returns `cancelled: true`.

Unknown job ids answer `job_not_found`; expired ids answer `job_expired`. Jobs
are bounded by the resolved limits: default `maxConcurrentJobs: 2` (overflow
answers `concurrent_limit`), `maxJobRuntimeMs: 600000` (a runtime timeout fails
the job with `budget_exceeded`), `jobTtlMs: 900000` after a terminal state,
`cancelGraceMs: 5000`, and 128-character job ids. Exact resolved values are always
in `capabilities.limits`.

### Error handling and limits

Tool failures are a normal MCP result with `isError: true` and a canonical JSON
envelope `{ ok: false, error: { code, message, ...details } }` in `content[0].text`.
Capabilities calls do not fail merely because the root is unset or the WebGL2
package is missing: read `write.enabled`/`write.code` and
`runtime.available`/`runtime.code`. Argument, root, output-path and overwrite
refusals and strict scoped editing happen before a job starts (no `job_id`);
input project loading (missing files, text decode/parse and symlink escapes),
stale revision, missing textures, output conflicts, package/render and publish
failures fail the job (with `wait_ms > 0` they return `isError: true` plus `job_id`
and `state: "failed"`; with `wait_ms: 0` poll `status`). Check `state` and `error`
on `status`/`result` rather than assuming the outer `ok` means success.

Common codes: `invalid_argument` (unknown/malformed argument, empty or duplicate
selection, invalid document or schema), `unsupported_mode` (`gif` or other mode),
`project_unavailable` (unset/non-absolute/unreadable root), `unscoped_write`
(strict scoped editing), `path_escape` (absolute/backslash/`..`/symlink/outside
root), `file_not_found` (missing input project or output parent directory),
`not_a_file`, `target_exists` (existing output without `overwrite: true`),
`output_conflict` (output is an input document or texture), `stale_revision`
(current snapshot `base_revision` mismatch, with `expected` and `actual`),
`missing_texture` (with `projectId`, `asset` and relative path), `decode_error`
(invalid PNG/WebP texture or non-UTF-8 document), `unknown_id` (selected clip or
player default not in the deck), `budget_exceeded` (resolved project, clip,
pixel, HTML, texture, path or runtime budget; details name the limit),
`wasm_package_unavailable` (missing/invalid adapter or WebGL2 package),
`render_unavailable`, `render_failed`, `write_failed`, `concurrent_limit`,
`job_not_found`, `job_expired`, `cancelled` and `internal_error`.

Default resolved limits: 32 projects, 512 total clips, 2048 px per side and
4,194,304 capture pixels, 256 MiB HTML, 32 MiB per texture, 2048 px texture side,
128 MiB total textures, 2 concurrent jobs, 10-minute job runtime, 15-minute
terminal TTL, 5-second cancel grace, 1024-character paths, 200-character titles
and names, 86,400,000 ms clip/hold duration and 12 playback speeds. The reply
reports every resolved value; narrow the request after a bound instead of retrying
larger.

The HTML assembly is an injectable boundary in `composeReviewExport(owner, {
assemble })`; focus coverage lives in `tests/review-export.test.mjs` and
`node --test animator/mcp/tests/standalone-review-html.mjs` drives the real stdio
client with isolated project fixtures and a trusted host WebGL2 package override.
