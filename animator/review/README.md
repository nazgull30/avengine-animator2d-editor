# Review Player shared core and builder

This directory holds the shared, dependency-free pieces of the standalone **Review Player (.html)** export:
the versioned deck format, validation, limits, timing helpers, payload manifest builder and single-file HTML
assembler. Both the browser editor and the standalone MCP server use these modules so that one export request,
one player and one set of validation errors apply to every adapter.

Scope is **live Rust WASM only**: the interactive deck embeds the rig documents, textures and wasm renderer
packages, and the player samples poses in real time through the editor runtime. There is no GIF mode, GIF
metadata, GIF download, codec, native sidecar or prerecorded frame path in this tree. The editor's existing GIF
video export is unrelated and unchanged.

## Module map

| Path | Responsibility |
| --- | --- |
| `core/errors.mjs` | `ReviewError` and the stable error-code list shared by UI and MCP |
| `core/limits.mjs` | Default budgets, `AVENGINE_ANIMATOR_REVIEW_*` environment overrides and capability descriptions |
| `core/format.mjs` | `ReviewDeckV1` validation/normalization, mode alias handling and relative-path safety |
| `core/safe-json.mjs` | Script-safe JSON serialization and embedded deck/payload extraction for tests |
| `core/timeline.mjs` | Cycle/hold timing, real-time clip phase, frame stepping and frame-index helpers |
| `core/sha256.mjs`, `core/base64.mjs` | Browser- and Node-safe SHA-256 and base64 primitives |
| `builder/collect.mjs` | Pure request normalization, project/clip resolution and preflight estimates |
| `builder/manifest.mjs` | Payload table construction, deck assembly from resolved facts, short summary and pages |
| `builder/assemble-html.mjs` | Marker-based single-file HTML assembly with payload integrity and budget checks |
| `builder/wasm-inline.mjs` | Owned by the live player worker: wasm-bindgen glue to inline factory script |
| `builder/assets.node.mjs` | Owned by the adapter worker: Node loader for shell/player assets |
| `assets/**` | Owned by the player/live workers: shell, CSS and plain IIFE player scripts |
| `tests/core-*.test.mjs` | Core format, safety, timing and builder regression tests |

All modules are plain ESM with no `node:*` imports, no `Buffer`, no runtime dependencies and no network or
filesystem access. They run unchanged in Node and in the browser editor.

## Player bone overlay

`assets/player/wasm-mode.js` draws the optional **Bones** overlay as screen-constant tapered, outlined bone shapes
with translucent fill and small round joints. Nodes with a positive authored length keep the editor endpoint
(`origin + normalized local X * length`). Nodes whose length is absent (`null`) infer one segment from their
evaluated parent-child hierarchy using the sampled world transforms; explicit zero lengths, duplicate segments,
non-visual helpers, IK targets and shadow helpers are skipped. The separate IK target/chain overlay and its
controls stay independent.

## Deck format (`ReviewDeckV1`)

The single logical manifest is embedded as `<script type="application/json" id="review-deck">` using
script-safe JSON; binary payloads are base64 in `<script type="application/octet-stream" data-payload="ID">`
blocks. Generated payload ids never contain user strings (`p0-doc`, `p0-tex0`, `rt-json-wasm`, ...).

```jsonc
{
  "format": "avengine.animator.review",
  "version": 1,
  "wire": 1,
  "mode": "interactive",
  "title": "Animation Review",
  "language": "en",
  "background": "#F1EEE6",
  "capture": {
    "width": 1280, "height": 960, "fps": 50, "stepMs": 20,
    "camera": { "scope": "clip", "fit": "artwork", "paddingPx": 16, "explicit": null }
  },
  "player": { "defaultProject": "p0", "defaultClip": "idle", "loopDefault": true, "speeds": [0.25, 0.5, 1, 2] },
  "projects": [{
    "id": "p0",
    "name": "Display name (Unicode allowed)",
    "source": {
      "kind": "editor-current", "path": null, "revision": 4,
      "documentFormat": "ron", "documentVersion": 6, "documentSha256": "<64 hex>"
    },
    "portrait": null,
    "clips": [{
      "id": "idle", "label": "Idle", "durationMs": 1200, "holdMs": 200,
      "looping": true, "still": false,
      "camera": { "scale": 0.4, "originPx": [640, 480] }
    }],
    "document": { "payload": "p0-doc", "format": "ron", "encoding": "utf-8" },
    "textures": [{
      "asset": "body", "mime": "image/png", "payload": "p0-tex0",
      "width": 512, "height": 512, "sha256": "<64 hex>"
    }]
  }],
  "runtime": {
    "profile": "webgpu-then-webgl2",
    "jsonAdapter": "committed-pkg",
    "packages": [{ "id": "json", "payload": "rt-json-wasm" }],
    "glue": null
  },
  "payloads": [{
    "id": "p0-doc", "kind": "document", "mime": "text/plain",
    "byteLength": 1234, "sha256": "<64 hex>", "encoding": "base64"
  }],
  "warnings": [{ "code": "interactive_extractable", "message": "..." }],
  "annotations": [],
  "comparison": null
}
```

