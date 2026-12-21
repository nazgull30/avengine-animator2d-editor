# Changelog

All notable changes to the Avengine Animator 2D Editor are recorded here. This
project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html) for
the editor, the portable folder and the Rust workspace, which share one version
number.

## [1.4.0] - 2026-12-21
Ninth versioned release. **Review Player (.html)** export publishes the current character as one self-contained, offline interactive HTML file that plays live through the embedded Rust WASM runtime with WebGL2 required, and the standalone MCP server adds `animator_export_html` for ordered multi-character decks.
### Added
- **Review Player (.html)** beside **Export Video** exports the current character with one, many or all clips as a single offline `.html` file. The dialog sets title, player language, background, resolution preset or custom dimensions, stepping FPS, margin and fixed camera scope and fit, lets each clip be renamed, reordered, excluded and given a hold before repeat, shows the estimated size and extractability warning, reports progress, supports cancellation and offers **Download HTML** as a Blob link.
- The shared `animator/review` core and builder validate and bound a versioned interactive deck, enforce deterministic payload and HTML budgets, share one fixed camera per clip or character, inline the committed JSON adapter and assemble marker-based single-file HTML with a strict no-network CSP.
- The Review Player plays live through the embedded Rust WASM runtime (WebGL2 required), with play, pause, restart, frame stepping, scrubbing, playback speed, looping, character and animation switching, recorded-camera zoom and pan with reset, optional bone, mesh and IK-target overlays, draggable temporary IK targets with reset, keyboard shortcuts and English and Russian chrome. It has no GIF mode, prerecorded frames or network requests.
- Standalone MCP tool `animator_export_html` offers `capabilities`, `export`, `status`, `cancel` and `result` for `current` and ordered relative `projects` decks with selected clips, labels, holds and looping. Jobs are bounded by concurrency, runtime, TTL and cancel-grace limits; output is staged to a temporary sibling, fsynced and renamed atomically, and guarded by relative-path, realpath, symlink, stale-revision, output-conflict and scoped-editing checks. Results never include HTML, base64 or host paths.
- The portable package ships the shared review modules, builder assets and player, so both archives include the live player runtime.
### Fixed
- Static and non-static clip classification uses the presence of animation track data consistently in both editor and MCP exports.
- The live player maps camera Y and frames visible IK targets correctly, serializes project and clip loads so rapid switches cannot overlap renderers on one canvas, and reports clear errors when WebGL2 is unavailable.
- Review export refuses filesystem aliases of input documents and textures, hides the configured host root in errors, protects the bound current document from output conflicts, validates embedded runtime package bytes and serializes publication commits against cancellation.
### Documentation
- README, the editor and MCP guides, the animator-mcp skill and English and Russian Help describe Review Player export, live WASM and WebGL2 requirements, extractability and MCP multi-character export.
## [1.3.2] - 2026-12-20

Eighth versioned release. **Project → Inspect texture atlas…** gains an **All textures** grid for every project texture, **Layered assembly** previews cropped artwork and its pivot, refused **Edit mesh** attempts explain the next step, and the footer tracks session activity in a collapsible console with a detached window.

### Added

- **All textures** in the texture atlas viewer lists every project texture file as a responsive grid with aspect-correct transparent PNG and WebP thumbnails, file and asset names, known bone and slot links, shared files and missing images. Selecting a tile opens its page and first relevant region through the existing viewer selection, with a clear return to the grid; browsing stays read-only.
- **Layered assembly** opens on the current slot and existing attachment, renders the cropped artwork with alpha and aspect ratio, marks the pivot, and offers thumbnail selection for slot artwork and bound sprites. Empty and unavailable texture hints appear in English and Russian.
- **Session activity console** lives in the footer and opens above it. The footer shows the latest entry's severity, time and message with the full sentence in its accessible label and title; the collapsible console keeps at most 200 in-memory timestamped entries with severity, Copy and Clear controls, and **Open in separate window** for one reusable live-synced popup that closes with the editor and reports blocked popups in place.

### Changed

