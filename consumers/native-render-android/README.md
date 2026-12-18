# Android render host consumer

An isolated external host that consumes `avengine-animator-schema`,
`avengine-animator-runtime` and `avengine-animator-render` from outside the
animator Cargo workspace and renders a real animator clip to pixels on a
physical 32-bit Android device. There is no React, no Node, no browser and no
window: the binary creates its own `wgpu` instance, adapter, device, colour
target, pipelines and pass, submits them and maps the target back. It is the
Android end of [`docs/native-render-contract.md`](../../docs/native-render-contract.md)
and the device counterpart of the Metal receipt in
[`../native-render-host`](../native-render-host/README.md).

## What it proves

The host parses `examples/fabric/animator.ron`, validates it, decodes the
project's own `parts/fabric.png`, uploads it through `RenderResources`, samples
the `breeze` and `gust` clips at `0.5 s` and records both into one caller-owned
`320x160` `Rgba8Unorm` pass. Each frame becomes a `PreparedFrame` and draws
through host-owned pipelines built from the published `SPRITE_WGSL` and
`MESH_WGSL`. Three passes share the same project and image:

- **opaque**: two clips side by side over an opaque clear. Verifies four batches
  (one untextured quad and one textured mesh per instance), real coverage,
  texture-derived palette pixels, the host's clear colour at both target
  corners, that the two clips differ, and that a repeat render of the same
  prepared frames is byte identical;
- **alpha**: one slot's straight-alpha tint is set to `0.5` in memory and the
  pass loads a transparent clear, so a partial-alpha pixel can only appear if the
  tint, the premultiplied shader output, the blend state and the readback all
  carry alpha. Every partial-alpha pixel must also satisfy `rgb <= a`;
- **clip**: one `SlotRangeMask` is attached to the cloth slot in the loaded
  document (in memory only; the example declares schema v2 and the clone is
  lifted to the required version). The pass verifies that the batch count is
  unchanged, that the masked half of the panel becomes background in the
  readback, and measures how many pixels the mask actually removed and across
  how many columns, instead of assuming which side the presentation puts it on.

Every run also reports the adapter, the renderer's mobile limit baseline
verdict, prepared/submitted wall-clock time and the process resident set before
device creation, after texture upload and after the last readback.

The binary forces exactly one backend per run. A backend that enumerates no
adapter exits with code `2` and prints an `adapter-error:` line, which is kept
separate from `1`, a failed pixel expectation: a Vulkan version report from the
loader is not evidence that this process opened a Vulkan device.

## Device

Verified on the only attached device, read from `adb` before any test:

| Property | Value |
| --- | --- |
| Model | `SM-A105FN` (Galaxy A10) |
| Device, board, platform | `a10`, `exynos7884B`, `universal7884B` |
| Android | 10, API 29 |
| ABI | `armeabi-v7a`, `armeabi` only |
| GPU | Mali-G71, OpenGL ES 3.2 `v1.r19p0-01rel0` |
| Vulkan loader | instance API 1.1.0, physical devices 0 |

## Commands

Run from the repository root. The crate is built for `armv7-linux-androideabi`
with the Android NDK and run from an `adb shell` process; `ANDROID_HOME` must
point at the SDK that holds `platform-tools` and the NDK.

```sh
export CARGO_TARGET_DIR="$PWD/runs/target" CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export CARGO_TARGET_ARMV7_LINUX_ANDROIDEABI_LINKER="$ANDROID_HOME/ndk/29.0.14206865/toolchains/llvm/prebuilt/darwin-x86_64/bin/armv7a-linux-androideabi29-clang"
cargo check --offline --manifest-path consumers/native-render-android/Cargo.toml --target armv7-linux-androideabi
cargo build --offline --manifest-path consumers/native-render-android/Cargo.toml --target armv7-linux-androideabi
```

