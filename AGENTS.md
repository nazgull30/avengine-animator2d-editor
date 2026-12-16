# Working on Avengine Animator 2D Editor

This repository contains a local browser editor for skeletal animation, a Rust workspace and a Node.js launcher. Start with the [quick start](README.md#quick-start). Run commands from the repository root unless a step changes directories.

## Repository map

| Path | Responsibility |
| --- | --- |
| [animator/](animator/README.md) | Cargo workspace, document format and compatibility rules |
| [schema](animator/crates/schema/), [document](animator/crates/document/README.md), [runtime](animator/crates/runtime/README.md) | Parsing and validation, revisioned edits and history, pose sampling and constraints |
| [wasm](animator/crates/wasm/README.md), [cli](animator/crates/cli/README.md), [mcp](animator/crates/mcp/README.md) | Browser bindings, batch commands and local automation |
| [animator/editor/](animator/editor/README.md) | React, TypeScript and PixiJS editor, in-app Help and browser tests |
| [animator/launcher/](animator/launcher/) | Build steps, loopback server and browser bridge |
| [.agents/skills/animator-mcp/](.agents/skills/animator-mcp/SKILL.md) | Skill for driving the editor through its local MCP tools |
| [examples/](examples/README.md) | Orbit project folder and matching ZIP |

## Workflow

1. Check `git status` and read the module guide for the area you plan to change. Keep unrelated work intact.
2. Install Git LFS and run `git lfs pull` before using the examples or checking images. Follow [.gitattributes](.gitattributes) for binary assets. Check `git lfs status` when changing them.
3. Run `npm run animator` for the integrated editor. For hot reload after the first build, run `npm --prefix animator/editor run dev`. Restart the launcher after changing Rust bindings to regenerate the WebAssembly package.
4. Add a regression check for changed behavior and update the relevant guide. For UI changes, exercise the affected workflow with Orbit and record the result. Stop local servers when finished.

## Checks

Choose checks for the affected components. The launcher suite covers startup, the server and exports. The editor build requires the [generated WebAssembly package](animator/crates/wasm/README.md).

```sh
npm run test:launcher
export CARGO_TARGET_DIR="$PWD/runs/animator/target"
cargo test --locked --manifest-path animator/Cargo.toml
npm --prefix animator/editor ci
npm --prefix animator/editor run build
```

Run browser tests from `animator/editor` with Playwright and Chromium. Pick the matching `tests/*.mjs` command from the [editor guide](animator/editor/README.md) and write captures under `runs/`. For documentation changes, check relative links, asset paths and `git diff --check`.

To serialize a build with a timeout, use the [build guard](scripts/with-build-slot.sh) with absolute paths.

```sh
scripts/with-build-slot.sh --slots "$PWD/runs/build-slots" \
  --target-dir "$PWD/runs/animator/target" -- \
  cargo test --locked --manifest-path animator/Cargo.toml
```

## Conventions

- Keep validation in `schema`, mutations in `document` and sampling in `runtime`. Route editor and automation changes through those shared APIs. Preserve atomic edits, revision checks and undo/redo.
- Keep stable IDs and round-trip existing RON and JSON documents. Test format changes across consumers. Keep `animator.ron` at the root of portable projects and preserve unchanged texture bytes.
- Keep the launcher loopback-only. Never log bridge secrets or commit session data.
- Respect the [Rust toolchain](rust-toolchain.toml), workspace dependency pins and lockfiles. Update locks intentionally when dependencies change.
- Keep `runs/`, Cargo targets, `node_modules/`, `animator/editor/dist/` and `animator/crates/wasm/pkg/` out of commits. Regenerate build outputs from source. Keep the tracked Orbit folder and ZIP in sync when changing the example.
