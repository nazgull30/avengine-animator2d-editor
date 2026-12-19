# Animator browser MCP bridge client

Nonvisual browser-side peer for the opt-in `avengine-animator-mcp-bridge-v1`
wire documented in [`../../../mcp/README.md`](../../../mcp/README.md).
It connects one browser page to the stdio MCP server's loopback listener and
executes incoming `tool_request` messages against the caller's existing
[`AnimatorSession`](../session/README.md). The client owns no document store,
delegates document validation to WASM and keeps the editor session authoritative.
Library transfers can use a temporary session to sample the source.

## Launcher ownership

Only the local launcher inserts `<meta name="avengine-animator-launcher" content="1">`.
Without it, the editor keeps the manual port and secret dialog and never requests
a session. A marked page needs an exclusive `avengine-animator-mcp` Web Lock;
if another tab owns it, disconnect that tab and choose **Reconnect** here.
Missing lock support fails closed. The lock owner obtains each fresh port and
secret from an empty same-origin `POST /__animator/session` with
`X-Animator-Session: 1`, omitting credentials, redirects and caching. The normal
client performs authentication before serving tools, including after recovery.

The lock spans retries. A failed bootstrap, 15-second connection deadline or
unexpected loss starts a fresh attempt after 0.5 seconds, doubling to at most
8 seconds until connected. No command is replayed. Transport replacement does
not replace the active editor, selection, history or dirty-open guard. **Disconnect**
cancels pending work and releases ownership until explicit **Reconnect** or a
new page load. Leaving the page releases the lock; a cached page resumes only
if connection was enabled.

With built `dist/`, Playwright and an isolated checkout (no existing launcher),
run `node tests/managed.mjs` from `animator/editor/`; it starts the bundled Node
bridge by default, and `AVENGINE_ANIMATOR_MCP_BIN` replaces it with an external
bridge binary. Set `CHROMIUM_PATH` if needed. This starts the real launcher
and checks CLI inspection, two-tab exclusion, recovery after socket loss and a
failed bootstrap, edit/undo continuity, manual disconnect and fresh credentials.

## API

```ts
import { connectBrowserMcpBridge } from "./bridge";

const bridge = await connectBrowserMcpBridge({
  port, // explicit 1..65535; URL is always ws://127.0.0.1:<port>/mcp
  secret, // in-memory per-session secret; never logged or persisted
  getSession: () => activeSession,
  onChange: (event) => {
    // { type: "open" | "apply" | "undo" | "redo", revision, ... }
  },
  onConnectionStatus: (status) => {
    // idle | connecting | authenticating | connected | disconnected | closed | error
  },
  guardOpen: async ({ content, format, session }) => {
    // Return false to reject replacement and preserve the dirty document.
    return !editorDirty || (await confirmDiscard());
  },
  onPreview: async (request) => {
    // Bridge-only preview renderer; return one raw base64 PNG string.
    return await renderPreviewPng(request);
  },
});
```

### Live editor view

`animator_view` is local bridge-only, not available in Pages. The editor binds
`onView` to the current workspace, not a document command. Send `{}` to read
`{ok, revision, view}`. The view contains `mode`, `clip`, `joint`, `skin`,
`duration_s`, `time_s`, `playing`, `loop`, `zoom`, `pan` and `fit_pending`.
Clip and joint are stable IDs or null; Setup displays the rest pose even when a
clip is selected. Neither reads nor controls add history or change revision.

Send any subset of the [input fields](view.schema.json), for example
`{"clip":"wave","joint":"chest","time_s":0.321,"zoom":2,"pan":{"x":20,"y":0}}`.
Changing clips resets playback and time. Seeking pauses; `playing:true` starts
or resumes with the normal frame transport. Selecting a clip, seeking or
starting playback leaves Setup. Zoom uses the toolbar's center scaling; an
explicit pan overrides the resulting offset. `{"fit":true}` requests the same
fit as the toolbar. Read again after stage rendering if `fit_pending` is true.
Invalid requests and writes during text input or an open dialog fail without
blurring fields or committing drafts.

With the browser test dependencies, run `node tests/view-live.mjs [dist-dir]`
from `animator/editor` against a local build. The test intercepts asset requests
and mocks only the WebSocket peer; no launcher or listener is needed.

### Motion Library and stage sharing

