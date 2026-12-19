# Releasing

The editor package (`animator/editor/package.json`), the Rust workspace
(`animator/Cargo.toml`) and the repository root (`package.json`) carry one
version number. A release is a Git tag `v<version>` on a verified commit plus a
GitHub Release that carries **two** archives and one shared `SHA256SUMS`:

- `avengine-animator-portable-v<version>.zip`, the offline Node folder;
- `avengine-animator-web-v<version>.zip`, the static site for a nested HTTP path.

The canonical repository is `https://github.com/nazgull30/avengine-animator2d-editor`
and the published editor is `https://nazgull30.github.io/avengine-animator2d-editor/`.
`npm run build:pages` emits relative asset URLs (`--base ./`), so the site works
at any repository path without a base override.

Nothing is published to a package registry; the repository and the release
assets are the delivery. Run every step below from the repository root, in a
clean worktree of the release commit. Local dependencies only: no step needs a
package registry, and neither packer builds, installs or fetches. The steps use
`runs/release/`, which is gitignored.

## 1. Bump the version

Change the version in the manifests, the MCP server and `CHANGELOG.md`:

- `package.json` -> `version`
- `animator/editor/package.json` -> `version`, and the same `version` in
  `animator/editor/package-lock.json`
- `animator/Cargo.toml` -> `[workspace.package] version`; the crates inherit it
  and `animator/Cargo.lock` follows on the next Cargo command
- `animator/mcp/protocol.mjs` -> `SERVER_VERSION`, the version the stdio server
  reports in the `initialize` handshake; `animator/mcp/tests/protocol.test.mjs`
  imports it, so the two never drift
- `CHANGELOG.md` -> a new `## [x.y.z]` section with the release date and the
  link reference at the bottom

Then confirm the three manifests agree and no check depends on a placeholder:

```sh
node -e '
const fs = require("node:fs");
const root = JSON.parse(fs.readFileSync("package.json", "utf8")).version;
const editor = JSON.parse(fs.readFileSync("animator/editor/package.json", "utf8")).version;
const lock = JSON.parse(fs.readFileSync("animator/editor/package-lock.json", "utf8"));
const rust = /\[workspace\.package\][^[]*?version = "([^"]+)"/s.exec(fs.readFileSync("animator/Cargo.toml", "utf8"))[1];
console.log({ root, editor, lock: lock.packages?.[""]?.version, rust, agree: new Set([root, editor, rust]).size === 1 });
'
node --test scripts/portable.test.mjs scripts/pack-web.test.mjs scripts/release-sums.test.mjs scripts/verify-web.test.mjs
```

The portable packer reads the root `version` into the generated portable
`package.json` and falls back to `0.0.0` only when the root manifest is missing
or invalid. The static web packer is stricter: it refuses to pack unless the
root and editor manifests carry the same valid version, and it writes that
version, its `v<version>` tag and the archive inventory into
`WEB-MANIFEST.json`. The fixture suites pass with their own version strings;
check each generated value explicitly when the release depends on it.

## 2. Verify the revision

```sh
export CARGO_TARGET_DIR="$PWD/runs/target" CARGO_INCREMENTAL=0 CARGO_PROFILE_TEST_DEBUG=0
cargo test --locked --manifest-path animator/Cargo.toml
npm --prefix animator/editor ci
npm --prefix animator/editor run build
npm run build:pages
npm run test:launcher
node --test animator/mcp/tests/*.test.mjs
node --test reference/projects.test.mjs
node --test scripts/portable.test.mjs
node --test scripts/pack-web.test.mjs
node --test scripts/release-sums.test.mjs
node --test scripts/verify-web.test.mjs
node --test scripts/example-licenses.test.mjs
```

`docs/release-readiness.md` records the browser checks and what they cover. Run
the ones the change touches before tagging, and state in the release body which
ones were not run.

## 3. Build both artifacts

Both renderer packages are rebuilt from the tagged commit first, then the two
bundles. Each build emits whichever `crates/wasm-render/pkg` and `pkg-webgl`
directories exist, so a stale or absent one would ship a stage that cannot start
or a wasm module older than the source beside it. Both mistakes are silent in a
bundle, so both packers refuse them with the same shared check
(`scripts/gpu-packages.mjs`): each package must be complete, consistent with the
`manifest.json` emitted beside it, and equal to the directory this checkout
built. The two packers read different builds of the same commit, so pack the
portable folder next, then replace its bundle with the Pages build:

