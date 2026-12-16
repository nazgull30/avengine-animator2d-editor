# End-to-end AI authoring through the production editor

`tests/aiflow.mjs` is the regression check for the path an AI author actually
uses: the **real React editor app** (not a test page), authenticated through the
people-facing Connection popover, edited by the real stdio MCP server over the
loopback bridge. The harness authors one breathing and one walk-cycle clip on
Orbit, proves each commit refreshes the production UI, renders an explicit
contact sheet for each generated clip, runs `animator_analyze`, exports RON,
then proves undo and stale-request rejection. It never inspects pixels or
base64: page screenshots and preview PNGs are written as opaque files for a
later visual review, and only byte counts and dimensions are printed.

## Prerequisites

Export these before running; the script fails early with a clear message when a
required variable is missing:

```sh
set -eu
: "${CARGO_TARGET_DIR:?set CARGO_TARGET_DIR to the Cargo target that holds the MCP binary}"
: "${NODE_PATH:?set NODE_PATH to a directory containing Playwright}"
: "${CHROMIUM_PATH:?set CHROMIUM_PATH to a Chromium/headless shell}"
```

- A built WASM package beside the editor at `../crates/wasm/pkg`.
- The real stdio MCP binary at `$CARGO_TARGET_DIR/debug/avengine-animator-mcp`.
- Playwright importable through `NODE_PATH` and a Chromium executable at
  `CHROMIUM_PATH`.

`AVENGINE_ANIMATOR_PKG_SHA256` is optional. When set, the harness asserts that
`avengine_animator_wasm_bg.wasm` SHA-256 starts with that value; leave it unset
to follow whatever package was built. The capture directory is a private
`mktemp` directory, not a repository path.

## Command

Run from `animator/editor`. The editor root can be the checkout or an isolated
pinned HEAD copy; the latter keeps concurrent UI edits out of the run. Create
the copy outside the checkout with quoted expansions:

```sh
REPO="$(git rev-parse --show-toplevel)"
COMMIT="${AIFLOW_COMMIT:-$(git rev-parse HEAD)}"
ISO="$(mktemp -d "${TMPDIR:-/tmp}/animator-editor.XXXXXX")"
git -C "$REPO" archive "$COMMIT" \
  animator/editor animator/crates/schema/tests/fixtures/rig_v1.json |
  tar -x -C "$ISO"
mkdir -p "$ISO/animator/crates/wasm"
cp -R "$REPO/animator/crates/wasm/pkg" "$ISO/animator/crates/wasm/pkg"
ln -s "$REPO/animator/editor/node_modules" "$ISO/animator/editor/node_modules"
EDITOR_ROOT="$ISO/animator/editor"
echo "isolated editor: $EDITOR_ROOT"
```

Then run the check, keeping images in a fresh capture directory and measuring
response text separately from image payloads:

```sh
set -eu
: "${CARGO_TARGET_DIR:?set CARGO_TARGET_DIR to the Cargo target that holds the MCP binary}"
: "${NODE_PATH:?set NODE_PATH to a directory containing Playwright}"
: "${CHROMIUM_PATH:?set CHROMIUM_PATH to a Chromium/headless shell}"

EDITOR_ROOT="${EDITOR_ROOT:-$PWD}"
COMMIT="${AIFLOW_COMMIT:-$(git rev-parse HEAD)}"
CAPTURE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/aiflow.XXXXXX")"

AVENGINE_ANIMATOR_EDITOR_ROOT="$EDITOR_ROOT" \
AVENGINE_ANIMATOR_MCP_BIN="$CARGO_TARGET_DIR/debug/avengine-animator-mcp" \
AVENGINE_ANIMATOR_AIFLOW_HEAD="$COMMIT" \
AVENGINE_ANIMATOR_PKG_SHA256="${AVENGINE_ANIMATOR_PKG_SHA256:-}" \
AVENGINE_ANIMATOR_AIFLOW_TEST_PORT="${AVENGINE_ANIMATOR_AIFLOW_TEST_PORT:-}" \
NODE_PATH="$NODE_PATH" \
CHROMIUM_PATH="$CHROMIUM_PATH" \
node tests/aiflow.mjs "$CAPTURE_DIR"

echo "captures: $CAPTURE_DIR"
```

An empty `AVENGINE_ANIMATOR_AIFLOW_TEST_PORT` allocates a free loopback port.
The run writes `aiflow-summary.json`, `authoring.ron`, before/after page
screenshots and `breath-contact.png` / `walk-contact.png`. It closes Chromium,
Vite and the MCP process in `finally`, including on failure.

Companion production checks on the same pinned copy (the generation UI serves
`editor/dist`, so build it first):

```sh
set -eu
: "${EDITOR_ROOT:?set EDITOR_ROOT to the checkout or pinned editor copy}"
: "${CAPTURE_DIR:?set CAPTURE_DIR from the run above}"
cd "$EDITOR_ROOT"
npm run build
node tests/genui.mjs "$CAPTURE_DIR/genui"
node tests/poseops.mjs
```

## Example workflow (what the harness drives)

All edits go through the authenticated MCP bridge; the browser owns the only
document store.

1. Load Orbit at revision 0 and confirm the production `select[aria-label="Clip"]`
   lists only `Wave`.
2. `animator_generate { base_revision: 0, kind: "breathing", request }` with
   `torso: "chest"` and a `2.2 s` loop. Success is revision 1; the production
   clip list must now show the requested clip name.
3. `animator_preview { clip: "<generated id>", skin: "orbit", times_s: [...],
   columns, bones: true }` returns text `{ ok, revision, times_s }` plus one
   standard MCP `image/png` item. The harness writes the PNG and reads only its
   signature and dimensions.
4. `animator_analyze { clip: "<generated id>", skin: "orbit", sample_count: 9 }`
   reports the clip as a looping motion at the requested duration without
   mutating the document.
5. Repeat 2-4 for `kind: "walk_cycle"` with the typed bindings. The second
   commit is revision 2 and the clip list shows both generated clips.
6. `animator_export { format: "ron" }` returns revision 2 RON containing both
   generated clip ids; the harness stores it as `authoring.ron`.
7. `animator_undo { base_revision: 2 }` removes the walk clip and commits
   revision 3 (the store revision is monotonic; undo is a new revision). A
   second undo removes breathing and commits revision 4; the UI is back to the
   original document with only `Wave`.
8. `animator_generate` with a stale (future) `base_revision` returns
   `stale_revision` with `expected`/`actual`, leaves the document and revision
   untouched, and the production UI does not change.

## Measured output

`aiflow-summary.json` records per-tool response bytes with images kept separate:

- `mcpTextBytes` / `perTool[].textBytes`: total JSON envelope text length;
- `mcpImageBase64Bytes` / `perTool[].imageBase64Bytes`: base64 image payload
  length, never printed;
- `captures[].bytes`: decoded PNG or page-screenshot file bytes.

These are transport sizes, not model tokens or billing, and the harness makes
no token-cost assumptions.

## Limits

- The preview PNGs and page screenshots are opaque evidence for a visual
  reviewer; this check asserts the MCP contract, PNG signature and dimensions,
  not artwork fidelity.
- The app is served by Vite for the run; it is the production editor code and
  Connection flow, not the standalone test page used by `tests/bridge.mjs`.
- The MCP bridge is loopback and authenticated with a fresh in-memory secret;
  the secret is never written to logs or evidence.
