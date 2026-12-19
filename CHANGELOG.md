# Changelog

All notable changes to the Avengine Animator 2D Editor are recorded here. This
project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html) for
the editor, the portable folder and the Rust workspace, which share one version
number.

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

[1.1.0]: https://github.com/nazgull30/avengine-animator2d-editor./releases/tag/v1.1.0
[1.0.1]: https://github.com/nazgull30/avengine-animator2d-editor./releases/tag/v1.0.1
[1.0.0]: https://github.com/nazgull30/avengine-animator2d-editor./releases/tag/v1.0.0
[0.1.0]: https://github.com/nazgull30/avengine-animator2d-editor./releases/tag/v0.1.0