```sh
mkdir -p runs/release runs/build-slots

# Renderer packages: the WebGPU host and the WebGL2 fallback, from this commit.
for script in build.sh build-webgl.sh; do
  CARGO_TARGET_DIR="$PWD/runs/target" AVENGINE_BUILD_SLOTS="$PWD/runs/build-slots" \
    "animator/crates/wasm-render/$script"
done

# Offline portable folder: the normal production bundle.
npm --prefix animator/editor run build
node scripts/pack-editor.mjs "$PWD/runs/release/avengine-animator-portable-v0.1.0.zip" --force

# Static web bundle: the Pages build with relative URLs and .nojekyll.
npm run build:pages
node scripts/pack-web.mjs "$PWD/runs/release/avengine-animator-web-v0.1.0.zip" --force

# One checksum file shared by both archives.
node scripts/release-sums.mjs \
  --dir "$PWD/runs/release" --version 0.1.0 --force
```

Substitute the release version everywhere, including the ZIP names. The web
packer refuses a file name that does not carry the packed version and defaults
to `runs/release/avengine-animator-web-v<version>.zip` when no output is given.
It also refuses a launcher build (no `.nojekyll`), a root-absolute `index.html`,
any source file, or a static bundle whose `webgpu/` or `webgl2/` package is
missing, incomplete, inconsistent with its emitted `manifest.json`, or different
from the package this checkout built. Each packer prints the shipped file count
and the archive SHA-256; the two values must match the shared `SHA256SUMS`.

The static web archive is reproducible too: entries are sorted, every entry
carries the fixed 1980-01-01 timestamp, and the archive is written by
`scripts/portable-zip.mjs`. `scripts/release-sums.mjs` writes the exact
`sha256sum` format, sorted by file name:

```text
<sha256>  avengine-animator-portable-v0.1.0.zip
<sha256>  avengine-animator-web-v0.1.0.zip
```

## 4. Validate both archives

```sh
unzip -tq runs/release/avengine-animator-portable-v0.1.0.zip
unzip -tq runs/release/avengine-animator-web-v0.1.0.zip
unzip -Z1 runs/release/avengine-animator-web-v0.1.0.zip
unzip -p runs/release/avengine-animator-web-v0.1.0.zip \
  avengine-animator-web/WEB-MANIFEST.json
node scripts/release-sums.mjs --dir "$PWD/runs/release" --version 0.1.0 --check
```

The web entry list must contain exactly one `avengine-animator-web/` root, one
`index.html`, one `.nojekyll`, `THIRD_PARTY_NOTICES.md`, `WEB-MANIFEST.json`,
one `webgpu/` and one `webgl2/` package of four files each (`manifest.json`,
`avengine_animator_wasm_render.js`, `avengine_animator_wasm_render_bg.wasm`,
`package.json`),
the built `assets/` and `help/` trees, one `examples/<pack>/license.txt` for
every licensed example pack the checkout carries, and both package modules
byte-identical to `crates/wasm-render/pkg` and `pkg-webgl`. It must contain no
editor or Rust source, no source map, no `.env`, no `node_modules`, no `runs/`,
no `.git` and no absolute path. The packer refuses all of those.

Confirm the embedded third-party terms independently. `THIRD_PARTY_NOTICES.md`
must be byte-identical to the checkout, and each licensed pack's `license.txt`
must be byte-identical to `examples/<pack>/license.txt`, CRLF included:

```sh
node -e '
const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const archive = "runs/release/avengine-animator-web-v0.1.0.zip";
for (const name of ["THIRD_PARTY_NOTICES.md", "examples/vine/license.txt", "examples/tank/license.txt"]) {
  const shipped = execFileSync("unzip", ["-p", archive, `avengine-animator-web/${name}`]);
  const source = readFileSync(name);
  if (!shipped.equals(source)) throw new Error(`${name} was rewritten`);
  console.log("match", name, shipped.length, "bytes");
}
'
```

The portable entry list keeps the same checks as before: exactly one
`avengine-animator-portable/` root, one `start.mjs`, no `.map`, no `.node`
add-on, no `.git`, no `runs/`, no Cargo source, no undeclared `node_modules`, no
absolute path, no private key material and no Git LFS pointer. It carries both
renderer packages as four files each under `animator/editor/dist/webgpu/` and
`webgl2/`, byte-identical to `crates/wasm-render/pkg` and `pkg-webgl`. The packer
refuses a portable folder whose embedded JSON adapter differs from
`animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm`, and one whose renderer
package is missing, stale or unlike the checkout that built it. It carries
exactly one `examples/<pack>/license.txt` for each of the seven licensed packs,
and each of those is byte-identical to the checkout, CRLF included; run the loop
above against the portable archive too.

## 5. Smoke-test both extracted folders

Portable folder, without building and without opening a browser, on a port no
other launcher uses:

