# Retiring the editor bridge: record and gap reconciliation

The browser bridge, its launcher wiring and the six browser-only tool surfaces
are retired. The editor is still the interactive studio; agent access is the
standalone stdio server over the committed WebAssembly package, with optional
filesystem project, asset and motion-library roots and an optional native
preview sidecar.

- Audit baseline: `b893968`, before the project, asset and library work landed.
- Retirement completed on top of main at `4ef341c`: the project, asset and
  motion-library tools are now standalone, so the gaps below are reconciled
  against what actually shipped rather than what was planned.
- Retained by intent: the interactive editor, reference media, portable ZIP and
  JSON save/open, PNG sheet and stage capture, in-tab video export and offline
  editing.

## Removed surfaces

| Surface | Removed |
| --- | --- |
| Editor connection UI and browser adapter | `Connection.tsx`, `src/bridge/*` including the view, library, screenshot, asset, checkpoint and video adapters, `capture/bridge.ts`, `tests/bridge.browser.ts` |
| MCP bridge transport | `animator/mcp/bridge.mjs`, `bridge-protocol.mjs`, `bridge-validators.mjs`, bridge mode and secret handling in `server.mjs` and `protocol.mjs`, the simulated peer harness |
| Launcher bridge wiring | bridge child, `POST /__animator/session`, session header, private IPC socket and the `call.mjs`/`export.mjs` CLI |
| Bridge-only MCP tools | `animator_preview`, `animator_export_video`, `animator_view`, `animator_library`, `animator_screenshot` |
| Bridge-local editor behaviour | MCP panel and its external-change refresh, browser asset transfer channel, browser motion database access over MCP, stage camera capture |

`animator_assets` was never bridge-only by schema: it stays, now with one
standalone project-file schema.

## The five removed tools and their replacements

| Removed tool | Standalone replacement | Explicit gap |
| --- | --- | --- |
| `animator_preview` | `animator_native_preview` renders the document through the Rust sidecar; `animator_storyboard` and `animator_compare` plan their sheets over it | No diagnostic overlays (bones, motion path, speed, silhouette, balance) and no editor stage camera; document framing only |
| `animator_export_video` | None | Video encoding stays the in-tab UI export. No MCP call returns or writes video bytes |
| `animator_view` | None | Editor selection, playhead, playback, zoom, pan and fit have no document contract. They remain UI state |
| `animator_library` | `animator_motion_library` lists, saves, reads, retargets and removes snapshots as files below the configured project root | No bundled browser catalogue and no IndexedDB migration; library data stays browser-local |
| `animator_screenshot` | `animator_native_preview` returns a clean document PNG in the tool result | No stage panels/camera framing, no overlay layers and no file output; the editor UI keeps stage capture |

## Gap reconciliation

| Gap | Status | Evidence |
| --- | --- | --- |
| G1 Live view control | Open, accepted | No offline operation reads or sets editor view state. That state was never part of the document contract |
| G2 Managed launch and tab sharing | Closed by design | One stdio owner per process replaces the Web Lock, session endpoint, secret and reconnect loop |
| G3 Preview overlays and stage framing | Open, accepted | `animator_native_preview` renders the document camera and refuses overlays. Overlay rendering stays a UI capability |
| G4 In-tab video export over MCP | Open, accepted | The browser still exports video; no MCP tool encodes it |
| G5 Project asset store | Resolved | `animator_project` opens/saves files under a host root; `animator_assets` lists, binds, replaces, unbinds and converts project-relative PNG/WebP files. ZIP transfer, import/export, ghost references and chunked transfer answer `unsupported_operation` |
| G6 Motion library and retarget | Resolved | `animator_motion_library` is a file-backed store under the project root with retarget transfer and joint-map suggestion. The browser catalogue is not migrated |
| G7 Open by project path | Resolved | `animator_project { operation: "open", path }` loads RON or JSON below `AVENGINE_ANIMATOR_MCP_PROJECT_ROOT`; `save` writes atomically with revision and external-edit guards |
| G8 Image alpha extraction | Resolved for PNG and static WebP | `image-alpha.mjs` decodes PNG alpha without a browser, and standalone pixel paths accept static lossy and lossless WebP wherever PNG pixels are accepted; animated WebP is refused with a format error |
| G9 Checkpoint ownership move | Resolved with a documented limit | The standalone store is the only checkpoint owner. Snapshots saved in a browser tab have no migration path |
| G10 Agent image and video files | Partly resolved | Project assets write texture bytes by path and native previews return base64 PNGs. Nothing writes PNG or video bytes to an arbitrary path |
| G11 Browser exports retained | Accepted boundary | Portable ZIP, JSON save, PNG sheet and video export stay in the editor UI. MCP keeps JSON export, project files, assets and native previews, and offers no ZIP or video transfer |