Validation rules:

- `format`, `version` and `wire` are the compatibility gate. Wrong values fail with `unsupported_format`;
  wrong mode fails with `unsupported_mode`. Only `interactive` decks are accepted (`wasm` is accepted as a
  request-boundary alias and normalized). Unknown additive fields are ignored; `annotations` and `comparison`
  are preserved for later compare/comment work.
- Project ids are unique per deck; clip ids are unique per project. Display names, labels and asset names may
  repeat across projects and may contain Unicode. User strings are never DOM ids or selectors.
- Only `document`, `texture`, `wasm` and `glue` payload kinds exist. Every payload reference must resolve with
  the expected kind and every payload must be referenced, so an accidental source or unrelated blob cannot be
  embedded.
- Paths in `source.path` must be relative POSIX paths without `..`, absolute prefixes or backslashes. Source
  `documentSha256` and payload/texture SHA-256 values are lowercase 64-character hex.
- Deck budgets are enforced during validation and building: project/clip counts, capture side and pixel limits,
  texture side/bytes/total bytes, payload bytes and final HTML bytes. Exceeding a budget throws
  `budget_exceeded` naming the project, clip, asset or payload where applicable.
- `interactive_extractable` is emitted as a warning: recipients can extract the embedded rig documents and
  textures. The player chrome shows this warning.

## Timing semantics

`durationMs` is the authored movement length. `holdMs` is a separate pause before a repeat and is never mixed
into `durationMs`. `clipTimeState` wraps over `durationMs + holdMs` when looping, holds the last pose during the
hold and clamps to `durationMs` for one-shot playback. Real-time rendering uses exact clip milliseconds
independent of display refresh; `stepClipTime` moves by `1000 / fps` for frame stepping, while `frameIndexAt`
and `stepFrameIndex` provide bounded display indices. Static clips (`still` or `durationMs <= 0`) stay on one
pose.

## Request, plan and estimate

`normalizeReviewRequest(request, limits)` validates options and ordering without touching any document:

- `mode` is `interactive` (or the alias `wasm`); `gif` and other values fail with `unsupported_mode`.
- `title`, `language`, `background` and `capture` have defaults; capture defaults to `1280x960 @ 50 fps`,
  clip-scoped artwork camera and 16 px padding. `stepMs` is derived as `1000 / fps`.
- `inputs` are ordered projects. `source: "current"` requires `baseRevision`; `source: "project"` requires a
  safe relative `path`. Input ids default to `p0`, `p1`, ... and must be unique. `clips` omitted selects all
  clips in authored order; an explicit selection may override `label`, `holdMs` and `looping` and may not
  repeat a clip id. Display names and labels may repeat across projects and contain Unicode.
- `player` validates default ids, loop default and speeds; `output` validates the relative result path and
  explicit overwrite flag (used by MCP policy).

`resolveReviewProjects(plan, facts, { limits })` maps adapter-collected facts onto the plan in input order,
applies clip overrides, rejects unknown clip ids with `unknown_id`, and enforces clip/texture budgets. Facts
carry each project's source metadata, document `{ format, text }`, textures with raw `bytes`, clips with
timing and optional portrait. Adapters must not mutate documents while collecting facts.

`estimateReview(plan, facts, { limits, runtimeBytes })` returns the preflight estimate (`estimatedBytes`,
`htmlEstimatedBytes`, `frames: 0`, warnings and resolved projects). It enforces deterministic budgets before
any rendering or allocation and adds the `interactive_extractable` warning.

## Building a deck and assembling HTML

