# Avengine Animator 2D Editor

Turn layered artwork into an animated character in your browser. Build a skeleton, attach PNG or WebP parts, then pose the rig and fine-tune the timing of each movement. Preview the result as you work and export an animated GIF or WebP, a video or a PNG sequence to share.

**[Launch Online Editor](https://nazgull30.github.io/avengine-animator2d-editor./)** — no installation needed. Use a desktop browser with WebGPU; the editor falls back to WebGL2 when WebGPU is missing.

| Feature | Online (GitHub Pages) | Local |
| --- | :---: | :---: |
| Rigging, posing and keyframe editing | ✅ | ✅ |
| Orbit example and in-app Help | ✅ | ✅ |
| Project files, GIF, WebP, video, PNG sequence and sprite sheet export | ✅ | ✅ |
| MCP and AI assistant control | ❌ | ✅ |

GitHub Pages serves static files without the local MCP bridge, so every MCP tool — the live editor view, asset and motion-library transfers, stage captures and previews included — needs a [local run](#quick-start).

[Quick start](#quick-start) · [AI-assisted editing](#ai-assisted-editing) · [Try Orbit](#try-orbit) · [Rust in an engine](#use-the-rust-libraries-in-an-engine) · [Editor guide](animator/editor/README.md) · [Developer tools](#developer-tools)

![Orbit’s robot rig on the editor stage with the joint hierarchy, inspector and animation timeline](docs/images/editor.png)

## Quick start

For MCP, install **Git LFS** and **Node.js 22.12+** with npm. Clone the repository with Git LFS, install the editor dependencies and start the local editor:

```sh
git lfs install
git clone https://github.com/nazgull30/avengine-animator2d-editor..git animator-editor
cd animator-editor
git lfs pull
npm run animator
```

The studio is Node-only: the editor, the launcher and the local MCP server need no Rust toolchain, because the WebAssembly package in `animator/crates/wasm/pkg` ships prebuilt. The first launch runs `npm ci` in `animator/editor` when its dependencies are missing, builds the editor and opens a browser tab. Later launches reuse up-to-date builds. Keep the terminal open while editing. Press **Ctrl+C** there to stop the server.

Rust is only needed to change the document store, sampler or batch CLI: rebuild the WebAssembly package with `animator/crates/wasm/build.sh` and the CLI with Cargo. See the [MCP guide](animator/mcp/README.md) and the [developer guide](AGENTS.md) for those commands.

### Build the static site

Run these commands from the repository root instead of starting the launcher:

```sh
npm --prefix animator/editor ci
npm run build:pages
```

Serve the contents of `animator/editor/dist/` over HTTP or HTTPS, including `.nojekyll`. The Pages build type-checks the editor, uses relative asset URLs (`./`) and omits the MCP connection controls and bridge startup. No application server is needed.

To package that build as a versioned static ZIP for a nested path such as
`/releases/v0.1.0/`, run `node scripts/pack-web.mjs`; the archive carries the
third-party notices and the exact `license.txt` of every licensed example pack.
Use `docs/releasing.md` for the release procedure.

### Run it without Rust or npm

[`scripts/pack-editor.mjs`](scripts/portable.md) turns a built checkout into one portable ZIP folder that runs offline with Node 22.12 alone: no `npm install`, no Rust toolchain, no registry or network access.

```sh
node scripts/pack-editor.mjs /absolute/path/animator-portable.zip
unzip animator-portable.zip && cd avengine-animator-portable
node start.mjs --no-open
```

The same folder carries the agent CLI, which finds the launcher above its own directory and needs no Git checkout. In PowerShell or `cmd.exe`, quote the arguments yourself because those shells pass single quotes literally:

```sh
node "C:\path\avengine-animator-portable\animator\launcher\call.mjs" animator_inspect "{}"
```

## AI-assisted editing

Bring your own AI assistant with Model Context Protocol (MCP) support. The **standalone server** (`node animator/mcp/server.mjs`) edits and analyzes a document in its own session. The **Bridge** works with the project open in your browser and adds the live editor view, asset and motion-library transfers, stage captures, image previews and video export.

With the launcher tab connected, run this in a second terminal at the repository root to see the active document’s revision and a summary of its contents.

```sh
npm run animator:call -- animator_inspect '{}'
```

Try this with [Orbit](#try-orbit) and a connected assistant. Ask it to analyze **Reach** for acceleration peaks, show the wrist poses around the sharpest change and move one keyframe to soften the motion. Compare the same frames again with `animator_preview`. If you prefer the original timing, ask the assistant to undo the edit with `animator_undo`.

The editor, the launcher and the MCP server stay on this machine: the browser tab, the server and the CLI talk over loopback only. That does not make a session private — whatever the assistant reads, documents and captured images included, goes to its own provider, so check that before connecting private artwork. See the [MCP guide](animator/mcp/README.md) for the stdio server, the bridge and available tools. Agents working in this repository can start with the [animator MCP skill](.agents/skills/animator-mcp/SKILL.md).

Edits can also be addressed by target: `animator_select` reads named nodes, clips, slots, layers and events, and `animator_patch` applies one atomic batch at a `base_revision`, so a stale or refused patch writes nothing. See [targeted editing](animator/mcp/tests/targets.md). In a connected local editor the assistant can additionally steer the [live view](animator/editor/src/bridge/README.md), import a project package or upload [asset](animator/editor/src/bridge/assets.md) images, add [motions](animator/editor/src/bridge/library.md), and take a [stage capture](animator/editor/src/bridge/screenshot.md) after the browser asks you to confirm it.

Previews and captures also reach disk as PNG files, and every large transfer is bounded by the [launcher contract](animator/launcher/server.md):

```sh
node animator/launcher/call.mjs animator_preview '{"clip":"orbit","times_s":[0,0.5,1]}' --out sheet.png
node animator/launcher/call.mjs animator_screenshot '{}' --out stage.png
node animator/launcher/call.mjs animator_export_video '{"clips":["orbit","wave"],"skin":null,"format":"webm","preset":"compact","background":"#101418","repeats":1}' --out reel.webm
```

A capture prints a short receipt with the path, byte count and SHA-256 instead of image data, and `--out` refuses to replace an existing file unless you add `--force`. A video batch replaces `clip` with `clips`, reuses every other setting and writes one distinct derived file per clip (`reel.orbit.webm`, `reel.wave.webm`); it reports a failed clip without stopping the rest and exits `1` when any clip failed.

## Try Orbit

1. Press **F1** and choose **Help > Orbit > Open Orbit example**.
2. In **Animate**, press **Play** to watch **Wave**.
3. Pause, choose **Reach** above the timeline and play again. Select **Upper arm.R** and turn on **Show skeleton** to see how the elbow follows the wrist.

![Animated GIF of Orbit raising one arm and waving](docs/images/orbit-wave.gif)

*Wave, exported from the editor.*

Try [changing the first curve in Reach](examples/README.md) to make the hand move sooner. You can also open [Orbit as a ZIP](examples/orbit.zip) with **Project > Open Package**.

## Make your own animation

- **Set up the rig.** Choose **New**, add joints in **Setup** and attach artwork in slots. Use skins to swap parts while keeping the same skeleton.
- **Shape the motion.** Create a clip, set keyframes and adjust easing in **Graph**. Use inverse kinematics to guide a limb or add spring motion to a chain of joints.
- **Share a preview.** Export an animated GIF or WebP, or choose a video format supported by your browser. For compositing or frame-by-frame work, export a PNG sequence as one ZIP with transparent RGBA frames, or a sprite sheet as one padded PNG grid of the same frames. Available video encoders vary by browser and device.

### Save the editable project

Choose **Project > Save Project As…** to keep `animator.ron` and its textures together in a folder. Use **Export Package ZIP** for a portable copy with the same layout. If your browser opens folders read-only, save a ZIP and reopen it with **Open Package**.

Loose RON and JSON files store image references only. Rebind the artwork when you reopen one. Recovery drafts and saved motions live in the current browser profile, so keep a separate project copy.

See the [editor guide](animator/editor/README.md) for the full workflow, including [image bindings](animator/editor/src/assets/README.md), [layers and masks](animator/editor/src/layers/README.md), [poses](animator/editor/src/poses/README.md) and [portable projects](animator/editor/src/portable/README.md).

## Use the Rust libraries in an engine

The document format, sampler and edit store are plain Rust crates, so a game or engine can load a saved project and evaluate its poses without WebAssembly, React or a browser renderer in the build. No crate here is published to a registry: use a checkout or a pinned Git revision.

Place your crate next to this checkout inside the same parent folder:

```text
my-game/                     # your crate
avengine-animator2d-editor/  # this checkout, sibling of my-game
```

Then point Cargo at the two crates a loader and sampler need:

```toml
# my-game/Cargo.toml
[dependencies]
avengine-animator-runtime = { path = "../avengine-animator2d-editor/animator/crates/runtime" }
avengine-animator-schema = { path = "../avengine-animator2d-editor/animator/crates/schema" }
```

`avengine-animator-schema` parses and validates the document; `avengine-animator-runtime` samples a clip, resolves slots and orders the drawables. This program loads either saved format, samples **Wave** from Orbit at 0.75 seconds and prints the world position of the head joint:

```rust
// my-game/src/main.rs
use std::path::Path;

use avengine_animator_runtime::{SampleRequest, sample};
use avengine_animator_schema::AnimDocument;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let path = std::env::args().nth(1).ok_or("pass a project document path")?;
    let text = std::fs::read_to_string(&path)?;
    let document = if Path::new(&path).extension().is_some_and(|ext| ext == "ron") {
        AnimDocument::from_ron(&text)?
    } else {
        AnimDocument::from_json(&text)?
    };

    let pose = sample(&document, &SampleRequest::clip("wave", "orbit", 0.75))?;
    let head = pose
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "head")
        .ok_or("the project has no head joint")?;

    println!(
        "{:.2}s: {} nodes, {} drawables, head at ({:.1}, {:.1})",
        pose.time_s,
        pose.nodes.len(),
        pose.drawables.len(),
        head.world.tx,
        head.world.ty
    );
    Ok(())
}
```

```sh
cargo run -- ../avengine-animator2d-editor/animator/editor/demo/orbit.json
# 0.75s: 12 nodes, 11 drawables, head at (0.0, 199.0)
```

Sampling is a pure function of the validated document, clip, pose, skin and time in seconds, so the engine keeps its own playback clock and asks for a pose whenever a frame needs one. The sample carries node locals and world matrices, concrete pivots and a resolved draw order; loading textures, building meshes and drawing them stay in your renderer. The runtime opens no window and needs no graphics device.

Editing is optional. Add `avengine-animator-document` only when an engine writes animation data: its `DocumentStore` applies each command to a staged clone behind a revision check and keeps undo and redo. For a fixed build, replace both path dependencies with one Git revision:

```toml
[dependencies]
avengine-animator-runtime = { git = "https://github.com/nazgull30/avengine-animator2d-editor..git", rev = "<commit>" }
avengine-animator-schema = { git = "https://github.com/nazgull30/avengine-animator2d-editor..git", rev = "<commit>" }
```

Both entries need the same `rev`: one dependency at a different revision compiles a second copy of the schema types. Commit the resulting `Cargo.lock` so every build resolves that same commit. This project's remote name ends with a dot, so its clone URL keeps the `..git` ending as written.

Read the [sampling contract](animator/README.md#sampling-contract), the [runtime guide](animator/crates/runtime/README.md#api) and the [document guide](animator/crates/document/README.md#api); `cargo doc --open -p avengine-animator-runtime` builds the API reference from the checkout.

## Developer tools

The editor, the local MCP server and the batch command line share one document store and animation sampler: the Rust crates, compiled to WebAssembly for the first two. Start with the [format and sampling contract](animator/README.md) or the [development guide](AGENTS.md), and read the [release readiness audit](docs/release-readiness.md) for what this release delivers, what blocks it and the checks behind those claims.

The [native rendering contract](docs/native-render-contract.md) maps one sampled frame to an engine-neutral draw list and records the Avengine and VFX host conventions, the backend matrix, the reference fixtures and the measured and proposed performance budgets. The optional [render crate](animator/crates/render/README.md) implements the draw-list half, with `wgpu` off by default and no device or pipeline. Measured hosts, devices and untested platforms are consolidated in the [native platform support](docs/native-platform-support.md) evidence page.

The [motion authoring baseline](docs/motion-mcp-baseline.md) records what a real MCP session measured on a biped, a nonhuman and a mechanical rig: which semantics, diagnostics, corrections, generators and previews a private session reaches, what each step costs in milliseconds and bytes, and the gaps that remain in retargeting, key reads and motion feedback.

See the [changelog](CHANGELOG.md) for what each released version contains and [releasing](docs/releasing.md) for the repeatable tag and GitHub Release procedure.

<details>
<summary>Launcher options and troubleshooting</summary>

The launcher serves the production bundle on loopback. It starts the bundled Node MCP bridge at `animator/mcp/server.mjs` and builds the editor with `npm ci` in the editor package when needed; it never runs Cargo.

```sh
npm run animator -- --no-open
npm run animator -- --port 4310
npm run animator -- --help
```

- Use `--port 0` for an automatically selected port. Use `--no-build` to serve existing artifacts. Override their locations with `--dist` and `--mcp-bin` or `AVENGINE_ANIMATOR_DIST_DIR` and `AVENGINE_ANIMATOR_MCP_BIN`. `--mcp-bin` replaces the bundled Node bridge with an external custom bridge binary.
- Set `AVENGINE_ANIMATOR_BROWSER` to choose a browser or `AVENGINE_ANIMATOR_NO_OPEN=1` to print the URL without opening a tab.
- `CARGO_TARGET_DIR` and `AVENGINE_BUILD_SLOTS` are read only by the Rust build scripts, not by the launcher.
- If artwork is missing, run `git lfs pull`. If `../crates/wasm/pkg` is missing, the plan names the path it looked for: unpack a release ZIP over the repository root, or, in a checkout with the Rust sources, rebuild the package once with `bash animator/crates/wasm/build.sh animator/crates/wasm/pkg`.

</details>

<details>
<summary>Validate, sample and convert documents from the command line</summary>

These commands use the Rust batch CLI and need the Rust toolchain described in the [format contract](animator/README.md#prerequisites).

```sh
export CARGO_TARGET_DIR="$PWD/runs/animator/target"
cargo build --manifest-path animator/Cargo.toml -p avengine-animator-cli
BIN="$CARGO_TARGET_DIR/debug/avengine-animator-cli"
DOC=animator/editor/demo/orbit.json
"$BIN" validate "$DOC"
"$BIN" inspect "$DOC"
"$BIN" sample "$DOC" --skin orbit --time 0.75 --clip wave
"$BIN" convert "$DOC" --to ron --output orbit.ron
```

Use `apply` with `--commands batch.json --output next.json` to apply an atomic command batch. The CLI protects input files and requires `--force` to replace an existing output. See the [CLI reference](animator/crates/cli/README.md) for command formats and diagnostics.

</details>

<details>
<summary>Start the standalone MCP server and troubleshoot the Bridge</summary>

For a standalone stdio client, run the bundled Node server directly. No build step is required.

```sh
node animator/mcp/server.mjs
npm run mcp                        # same entry point
```

The WebAssembly package it loads is committed; rebuild it only after changing the Rust crates. See the [MCP guide](animator/mcp/README.md).

If `animator:call` reports `no animator bridge session is running`, check the **MCP** panel in the launcher tab. Only connect trusted peers. They can read, change and export the open project. Keep the session secret private.

</details>

## Acknowledgements

See [Third-party notices](THIRD_PARTY_NOTICES.md) for the components used by the editor.
