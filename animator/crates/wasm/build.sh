#!/usr/bin/env bash
# Build the browser ES module for avengine-animator-wasm.
# Requires the assigned CARGO_TARGET_DIR and AVENGINE_BUILD_SLOTS; never writes
# a worktree-local target. Generated output goes to out-dir (default ./pkg).
#
# The Rust toolchain and its wasm32-unknown-unknown target come from the
# `rust-toolchain.toml` at the project root, and the crate registry is whatever
# the caller's environment allows: this script never forces offline mode, so a
# clean checkout with an empty registry still builds.
#
# rustc embeds source locations in panic messages, so the release module would
# otherwise carry the building host's home, cargo registry, workspace and target
# paths. Every such root is remapped to a stable virtual prefix below, which
# keeps the committed bytes reproducible across machines. Flags are emitted in
# cargo's encoded form; see the note before the remapping block.
set -euo pipefail

OUT_DIR="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/pkg}"
# Reused by every browser package in the workspace. The default builds the JSON
# adapter; an opt-in GPU package sets its own name and features, so both plans
# stay reproducible through one set of remap flags.
PKG="${AVENGINE_BUILD_PACKAGE:-avengine-animator-wasm}"
FEATURES="${AVENGINE_BUILD_FEATURES:-}"
ARTIFACT="${PKG//-/_}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
: "${CARGO_TARGET_DIR:?set to the assigned external target directory}"
: "${AVENGINE_BUILD_SLOTS:?set to the assigned shared build-slot directory}"
export CARGO_INCREMENTAL=0

# rustc applies the last matching remapping, so the broadest roots come first
# and the most specific ones last: $HOME would otherwise swallow the cargo
# registry, and the cargo home would swallow its own registry and git roots.
#
# The flags go into CARGO_ENCODED_RUSTFLAGS, not RUSTFLAGS: cargo splits the
# plain form on whitespace, which would break a remap whose host path contains a
# space, and cargo ignores RUSTFLAGS entirely when CARGO_ENCODED_RUSTFLAGS is
# set. Caller flags are carried over, never replaced: an existing encoded
# variable is extended, and a plain RUSTFLAGS is first split exactly as cargo
# would split it and then dropped so only one source reaches the build.
RS=$'\x1f'
REMAP_FLAGS=""
add_remap() {
  [ -n "$1" ] || return 0
  REMAP_FLAGS="${REMAP_FLAGS:+$REMAP_FLAGS$RS}--remap-path-prefix=$1=$2"
}
CARGO_HOME_DIR="${CARGO_HOME:-${HOME:-}/.cargo}"
add_remap "${HOME:-}" "/home"
add_remap "$CARGO_HOME_DIR" "/cargo"
add_remap "$CARGO_HOME_DIR/registry" "/cargo/registry"
add_remap "$CARGO_HOME_DIR/git" "/cargo/git"
add_remap "$ROOT" "/src"
add_remap "$CARGO_TARGET_DIR" "/target"
if [ -n "${CARGO_ENCODED_RUSTFLAGS-}" ]; then
  export CARGO_ENCODED_RUSTFLAGS="$CARGO_ENCODED_RUSTFLAGS$RS$REMAP_FLAGS"
elif [ -n "${RUSTFLAGS-}" ]; then
  ENCODED_FROM_PLAIN=""
  set -f
  for caller_flag in $RUSTFLAGS; do
    ENCODED_FROM_PLAIN="${ENCODED_FROM_PLAIN:+$ENCODED_FROM_PLAIN$RS}$caller_flag"
  done
  set +f
  export CARGO_ENCODED_RUSTFLAGS="$ENCODED_FROM_PLAIN$RS$REMAP_FLAGS"
  unset RUSTFLAGS
else
  export CARGO_ENCODED_RUSTFLAGS="$REMAP_FLAGS"
fi

perl -e 'alarm shift; exec @ARGV' 600 \
  "$ROOT/scripts/with-build-slot.sh" --slots "$AVENGINE_BUILD_SLOTS" \
  --target-dir "$CARGO_TARGET_DIR" -- \
  cargo build --manifest-path "$ROOT/animator/Cargo.toml" \
  -p "$PKG" ${FEATURES:+--features "$FEATURES"} --target wasm32-unknown-unknown --release

wasm-bindgen --target web --out-dir "$OUT_DIR" \
  "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/$ARTIFACT.wasm"