`buildReviewDeck({ plan, projects, runtime, warnings, limits })`:

- `projects` are resolved projects; each clip must carry the camera computed by the adapter
  (`{ scale, originPx }`), or the explicit capture camera is used when `fit: "explicit"`.
- `runtime.packages` lists wasm modules as `{ id, payloadId?, bytes, mime? }`; the JSON adapter and renderer
  packages are embedded as `wasm` payloads. `runtime.glue` optionally adds `glue` payload metadata bytes.
- Documents become `p{i}-doc`, textures `p{i}-tex{j}`, packages `payloadId` (default `rt-{id}-wasm`) and glue
  `rt-glue-js`. The builder computes byte lengths and SHA-256, deduplicates warnings and validates the final
  deck before returning `{ deck, payloads, summary }`. Each document and texture digest is computed once and
  reused for both the payload metadata and the project metadata. `buildReviewDeckAsync` is the promise-returning
  twin: it awaits `progress` between payloads, uses `sha256HexAsync` (WebCrypto when available) and accepts a
  `digestCache` that assembly can reuse.
- `summarizeDeck(deck)` produces the short structured report for MCP/UI: counts, project metadata, per-clip
  durations/cameras, runtime packages and warnings. `summaryPage(summary, { cursor, limit })` pages the
  duration list without returning HTML, payloads or base64.

`assembleReviewHtml({ deck, payloads, assets, limits })` produces the single HTML file:

- `assets = { shell, style, scripts: { state, wasmMode, ui, bootstrap }, runtimeGlue }`.
  `runtimeGlue` may be plain JS source or complete `<script>...</script>` blocks from
  `wasm-inline.mjs` (`buildRuntimeScript`). Execution order is `runtimeGlue`, `state`, `wasmMode`, `ui`,
  `bootstrap`. GIF assets (`scripts.gifMode`, `encoder`) are rejected so no codec or GIF path can leak in.
- `shell` must contain exactly one each of `<!--REVIEW_STYLE-->`, `<!--REVIEW_DATA-->` and
  `<!--REVIEW_SCRIPT-->`. They are replaced with complete `<style>`, deck/payload `<script>` blocks and one
  inline player `<script>`. Replacements are literal, not `$`-substitution templates.
- Injected script/style sources containing `</script` or `</style` are rejected. All user strings reach the
  file only through script-safe JSON (`<`, `>`, `&`, U+2028/U+2029 escaped); payload base64 and generated ids
  are inert. The assembler verifies every payload record against the deck metadata (id, kind, mime, length,
  SHA-256, no extras), checks the final UTF-8 byte budget and returns `{ html, bytes, byteLength, sha256 }`.
  `assembleReviewHtmlAsync` performs the same checks and output with `sha256HexAsync`, bounded-slice
  `bytesToBase64Async` (yielding through optional `yieldToTask` and aborting through `signal`), optional
  `digestCache` reuse and `signal` checks between payloads.

The intended pipeline in both adapters is:

1. Collect facts without mutating documents, selection, playhead, undo/redo or dirty state.
2. `normalizeReviewRequest` -> `estimateReview` for validation, warnings and size estimates.
3. Compute one fixed camera per clip/project and attach `clip.camera`.
4. `buildReviewDeck` with the wasm packages (and optional glue metadata).
5. `assembleReviewHtml` with the shell, CSS, player scripts and inline runtime glue.
6. Publish atomically through the caller's allowed filesystem operation (MCP policy owns paths/overwrite).

## Tests

```sh
node --test animator/review/tests/core-safe.test.mjs
node --test animator/review/tests/core-timeline.test.mjs
node --test animator/review/tests/core-format.test.mjs
node --test animator/review/tests/core-builder.test.mjs
node --test animator/review/tests/review-async-builder.test.mjs
```

The tests cover SHA-256/base64 parity with Node (synchronous and async), async/sync deck and HTML parity,
payload digest reuse and cancellation, script-safe JSON and HTML extraction, hostile deck input
(prototype pollution, wrong format/version/mode, duplicate ids, broken references, unreferenced payloads,
path escapes, oversized budgets, circular annotations), timing/loop/hold/frame stepping, request normalization,
project resolution, deck/summary construction, payload tampering, marker errors, unsafe script/style injection
and interactive-only scope (GIF mode, GIF fields and GIF assets rejected).