The connected local editor supports [animator_library](library.md) for listing,
saving and transferring motions and [animator_screenshot](screenshot.md) for
sharing the live stage after confirmation. Neither tool is available in Pages.
From `animator/editor`, run `node tests/media-live.mjs` with Playwright 1.48+
and Chromium to exercise the production UI against an intercepted authenticated
WebSocket. It builds in a temporary directory and needs no running server.

### Preview callback interface

`onPreview` is optional and used only by the bridge-only `animator_preview`
tool. The client validates the tool arguments before calling it and always
passes a normalized request with defaults resolved:

```ts
type BridgePreviewRequest = {
  clip?: string;
  skin?: string;
  times_s: number[]; // 1..12 finite nonnegative numbers, derived from frames when given
  frames?: number[]; // original 1..12 integer frames 0..1000000 at 24 fps
  cell_width: number; // integer 64..512, default 256
  cell_height: number; // integer 64..512, default 256
  columns: number; // integer 1..6, default min(4, sample count)
  bones: boolean; // default false
  overlays?: string[]; // 1..4 unique diagnostic overlay names
  node?: string; // 1..128 character joint id for motion_path
};
```

The callback returns `Promise<string>` with raw base64 PNG data (no `data:`
prefix). The client checks the base64 PNG signature, wraps it into the text
plus standard MCP `image/png` content result, and rejects an invalid or
oversized result with a compact `invalid_argument` tool failure. When
`onPreview` is omitted, `animator_preview` returns the same failure envelope
without changing the document or revision. Preview rendering is separate from
confirmed stage capture.

`port` and `secret` are required constructor inputs. The secret is validated as
at least 16 bytes without control characters, sent once in the first
`bridge_auth` frame, then cleared from the client. It is never printed, put in
the URL, persisted or included in status/error text. A missing, wrong-length or
wrong secret leaves the transport closed without a fallback store.

Callbacks:

- `getSession()` returns the active `AnimatorSession` (or `null`); it is called
  per tool request so a workspace may replace its session between calls.
- `getCheckpoints()` returns the checkpoint namespace of the loaded document,
  or `null` when the host owns none; the transport calls it per request.
- `getSelectedClip()` supplies the live selection for library saves without an
  explicit clip, including the retained selection in Setup.
- `onChange(event)` fires after a successful open, apply, undo, redo, generation
  or library transfer so the editor can refresh from the authoritative session.
- `onConnectionStatus(status)` reports transport transitions and clean server
  close codes; it never receives the secret.
- `guardOpen(request)` is awaited before `animator_open` replaces an already
  loaded document. Returning false, throwing, or omitting the callback rejects
  the open with `invalid_argument`, the unchanged revision and untouched
  document/history. An unloaded session opens without a callback.

## Tool behaviour

The nine document tools are handled through the WASM session and return the
same compact canonical envelopes as standalone mode; `animator_select` and
`animator_patch` are composed in `server.mjs` from them, so the bridge only
ever sees these legacy calls:

- `animator_open { content }` — format is detected by content (JSON starts
  with `{`, otherwise RON); success resets the session to revision `0` and
  returns `{ ok, revision, format, summary }`.
- `animator_inspect { mode? }` — `summary` (default), `snapshot`, `order`,
  `limits` or `rig`; never returns the document body for summary. `rig` accepts
  an optional `limit` (1..=256, default 64) and returns bounded deterministic
  `roles`, explicit `symmetric_pairs`, maximal root-to-leaf `chains` and
  `unknown` skeleton nodes with their complete totals and one `truncated` flag,
  read-only from the same WASM adapter as standalone mode. `order` returns
  `{ ok, revision, order }` with the runtime's dependency-ordered
  `driver_prepass` and the document-ordered `constraint_stack`, read-only.
  `limits` requires `node` and accepts `clip`/`time_s` together plus an
  optional `rotation_rad`, returning `{ ok, revision, node, clip?, time_s?,
  rotation_rad?, limits }` from `session.effectiveRotationLimits`; it resolves a
  keyed influence at a clip-local time, reports the sampler's own `accepts`
  verdict per entry, and never changes the revision.