- Attempting **Edit mesh** on a rigid-sprite skin shows a dismissible warning naming the **Mesh weights → Make rigid contour mesh** step and a shortcut to Mesh weights without auto-converting, while unavailable states for rigid-sprite skins and linked meshes stay visibly explained without locking stage selection.
- English and Russian Help chapters describe the All textures grid, the Layered assembly preview, unavailable Edit mesh states and the activity console.

### Documentation

- README and the editor guide document the All textures grid, Layered assembly preview, Edit mesh guidance and session activity console.
- The README editor screenshot is refreshed from the current production build.


## [1.3.1] - 2026-12-20

Seventh versioned release. **Edit mesh** stays reachable while **Paint weights**
is active, and the English and Russian Help chapters describe the exclusive
stage mode and toolbar placement.

### Fixed

- **Edit mesh** in Setup sits below the expanded influence legend, so the
  button and geometry toolbar receive pointer clicks while bone influence is
  shown.
- Opening **Edit mesh** releases **Paint weights** and ends the brush mode,
  keeping the two stage modes exclusive and their toolbars clear of each
  other.
- Closing **Help** restores focus to its launcher in Chromium and WebKit,
  including when the modal dialog closes programmatically.

### Changed

- The Edit mesh browser regression covers image conversion and existing mesh
  editing, including vertex selection, drag undo and redo, on Chromium and
  WebKit.

### Documentation

- English and Russian Setup help explain that opening **Edit mesh** releases
  **Paint weights**, places its toolbar below the influence legend, and starts
  its mesh picker on the influenced mesh.
- The README editor screenshot is refreshed from the current production build.

## [1.3.0] - 2026-12-20

Sixth versioned release. Static WebP textures share one bounded decoder
across the editor, the standalone MCP server and the locally built native
preview sidecar, so texture, atlas and preview workflows accept WebP beside
PNG. The extracted portable package is verified for WebP asset and atlas
pixels, and the MCP guides are refreshed.

### Added

- Shared `avengine-animator-image` crate over `image-webp`: bounded static
  WebP decoding with header-first limits of 8192 pixels per side, 16M pixels
  and 32 MiB input, straight RGBA8 output for lossless, lossy and alpha
  images, and stable refusals for animated, malformed, truncated and
  oversized inputs.
- The committed WASM package exports `decode_webp` from that crate; the
  editor and standalone MCP tools route static WebP bytes through it, while
  the native preview sidecar uses the crate directly.
- Editor authoring and project round trips support static and transparent
  WebP textures: binding, atlas alpha preview, segmentation, mesh
  conversion, replace and package save and reopen work beside PNG, and
  straight-alpha rendering matches lossless PNG pixels while keeping lossy
  alpha exact.
- Standalone MCP asset, atlas and mesh tools accept static WebP assets and
  atlas sheets: asset listing, bind, replace, save and reopen, native preview
  flags, atlas regions, segmentation, previews and contour meshes use the
  shared decoder and keep their refusal paths.
- The native preview sidecar decodes `.webp` textures while preserving PNG
  handling, project-root containment and request limits; tests compare lossy
  and lossless alpha and opaque WebP with decoded PNG copies across mixed
  atlas and loose textures.
- `animator_analyze` issue pages accept the documented `motion` default when
  `target` is omitted, while explicit targets outside `motion` and `pose`
  are still refused.

### Changed

- The MCP guide, tool inventory, skill and project guides describe the
  current twenty-five tools, PSD import limits, atlas and rig workflows, and
  the preview root requirement.
- The extracted portable package is verified for WebP asset conversion and
  atlas pixel tools without installed dependencies, host `PATH` or the
  native preview sidecar.

### Fixed

- Tiny valid lossless WebP headers are accepted and malformed VP8, VP8L and
  VP8X headers are rejected before decoding.
- Animated WebP export no longer emits duplicate React keys.

### Limitations

- Static WebP textures are supported; animated WebP inputs are refused by
  the shared decoder.
- The native preview sidecar is a locally built host dependency and is not
  included in the portable or static web archives; provide an absolute
  override or place `avengine-animator-native-preview` on `PATH`.

### Documentation

- Static WebP workflows and native preview limits are documented across the
  repository guides and in-app help, and `THIRD_PARTY_NOTICES.md` lists the
  new image crate dependencies.

