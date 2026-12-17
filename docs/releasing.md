# Releasing

The editor package (`animator/editor/package.json`), the Rust workspace
(`animator/Cargo.toml`) and the repository root (`package.json`) carry one
version number. A release is a Git tag `v<version>` on a verified commit plus a
GitHub Release that carries the portable ZIP and its `SHA256SUMS`. Nothing is
published to a package registry; the repository and the release assets are the
delivery.

Run every step below from the repository root, in a clean worktree of the
release commit. Local dependencies only: no step needs a package registry, and
the portable packer never builds, installs or fetches. The steps use
`runs/release/` for the artifact, which is gitignored.

## 1. Bump the version

Change the version in all three manifests and in `CHANGELOG.md`:

- `package.json` -> `version`
- `animator/editor/package.json` -> `version`, and the same `version` in
  `animator/editor/package-lock.json`
- `animator/Cargo.toml` -> `[workspace.package] version`; the crates inherit it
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
node --test scripts/portable.test.mjs
```

The packer reads the root `version` into the generated portable `package.json`
and falls back to `0.0.0` only when the root manifest is missing or invalid, so
a bump that skips the root shows up as a stale portable version rather than a
failed check. The portable suite builds its fixtures with their own version
string, so it passes either way; check the generated value explicitly if the
release depends on it.

## 2. Verify the revision

```sh
export CARGO_TARGET_DIR="$PWD/runs/target" CARGO_INCREMENTAL=0 CARGO_PROFILE_TEST_DEBUG=0
cargo test --locked --manifest-path animator/Cargo.toml
npm --prefix animator/editor ci
npm --prefix animator/editor run build
npm run test:launcher
node --test animator/mcp/tests/*.test.mjs
node --test reference/projects.test.mjs
node --test scripts/portable.test.mjs
```

`docs/release-readiness.md` records the browser checks and what they cover. Run
the ones the change touches before tagging, and state in the release body which
ones were not run.

## 3. Build the portable artifact

```sh
mkdir -p runs/release
node scripts/pack-editor.mjs "$PWD/runs/release/avengine-animator-portable-v0.1.0.zip" --force
(cd runs/release && shasum -a 256 avengine-animator-portable-v0.1.0.zip > SHA256SUMS)
```

Substitute the release version in the file name. The packer prints the shipped
file count and the archive SHA-256; that value must match `SHA256SUMS`.

## 4. Validate the archive

```sh
unzip -tq runs/release/avengine-animator-portable-v0.1.0.zip
unzip -Z1 runs/release/avengine-animator-portable-v0.1.0.zip
unzip -p runs/release/avengine-animator-portable-v0.1.0.zip avengine-animator-portable/PORTABLE-MANIFEST.json
```

The entry list must contain exactly one `avengine-animator-portable/` root, one
`start.mjs` and no packaging defect: no `.map`, no `.node` add-on, no `.git`, no
`runs/`, no Cargo source, no `node_modules` entry nothing declares, no absolute
path, no private key material and no Git LFS pointer. The packer already refuses
all of those, and refuses a bundle whose embedded WebAssembly module differs
from `animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm`. Confirm the
result independently by scanning every shipped file:

```sh
node -e '
const { execFileSync } = require("node:child_process");
const archive = "runs/release/avengine-animator-portable-v0.1.0.zip";
const names = execFileSync("unzip", ["-Z1", archive], { encoding: "utf8" }).trim().split("\n");
const denied = /(^|\/)(\.git|runs)(\/|$)|\.(map|node)$/;
const absolute = /^\/(Users|home|Volumes|private)\//;
const lfs = /^version https:\/\/git-lfs/;
const offenders = [];
for (const name of names) {
  if (denied.test(name) || absolute.test(name)) offenders.push(name);
  if (/\.(mjs|json|md|txt|html|js|css)$/.test(name)) {
    const body = execFileSync("unzip", ["-p", archive, name], { encoding: "utf8" });
    if (lfs.test(body) || /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(body)) offenders.push(name);
  }
}
const roots = new Set(names.map((name) => name.split("/")[0]));
console.log("entries", names.length, "roots", [...roots], "offenders", offenders);
'
```

## 5. Smoke-test the extracted folder

Extract into a scratch directory and start the launcher without building and
without opening a browser, on a port no other launcher uses:

```sh
rm -rf runs/release/smoke && mkdir -p runs/release/smoke
unzip -q runs/release/avengine-animator-portable-v0.1.0.zip -d runs/release/smoke
cd runs/release/smoke/avengine-animator-portable
node start.mjs --no-build --no-open --port 4317
```

In a second shell, confirm the launcher serves the built editor and then stop
the launcher with Ctrl+C:

```sh
curl -fsS http://127.0.0.1:4317/ | head -5
curl -fsS http://127.0.0.1:4317/ >/dev/null && echo "index ok"
```

The default port is `4310`; pick another one when a local launcher is already
running. Never stop or reconfigure a user's own launcher. Point the browser at
`examples/orbit`, `examples/fabric`, `examples/ribbon`, `examples/mix-and-match`,
`examples/raptor`, `examples/spineboy`, `examples/stretchyman`, `examples/vine`
and `examples/tank` from the checkout to confirm the nine example packs still
open; they are not shipped inside the archive. Six are licensed art, so confirm
each of those packs still has its `license.txt` beside `animator.ron` and that
the **Examples** entry still shows the noncommercial notice.

## 6. Tag and publish

```sh
git tag -a v0.1.0 -m "Avengine Animator 2D Editor v0.1.0"
git push origin main
git push origin v0.1.0
```

Create the GitHub Release for that tag with the title `v0.1.0`, the matching
`CHANGELOG.md` section as the body, and these assets:

- `avengine-animator-portable-v0.1.0.zip`
- `SHA256SUMS`

State the supported entry points (`node start.mjs --no-open`,
`npm run animator`, the static Pages build), the limitations from the changelog
section and which checks were run on the tagged commit.

## 7. After the release

- Do not move or re-create a published tag. A fix ships as a new patch version.
- Keep the ZIP and `SHA256SUMS` in `runs/release/` only while the release needs
  them; `runs/` is gitignored and never committed.
- Add an `Unreleased` section to `CHANGELOG.md` when work on the next version
  starts.