- `animator_apply { base_revision, command? | commands?, preview?, variants?,
  sample? }` — one command or an atomic `commands` batch; stale bases and failed
  batches preserve the revision and document. With `preview: true` the client
  calls `session.preview` instead of `session.apply`: the proposal runs on a
  throwaway WASM store loaded from the live snapshot, so it reuses the same
  validation, revision check and batch rollback while the live document,
  revision, UI and both history stacks stay untouched. It returns
  `{ ok, revision, next_revision, preview, change_count, truncated, changes }`
  with the same bounded diff and JSON Pointer paths as standalone mode; a
  refusal is the store's own error body at the live revision and fires no
  `onChange`. With `variants` (exactly two non-empty command batches), `sample`
  (`skin`, `times_s` 1–16, optional `clip`, `pose` and `nodes` up to 32) and
  `preview: true`, the client calls `session.previewVariants`: three throwaway
  stores compare both proposals with the original animation and return
  `{ ok, revision, preview, variants, sample }` with the same bounded diff sums
  and sampled channel differences as standalone mode. A refused batch carries
  its store error body plus `variant` (0 or 1), unparsable commands name their
  `variants[i].commands[j]` place, and the live state and history stay put.
- `animator_undo { base_revision }` / `animator_redo { base_revision }`.
- `animator_sample { clip?, pose?, skin, time_s, nodes? }` — optional `nodes`
  filters in document order and rejects unknown node ids with `unknown_id`.
- `animator_analyze { clip, pose?, skin, sample_count, contact_windows?,
  joint_limits?, thresholds?, base_revision?, mode?, target?, report? }` — calls
  typed `session.diagnoseMotion` for `target: "motion"` (default) or
  `session.diagnoseMeshTriangles` for `target: "mesh"`, and `session.motionReport`
  for `mode: "report"`, and returns the same envelope shapes as standalone
  mode: compact `{ ok, revision, summary }` by default or explicit
  `mode: "full"` with `{ ok, revision, report }` containing the complete
  runtime motion or mesh triangle report, its bounded `issues` list and the
  `truncated` flag. `mode: "report"` returns the aggregated `MotionReport`
  from the same browser WASM session: one row per check with an explicit
  availability, findings ordered by time and bounded at 256, affected frames and
  the truncation flags. The optional `report` object is accepted only in that
  mode, `target: "mesh"` is refused there, and the opt-in `mesh`, `collisions`
  and `balance` switches measure from the loaded document on the motion sample
  grid instead of reporting a check as clean. `frame_rate`, `arc_corner_ratio`
  and `exceptions` are forwarded verbatim, so a declared exemption annotates a
  finding without deleting it. Run
  `node tests/motion-report-bridge.mjs` for the real Chromium bridge check.
  The optional `thresholds` object is forwarded verbatim; its members are the
  runtime `MotionIssueThresholds` names, so the browser rejects unknown,
  negative, non-finite and inconsistent members through the WASM adapter
  instead of the bridge. The summary carries `issue_count`,
  `issue_error_count`, `issue_warning_count`, `issues_truncated` and the worst
  `jerk_peak` (node, `units_per_s3`, `time_s`) and `path_turn_peak` (node,
  `max_turn_rad`, `time_s`, `total_turn_rad`, `corner_ratio`) in place of
  the findings, matching standalone mode, so both modes report the same issue
  totals for the same request. Optional `base_revision` is checked by the WASM
  session (`stale_revision` expected/actual, or `invalid_argument` for a
  non-integer, negative or unsafe number); diagnostics never mutate the
  document, revision or history. Runtime failures preserve `error.code =
  "motion_error"` or `"mesh_error"`, the runtime `kind`, the rejected `field`
  name and the other
  structured fields forwarded by the session error type. Mesh diagnostics
  reject `contact_windows` and `joint_limits` with `invalid_argument` and
  accept `thresholds.min_area_ratio` and `thresholds.min_area_units2`; their
  summary reports the complete counts, the slot orientation roll-up and
  `min_area_ratio` instead of the bounded issue list.
