# Retiring the editor bridge: audit and migration matrix

Read-only checkpoint. No source, test or example was removed, and no build was
run. Source was navigated with CodeGraph (index initialized once for this
worktree) and the MCP, editor and launcher guides.

- HEAD at audit time: `b893968 Document animation principles and visual review
  for MCP agents`.
- Audit subject: the editor connection UI, the MCP bridge transport, the
  launcher bridge wiring and the six bridge-only MCP tools.
- Retained by intent: the interactive editor, browser exports (portable ZIP,
  JSON export, PNG sheet and stage capture, in-tab video) and offline editing.

## Surfaces that retire

| Surface | Files | Size | Coupled tests |
| --- | --- | --- | --- |
| Editor connection UI and browser adapter | `animator/editor/src/Connection.tsx`, `bridge/{client,managed,assets,assetsMedia,library,checkpoint,view,screenshot,video,index,schemaVersions}.ts`, `bridge/*.md`, `bridge/*.schema.json`, `capture/{bridge,preview}.ts` branch of `capture/index.ts` | ~5 200 LOC | 28 editor test files import the bridge client, the `bridge.browser.ts` Vite entry or the bridge environment |
| MCP bridge transport | `animator/mcp/{bridge,bridge-protocol,bridge-validators}.mjs`, `server.mjs` mode selection and composition, `protocol.mjs` mode lists, six `tools.json` entries | ~2 200 LOC | `animator/mcp/tests/bridge-simulated-peer.mjs`, bridge cases in `protocol.test.mjs` |
| Launcher bridge wiring | `animator/launcher/{server,start,ipc,call,export}.mjs`, `package.json` `animator:call` and export scripts | ~3 300 LOC | `animator/launcher/{start,server,export}.test.mjs` |
| Browser-only MCP tools | `animator_preview`, `animator_export_video`, `animator_view`, `animator_assets`, `animator_library`, `animator_screenshot` | in the surfaces above | see the test table |

Kept modules that the adapter merely wraps: `session/`, `preview/`, `capture/`
except the two bridge adapters, `video/`, `projectUi/`, `motionLibrary/`,
`portable/` and `imageAssets.ts`. The editor loses the MCP panel and its
external-change refresh path, not a document, project or export feature.

## Capability migration matrix

`Standalone` means the private stdio session (`node animator/mcp/server.mjs`,
`npm run mcp`) over the committed WASM package. `Offline` additionally allows
the `avengine-animator-cli` batch binary and the native preview sidecar. The
browser-only tools have no offline owner at all.

### Document and analysis tools (nine legacy names plus additive tools)

| Capability | Bridge surface | Standalone or offline replacement | Coverage | Disposition |
| --- | --- | --- | --- | --- |
| Open, inspect, apply, batch, preview, undo, redo | `animator_open/inspect/apply/undo/redo` forwarded verbatim | Same names and envelopes on the private store | `standalone.mjs`, `standalone-validation.mjs`, `standalone-preview-rollback.mjs` | Retire forwarding; keep standalone |
| Sample and motion/mesh diagnostics | `animator_sample`, `animator_analyze` | Same names, same envelopes and thresholds | `standalone.mjs`, `standalone-motion-report.mjs` | Retire forwarding; keep standalone |
| Export document text | `animator_export` | Same name; crate CLI also reads and writes files (`convert`, `apply --output`) | `standalone-export-json.mjs` | Retire forwarding |
| Generate clips and IK feedback | `animator_generate` executed by the browser session | Same tool and `feedback` rule in the standalone layer | `standalone.mjs` (no dedicated feedback test; `standalone.parity.mjs` only with an external oracle) | Port the feedback assertions before deleting `generate-feedback-bridge.mjs` |
| Addressed read and atomic patch | `animator_select`, `animator_patch` composed above the owner | Composed identically in both modes | `targets-*.test.mjs`, `targets.md` | Keep; no bridge dependency |
| Checkpoints | `animator_checkpoint` with the editor `CheckpointStore` | Standalone-owned namespace in `standalone.mjs` | `standalone-checkpoint.mjs` (11/11) | Retire the editor store with the transport |
| IK reach | `animator_reach` | Same tool over the shared runtime | `standalone-reach.mjs` | Retire forwarding |
| Motion variants and bake | `animator_variants` | Same tool; bake already uses `animator_apply` | `standalone-variants.mjs` | Retire forwarding |
| Clip scope and strict scoped editing | `composeScope` over the bridge owner | Same composition over the standalone owner | `standalone-scope-notes.mjs` | Retire forwarding |
| Storyboard and comparison sheets | Planned locally, rendered by `animator_preview` | Planned locally, rendered by `animator_native_preview` | `standalone-storyboard*.mjs`, `standalone-compare*.mjs`, `storyboard-native-preview.mjs`, `standalone-compare-native.mjs` | Keep, but standalone-only after retirement |
| Native preview | Not offered in bridge mode | `animator_native_preview` through the Rust sidecar at a project path under `AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT` | `standalone-native-preview.mjs` | Keep; see gap G3 |

