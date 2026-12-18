#!/bin/sh
# Build the Android host for armeabi-v7a and run it on the attached device.
#
# The run is isolated: everything lands in one temporary folder under
# /data/local/tmp and the folder is removed on exit, including on failure. No
# app is installed and no device setting changes.
#
#   consumers/native-render-android/scripts/run-on-device.sh [backend...]
#
# Defaults to `gles vulkan`. Each backend is reported separately and the exit
# status of a backend that offers no adapter (2) is kept in the transcript
# rather than failing the whole run.
set -eu

here=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
root=$(CDPATH= cd -- "$here/../.." && pwd)
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}
if [ -z "$sdk" ]; then
    echo "ANDROID_HOME or ANDROID_SDK_ROOT must point at the Android SDK" >&2
    exit 1
fi
adb="$sdk/platform-tools/adb"
ndk=$(find "$sdk/ndk" -maxdepth 1 -mindepth 1 -type d | sort -V | tail -1)
if [ -z "$ndk" ]; then
    echo "no Android NDK under $sdk/ndk" >&2
    exit 1
fi
linker="$ndk/toolchains/llvm/prebuilt/$(uname | tr '[:upper:]' '[:lower:]')-x86_64/bin/armv7a-linux-androideabi29-clang"
if [ ! -x "$linker" ]; then
    echo "no armv7 NDK linker at $linker" >&2
    exit 1
fi

abilist=$("$adb" shell getprop ro.product.cpu.abilist)
case "$abilist" in
    *armeabi-v7a*) ;;
    *)
        echo "the attached device does not list armeabi-v7a: $abilist" >&2
        exit 1
        ;;
esac

CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-$root/runs/target}
CARGO_INCREMENTAL=0
CARGO_PROFILE_DEV_DEBUG=0
CARGO_TARGET_ARMV7_LINUX_ANDROIDEABI_LINKER=$linker
export CARGO_TARGET_DIR CARGO_INCREMENTAL CARGO_PROFILE_DEV_DEBUG
export CARGO_TARGET_ARMV7_LINUX_ANDROIDEABI_LINKER

cargo build --offline --manifest-path "$here/Cargo.toml" --target armv7-linux-androideabi
binary="$CARGO_TARGET_DIR/armv7-linux-androideabi/debug/avengine-animator-android-host"
if [ ! -x "$binary" ]; then
    echo "the build produced no host binary" >&2
    exit 1
fi

staging=$(mktemp -d)
device=/data/local/tmp/anim262-$$
cleanup() {
    "$adb" shell "rm -rf $device" >/dev/null 2>&1 || true
    rm -rf "$staging"
}
trap cleanup EXIT INT TERM

"$adb" shell "mkdir -p $device/project/parts"
"$adb" push "$binary" "$device/host" >/dev/null
"$adb" push "$root/examples/fabric/animator.ron" "$device/project/animator.ron" >/dev/null
"$adb" push "$root/examples/fabric/parts/fabric.png" "$device/project/parts/fabric.png" >/dev/null
"$adb" shell "chmod 755 $device/host"

if [ $# -eq 0 ]; then
    set -- gles vulkan
fi
echo "device: $("$adb" shell getprop ro.product.model) sdk $("$adb" shell getprop ro.build.version.sdk) $("$adb" shell getprop ro.product.cpu.abi)"
for one in "$@"; do
    echo "=== $one"
    "$adb" shell "cd $device && ./host $device/project --backend $one" || echo "exit: $?"
done