## [1.2.0] - 2026-12-20

Fifth versioned release. Character assembly is complete end to end: a layered
Photoshop document, a folder of separate PNGs and one packed sheet with its
record are each a supported input, and the atlas, skeleton and skinning they
produce can be corrected in the editor and by an agent over the standalone MCP
server. Four new standalone tools cover atlas records, PSD layers, landmark
rigs and mesh skinning, and shared pose defect diagnostics report on evaluated
weighted geometry in both the browser and Node.

### Added

- Texture atlas support runs through `schema`, `document` and `runtime`: named
  `avengine.texture-atlas` records with pages, region rectangles, quarter
  turns, trim and pivots, bidirectional atlas-to-attachment lookup, and
  revisioned writes that keep the record journal in document history order
  through undo and redo.
- The editor gains a read-only texture atlas viewer with compact attachment
  pages that magnify tiny preview regions, a region authoring panel that
  previews and corrects alpha suggestions before writing them, and a
  suggestion panel that stacks at narrow widths instead of covering the stage.
- Atlas regions author from both sides: a saved suggestion becomes an unplaced
  declaration, accepted rows are declared on reopen, region rows link to the
  stage and hierarchy, and following a selected row reveals a region shared by
  several attachments.
- `animator_atlas` opens, summarises and authors atlas pages over the
  standalone project root, resolving records, links and measured alpha
  coverage without a browser.
- Layered assembly is a first-class editor surface: `AssemblyPanel` places a
  layered source, reassigns slots and orders parts, speaks its refusals in the
  panel language, and keeps one revision per accepted placement.
- `animator_psd` imports Photoshop raster layers without a browser, previewing
  the canvas, layers, textures and gaps before applying one undoable document
  replacement.
- Manual skeleton editing reaches Setup: a joint and limb panel with part and
  pivot editing, a landmark suggestion panel, and bounded landmark proposals
  that start two-bone inverse kinematics only at complete limbs and keep
  authored rest orientations when a rerun updates a joint.
- `animator_rig` previews or applies a skeleton built from confirmed or
  inferred landmarks over the standalone server: parent-first hierarchy,
  pivots, lengths, slot bindings, optional inverse kinematics, and a selected
  subset of chains that preserves locked manual corrections.
- Manual mesh weight authoring reaches the editor and the MCP surface: a
  weight panel paints share cells, a rigid bind keeps locked shares, contour
  conversion turns an image part into a textured contour mesh with an optional
  bone chain, and `animator_mesh` exposes the same concise workflow.
- Shared pose defect diagnostics evaluate weighted geometry: `animator_analyze`
  and the editor's pose checks dialog report the same bounded findings list,
  keep defects keyed at `t=0`, and explain a locked write in the panel
  language.
- Atlas textures, attachments and bound regions can be locked from the
  viewer, the image registry and the MCP asset tools, so an aliased path or a
  byte change through a lock is refused instead of silently rewritten.

### Changed

- `tools/list` advertises twenty-five standalone definitions; `animator_atlas`,
  `animator_psd`, `animator_rig` and `animator_mesh` are new and no definition
  is removed.
- Revision refusals are unified across the editor and the standalone server, so
  a stale or unverifiable base revision is refused the same way on file-only
  and record-only atlas applies.
- Skeleton and part commands are atomic: a joint, limb, part or pivot edit, and
  a mesh conversion with its weights, land as one revision with one undo step.
- The brush toolbar is reserved in a fit and collapses instead of overlapping
  the stage, and the narrow inspector keeps Russian skeleton selectors
  readable.
- Atlas declarations and record files survive the editor-to-agent handoff, and
  unused declarations survive edits and history.

### Fixed

- Partially keyed clips keep child worlds in the WASM adapter, and
  mask-excluded clips compensate joint lengths when a joint is reset.
- A rigid sprite bind no longer starts a contour conversion, so a whole-mesh
  bind never rewrites shares it was asked to leave alone.
- Renamed assets stay bound to their unchanged texture bytes, and unused atlas
  declarations are preserved rather than dropped by a save.