### Preview, capture and video

| Capability | Bridge surface | Standalone or offline replacement | Coverage | Disposition |
| --- | --- | --- | --- | --- |
| Rendered frame sheet at requested times | `animator_preview` with the editor renderer | `animator_native_preview` (document-only, sidecar required) | `standalone-native-preview.mjs`, `storyboard-native-preview.mjs`, `standalone-compare-native.mjs` | Retire `animator_preview`; keep native preview |
| Diagnostic overlays (bones, motion path, speed, silhouette, balance) | `animator_preview` overlays and `animator_screenshot` overlays | Native preview refuses `overlays`, `bones` and `node` by design | `capture-overlay.mjs` (overlay camera, no transport) | Gap G3; overlay rendering stays a UI capability |
| Stage screenshot with camera, zoom and pan | `animator_screenshot` after browser confirmation | Native preview renders the document, not the editor stage camera | `screenshot-bridge.mjs`, `capture-bridge.mjs` | Retire tool; keep the editor capture UI |
| Video export (webm, mp4, gif, webp), batch and CLI download | `animator_export_video` plus `call.mjs --out` | None; encoding is browser-only | `video-{bridge,batch-mcp,cli}.mjs`, `video-ui.mjs`, `video-*.mjs` format suites | Gap G4; keep the in-tab export UI |
| Document and project file output for agents | Launcher IPC writes PNG or video to `--out` | Crate CLI writes document text only | `export.test.mjs` | Gap G11 |

### Live editor state, assets and library

| Capability | Bridge surface | Standalone or offline replacement | Coverage | Disposition |
| --- | --- | --- | --- | --- |
| Read or set clip, joint, time, playback, zoom, pan, fit | `animator_view` | None; UI state has no document contract | `view-live.mjs` | Gap G1; keep the UI, retire the tool |
| Asset list, export, import, bind, unbind, ghost reference | `animator_assets` transfer protocol | None in the private session; the editor UI keeps every action | `assets-bridge.mjs`, `assets-live.mjs`, `image-alpha.mjs`, `image-conversion.mjs` | Gap G5; separate workstream per task boundary |
| Convert an existing image attachment to a mesh | `animator_assets` `convert` with browser alpha extraction | `convert_image_attachment_to_mesh` command exists, but standalone cannot decode PNG/WebP and needs caller-supplied alpha coverage | `image-conversion.mjs`, `standalone.mjs` (no mesh-from-image case) | Gap G8 |
| Motion library list, save, retarget transfer | `animator_library` over IndexedDB and bundled motions | None; there is no retarget command in the document contract | `library-bridge.mjs` | Gap G6; separate workstream |
| Guarded open of a live document | `guardOpen` dirty confirmation | Not applicable offline | `bridge.mjs`, `connect.mjs` | Retire; do not migrate |
| Exclusive tab ownership, session secret, reconnect | Web Lock, `POST /__animator/session`, bridge child, IPC | Not applicable: one stdio owner per process | `server.test.mjs`, `managed.mjs` | Retire with the transport |
| Serve the built editor and rebuild it on demand | Launcher static server, build plan | Same launcher minus the bridge child and session endpoint | `start.test.mjs` (build plan), `server.test.mjs` (static serving) | Keep the launcher server, retire its bridge duties |