- `animator_export { format? }` — `json` (default) or `ron` content text.
- `animator_generate { base_revision, kind, request }` — generate one editable
  looping breathing or walk-cycle clip and insert it as exactly one
  `replace_document` revision. `kind` is `breathing` or `walk_cycle`; `request`
  is the corresponding runtime request object, unwrapped and without its own
  `base_revision` (a nested `base_revision` is rejected with `parse_error`).
  The client reads the authoritative session revision first: a mismatched
  tool-level `base_revision` returns `stale_revision` (`expected`/`actual`)
  before any generation. Generation calls the WASM
  `session.generateBreathing`/`session.generateWalkCycle` preview; on success
  the returned clip is appended to a cloned document and committed with one
  `session.apply` `replace_document` command at the same base revision, then
  `onChange` fires with `{ type: "apply", revision }`. Success returns the
  compact `{ ok, revision, clip, kind, name, duration_s, looping, node_ids,
  track_count, key_count }` envelope and never the document body. A
  `walk_cycle` reply also carries `feedback`, computed from the pre-insert
  document by the shared rule in [`../../../mcp/generate-feedback.mjs`](../../../mcp/generate-feedback.mjs).
  It lists advisory `{ severity, code, binding, node, channels, constraint,
  target, message }` entries when an enabled IK constraint re-solves a bound
  chain onto a target that keeps its document pose, so the caller should key
  that target; disabled, zero-blend and unrelated entries stay silent and an
  ordinary walk reports an empty array. The standalone tool layer applies the
  same rule, and `tests/generate-feedback-bridge.mjs` proves the envelopes are
  identical. Malformed
  arguments are `parse_error`; runtime failures keep `error.code =
  "procedural_error"` with the runtime `kind` and structured fields (`clip`,
  `role`, `node`, `first`, `second`, `parameter`, `value`, `min`, `max`,
  `duration_s`). Every rejection leaves the browser document, revision and
  undo/redo history untouched, so one undo removes one generated clip.

### Motion-variant preview

`animator_variants { request, times_s?, nodes? }` runs the shared Rust
`generate_motion_variants` through the browser WASM export
`preview_motion_variants_json`, then forwards the resulting envelope unchanged.
`request` is the closed `MotionVariantsRequest`; `times_s` is bounded to 16
finite times and `nodes` to 32 existing node ids, with the offset channels and
support node as the default. The response is `{ ok, revision, variants }` with
each variant's seed, key times, channels, offsets, `support_drift` and the
local transforms a `bake_motion_variant` `animator_apply` command writes at
each requested time. The preview never calls `session.apply`, so the
document, revision and undo history stay untouched; malformed arguments are
`parse_error` and runtime failures keep `error.code = "motion_variant_error"`.
Baking reuses ordinary `animator_apply`, so one command is one revision and
one undo.

### Checkpoint snapshots