```sh
rm -rf runs/release/smoke && mkdir -p runs/release/smoke
unzip -q runs/release/avengine-animator-portable-v0.1.0.zip -d runs/release/smoke
cd runs/release/smoke/avengine-animator-portable
node start.mjs --no-build --no-open --port 4317
```

In a second shell, confirm the launcher serves the built editor and both renderer
packages from the extracted folder, then stop the launcher with Ctrl+C:

```sh
curl -fsS http://127.0.0.1:4317/ >/dev/null && echo "index ok"
curl -fsS http://127.0.0.1:4317/webgpu/manifest.json >/dev/null && echo "webgpu ok"
curl -fsS http://127.0.0.1:4317/webgl2/manifest.json >/dev/null && echo "webgl2 ok"
```

The default port is `4310`; pick another one when a local launcher is already
running. Never stop or reconfigure a user's own launcher. Open all ten packs —
Orbit, Fabric, Ribbon, Mix and Match, Owl, Raptor, Spineboy, Stretchyman, Vine
and Tank — from the **Examples** menu of that extracted folder. Both archives
ship them: the production bundle embeds every rig document, its art and its
terms, so no checkout and no `examples/` directory is needed beside the archive.
Seven are licensed art, so confirm each of those entries still shows the
noncommercial notice and that its shipped `examples/<pack>/license.txt` is
byte-identical to the checkout's file, CRLF included.

Run the extracted-package release gate from the same checkout once both
renderer packages, the editor bundle and the native helper are built. It packs
this checkout, extracts the archive below a path with spaces, and fails on a
missing or stand-in artifact instead of reporting a diagnostic:

```sh
ANIMATOR_RELEASE_VERIFY=1 node --test animator/mcp/tests/standalone-portable-end-to-end.mjs
```

The native helper is a host dependency and never enters the ZIP. The suite
proves the documented install (absolute override or
`avengine-animator-native-preview` on `PATH`) renders from the extracted folder,
and that without it the server answers `native_preview_unavailable` naming the
paths it searched.

Static web folder, mounted below a nested path rather than at the HTTP root.
The check runs an isolated Chromium, records every request, verifies the
scripts, stylesheet, WebAssembly module and example images all return 200 under
`/releases/v0.1.0/`, opens Orbit and Tank from **Examples**, and
requires the transport clock to advance during playback:

```sh
rm -rf runs/release/smoke-web && mkdir -p runs/release/smoke-web
unzip -q runs/release/avengine-animator-web-v0.1.0.zip -d runs/release/smoke-web
mkdir -p runs/node_modules
npm install --prefix runs --offline --no-save playwright@1.66.0
NODE_PATH="$PWD/runs/node_modules" \
  node scripts/verify-web.mjs \
  runs/release/smoke-web/avengine-animator-web runs/release/captures-web
```

Set `CHROMIUM_PATH` when Chromium is not in the default Playwright cache. The
script prints `PASS` lines and writes captures under `runs/release/`, never into
the repository. A manual check serves the same folder with any static server,
for example `python3 -m http.server`, and opens an explicit nested URL ending in
`/`.

## 6. Tag and publish

The tag must match the version, with no leading prefix other than `v`:

```sh
git tag -a v0.1.0 -m "Avengine Animator 2D Editor v0.1.0"
git push origin main
git push origin v0.1.0
```

Create the GitHub Release for that tag with the title `v0.1.0` and an English
body that always contains the same five sections, for **every** version:

- **New features** — what this version adds.
- **Fixes** — defects corrected since the previous tag.
- **Compatibility** — supported browsers, Node line, document and WebAssembly
  compatibility, and whether existing projects and portable folders open.
- **Limitations** — the current functional gaps and which checks were not run
  on the tagged commit.
- **Usage** — the supported entry points: `node start.mjs --no-open`,
  `npm run animator`, the portable ZIP, and the static web ZIP mounted at a
  nested path. Name the static site's nested-path requirement explicitly.

The release notes must be English, must not carry local board identifiers, and
must describe the same version as the tag and both manifests. Attach exactly:

- `avengine-animator-portable-v0.1.0.zip`
- `avengine-animator-web-v0.1.0.zip`
- `SHA256SUMS` (the one file covering both ZIPs)

Do not attach separate per-archive checksum files. The two ZIPs and the shared
`SHA256SUMS` are one release set.

## 7. After the release

- Do not move or re-create a published tag. A fix ships as a new patch version.
- Keep the ZIPs and `SHA256SUMS` in `runs/release/` only while the release
  needs them; `runs/` is gitignored and never committed.
- Add an `Unreleased` section to `CHANGELOG.md` when work on the next version
  starts.
