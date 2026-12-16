# Animator 2D studio

A local, single-user studio for authoring two-dimensional rig documents and
clips: a versioned rig/clip format, Rust crates that own parsing, validation,
revisioning and sampling, a browser editor, a local MCP server and a batch CLI.

Everything runs on one machine. The studio opens and saves project files from
your own disk, serves the editor on a loopback port, and has no account, no
upload, no remote service and no network dependency beyond installing the
build prerequisites.

## What is here

| Path | What it is |
| --- | --- |
| [`animator/`](animator/README.md) | The standalone Cargo workspace, its format contract and the landing page for the per-crate docs. |
| [`animator/crates/schema`](animator/crates/schema/src/lib.rs) | Document types, identifier grammar, validation, RON/JSON parse and serialize. |
| [`animator/crates/runtime`](animator/crates/runtime/README.md) | Sampling, modifiers/constraints, playback events, diagnostics, procedural clips, retargeting. |
| [`animator/crates/document`](animator/crates/document/README.md) | Atomic revisioned store with commands, undo/redo and wire envelopes. |
| [`animator/crates/wasm`](animator/crates/wasm/README.md) | Browser ES module over the same store and sampler. |
| [`animator/crates/mcp`](animator/crates/mcp/README.md) | Local stdio MCP server, with an optional authenticated browser bridge. |
| [`animator/crates/cli`](animator/crates/cli/README.md) | Batch binary for validation, inspection, sampling, conversion and command batches. |
| [`animator/editor`](animator/editor/README.md) | The desktop editor shell (npm project, not a workspace member). |
| [`animator/launcher`](animator/launcher) | The `npm run animator` entry point, its loopback server, MCP call helper and video export downloader. |
| [`examples/`](examples/README.md) | A small example project folder and the ZIP of the same project. |
| [`scripts/with-build-slot.sh`](scripts/with-build-slot.sh) | Optional guard that serialises Cargo and browser builds and bounds each one with a timeout. |

One data model has one implementation. The schema validates, the runtime
samples, the document store mutates, and WASM, MCP, the CLI and the editor
consume exactly that; none of them may add a second validation, command or
sampling path.

## Prerequisites

- **Node 22.12 or newer** with npm. The launcher checks the version and stops
  with `the launcher needs Node >= 22.12, found …` otherwise.
- **Rust**, resolved through the [`rust-toolchain.toml`](rust-toolchain.toml)
  pin at the project root: channel `1.99.1` with the
  `wasm32-unknown-unknown` target. Installing that toolchain with its declared
  target is all the Rust setup the launcher needs.
- **`wasm-bindgen` CLI** matching the pinned `0.2.130` crate, on `PATH`.
- A **desktop browser with WebGL** (Chrome, Edge, Firefox or Safari) for the
  editor. MP4 export additionally needs a WebCodecs H.264 encoder, which those
  browsers ship.

The crate registry is reached only when Cargo actually needs to download a
crate; nothing in the tree forces offline mode. `rustup` may fetch the pinned
toolchain on the first build.

## Quick start

```sh
npm run animator
```

From the project root this one command builds whatever is missing or stale,
serves the built editor on a loopback origin and opens it in your browser. Use
`npm run animator -- --no-open` to only print the URL, or
`npm run animator -- --port 4310` for a fixed port; `0` (the default) picks an
ephemeral loopback port.

Builds run sequentially and stop at the first failure: the MCP binary, then the
WASM package, then the editor bundle. An artifact newer than its sources is
skipped, so a second start rebuilds nothing, and `npm ci` runs only when
`animator/editor/node_modules` is missing or older than the lockfile. Built
output goes to an external Cargo target, defaulting to `runs/animator/target`,
with the build-slot directory at `runs/build-slots`; both are gitignored. Set
`CARGO_TARGET_DIR` and `AVENGINE_BUILD_SLOTS` to relocate them. The launcher
refuses `target/` and `animator/target/` outright so a checkout never carries a
build tree.

Further options: `--dist <dir>`, `--mcp-bin <path>`, `--no-build`, `-h`/`--help`.
Further environment: `AVENGINE_ANIMATOR_DIST_DIR`,
`AVENGINE_ANIMATOR_MCP_BIN`, `AVENGINE_ANIMATOR_BROWSER`,
`AVENGINE_ANIMATOR_NO_OPEN=1` and `RUSTUP_TOOLCHAIN`.

## Editing a project

- **New** starts an empty rig in Setup: one root, a base layer, a default skin
  and no clips.
- **Open** loads a loose `.ron` or `.json` document. RON and JSON are
  interchangeable; every load is parsed, validated and sampled before it
  replaces the workspace, and a failed load leaves your edits and history
  intact. The **Characters** menu beside it opens the example rig this build
  carries (`orbit` here).
