# Native preview sidecar

An isolated host that turns one animator document revision into a bounded PNG
grid through the production `avengine-animator-render` draw list, without React,
Node rendering, a browser or a window. The standalone MCP server spawns this
locally built binary for `animator_native_preview` and keeps the document itself.

## Contract

The process reads one JSON request from stdin and writes either PNG bytes to
stdout with exit 0, or one `{ "ok": false, "error": { "code", "message" } }`
object to stdout with exit 1. It never writes a project and never opens the
document file: the caller sends the exact document JSON the private store holds.

One request is not a render: the trusted body `{"capabilities": true}` asks for
a capability report and answers one `{ "ok": true, "capabilities": { ... } }`
object with exit 0. It names the binary, protocol revision, configured backend,
the accepted bounds and framings, and the adapters the configured backend
enumerates without creating a device. The Node host probes it through
`animator/mcp/native-preview-discovery.mjs`, which never reads a project.

| Field | Bound |
| --- | --- |
| request body | at most 64 MiB |
| `times_s` | 1..=12 finite nonnegative seconds |
| `cell_width`, `cell_height` | 64..=512 pixels |
| `columns` | 1..=6 |
| `framing` | `clip` (default) or `document` |
| sheet | at most 12 * 512 * 512 pixels |
| PNG response | at most 32 MiB |

Texture paths come from the document and are resolved under one canonical
project root. Absolute paths, `..` escapes and symlinks that resolve outside the
root are refused before any file is read. PNG decoding accepts 8-bit RGB/RGBA
and expands palette, alpha and 16-bit inputs like the parity host. `.webp`
textures decode through the shared `avengine-animator-image` bounded static
decoder (lossy VP8, lossless VP8L and extended VP8X with straight alpha), limited
to 8192 pixels per side, 16,777,216 pixels and 32 MiB of encoded input. The
renderer then uploads textures only up to `MAX_TEXTURE_DIMENSION` 2048 pixels per
side, so a decoded PNG or WebP wider or taller than 2048 px fails with
`native_preview_failed`. Animated, malformed, truncated and oversized files are
refused before rendering as `unsafe_asset` with the decoder's stable code
(`animated`, `truncated`, `malformed`, `input_too_large`,
`dimensions_too_large`, `unsupported`, `empty`) in the message; re-encode or
resize them as static PNG or WebP within those limits before retrying.

The camera is fitted over the requested samples by default. `framing: "document"`
fits one camera over the phase grid of every clip instead (five phases per clip,
at most six clips), so two requests on one document — the rows of a comparison
sheet — place the same world landmark on the same pixel.

The host selects the backend with `AVENGINE_ANIMATOR_NATIVE_PREVIEW_BACKEND`
(`metal` default, or `primary`, `vulkan`, `dx12`, `gl`). The renderer still owns
no adapter, device, target, pass or submission.

## Commands

Run from the repository root. The sidecar is not built implicitly by the Node
server, which never runs Cargo, and nothing downloads a prebuilt native binary.

```sh
export CARGO_TARGET_DIR="$PWD/runs/target" CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0
export CARGO_PROFILE_TEST_DEBUG=0
cargo build --offline --manifest-path consumers/native-preview/Cargo.toml
cargo test  --offline --manifest-path consumers/native-preview/Cargo.toml
printf '{"capabilities":true}' | "$PWD/runs/target/debug/avengine-animator-native-preview"
node animator/mcp/native-preview-discovery.mjs
```

## Verified receipts

Measured on an Apple M1 running macOS, Rust 1.99.1, `wgpu 30.0.1` with the
Metal backend. `cargo test --offline` reported thirteen passing tests:

- `examples/fabric` (`breeze`, 0.3 s and 0.6 s, 128 px cells) decoded as a
  `256x128` 8-bit RGBA PNG with more than a thousand covered pixels and both
  cream and navy palette families, proving the decoded texture reached the GPU;
- a repeat render of the same request is byte identical;
- lossy and lossless WebP fixtures with and without alpha rendered byte
  identically to their decoded PNG copies, including a mixed atlas and loose
  texture sheet, while animated, truncated, oversized, malformed and escaped
  WebP textures were refused before rendering;
- `reference/marionette` (`wave`, 0.0/0.75/1.4 s) decoded as a `384x128` sheet
  with the mask clipped poses differing by more than 500 pixels between cells,
  and a repeat render is byte identical;
- cell, column, sample-count, NaN and negative-time bounds are refused before an
  adapter is created;
- an invalid document and a missing root are refused;
- a symlink and a `..` texture path cannot leave the project root;
- an empty backend mask returns `native_preview_unavailable`;
- `{"capabilities": true}` answers one JSON report and exits 0, an ordinary
  request is never mistaken for a probe, and a probe with a false flag or an
  unknown field is refused as `invalid_argument`.

The Node suite `animator/mcp/tests/standalone-native-preview.mjs` covers strict
arguments, allowed-root containment, explicit unavailable/backend failures,
timeouts, the immutable document and revision, and dispatch through the real
stdio server. `animator/mcp/tests/native-preview-discovery.mjs` covers the
discovery order, the explicit override, the diagnostics CLI and one real
textured sheet through stdio with no binary variable set.

## Scope and limitations

- Metal is the only measured backend. Vulkan, DX12 and GL paths compile through
  the same host but are unverified here.
- The sidecar renders geometry, textures, tint, blend modes and slot-range
  masks; it has no editor overlay pass, so `overlays`, `bones` and `node` are
  explicit argument errors.
- The fitted camera uses the editor's 16 px contain margin over the union of the
  sampled poses. It does not read the user's current editor camera.
- No sidecar file is committed; a host builds or ships it and points
  `AVENGINE_ANIMATOR_NATIVE_PREVIEW` at the absolute binary path, or leaves
  that variable unset so the Node host discovers `runs/target/{debug,release}`
  in the install or the binary on `PATH`.