- A panel notice is dropped once the document moves past it, and the locked
  badge and its explanation stay readable in the pose dialog.
- The atlas viewer no longer covers the stage it links to, and a fit keeps the
  selected Orbit stage painted for the auto-rig browser check.

### Documentation

- `docs/character-assembly-workflows.md` documents the three supported
  assembly shapes, the shared identifiers and coordinates, and the project
  handoff with its verification receipts.
- `docs/character-assembly-atlas-audit.md` records the measured baselines, the
  verified support matrix, the missing operations and the bounded stdio
  response sizes behind the atlas work.
- The animator MCP skill gains a tested rigging workflow guide, and the
  repository, README and Pages links use the renamed
  `nazgull30/avengine-animator2d-editor` repository.

## [1.1.0] - 2026-12-19

Fourth versioned release. The editor bridge is retired, so agent work runs only
over the standalone MCP server, which gains guarded project files, project
assets, a file-backed motion library, parametric and editable motion
authoring, storyboards, comparisons, bounded repair, measured review budgets
and trusted native preview discovery. Three editor defects are corrected, and
the release carries the JSON adapter and both renderer packages rebuilt from
this revision.

### Added

- Standalone filesystem project files: `animator_project` opens, inspects and
  saves one `animator.ron` folder when `AVENGINE_ANIMATOR_MCP_PROJECT_ROOT`
  names an absolute existing directory. Paths stay inside one canonical root,
  saves are atomic at a checked `base_revision`, two server processes on the
  same root see each other's writes, and without the variable the tool answers
  `project_unavailable` and the server starts normally.
- `animator_assets` reads and writes the same project folder: it lists declared
  textures with their file state, binds a project-relative PNG or WebP,
  replaces bound bytes while holding every declared region, unbinds a
  declaration, and converts one image attachment into an editable mesh traced
  from its bound PNG alpha. Bound files are guarded the same way as project
  files, and the tool keeps one standalone schema.
- `animator_motion_library` keeps editable motion snapshots as files below the
  same root, as an index plus one payload per entry, so listing never reads a
  snapshot body. One entry holds the whole source document text and its clip
  id, `read` returns the exact bytes `save` wrote, a transfer can name a node
  subset and report `partial`, and concurrent writers are serialized.
- `animator_motion` advertises parametric templates and pose presets: jump,
  action and gesture motion composed from rig role hints, anticipation and
  follow-through exposed as editable operations, and one preview/apply path
  that writes nothing until the caller commits.
- `animator_generate` `walk_cycle` composes a planted, role-based gait: each
  bound two-link leg is solved from its own hip joint, the swing foot arcs by
  the requested lift, the hip sways toward the planted foot and the arms
  counter-swing into one looping clip with no IK target node. The walk dialog
  exposes the same controls, and the gait is measured over the MCP surface for
  stride, stance drift, loop seam, speed, lift and sway across proportion
  variants.
- `animator_storyboard` plans a bounded sheet from a clip: frame numbers,
  timestamps and channel values are painted into each cell, a caption band is
  reserved below the artwork, and a stored capture can be reused for a crop,
  the anchor pose with its earlier and later neighbours, or an onion skin
  without rendering again.
- `animator_compare` renders two clips into one synchronized contact sheet:
  shared camera and scale for both rows, aligned by shared seconds or by
  normalized phase, with real label glyphs rather than placeholder boxes.
- `animator_analyze` `mode: \"report\"` aggregates every motion check into one
  ordered, bounded report, and the same numbers drive bounded findings and
  correction deltas. The rig summary names role hints, contact intervals and
  structural contact chains, clips expose their contact windows, and clip keys
  are readable in bounded ranges whose change summaries stay truthful.
- Bounded motion repair: a measured correction is previewed against the same
  diagnostics, accepted only when it improves the measured defect, and
  recoverable from a checkpoint when it is rejected.
- A measured visual review workflow with published review cost budgets per
  frame, per storyboard and per text inspection, scored on blinded samples of
  real artwork, so an agent can choose a review method against a stated cost.