- **Project → Open Project folder** opens a project folder through the File
  System Access directory picker; the same menu holds **Save Project**,
  **Save Project As…**, **Open Package** and **Export Package ZIP**.
- `animator/editor/demo/orbit.json` opens by default, and
  `animator/editor/demo/orbit-motions.json` is a slightly larger example with
  Idle, Jump and Celebrate clips.

### Project folder and package

A project folder is a directory with `animator.ron` at its root plus the PNG and
WebP files named by the document's optional `textures` map. The ZIP package is
the same layout inside one archive, again with `animator.ron` at the archive
root. Both are read without extracting anything to disk, and both are written
back byte for byte: unchanged payloads are reused exactly and `animator.ron` is
written last.

Where the File System Access directory picker does not exist (Firefox, Safari),
**Open Project folder** falls back to a `<input webkitdirectory>` picker and the
project opens read-only: **Save Project** reports that folder writing is
unavailable and points at **Export Package ZIP**, and **Save Project As…** never
appears. Exporting and reopening a package works in both browsers.

Loose files and downloads carry the document, not image bytes; only a folder or
package write carries textures. Bind a bound-but-unsaved material again after
opening a loose file. The full editor contract, including layers, masks,
modifiers, transfer, motion library, export and the MCP bridge, is in the
[editor README](animator/editor/README.md).

## CLI

The CLI is a batch binary; it never writes its input document and performs no
network access.

```sh
cargo build --manifest-path animator/Cargo.toml -p avengine-animator-cli
BIN="${CARGO_TARGET_DIR:-animator/target}/debug/avengine-animator-cli"

"$BIN" validate animator/editor/demo/orbit.json
"$BIN" inspect animator/editor/demo/orbit.json
"$BIN" sample animator/editor/demo/orbit.json --skin orbit --time 0.75 --clip wave
"$BIN" convert animator/editor/demo/orbit.json --to ron --output orbit.ron
"$BIN" apply animator/editor/demo/orbit.json --commands batch.json --output next.json
```

Inputs are RON or JSON, detected by the first non-whitespace character. `sample`
takes `--skin` and `--time`, plus optional `--clip` and `--pose`. `convert`
takes `--to ron|json`. `apply` runs one atomic `Command::Batch` from a JSON array
or a `{commands, base_revision}` envelope (`-` reads stdin). An existing output
path is refused unless you pass `--force`, and even then it refuses to overwrite
its own input or command file. Without `CARGO_TARGET_DIR` the binary lands in
`animator/target/debug`, because `animator/Cargo.toml` is the workspace root.

Failures print one machine-readable diagnostic and exit `1`, or `2` for invalid
usage. See the [CLI README](animator/crates/cli/README.md) for every command,
flag, error code and overwrite rule.

## MCP

The MCP crate is a local stdio server that owns one optional document store and
speaks MCP JSON-RPC over stdin/stdout.

```sh
cargo build --manifest-path animator/Cargo.toml -p avengine-animator-mcp
"${CARGO_TARGET_DIR:-animator/target}/debug/avengine-animator-mcp"
```

Standalone it advertises nine tools: `animator_open`, `animator_inspect`,
`animator_apply`, `animator_undo`, `animator_redo`, `animator_sample`,
`animator_analyze`, `animator_export` and `animator_generate`. With the
authenticated browser bridge it also serves the tools that need a live editor
session, such as `animator_preview` and `animator_export_video`. Tool failures
come back as a normal tool result with `isError: true` and a canonical
`{ok: false, revision, error}` envelope, never a panic or a partial write.

Two ways to drive a running editor:

```sh
# Every tool, over the launcher's private per-checkout socket
npm run animator:call -- animator_inspect '{}'
npm run animator:call -- animator_open - <open.json

# The standalone tools over stdio, for an MCP client of your own
"${CARGO_TARGET_DIR:-animator/target}/debug/avengine-animator-mcp"
```

With the launcher running, `--mcp-bin <path>` and `AVENGINE_ANIMATOR_MCP_BIN`
point at the built server instead of the default below the Cargo target. The
editor's **MCP** panel connects the browser to a stdio bridge the launcher
owns; the panel's port and secret must match that session.

`npm run animator:call` requires a launcher page that has connected; otherwise it
exits `2` with `no animator bridge session is running`. Tool arguments are always
a JSON object, exit codes are `0` success, `1` tool-level failure, `2` usage or
transport error, and `animator_export_video` writes its clip to `--out` instead
of stdout.

The bridge is loopback-only, authenticated with a fresh in-memory secret that is
never written to storage or logs, and granted only to a server you trust: a
connected peer can read, export and change the open project. Protocol details,
tool schemas and the bridge transport are in the
[MCP README](animator/crates/mcp/README.md).

