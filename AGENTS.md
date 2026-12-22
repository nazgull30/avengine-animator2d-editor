# Working on Avengine Animator 2D Editor

This repository contains a local browser editor for skeletal animation, a Rust workspace and a Node.js launcher. Start with the [quick start](README.md#quick-start). Run commands from the repository root unless a step changes directories.

## Repository map

| Path | Responsibility |
| --- | --- |
| [animator/](animator/README.md) | Cargo workspace, document format and compatibility rules |
| [schema](animator/crates/schema/), [document](animator/crates/document/README.md), [runtime](animator/crates/runtime/README.md) | Parsing and validation, revisioned edits and history, pose sampling and constraints |
| [wasm](animator/crates/wasm/README.md), [cli](animator/crates/cli/README.md), [mcp](animator/mcp/README.md) | Browser bindings, batch commands and the standalone Node stdio MCP server |
| [animator/editor/](animator/editor/README.md) | React and TypeScript editor on the Rust browser renderer, in-app Help and browser tests |
| [animator/launcher/](animator/launcher/) | Node build steps and the loopback static server |
| [.agents/skills/animator-mcp/](.agents/skills/animator-mcp/SKILL.md) | Skill for driving the editor through its local MCP tools |
| [.agents/skills/codegraph/](.agents/skills/codegraph/SKILL.md) | Skill for navigating the Rust and Node source with the optional CodeGraph CLI |
| [examples/](examples/README.md) | Orbit project folder and matching ZIP |
| [reference/](reference/README.md) | Chain, humanoid and mechanical reference poses with text metrics for visual regression, the measured visual review workflow and the [independent acceptance pair](reference/acceptance/README.md) |

## Workflow

Use Context Mode for verbose output: run CodeGraph queries and test commands through `ctx_execute` or `ctx_batch`, summarize in the sandbox and retrieve targeted excerpts with `ctx_search`. Keep test receipts concise and avoid repeated dumps; use `ctx_stats` to assess savings. If unavailable, report the gap and filter output locally. Keep Orca messages concise and include verification evidence.

The coordinator pushes main to origin immediately after each verified merge and confirms the remote branch contains the merge before removing the task worktree and branch. Use a normal push and reconcile any upstream changes without force-pushing.

Write self-contained commit subjects and bodies in English, including merge messages. Describe the change without local Todo Kanso identifiers. Use descriptive branch names so generated merge subjects also make sense to readers without the local board.

Use one dedicated Orca Git worktree per task. Multiple agents may work in parallel in the same task's worktree, including reviewers and testers. Assign disjoint write scopes and coordinate builds and index updates. Keep unrelated tasks in separate worktrees and the primary checkout on main for coordination and integration. Release each worker after its report. Once all workers on a task have finished and verification passes, merge into local main and remove the clean worktree and merged branch.
Run at most six workers at once in total, including review, and prefer fewer during heavy builds.

Schedule worker starts in Asia/Krasnoyarsk time. During weekday peak windows, Monday through Friday within 08:00–11:00 and 13:00–17:00 (window end exclusive), use `pi --provider openrouter-cloudflare --model deepseek/deepseek-v4.1-flash-1214` as the worker command and `openrouter-cloudflare/deepseek/deepseek-v4.1-flash-1214` as the Orca model. Allow longer worker sessions during these windows so active workers can reuse free cached input. During off-peak windows — all of Saturday and Sunday, and Monday through Friday within 00:00–08:00, 11:00–13:00 and 17:00–24:00 (window end exclusive) — use `pi --model opencode-go/deepseek-v4.1-flash` as the worker command and `opencode-go/deepseek-v4.1-flash` as the Orca model, and keep sessions short. Let running workers finish when a window changes.

Write all project documentation and Todo Kanso card content in English, including titles, acceptance criteria, notes and verification reports.

For Orca orchestration, the coordinator manages Todo Kanso cards in `.kanso/todos` in the primary worktree. Delegate all source inspection, implementation, review and testing to workers. The coordinator reads concise reports only. Split phases into short tasks with explicit file ownership and acceptance checks. Include the CodeGraph instructions below in every technical dispatch.

CodeGraph comes first for every source lookup. Run `CODEGRAPH_NO_DAEMON=1 codegraph status` first, then `node <symbol>` or the relevant graph tool (`search`, `explore`, `callers`, `callees`, `impact`). Never use grep, rg, sed, ls or script equivalents to explore source, even inside `ctx_execute` or a script. Initialize a missing index once per worktree. When the graph has a real gap, allow a bounded targeted Pi read with `offset`/`limit`, and report the specific CodeGraph blocker with the lookup used, checks, outcome and gaps. Coordinate one index writer per worktree, check freshness before a wave, and run `CODEGRAPH_NO_DAEMON=1 codegraph sync` after source changes, before dependent work and after integration.

1. Check `git status` and read the module guide for the area you plan to change. Keep unrelated work intact.
2. Install Git LFS and run `git lfs pull` before using the examples or checking images. Follow [.gitattributes](.gitattributes) for binary assets. Check `git lfs status` when changing them.
3. Run `npm run animator` for the integrated editor. For hot reload after the first build, run `npm --prefix animator/editor run dev`. The studio is Node-only; rebuild the WebAssembly package (and restart the launcher) only after changing the Rust crates.
4. Add a regression check for changed behavior and update the relevant guide. For UI changes, exercise the affected workflow with Orbit and record the result. Stop local servers when finished.

## Code navigation

CodeGraph is an optional, developer-only symbol index of tracked source. Nothing in the build, the launcher or a portable package needs it, and it is unrelated to the editor's own MCP tools. It reads source text, never a running session or a user project.

- When the `codegraph` CLI is installed, answer source questions from it instead of recursive `grep`: `codegraph status` then `node <symbol>`, and `search`, `explore`, `callers`, `callees` or `impact` for what the trail leaves out. `impact` shows what a change disturbs. Documentation, manifests, data files and logs are read directly.
- Read [the skill](.agents/skills/codegraph/SKILL.md) for the lookup order, the real gaps (unindexed fields and non-source files, a stale index) and the bounded fallback when a symbol does not resolve.
- `.codegraph/` is gitignored local state. Initialize a missing index once per worktree, run `codegraph sync` after editing source, and prefer one-shot `CODEGRAPH_NO_DAEMON=1` commands over leaving a daemon or watcher running. Never point it at build output, generated bundles or user project data.

## Checks

Choose checks for the affected components. The launcher suite covers startup, the server and exports. The editor build requires the committed WebAssembly package in `animator/crates/wasm/pkg`; the Rust commands below apply only when changing those crates.

```sh
npm run test:launcher
node --test animator/mcp/tests/protocol.test.mjs
node --test animator/mcp/tests/standalone.mjs
node --test animator/mcp/tests/standalone-checkpoint.mjs
node --test animator/mcp/tests/standalone-motion-repair.mjs
node --test animator/mcp/tests/parametric-motion.mjs
node --test animator/mcp/tests/standalone-variants.mjs
node --test animator/mcp/tests/standalone-reach.mjs
node --test reference/projects.test.mjs
node --test reference/review.test.mjs
node --test animator/mcp/tests/acceptance-rigs.mjs
node animator/mcp/tests/acceptance-tokens.mjs
node --test animator/mcp/tests/standalone-native-preview.mjs
node --test animator/mcp/tests/standalone-motion-library.mjs
node --test animator/mcp/tests/standalone-mesh-defects.mjs
node --test animator/mcp/tests/standalone-project.mjs
node --test animator/mcp/tests/standalone-project-library.mjs
node --test animator/mcp/tests/standalone-review-cost.mjs
node --test animator/mcp/tests/standalone-review-cost-real.mjs
node --test animator/mcp/tests/image-alpha-standalone.mjs
node --test animator/mcp/tests/standalone-assets.mjs
node --test animator/mcp/tests/standalone-assembly.mjs
node --test animator/mcp/tests/standalone-psd.mjs
node --test animator/mcp/tests/rig-landmarks.test.mjs
node --test animator/mcp/tests/standalone-rig-from-landmarks.mjs
node --test animator/mcp/tests/standalone-human-handoff.mjs
export CARGO_TARGET_DIR="$PWD/runs/animator/target"
cargo test --locked --manifest-path animator/Cargo.toml
cargo test --offline --manifest-path consumers/native-preview/Cargo.toml
npm --prefix animator/editor ci
npm --prefix animator/editor run build
(cd animator/editor && NODE_PATH=/tmp/pw166/node_modules node tests/agent-handoff.mjs ../../runs/agent-handoff)
(cd animator/editor && NODE_PATH=/tmp/pw166/node_modules PLAYWRIGHT_BROWSERS_PATH=/tmp/animator-hotfix-pw node tests/acceptance-rig-ui.mjs)
```

Parity against the removed Rust implementation is differential and read-only: point `ANIMATOR_MCP_ORACLE` at an externally built `avengine-animator-mcp` binary to run `node --test animator/mcp/tests/standalone.parity.mjs`, which is skipped without it.

The aligned native and browser comparison is two steps: capture the committed case manifest through one browser package, `NODE_PATH="<playwright-modules>" node animator/crates/wasm-render/tests/browser_frame_parity.mjs runs/browser-frame-parity --renderer webgpu --package "$PWD/runs/wasm-render"`, then compare that capture on Metal with `cargo run --offline --manifest-path consumers/native-frame-parity/Cargo.toml --bin browser-frame-parity -- compare webgpu runs/browser-frame-parity`. The crate's device-free rules run as `cargo test --offline --manifest-path consumers/native-frame-parity/Cargo.toml`, the independent browser stage coverage on both packages is `node tests/browser-renderer-compatibility.mjs ../../runs/browser-compatibility` from `animator/editor`, and each check skips or reports its own gap rather than weakening the tolerances documented in [the parity guide](consumers/native-frame-parity/README.md).

Run browser tests from `animator/editor` with Playwright and Chromium. Pick the matching `tests/*.mjs` command from the [editor guide](animator/editor/README.md) and write captures under `runs/`. The Setup auto-rig panel's real Chromium workflow is `node tests/auto-rig.mjs ../../runs/auto-rig` from `animator/editor` after a build, covering the landmark draft, read-only preview, stale invalidation, the explicit empty-selection refusal, optional two-bone IK, one-undo apply, lock preservation and both interface languages. For documentation changes, check relative links, asset paths and `git diff --check`.

To serialize a build with a timeout, use the [build guard](scripts/with-build-slot.sh) with absolute paths.

```sh
scripts/with-build-slot.sh --slots "$PWD/runs/build-slots" \
  --target-dir "$PWD/runs/animator/target" -- \
  cargo test --locked --manifest-path animator/Cargo.toml
```

## Conventions

- Keep validation in `schema`, mutations in `document` and sampling in `runtime`. Route editor and automation changes through those shared APIs. Preserve atomic edits, revision checks and undo/redo.
- Keep stable IDs and round-trip existing RON and JSON documents. Test format changes across consumers. Keep `animator.ron` at the root of portable projects and preserve unchanged texture bytes.
- Keep the launcher loopback-only and the MCP server stdio-only. Keep project roots narrow and never commit session data, project files or host paths.
- Respect the [Rust toolchain](rust-toolchain.toml), workspace dependency pins and lockfiles. Update locks intentionally when dependencies change.
- Keep `runs/`, Cargo targets, `node_modules/` and `animator/editor/dist/` out of commits. Regenerate build outputs from source. `animator/crates/wasm/pkg/` keeps five committed files so a clean clone runs the Node-only editor without a Rust toolchain: the four `wasm-bindgen` artifacts plus the hand-written `package.json` whose `"type": "module"` makes the glue an explicit ES module. Everything else the generator writes there stays ignored, and a committed artifact changes only together with the source that produced it, regenerated through `animator/crates/wasm/build.sh` rather than by hand so host paths are remapped out. Keep the tracked Orbit folder and ZIP in sync when changing the example.
