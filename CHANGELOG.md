# Changelog

All notable changes to the Avengine Animator 2D Editor are recorded here. This
project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html) for
the editor, the portable folder and the Rust workspace, which share one version
number.

## [0.1.0] - 2026-12-18

First versioned release. The editor, launcher, standalone MCP server, batch CLI
and portable folder are all published from one revision.

### Added

- Browser editor for skeletal animation: rigs, skins, slots, layers and masks,
  keys and curves, poses, IK and two-bone switching, editing locks, mesh
  vertices, influences and deformation, motion variants, a motion library,
  autosave with recovery, and in-app Help.
- Document format with a versioned schema, validation, atomic revisioned edits,
  bounded undo/redo, and RON and JSON round-tripping.
- Pose sampling with constraints and modifier stacks, shared by the editor, the
  launcher and the CLI through one prebuilt WebAssembly package.
- Export to GIF, animated WebP, MP4/WebM video with transparency, PNG sequence
  ZIP, sprite sheet, project folder and package ZIP.
- Standalone MCP server with 14 tools and an authenticated editor bridge with 20
  tools, plus the `animator:call` launcher client.
- One-command local launcher that installs editor dependencies, builds the
  production bundle and opens a browser tab on loopback.
- Reproducible portable ZIP that runs offline on Node 22.12 alone, with no
  `npm install` and no Rust toolchain.
- Ten example packs: the original Orbit, Fabric and Ribbon rigs, plus the
  licensed Vine, Tank, Stretchyman, Spineboy, Raptor, Owl and Mix and Match rigs,
  which keep their upstream terms in `license.txt` beside `animator.ron` and are
  marked **Noncommercial art** in the picker.
- Committed reference pose and pixel metrics, and a static GitHub Pages build.
- Portable project saving that carries a pack's `license.txt` into the written
  folder or ZIP byte for byte, and repository rules that keep
  `examples/*/license.txt` out of line-ending conversion.

### Limitations

- No Spine exchange: no Spine JSON, atlas or binary importer. Skew and tint black
  are absent from the schema.
- Loose RON and JSON files keep image references only and need rebinding.
  Recovery drafts live in one browser profile.
- Available video encoders vary by browser. The GitHub Pages build has no MCP
  bridge, so bridge-only tools need a connected local editor.
- The portable folder still runs locally only, and the reference `mesh` document
  carries no texture bytes, so textured meshes are covered by `fabric`.

### Documentation

- `docs/release-readiness.md` records the audit behind this release, its open
  follow-ups and the checks that were run.
- `docs/releasing.md` records the repeatable version, tag and GitHub Release
  procedure.
- `THIRD_PARTY_NOTICES.md` gains an example-art section with the attribution and
  the noncommercial limits of the licensed packs.

[0.1.0]: https://github.com/nazgull30/avengine-animator2d-editor./releases/tag/v0.1.0