## Missing replacements (gaps)

- **G1 Live view control.** No offline operation reads or sets editor
  selection, playhead, playback, zoom, pan or fit. Agents lose live view
  control and must stay outside the UI.
- **G2 Managed launch and tab sharing.** The launcher's Web Lock, session
  endpoint, secret and reconnect loop have no offline analogue and are not
  needed; nothing replaces them by design.
- **G3 Preview overlays and stage framing.** `animator_native_preview` uses a
  document camera and refuses `overlays`, `bones` and `node`. Bone, motion-path,
  speed and silhouette overlays plus a user camera therefore have no MCP
  replacement, only the editor UI.
- **G4 In-tab video export over MCP.** No standalone tool encodes video, and the
  launcher CLI that downloaded a finished blob retires with the IPC endpoint.
- **G5 Project asset store.** No offline `list`, `export`, `import`, `bind`,
  `unbind` or `reference` operation, no portable-ZIP transfer and no texture
  bytes in the private session. `animator_open` takes document text only, so a
  project whose textures are needed cannot be fully staged offline.
- **G6 Motion library and retarget.** No offline list, save or transfer and no
  retarget command; `docs/motion-mcp-baseline.md` already records the retarget
  gap. Library data is browser-local, so it cannot move without a new contract.
- **G7 Open by project path.** Standalone opens text, not a folder or a file
  path; only the native preview sidecar resolves a project path, and only to
  render. There is no document-store operation for "open this project".
- **G8 Image alpha extraction.** `convert_image_attachment_to_mesh` needs an
  `ImageAlphaInput` coverage grid. Standalone has no PNG/WebP decoder, so an
  offline caller must compute alpha itself.
- **G9 Checkpoint ownership move.** Checkpoints survive in the standalone store;
  the per-document editor namespace disappears. Snapshots saved in a browser tab
  have no migration path and need a documented note.
- **G10 Agent image and video files.** After retirement, the only agent-visible
  images are base64 PNGs inside a native preview or storyboard result. Nothing
  writes PNG or video bytes to a path, and the crate CLI has no image output.
- **G11 Browser exports retained.** Portable ZIP export/import, JSON export,
  PNG sheet export and video export stay in the editor UI only. No MCP surface
  duplicates them after retirement, which matches the intended boundary but
  removes scripted access.

## Test migration

`NODE_PATH=/tmp/pw166/node_modules` and Chromium are available for the browser
suites; nothing was executed here beyond the Node-only MCP suites.

