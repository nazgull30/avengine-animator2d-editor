#!/usr/bin/env bash
# Build the opt-in browser WebGPU package for avengine-animator-wasm-render.
#
# This is the same reproducible build as the JSON adapter: it reuses
# ../wasm/build.sh for the remap flags, the build slot and wasm-bindgen, and
# only selects the GPU package and its `wgpu` feature. The output directory is
# not committed: a browser without WebGPU never fetches it, and the editor keeps
# its existing Pixi path, so the package is built on demand.
#
#   CARGO_TARGET_DIR="$PWD/runs/animator/target" \
#   AVENGINE_BUILD_SLOTS="$PWD/runs/build-slots" \
#     animator/crates/wasm-render/build.sh "$PWD/runs/wasm-render"
set -euo pipefail

OUT_DIR="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/pkg}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

AVENGINE_BUILD_PACKAGE=avengine-animator-wasm-render \
AVENGINE_BUILD_FEATURES=wgpu \
  exec "$HERE/../wasm/build.sh" "$OUT_DIR"
