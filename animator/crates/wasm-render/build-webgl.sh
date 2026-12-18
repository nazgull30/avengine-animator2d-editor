#!/usr/bin/env bash
# Build the opt-in browser WebGL2 package for avengine-animator-wasm-render.
#
# This is the fallback twin of ./build.sh: the same reproducible build and
# remap flags, with the `webgl` feature added so the package carries wgpu's GL
# backend as well as the WebGPU one. It is a separate package because a browser
# without WebGPU should fetch only the code it can run, and because the default
# WebGPU package must not grow a GL backend it never selects.
#
#   CARGO_TARGET_DIR="$PWD/runs/animator/target" \
#   AVENGINE_BUILD_SLOTS="$PWD/runs/build-slots" \
#     animator/crates/wasm-render/build-webgl.sh "$PWD/runs/wasm-render-webgl"
set -euo pipefail

OUT_DIR="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/pkg-webgl}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

AVENGINE_BUILD_PACKAGE=avengine-animator-wasm-render \
AVENGINE_BUILD_FEATURES=wgpu,webgl \
  exec "$HERE/../wasm/build.sh" "$OUT_DIR"