The reproducible device run is one script. It builds, verifies the ABI, pushes
the binary and the two project files into one temporary folder under
`/data/local/tmp`, runs the requested backends and removes that folder on exit,
including on failure. It installs nothing and changes no device setting.

```sh
consumers/native-render-android/scripts/run-on-device.sh          # gles and vulkan
consumers/native-render-android/scripts/run-on-device.sh gles     # one backend
```

The binary itself takes a project directory and one backend:

```sh
adb push <binary> /data/local/tmp/anim262/host
adb shell "cd /data/local/tmp/anim262 && ./host /data/local/tmp/anim262/project --backend gles"
```

Exit codes: `0` verified, `1` a check failed, `2` no adapter for the forced
backend, `3` bad arguments or unreadable project files.

## Measured results

Recorded on 2026-12-18 (Asia/Krasnoyarsk), NDK `29.0.14206865`, Rust `1.99.1`,
`wgpu 30.0.1`, dev profile with `CARGO_PROFILE_DEV_DEBUG=0` and
`--iterations 3`.

### OpenGL ES, forced

```
backend: gles
adapter: Mali-G71
adapter-backend: Gl
driver-info: OpenGL ES 3.2 v1.r19p0-01rel0.###other-sha0123456789ABCDEF0###
device-type: IntegratedGpu
adapters: Mali-G71 [Gl integrated]
baseline: accepted
max-texture-2d: 8192
target: 320x160
project: examples/fabric
instances: breeze@0.5s, gust@0.5s
batches: 4 (2 quads, 2 triangles)
coverage: 3031 / 3042 covered pixels
palette: 1704 / 1698 light and 1054 / 1024 dark pixels
instances-differ: 1768 of 51200 pixels
repeat-identical: true
alpha: 5749 partial, 324 opaque, premultiplied true
clip-mask: 3031 covered before, 1562 after, region cleared true
textures: 1 uploads, 1 resident
timing-ms: prepare 0.95 best / 0.96 median, render 22.14 best / 22.62 median
rss-kib: 12200 before, 35904 uploaded, 39784 after
result: verified
```

`render` covers pass recording, submission and the mapped readback together, so
the 22 ms is a per-frame upper bound with a synchronous readback, not a pure GPU
frame time. The adapter reported no `driver` string; the ES version above is in
`driver-info`.

### Vulkan, forced

```
backend-requested: vulkan
adapter-error: no adapter: vulkan backend requested, No suitable graphics adapter found; noop not requested, vulkan found no adapters, metal not requested, dx12 not requested, gl not requested, webgpu not requested
result: backend-unavailable
```

This is the actual result, reported separately and not a fallback: the platform
loader opens an instance (`vkEnumerateInstanceVersion` reports 1.1.0) and then
enumerates zero physical devices from an `adb shell` process. A small NDK probe
reproduced it outside the host: the vendor module at
`/vendor/lib/hw/vulkan.universal7884B.so` loads but exposes no
`vk_icdGetInstanceProcAddr`, and `hw_get_module("vulkan", ...)` returns `-2`,
so the loader has no driver to enumerate. **No Vulkan rendering was tested on
this device, and neither Vulkan 1.0 nor Vulkan 1.1 support is inferred from the
loader's version.**

## Not tested or not covered

- A Vulkan device: unavailable to a shell process on this device, as above.
- An app-context run: the host is a shell-domain executable, so a SELinux or
  `graphics`-group difference between `u:r:shell:s0` and an app process is not
  measured. `/dev/mali0` is world-writable and GLES worked, so this is a gap in
  scope rather than an observed failure.
- The device-side rebind receipt: recreating the device and re-uploading a
  texture is covered by the Metal host; this host keeps one device so the
  Android numbers stay about the two backends.
- Image alpha: the example's texture is RGB, so alpha comes from the slot tint
  rather than from texel alpha. A second project with an RGBA atlas would extend
  that.
- Performance tuning: the crate builds unoptimized; the timing is a functional
  measurement, not a release-profile budget.