The one remaining essential agent gap is **video export over MCP (G4)**. There
is no standalone encoder and no path writer; an agent that must deliver a video
has to ask the user to export it in the tab. Overlays and live view (G1, G3)
are also UI-only, but they describe editor presentation rather than project
data, so they are not blocking for document work.

## Standalone project folder handoff

A project folder is the durable handoff between a human editor session and an
agent session. It carries `animator.ron` (or JSON), its `textures/` files and
any motion-library snapshots below the same root.

1. Start the agent server with the folder as its only root:

   ```sh
   AVENGINE_ANIMATOR_MCP_PROJECT_ROOT=/abs/project \
   AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT=/abs/project \
   AVENGINE_ANIMATOR_NATIVE_PREVIEW=/abs/bin/avengine-animator-native-preview \
   node animator/mcp/server.mjs
   ```

   Both roots must be absolute. Without the project root, every project, asset
   and library call answers `project_unavailable`; without the native preview
   root and binary, native previews answer their own discovery failure. The
   motion library uses the project root.

2. Open the project with `animator_project { operation: "open", path:
   "animator.ron" }`. It parses and validates before replacing the store at
   revision zero, reports the file hash and the project context, and refuses a
   path that escapes the root.
3. Bind or refresh textures with `animator_assets`: `list` reports declared
   assets and their file state, `bind` declares an existing relative PNG/WebP,
   `replace` swaps bytes while holding every declared mesh region, `unbind`
   removes a declaration, and `convert` traces a bound attachment into a mesh.
4. Save with `animator_project { operation: "save", base_revision, path? }`.
   A save is atomic, refuses an external edit, and never changes the revision,
   history or locks. A new file needs `create: true`; an unopened file needs
   `overwrite: true`.

Limits to state in a handoff:

- One process owns a project folder at a time. Two stdio servers writing the
  same file race on the external-edit guard; the loser is refused, not merged.
- Loose RON and JSON keep asset ids, not bytes. A recipient must open the same
  folder, or rebind the images, to see the artwork.
- PNG and static lossy or lossless WebP pixels are decoded offline within the
  shared image limits (8192 px per side, 16,777,216 pixels and 32 MiB encoded
  WebP input); MCP asset files and atlas sheets cap at 16 MiB and the renderer
  uploads textures only at most 2048 px per side. Animated, malformed, truncated
  or oversized WebP is refused, so re-encode or resize it before binding or
  converting to a mesh.
- The native preview sidecar is built separately and reads the document, not
  the editor stage. Overlays and live view are not available.
- Video export and portable ZIP transfer are browser UI actions. An agent
  cannot produce either through MCP.
- A browser tab's checkpoint namespace, layout state and saved motion library
  do not travel with the folder.

## Test migration

Bridge-only suites were retired with their transport. The valuable assertions
moved instead of disappearing:

- `targets-tools.test.mjs`, `targets-select-mesh.test.mjs` and
  `standalone-reach.mjs` now use a recording owner that delegates to the real
  standalone store, so the composed tools still prove one legacy call at a
  time without a WebSocket.
- Editor capture suites keep their non-transport assertions
  (`capture-request.mjs`, `capture-frame.mjs`), and the schema-version check
  moved with the retarget import.
- `standalone-assets.mjs`, `standalone-project.mjs`,
  `standalone-motion-library.mjs`, `standalone-project-library.mjs` and
  `standalone-cross-rig.mjs` cover the capabilities that replaced G5, G6 and
  G7.
- The launcher suites keep the build plan and static-serving checks; session,
  IPC, CLI and export cases retired with those modules.
- `scripts/portable.test.mjs` still proves the extractable folder ships only
  listed modules and answers over stdio.
- The unique walk-cycle feedback assertion used to live in
  `generate-feedback-bridge.mjs`; the shared `generate-feedback.mjs` is now
  exercised through the standalone generate path and the parity oracle.

## Verification for this checkpoint

- `node --test animator/mcp/tests/protocol.test.mjs`,
  `protocol-tools.mjs`, `targets-tools.test.mjs`,
  `targets-select-mesh.test.mjs`, `standalone-reach.mjs`,
  `standalone-project.mjs`, `standalone-compare.mjs`: green.
- `node --test animator/launcher/start.test.mjs animator/launcher/server.test.mjs`:
  47/47.
- `node --test scripts/portable.test.mjs`: 17 pass, 2 skip (native sidecar,
  opt-in launcher smoke).
- `npm --prefix animator/editor run build`: TypeScript and Vite bundle green.
- `git diff --check`: clean.
