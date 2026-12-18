#!/bin/sh
# Build the unprivileged armv7 Vulkan probe and run it on the attached device
# together with the platform graphics-service probe.
#
# Everything lands in one temporary folder under /data/local/tmp and that
# folder is removed on exit, including on failure. Nothing is installed and no
# device setting changes.
#
#   consumers/native-render-android/scripts/check-vulkan.sh
set -eu

here=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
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
compiler="$ndk/toolchains/llvm/prebuilt/$(uname | tr '[:upper:]' '[:lower:]')-x86_64/bin/armv7a-linux-androideabi29-clang"
if [ ! -x "$compiler" ]; then
    echo "no armv7 NDK compiler at $compiler" >&2
    exit 1
fi

abilist=$("$adb" shell getprop ro.product.cpu.abilist | tr -d '\r')
case "$abilist" in
    *armeabi-v7a*) ;;
    *)
        echo "the attached device does not list armeabi-v7a: $abilist" >&2
        exit 1
        ;;
esac

staging=$(mktemp -d)
device=/data/local/tmp/anim262-vk-$$
cleanup() {
    "$adb" shell "rm -rf $device" >/dev/null 2>&1 || true
    rm -rf "$staging"
}
trap cleanup EXIT INT TERM

"$compiler" -O2 -Wall -Wextra -o "$staging/probe" "$here/scripts/vulkan-probe.c"
"$adb" shell "mkdir -p $device"
"$adb" push "$staging/probe" "$device/probe" >/dev/null
"$adb" shell "chmod 755 $device/probe"

echo "device: $("$adb" shell getprop ro.product.model | tr -d '\r') sdk $("$adb" shell getprop ro.build.version.sdk | tr -d '\r') $("$adb" shell getprop ro.product.cpu.abi | tr -d '\r')"
echo "ro.hardware: $("$adb" shell getprop ro.hardware | tr -d '\r')"
echo "ro.board.platform: $("$adb" shell getprop ro.board.platform | tr -d '\r')"

echo "=== platform graphics service (cmd gpu vkjson)"
"$adb" shell 'cmd gpu vkjson' >"$staging/vkjson.json"
awk '
    /"apiVersion"/ {
        version = $0
        sub(/.*"apiVersion"[[:space:]]*:[[:space:]]*/, "", version)
        sub(/[^0-9].*/, "", version)
    }
    /"deviceName"/ {
        name = $0
        sub(/.*"deviceName"[[:space:]]*:[[:space:]]*"/, "", name)
        sub(/".*/, "", name)
        count++
        print "vkjson-device: " name " apiVersion " version
    }
    END { if (count == 0) print "vkjson-device: none" }
' "$staging/vkjson.json"

echo "=== unprivileged armv7 probe"
"$adb" shell "cd $device && ./probe"
