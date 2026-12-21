# Portable product folder

`scripts/pack-editor.mjs` turns a **built** checkout into one ZIP holding a single
`avengine-animator-portable/` folder that runs offline with Node 22.12 and nothing
else: no `npm install`, no Rust toolchain, no registry or network access.

```sh
node scripts/pack-editor.mjs /absolute/path/animator-portable.zip
```

The packer never builds, installs or fetches; build the editor bundle and both
renderer packages first:

```sh
npm --prefix animator/editor run build                   # animator/editor/dist
```

The prebuilt WebAssembly package at `animator/crates/wasm/pkg` is tracked, so no
Rust toolchain or `build.sh` run is needed for the standalone MCP server. The two
browser renderer packages are not tracked: build them from the same commit before
packing, because the folder serves the bundle a browser opens:

```sh
animator/crates/wasm-render/build.sh       # animator/crates/wasm-render/pkg
animator/crates/wasm-render/build-webgl.sh # animator/crates/wasm-render/pkg-webgl
npm --prefix animator/editor run build     # emits dist/webgpu and dist/webgl2
```

The packer ships the committed JSON adapter bytes as they are and refuses a
bundle built against a different module (see [Validation](#validation)).

The archive is written by `scripts/portable-zip.mjs` with `node:zlib`, so the
command needs no system `zip` and no installed npm package. Entries are sorted,
all carry the fixed 1980-01-01 timestamp, mode `0644` and the UTF-8 name flag, so
repacking unchanged input is byte-identical on the same Node/zlib build.

## Options

| Option | Meaning |
| --- | --- |
| `--root <dir>` | checkout to pack; default is the directory above `scripts/` |
| `--list` | print the shipped files and sizes; write no archive |
| `--manifest` | print the generated `PORTABLE-MANIFEST.json`; write no archive |
| `--force` | overwrite an existing output file |
| `--level <0-9>` | DEFLATE level, default 9; 0 stores without compression |

The output path must be absolute and end in `.zip`. An existing file is only
replaced with `--force`.

## What ships

The file set is an explicit allowlist in `scripts/portable-layout.mjs`; it is not
a directory copy:

| Path | Why |
| --- | --- |
| `start.mjs` | generated portable entry point; adds `--no-build` |
| `package.json` | generated: `animator` and `mcp` scripts only |
| `README.md` | generated short English instructions for the folder |
| `THIRD_PARTY_NOTICES.md` | copied verbatim from the checkout |
| `examples/<pack>/license.txt` | the exact upstream terms of every licensed example pack, byte for byte |
| `PORTABLE-MANIFEST.json` | generated path, size and SHA-256 of every shipped file |
| `animator/launcher/*.mjs` | `start`, `server`, `build` |
| `animator/mcp/*` | stdio server, protocol, tools list, standalone store, file-backed tools and the standalone `animator_export_html` export |
| `animator/review/*` | shared live-WASM Review Player core modules, builder and browser player assets used by the standalone HTML export |
| `animator/mcp/node_modules/<dep>` | only dependencies `animator/mcp/package.json` declares |
| `animator/editor/dist/**` | the production editor bundle, including the required lazy `webgpu/` and `webgl2/` renderer packages |
| `animator/crates/wasm/pkg/**` | tracked prebuilt WebAssembly module, its ESM glue and the `package.json` that marks it as ESM |

`animator/editor/dist/webgpu/` is the WebGPU renderer and
`animator/editor/dist/webgl2/` the WebGL2 fallback built from the same crate.
The studio presents with them and reports the localized package sentence with a
retry when neither starts. They ship so a user does not need a Rust toolchain,
and each resolves relatively from the bundle's own directory. Both directories
are required and limited to their manifest, glue, wasm module and ESM marker;
both are validated by the same check the static web packer runs, so a portable
folder cannot carry a stage that can never start or a renderer older than the
source it was packed with.

`animator/review/` carries only the runtime modules and browser assets for the
shared live-WASM Review Player: core format/limits/timeline/errors helpers, the
deck builder, the fixed camera provider and the HTML player shell, style and
scripts. The standalone `animator_export_html` export reads these files, the
committed JSON adapter in `animator/crates/wasm/pkg/`, and the production WebGL2
package at `animator/editor/dist/webgl2/`; test files and fixtures under
`animator/review/tests/` never ship, and the product loader never uses `runs/`.
The export is interactive live Rust WASM only; the editor's existing GIF export
stays inside the built editor bundle.

Everything else stays out: the source tree, the Cargo workspace and lockfiles,
tests and fixtures, the documentation tree, the `examples/` directory itself,
projects and archives, `runs/`, build caches, `.git`, symbolic links,
credentials, source maps, the editor build-freshness stamp and a GitHub Pages
bundle. The software that ships is the production bundle under
`animator/editor/dist`, and that build embeds every example rig document, its
art and its terms, so all ten packs open from the **Examples** menu of an
extracted folder with no checkout beside it. Each licensed pack's `license.txt`
also travels as its own entry, byte for byte, so the links in
[`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md#4-example-art) resolve inside
an extracted archive.

## Running it

```sh
unzip animator-portable.zip
cd avengine-animator-portable
node start.mjs --no-open          # or: node start.mjs --no-open --port 4310
```

`start.mjs` resolves the launcher relative to itself, works from any working
directory and always passes `--no-build`. The equivalent direct command is
`node animator/launcher/start.mjs --no-build --no-open`. The standalone MCP server
is `node animator/mcp/server.mjs`.

The folder's agent entry point is the standalone MCP server, started from any
working directory:

```sh
node animator/mcp/server.mjs
```

Set `AVENGINE_ANIMATOR_MCP_PROJECT_ROOT` to an absolute project folder to open
and save project files there, and the native preview variables to render PNGs.
`animator_export_html` creates interactive live-WASM Review Player HTML from that
root without a browser; its WebGL2 package and JSON adapter are already in the
folder. There is no CLI, IPC socket or live editor session in the folder.

[server.md](../animator/launcher/server.md) documents the launcher contract.

`PORTABLE-MANIFEST.json` records the path, size and SHA-256 of every shipped
file. It carries no socket identity: the folder serves the editor and runs the
stdio server, and neither keys state to the working directory.

A folder extracted under a path containing spaces works: the launcher and the
standalone MCP server address files by URL, not by decoded pathname.

## Validation

Collection refuses, with the offending path, a missing required file, a symbolic
link, a denied directory or extension, a `.map`, a native `.node` add-on, a
`node_modules` entry nothing declares, a private absolute path or private key
material inside a shipped text file — the checkout and the home directory are
also matched as the filesystem resolves them, so a symlinked spelling of either
`animator/launcher` or `animator/mcp` that the allowlist does not name — that
last check is how the allowlist stays in step with the code — a review core or
builder module or `animator/review/assets` file outside `REVIEW_FILES`, and a
shipped module Node cannot parse (`process.execPath --check`, no shell). Every
licensed `examples/<pack>/license.txt` is discovered from the checkout and
refused when empty; no other example file enters the archive.

The two halves of the folder must be one build. Collection refuses:

- a GitHub Pages bundle (`dist/.nojekyll`), which the launcher cannot serve;
- a bundle that embeds no WebAssembly asset, or more than one;
- a bundle whose embedded module is not byte-identical to
  `animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm`, with both SHA-256
  values in the message. That is a bundle built before the current package: the
  browser would load one module and the MCP server another;
- a bundle whose `webgpu/` or `webgl2/` directory is missing, incomplete, carries
  a file beyond the four package files, or whose emitted `manifest.json` does not
  hash the files shipped beside it;
- a renderer glue or module that is not byte-identical to
  `animator/crates/wasm-render/pkg` or `pkg-webgl`, or a bundle that carries a
  package while its prebuilt directory is absent. Each message names the
  `build.sh` or `build-webgl.sh` command that fixes it.

The renderer check is `scripts/gpu-packages.mjs`, shared with
`scripts/pack-web.mjs`: both packers refuse a missing, stale or foreign renderer
package. It proves the bundle carries the bytes this checkout built; keeping
those prebuilt directories newer than the Rust edits is the release build order
described above, not a packer decision.

After writing, the archive is read back and compared entry by entry against the
source bytes: count, length, SHA-256 and mode. The written file is compared with
the verified buffer once more, and its SHA-256 is printed.

## Limits

- No ZIP64: at most 65534 entries and 4 GiB.
- Byte-identical repacking assumes the same Node/zlib build; a different zlib
  release can compress the same input differently.
- `animator/mcp` is expected to need Node builtins only. A declared dependency is
  shipped from `animator/mcp/node_modules`, and a missing or non-JavaScript one is
  an error rather than a silently broken bundle.

## Checks

```sh
node --test scripts/portable.test.mjs
PORTABLE_LAUNCHER_SMOKE=1 node --test --test-name-pattern "loopback origin" scripts/portable.test.mjs
```

The suite assembles a fixture checkout from the real launcher, MCP, shared
review runtime and WebAssembly files plus a stand-in editor bundle carrying both
renderer packages, so it runs before `animator/editor/dist` exists and never
touches shared build output. It covers a complete folder, the shipped review
runtime and absent tests, unlisted review modules and assets, an extracted MCP
`animator_export_html` capabilities probe, a missing fallback package, an unbuilt
prebuilt package, a module changed after its manifest, a foreign glue and an
extra file beside a package. The optional smoke test starts and stops a loopback
launcher.

The extracted-package end-to-end suite has the same two modes. Its default run
packs a fixture and reports a missing build output or helper as a diagnostic, so
it works in a bare checkout. Release verification packs this real checkout
instead and fails on a missing editor bundle, renderer package, native preview
helper or a stand-in in the archive. It also checks that the extracted ZIP is
platform neutral and that the documented `PATH` helper install renders without a
dev checkout beside the folder:

```sh
CARGO_TARGET_DIR="$PWD/runs/animator/target" CARGO_BUILD_JOBS=2 CARGO_PROFILE_TEST_DEBUG=0 \
  cargo build --offline --manifest-path consumers/native-preview/Cargo.toml
ANIMATOR_RELEASE_VERIFY=1 node --test animator/mcp/tests/standalone-portable-end-to-end.mjs
```

The native preview helper never ships in the ZIP: point
`AVENGINE_ANIMATOR_NATIVE_PREVIEW` at an absolute binary or install
`avengine-animator-native-preview` on `PATH`. Without either, the packaged MCP
server answers `native_preview_unavailable` with the paths it searched.
