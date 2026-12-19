# Static WebP fixtures

These small files were generated from original solid blocks for the shared
decoder tests and for native preview and Node checks. No third-party art is
included. The `.webp` files follow the repository Git LFS attribute.

| File | Dimensions | Notes |
| --- | --- | --- |
| `lossless_alpha.webp` | 4x3 | Lossless RGBA8 with alpha 255, 200, 128, 40, 4 and 0 pixels |
| `lossless_opaque.webp` | 3x2 | Lossless RGB red, green, blue, yellow, black and white |
| `lossy_alpha.webp` | 8x8 | Lossy VP8 with four solid quadrants and alpha 255, 128, 0 and 200 |
| `lossy_opaque.webp` | 8x8 | Lossy VP8 with four solid color quadrants |
| `animated.webp` | 4x4, 2 frames | Animated WebP for rejection tests |
| `oversized_header.webp` | 8193x1 | Valid 30-byte VP8X header over the per-side limit |
| `oversized_pixels.webp` | 8192x2049 | Valid 30-byte VP8X header over the pixel limit |
| `truncated_lossy.webp` | 24 bytes | Leading 24 bytes of `lossy_opaque.webp` |

Expected decoded dimensions and 64-bit FNV-1a digests are pinned in
`animator/crates/image/tests/webp.rs` and
`animator/crates/wasm/tests/webp_decode.mjs`.