`animator_checkpoint { operation, name?, base_revision?, replace? }` is the
editor-side owner of the shared checkpoint contract
([schema and envelopes](../../../mcp/README.md#tools)). The editor keeps one
`CheckpointStore` per mounted document, passed as `getCheckpoints()`; the
workspace remounts the editor on every open or reset, so an old snapshot can
never be restored into a document that replaced it. A store holds at most 8
snapshots, names of 1 to 64 characters and 4 MiB of document text; `save`
refuses to overwrite a name without `replace: true` and refuses to grow past the
budget, so a refused save leaves both the stored snapshots and the document
untouched. `list` and `drop` never write; `restore` commits the snapshot as one
`session.apply` `replace_document` at the caller's `base_revision`, so a stale
base returns `stale_revision` (`expected`/`actual`) without writing, the
revision advances and the restored document stays one undo step. Omitting
`getCheckpoints` makes the tool fail with `invalid_argument` instead of
touching the document.

`tests/checkpoint-bridge.mjs` builds only this module and the WASM session, then
checks save/list/restore/drop, the stale restore, a refused overwrite, the 4 MiB
refusal with the earlier snapshot still restorable, per-document isolation and
the undo step:

```sh
CHROMIUM_PATH=<chromium-headless-shell> node --test tests/checkpoint-bridge.mjs
```

The bridge additionally accepts `animator_preview { clip?, skin?, times_s |
frames, cell_width?, cell_height?, columns?, bones?, overlays?, node? }`.
`times_s` and `frames` are alternatives: each holds 1–12 samples, frames are
integers `0..1000000` converted at 24 fps, and the success text echoes the
resolved `times_s`. `overlays` is a closed, unique list of up to four names
from `bones`, `motion_path`, `speed_path`, `speed`, `silhouette_balance`, `silhouette`
and `balance`; omitting it preserves the clean preview. `node` is an optional
1–128 character joint id used by a motion-path overlay. Invalid arguments
return a `parse_error` envelope with the unchanged revision; success returns
the compact `{ ok, revision, times_s }` text item plus one standard MCP image
item carrying the callback's base64 PNG. A missing `onPreview` callback, a thrown callback or
an invalid/oversized PNG result returns an `invalid_argument` envelope and never
mutates the session. The browser result is still bounded by the bridge's 8 MiB
message cap.

Tool failures set `isError: true` and keep the canonical
`{ ok: false, revision, error }` text envelope. Transport failures, protocol
violations and disconnects stay on the WebSocket/MCP side; the client closes
with code `1002` for malformed or unsolicited server messages and never falls
back to a private store. `close()` sends close `1000`; a server EOF close is
reported as `disconnected` with its close code.

### Video export jobs
`animator_export_video` owns one job table per connection. `begin` starts a job
and answers its own random 32-hex id; `status`, `chunk` and `end` address that
id, so several clips can be live at once. The table holds at most
`VIDEO_MAX_JOBS = 8` unfinished jobs, the same number of transfers the MCP
bridge tracks: the ninth `begin` is refused with `invalid_argument` and
"at most 8 unfinished video exports on one connection", and `end` frees one
slot. Only one encode runs at a time; the remaining jobs wait in declaration
order and report `running` with progress 0 until their turn, so a batch of
clips never runs several encoders in one tab. A job whose document changes, or
that is not touched for 60 s, fails and drops its bytes. `begin` refuses a clip
or skin id the loaded document does not have before any job exists
(`unknown_clip`, `unknown_skin`), so one batch clip reports its own failure
instead of starting a job that can only die later. The per-file 64 MiB
ceiling, the 393216-byte chunk and the namespace rules are unchanged.

## Browser check

The nonvisual harness drives the real stdio MCP server and real Chromium WASM
through Vite. It uses no images or screenshots. The bundled Node server needs
only the committed WASM package at
[`../../../crates/wasm/pkg`](../../../crates/wasm/README.md), so no Cargo build is
required; then run from `animator/editor` with Playwright and Chromium supplied
externally:

```sh
AVENGINE_ANIMATOR_MCP_BRIDGE_TEST_PORT=47431 \
AVENGINE_ANIMATOR_BRIDGE_LOG_DIR=<log-dir> \
NODE_PATH=<playwright-node-modules> \
CHROMIUM_PATH=<chromium-headless-shell> \
node tests/bridge.mjs
```

Set `AVENGINE_ANIMATOR_MCP_BRIDGE_TEST_PORT` to an isolated loopback port (or
omit it to let the harness select a free port), and `AVENGINE_ANIMATOR_MCP_BIN`
to run the same harness against an external custom bridge binary instead of
`animator/mcp/server.mjs`. The harness uses a fresh Vite
origin, a random in-memory secret, asserts no secret appears in raw logs and
writes sanitized stdio logs to the log directory. It exercises a browser edit
visible through MCP, an MCP edit visible in the browser, undo/redo, stale
revision rejection, invalid batch rollback, guarded dirty-open rejection and
approved open, all nine document tools including `animator_analyze` summary
and full motion diagnostics with and without issue thresholds, and
`animator_generate` for both breathing and walk
cycles with stale/malformed/collision/unknown-binding rejections, undo/redo,
sample, export and reopen, preview normalization and PNG content, invalid
preview arguments, missing callback, callback failures and oversized preview
results, disconnect tool failure, and clean MCP stdin EOF
with WebSocket close `1000`, then closes Chromium, Vite and both MCP processes.
The harness uses synthetic base64 PNG placeholders and text assertions only; it
never decodes, renders or inspects pixels.

The focused `tests/bridge-issues.mjs` harness reuses the same real stdio server,
WebSocket bridge and Chromium WASM path on its own ephemeral loopback ports and
isolated Vite build directory. It covers issue threshold forwarding, the full
`issues`/`truncated` report, the four summary issue counts, measurement-only
parity when `thresholds` is omitted, threshold and revision error parity against
standalone mode, and the guarantee that summary, full and rejected calls leave
the browser document, revision and history untouched.

```sh
AVENGINE_ANIMATOR_BRIDGE_LOG_DIR=<log-dir> \
AVENGINE_ANIMATOR_BRIDGE_DATA_DIR=<isolated vite dir> \
NODE_PATH=<playwright-node-modules> \
CHROMIUM_PATH=<chromium-headless-shell> \
node tests/bridge-issues.mjs
```

It starts the same server twice, once standalone stdio and once in bridge mode,
and compares the `animator_analyze` envelopes of both. Numbers may differ only
inside float noise between the WASM and native builds; codes, kinds, structured
fields and ordering must match. Failure envelopes are compared as structured
errors, including the runtime `field` member (`invalid_issue_threshold` reports
the rejected threshold name), so bridge mode never loses a machine-readable
rejection reason. The two surfaces deliberately keep their own human-readable
parse prefix — the browser WASM request decoder says `parse request:` and
standalone says `parse arguments:` — and that prefix is left untouched because it
names the surface that produced the message; only a `parse_error` message is
excluded from the structured comparison.