- Trusted native preview discovery: the server finds the prebuilt sidecar by
  absolute `AVENGINE_ANIMATOR_NATIVE_PREVIEW` override, this install's own
  build directories, or `avengine-animator-native-preview` on `PATH`, and one
  `{\"capabilities\": true}` probe reports the binary, protocol revision,
  backend and accepted bounds. Discovery never reads a tool argument, the
  current directory or a user project, so a project cannot make the server
  run a binary it shipped. `animator_native_preview`, `animator_storyboard`
  and `animator_compare` all use the one sidecar it finds.
- A cross-rig retarget compatibility check over genuinely different
  proportions, and an independent acceptance pair whose measured sheets, text
  metrics and pixel metrics are committed beside the checks.
- A release gate over an extracted portable archive that fails on a missing or
  stand-in artifact, and an end-to-end regression that packs this checkout,
  extracts it below a path with spaces and drives the documented native helper
  installation without a development checkout. The portable module allowlist
  carries every statically imported MCP module.

### Changed

- The editor bridge is retired. The editor no longer renders an MCP connection
  panel or hosts a browser-side transport, the launcher no longer starts a
  bridge child or exposes a session endpoint and private IPC socket, and the
  `animator:call`/`export` CLI is gone. Agent access is the standalone stdio
  server, which also serves the project, asset and motion-library tools over
  host-configured roots.
- Five bridge-only tools are removed: `animator_preview`,
  `animator_export_video`, `animator_view`, `animator_library` and
  `animator_screenshot`. Their standalone replacements and the remaining
  limitations are recorded in `docs/bridge-retirement-audit.md`: native
  preview covers document frames, project files cover assets, the file-backed
  motion library covers snapshots, and live view, overlays, stage capture and
  in-tab video export stay editor features.
- `tools/list` now advertises only the twenty-one standalone definitions; the
  bridge transport, its protocol validators, bridge mode, secret handling and
  the simulated peer harness are removed with their suites. The portable
  manifest is standalone-only, and `animator_assets` keeps one project-file
  schema, so ZIP transfer, ghost references and chunked transfers answer
  `unsupported_operation`.

### Fixed

- Setup keeps the selected bone while mesh geometry is edited: clicking a
  vertex no longer reselects a joint, Alt-drag still pans the stage over the
  vertices, and visible joints and bones take precedence over artwork so a rig
  under an image stays reachable.
- Walk-cycle phase defaults and the planted-leg IK pivot are corrected, so the
  default gait starts on the contact the clip documents and the planted foot
  stops sliding around its own pivot.
- Repeated contact-drift corrections keep key times strictly increasing
  instead of writing a duplicate time that the schema refuses.
- Motion sheets report hip-mounted arm wrists below the torso, so a composed
  or authored walk no longer reads as an arm passing through the body.

### Documentation

- `docs/bridge-retirement-audit.md` records the capability migration matrix,
  the standalone project handoff, the retired checks and what remains
  unsupported; `docs/release-readiness.md` is reconciled with the retirement.
- The in-app Help replaces the retired connection-panel troubleshooting with
  standalone MCP guidance, in English and Russian, and the MCP guide documents
  the measured motion baseline, the storyboard and review budgets and the
  bounded repair workflow.

## [1.0.1] - 2026-12-19

Third versioned release. Five defects in the studio workflow are corrected, and
the release carries the same JSON adapter and both renderer packages rebuilt
from this revision.

### Added

- `animator_generate` `walk_cycle` composes a planted gait when `stride_units`,
  `speed_units_per_s`, `support_fraction`, `lift_units`, `weight_shift_units` or
  `arm_counter_swing` is present: each bound two-link leg is solved analytically
  and baked into editable rotation keys, the swing foot arcs by the requested
  lift, the shared hip sways toward the planted foot and the arms counter-swing,
  all in one looping clip with no IK target node or document constraint. The
  seam sits half a stance after the left heel strike, so position and velocity
  agree at `t = 0` and `t = duration_s`, and a locked bound node is refused with
  `locked_node` before anything is authored. The MCP guide quotes the measured
  stance drift, seam and parameter numbers on the standard, tall and stubby
  proportion variants.

