#!/usr/bin/env bash
# Build the browser ES module for avengine-animator-wasm.
# Requires the assigned CARGO_TARGET_DIR and AVENGINE_BUILD_SLOTS; never writes
# a worktree-local target. Generated output goes to out-dir (default ./pkg).
#
# The Rust toolchain and its wasm32-unknown-unknown target come from the
# `rust-toolchain.toml` at the project root, and the crate registry is whatever
# the caller's environment allows: this script never forces offline mode, so a
# clean checkout with an empty registry still builds.
set -euo pipefail

OUT_DIR="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/pkg}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
: "${CARGO_TARGET_DIR:?set to the assigned external target directory}"
: "${AVENGINE_BUILD_SLOTS:?set to the assigned shared build-slot directory}"
export CARGO_INCREMENTAL=0

perl -e 'alarm shift; exec @ARGV' 600 \
  "$ROOT/scripts/with-build-slot.sh" --slots "$AVENGINE_BUILD_SLOTS" \
  --target-dir "$CARGO_TARGET_DIR" -- \
  cargo build --manifest-path "$ROOT/animator/Cargo.toml" \
  -p avengine-animator-wasm --target wasm32-unknown-unknown --release

wasm-bindgen --target web --out-dir "$OUT_DIR" \
  "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/avengine_animator_wasm.wasm"