| Suite group | What it proves today | Disposition |
| --- | --- | --- |
| `animator/mcp/tests/bridge-simulated-peer.mjs` (47/47), bridge cases in `protocol.test.mjs` (23/23) | Wire framing, auth, bounds, chunk transfers, bridge tool filtering | Retire with the transport; keep stdio and standalone cases |
| `contact-drift-bridge`, `contact-windows-bridge`, `inspect-order-bridge`, `locks-bridge`, `mesh-bridge`, `motion-repair-bridge`, `motion-report-bridge`, `motion-variants-bridge`, `scope-bridge`, `storyboard-bridge` | The same document features the standalone suites already cover over the real WASM store | Retire after one final green standalone run; no assertion is unique except the parity framing |
| `generate-feedback-bridge.mjs` | Walk-cycle IK feedback envelope parity | Port the envelope assertions into a standalone test first; it is the one unique bridge assertion |
| `checkpoint-bridge.mjs`, `preview-apply.mjs` | Editor checkpoint store; shared session preview and variant proposal logic | `checkpoint-bridge` retires with the store; `preview-apply` stays because `VariantsDialog` uses the same session preview |
| `assets-bridge`, `assets-live`, `library-bridge`, `screenshot-bridge`, `view-live`, `media-live` | Production UI paths, mostly with intercepted or mocked transport | Keep the UI assertions, de-bridge the harness where it still opens a WebSocket |
| `connect.mjs`, `connected-edit.mjs`, `connected-media.mjs`, `aiflow.mjs`, `capture-bridge.mjs`, `video-bridge.mjs`, `video-batch-mcp.mjs`, `video-cli.mjs` | End-to-end editor plus stdio MCP, managed launcher, CLI downloads and transfer jobs | Retire or rewrite as direct UI tests; `connected-media` and `video-cli` describe capabilities in G4 and G5 |
| `animator/launcher/start.test.mjs` | Build plan, parse flags, banner, bridge artifact checks | Keep the build plan and parser tests; retire banner CLI, socket and bridge artifact cases |
| `animator/launcher/server.test.mjs` | Static serving and marker injection; session endpoint, IPC, CLI and install identity | Keep the two static-serving cases and identity where packaging needs it; retire session, IPC and CLI cases |
| `animator/launcher/export.test.mjs` | CLI `--out` receipts and transfer bounds | Retire with the CLI |
| `scripts/portable.test.mjs`, `scripts/portable.md` | Shipped launcher and bridge entries in the manifest | Update the manifest and its test to the retained launcher files |

## Documentation, help and packaging

- `animator/mcp/README.md`: Files table bridge rows, "Optional browser bridge
  transport" through "Bounds, timeouts and failures", bridge-only preview and
  video sections, Tests list, and the launcher cross-reference.
- `animator/editor/src/bridge/README.md` plus `assets.md`, `library.md`,
  `screenshot.md`; `animator/editor/README.md` MCP troubleshooting;
  `animator/launcher/server.md` bridge child, session endpoint, browser
  ownership and private IPC/CLI sections.
- `.agents/skills/animator-mcp/SKILL.md` ("Pick the session", live-session
  capabilities), `docs/motion-mcp-baseline.md`, `docs/release-readiness.md`,
  `README.md`, `CHANGELOG.md`, `AGENTS.md` repository map and checks.
- Editor Help topics `10-start.json` and `40-advanced.json` (both languages)
  describe the MCP panel and bridge troubleshooting.
- `package.json` scripts and description; `scripts/portable-layout.mjs` shipped
  entries and manifest validation.

## Suggested order for the following checkpoints

1. Close or explicitly accept G1-G11 in the separate file, asset, library and
   preview workstreams.
2. Port the walk-cycle feedback assertion and confirm one green standalone run
   per retiring bridge feature test.
3. Remove the six browser-only tools from `tools.json`, `protocol.mjs` mode
   lists and the server composition, then update protocol tests.
4. Remove the editor connection UI and adapters; keep the editor features and
   de-bridge the UI tests.
5. Remove the bridge transport modules and the bridge branch of `server.mjs`.
6. Remove the launcher bridge child, session endpoint, IPC, CLI and export
   modules; split the launcher tests and update packaging.
7. Update guides, help, skill and changelog, then run the full check set.

## Verification of this checkpoint

- No tracked source changed; this audit lives at `runs/bridge-audit.md` and is
  committed as `docs/bridge-retirement-audit.md` because `runs/` is ignored.
- `node --test animator/mcp/tests/protocol.test.mjs`: 23/23 pass.
- `node --test animator/mcp/tests/bridge-simulated-peer.mjs`: 47/47 pass.
- `node --test animator/mcp/tests/standalone-checkpoint.mjs`: 11/11 pass.
- `git diff --check` clean.