- A measured walk-cycle gait check over the MCP surface: the same relative swing
  request on three proportion variants of one biped, authored annotation roles
  used as bindings, stance drift measured in the locomotion frame, the loop
  seam position and velocity, parameter effects, editable keys and undo, and the
  lock, unsupported-chain and range refusals. The MCP guide quotes the measured
  stride, drift, seam, speed, lift and sway numbers.

### Fixed

- The tank example opens. A drawable whose bone scale collapses it to no area,
  which is how the rig hides its muzzle smoke until a clip fires, is omitted from
  the frame instead of being reported as non-finite geometry and ending the
  stage with the unexpected-stop sentence on WebGPU, WebGL2 and WebKit. A
  renderer failure keeps its own message: the status line carries it in the
  element title and in `data-renderer-detail` instead of discarding it, so a
  defect and a lost device are no longer the same sentence.
- A collapsed joint row in the Animate timeline draws one summary diamond per
  keyed time as a real control: clicking it selects the key instead of scrubbing
  the playhead, and a key moved by drag or Shift+arrow keeps focus so the next
  keystroke still lands on it.
- Setup selects a joint by clicking the joint the skeleton draws, through the
  same shared camera pick the stage and Animate use, instead of requiring the rig
  tree.
- Setup samples the bind pose without clip-driven slot range masks, so the
  Spineboy aperture no longer clips the visible rig in half, and entering Setup
  refits the stage camera instead of keeping the framing of the clip that was
  live before it.
- The influenced mesh opens in the geometry editor from its own entry point, and
  Alt-drag pans the stage while mesh vertices are being edited, so a vertex drag
  is no longer mistaken for a camera drag.

## [1.0.0] - 2026-12-19

Second versioned release. The studio now renders on one Rust stage on both
browser backends, and the same engine-neutral renderer contract is available
to native and automation hosts.

### Added

- WebGL2 fallback package built from the same Rust host: a browser without
  WebGPU keeps the stage, and a lost canvas context rebuilds and replays instead
  of presenting a dead surface.
- Shared stage camera for drawing and pointer hit testing, so a pick selects the
  same joint everywhere; the automatic framing covers every clip of a captured
  reel and survives pan, zoom, resize and device pixel ratio changes.
- Renderer-independent editing overlays drawn on Canvas2D with measured labels:
  skeletal, path, mesh, weight, corrective and deform accents, gizmo drag
  previews, reference media, onion skins, pinned poses and guide layers.
- One clean capture path for previews, stage screenshots, PNG sequences, padded
  sprite sheets and video exports, including the secondary previews and the
  rehearsal monitor.
- Host-supplied RGBA8 textures with decoded atlas regions, four colour tint
  modes including the dark end, slot range masks clipped on the CPU and texture
  uploads that follow edits, reloads and device recreation.
- Keyed bone shear in the schema and runtime, keyed sparse path deformation from
  the modifier panel and the stage, and animated slot range masks; documents
  round-trip through schema v9.
- Example art loaded concurrently from one build-time URL map, with cancellable
  loading progress; Orbit ships its artwork as portable project textures.
- Engine-neutral native rendering contract with a draw-list consumer, a
  host-owned `wgpu` pass, an indexed mesh pipeline and standalone native preview
  capture through the MCP server.

### Changed

- The editor, previews and exports share one Rust stage: WebGPU first, and the
  WebGL2 generation of the same host when WebGPU is missing. When neither
  backend starts, the stage shows the localized failure sentence with a retry.
- The release version is shown beside the studio name in the editor header,
  substituted from the root manifest at build time.
- A renderer preference survives a temporary fallback, and video export runs on
  the shared capture frame source.

### Fixed

- Declare the editor icon so the browser stops probing `/favicon.ico`.
- Keep the stage surface inside the renderer texture limit.
- Present the Rust canvas transparent so the backdrop, grid, axes and reference
  media stay visible under the artwork.
- Wait for resident textures before presenting a generation, so missing artwork
  no longer traps the WASM host or shows an early partial frame.

### Removed

- The PixiJS stage, its renderer option and its stored preference. A stored
  `pixi` value and a legacy `?renderer=pixi` link resolve to the Rust stage
  instead of naming a renderer this build does not carry.