## Working locally

- No network, upload, account or telemetry. Documents, textures, drafts, motion
  snapshots and exports stay on this machine or in this browser profile.
- Browser-local drafts (autosave/recovery) and saved motions live in this
  browser profile only. They are not part of the project file, not a backup and
  not shared with another browser, profile or machine. Keep real projects in a
  project folder or a ZIP.
- The MCP bridge is loopback-only and scoped to one checkout and one launcher
  session. It never listens on a LAN interface, never adds CORS headers and
  never puts its secret in a URL, storage or a log.
- Exit the launcher with Ctrl+C. It closes its HTTP server and the MCP bridge
  child process.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `the launcher needs Node >= 22.12, found …` | Use a newer Node for the shell that runs `npm run animator`. |
| Editor stops at an unresolved `../crates/wasm/pkg` import | The WASM package is missing. Run `npm run animator`, or build it with `animator/crates/wasm/build.sh`, which needs `CARGO_TARGET_DIR` and `AVENGINE_BUILD_SLOTS` set. |
| The launcher rejects `CARGO_TARGET_DIR` | The launcher refuses a Cargo target inside the checkout (`target/` or `animator/target/`). Point the variable somewhere outside it, or unset it to use `runs/animator/target`. |
| A Cargo step fails while downloading crates | Your network or registry mirror is unavailable. Nothing forces offline mode, so a warm `~/.cargo` registry or working network is enough. |
| `wasm-bindgen: command not found`, or a bindgen version mismatch | Install the `wasm-bindgen` CLI matching the pinned `0.2.130` crate and put it on `PATH`. |
| Port already in use | Pass `--port 0` for an ephemeral port, or another free port. |
| No **Save Project** write in Firefox or Safari | That browser has no File System Access directory picker. The folder opens read-only; use **Export Package ZIP**, then **Open Package**. |
| Video export answers `codec_unavailable` | The browser has no WebCodecs H.264 encoder (common for stripped builds). Export `webm` instead, or use a full desktop browser. |
| `no animator bridge session is running` from `animator:call` | No launcher tab has connected yet. Start `npm run animator`, open the editor and connect, or use the stdio server with the editor's MCP panel. |
| Editor opened from a hand-served static build behaves like a manual session | Only the launcher injects its session meta tag. A static build over `animator/editor/dist` is a supported manual session. |

## Documentation map

Read only what the task needs.

- Format, encoding rules, sampling contract and command/revision contract:
  [`animator/README.md`](animator/README.md).
- Editor workflow, panels, browser checks:
  [`animator/editor/README.md`](animator/editor/README.md).
- Per-crate API: [schema](animator/crates/schema/src/lib.rs),
  [runtime](animator/crates/runtime/README.md),
  [document](animator/crates/document/README.md),
  [wasm](animator/crates/wasm/README.md), [mcp](animator/crates/mcp/README.md),
  [cli](animator/crates/cli/README.md).
- Editor modules: [session](animator/editor/src/session/README.md),
  [bridge](animator/editor/src/bridge/README.md),
  [portable projects](animator/editor/src/portable/README.md),
  [layers and masks](animator/editor/src/layers/README.md),
  [poses](animator/editor/src/poses/README.md),
  [image bindings](animator/editor/src/assets/README.md),
  [preview](animator/editor/src/preview/README.md),
  [tooltips](animator/editor/src/tooltips/README.md).
- Example projects: [Orbit](animator/editor/demo/README.md) and its
  [clips](animator/editor/demo/motions.md).

## Checks

```sh
# Rust workspace (schema, runtime, document, wasm, mcp, cli)
cargo test --manifest-path animator/Cargo.toml

# Launcher suites: no Cargo build, no browser, no real session
npm run animator:test

# Editor type check and bundle
cd animator/editor && npm ci && npm run build
```

The browser harnesses under `animator/editor/tests` need Playwright and
Chromium; each module README lists its own command and coverage. Builds can be
serialised and bounded with the optional guard, whose slot directory must be an
absolute path:

```sh
scripts/with-build-slot.sh --slots "$PWD/runs/build-slots" \
  --target-dir "$PWD/runs/animator/target" -- \
  cargo test --manifest-path animator/Cargo.toml
```

## Status and limits

- The studio is a local authoring tool, not a runtime: it produces documents and
  media, and drawing them in a game or application is the host's work.
- Loopback only. No remote or container access, no HTTPS, no multi-user session,
  and the launcher serves the production build rather than a hot-reloading dev
  server. Use `npm run dev` in `animator/editor` for HMR.
- This checkout carries no license file. Add one, and third-party notices for
  your dependencies, before distributing it.
