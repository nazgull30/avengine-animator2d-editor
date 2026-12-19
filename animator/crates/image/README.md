# avengine-animator-image

Bounded pure-Rust static WebP decoder shared by native hosts and the browser/Node
WASM package. It depends only on `image-webp`; it does not depend on the
renderer, runtime, schema, editor or any browser API. Image paths, project files
and device uploads stay with the callers.

## Rust API

```rust
use avengine_animator_image::{
    DecodedImage, ImageDecodeError, MAX_IMAGE_DIMENSION, MAX_IMAGE_PIXELS,
    MAX_WEBP_BYTES, decode_webp,
};

let image: DecodedImage = decode_webp(bytes)?;
// image.width, image.height: u32
// image.rgba: straight-alpha RGBA8, width * height * 4 bytes
```

`decode_webp` accepts static lossless VP8L, lossy VP8 and extended VP8X images
with or without alpha. The returned bytes are straight (not premultiplied)
RGBA8 in row-major order, including opaque RGB images expanded with alpha 255.
Animated WebP is rejected.

## Limits and errors

The shared limits are checked from the container header, chunk bounds and
declared dimensions before the output bitmap is allocated:

- 8192 pixels per side (`MAX_IMAGE_DIMENSION`)
- 16 777 216 pixels per image (`MAX_IMAGE_PIXELS`)
- 32 MiB of encoded input (`MAX_WEBP_BYTES`)

`ImageDecodeError` carries a stable lowercase `code()` used by the WASM adapter:

| Variant | `code()` | Meaning |
| --- | --- | --- |
| `Empty` | `empty` | No input bytes |
| `InputTooLarge` | `input_too_large` | Encoded input over 32 MiB |
| `DimensionsTooLarge` | `dimensions_too_large` | Declared dimensions over the shared limits |
| `Animated` | `animated` | Animated WebP (VP8X animation flag, `ANIM` or `ANMF`) |
| `Truncated` | `truncated` | RIFF container or declared payload ends early |
| `Malformed` | `malformed` | Bad signature, chunk structure or bitstream |
| `Unsupported` | `unsupported` | Valid WebP feature outside this static decoder |

## Fixtures

Small original generated fixtures live in `tests/fixtures/`. They are included by
the Rust tests, the WASM adapter Node check and native preview/MCP tests:

| File | Dimensions | Purpose |
| --- | --- | --- |
| `lossless_alpha.webp` | 4x3 | Exact lossless RGBA8 with transparent and semi-transparent pixels |
| `lossless_opaque.webp` | 3x2 | Lossless opaque RGB expanded to RGBA8 |
| `lossy_alpha.webp` | 8x8 | Lossy VP8 plus alpha quadrants proving straight-alpha output |
| `lossy_opaque.webp` | 8x8 | Lossy opaque four-color image |
| `animated.webp` | 4x4, 2 frames | Animated WebP rejection |
| `oversized_header.webp` | 8193x1 | Per-side limit rejection before allocation |
| `oversized_pixels.webp` | 8192x2049 | Pixel-count limit rejection before allocation |
| `truncated_lossy.webp` | 24-byte prefix | Truncation rejection |

The fixtures are generated from solid original blocks, not third-party art; the
WebP files travel through Git LFS like the other image assets.

## Checks

```sh
CARGO_TARGET_DIR="$PWD/runs/animator/target" CARGO_BUILD_JOBS=2 \
  CARGO_PROFILE_TEST_DEBUG=0 \
  cargo test --locked --manifest-path animator/Cargo.toml -p avengine-animator-image
node animator/crates/wasm/tests/webp_decode.mjs
```

The Rust suite checks exact lossless pixels, lossy and alpha digests, straight
alpha, every truncated prefix, malformed containers and limit errors. The Node
check runs the committed WASM package against the same fixtures and digests.