- The PixiJS frame-parity capture and replay path.

## [0.1.0] - 2026-12-18

First versioned release. The editor, launcher, standalone MCP server, batch CLI
and portable folder are all published from one revision.

### Added

- Browser editor for skeletal animation: rigs, skins, slots, layers and masks,
  keys and curves, poses, IK and two-bone switching, editing locks, mesh
  vertices, influences and deformation, motion variants, a motion library,
  autosave with recovery, and in-app Help.
- Document format with a versioned schema up to v8 (keyed path `start` and
  `spacing` tracks), validation that accepts every v1-v8 document, atomic
  revisioned edits, bounded undo/redo, and RON and JSON round-tripping.
- Stage camera that frames a clip's full motion when the clip changes and a
  manual pan or zoom survives playback, edits and clip switches until an
  explicit fit.
- Pose sampling with constraints and modifier stacks, shared by the editor, the
  launcher and the CLI through one prebuilt WebAssembly package.
- Keyed path-constraint and slot-property timelines: weighted paths drive
  chains and treads, and slot colour, attachment and draw order keep their own
  keyed tracks.
- Export to GIF, animated WebP, MP4/WebM video with transparency, PNG sequence
  ZIP, sprite sheet, project folder and package ZIP.
- Standalone MCP server with 14 tools and an authenticated editor bridge with 20
  tools, plus the `animator:call` launcher client.
- One-command local launcher that installs editor dependencies, builds the
  production bundle and opens a browser tab on loopback.
- Reproducible portable ZIP that runs offline on Node 22.12 alone, with no
  `npm install` and no Rust toolchain.
- Ten example packs: the original Orbit, Fabric and Ribbon rigs, plus the
  licensed Vine, Tank, Stretchyman, Spineboy, Raptor, Owl and Mix and Match rigs,
  which keep their upstream terms in `license.txt` beside `animator.ron` and are
  marked **Noncommercial art** in the picker.
- Committed reference pose and pixel metrics, and a static GitHub Pages build.
- Portable project saving that carries a pack's `license.txt` into the written
  folder or ZIP byte for byte, and repository rules that keep
  `examples/*/license.txt` out of line-ending conversion.

### Limitations

- No Spine exchange: no Spine JSON, atlas or binary importer. Skew and tint black
  are absent from the schema.
- Loose RON and JSON files keep image references only and need rebinding.
  Recovery drafts live in one browser profile.
- Available video encoders vary by browser. The GitHub Pages build has no MCP
  bridge, so bridge-only tools need a connected local editor.
- The portable folder runs locally only. Reference `mesh` documents carry no
  texture bytes, so textured meshes are covered by `fabric`. Compatibility is
  checked against committed text pose metrics and browser pixel metrics; no
  exact parity with any upstream reference implementation is claimed.

### Documentation

- `docs/release-readiness.md` records the audit behind this release, its open
  follow-ups and the checks that were run.
- `docs/releasing.md` records the repeatable version, tag and GitHub Release
  procedure.
- `THIRD_PARTY_NOTICES.md` gains an example-art section with the attribution and
  the noncommercial limits of the licensed packs.

[1.4.0]: https://github.com/nazgull30/avengine-animator2d-editor/releases/tag/v1.4.0
[1.3.2]: https://github.com/nazgull30/avengine-animator2d-editor/releases/tag/v1.3.2
[1.3.1]: https://github.com/nazgull30/avengine-animator2d-editor/releases/tag/v1.3.1
[1.3.0]: https://github.com/nazgull30/avengine-animator2d-editor/releases/tag/v1.3.0
[1.2.0]: https://github.com/nazgull30/avengine-animator2d-editor/releases/tag/v1.2.0
[1.1.0]: https://github.com/nazgull30/avengine-animator2d-editor/releases/tag/v1.1.0
[1.0.1]: https://github.com/nazgull30/avengine-animator2d-editor/releases/tag/v1.0.1
[1.0.0]: https://github.com/nazgull30/avengine-animator2d-editor/releases/tag/v1.0.0
[0.1.0]: https://github.com/nazgull30/avengine-animator2d-editor/releases/tag/v0.1.0
