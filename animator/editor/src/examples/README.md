# Optional example packs

Helpers here resolve example packs bundled with this studio; they never invent
art and never read anything outside the repository. Example packs are optional: a
checkout without `examples/` builds and runs with an empty pack table and empty
character list, so every bundled lookup is a no-op, not a failure.

- `bundledRigGlobs.ts` — the only file that mentions the `examples/` tree: three
  lazy `import.meta.glob` tables (rig documents `?raw`, part images `?url`,
  licences `?raw`) folded by `rigTableFrom` into `BUNDLED_RIG_TABLE` /
  `BUNDLED_RIG_IDS`.
- `characterPacks.ts` — the pack abstraction and binder; Vite-free and
  `ImageAssets`-free at runtime, so `node --test` imports it directly.
- `bundledCharacters.ts` — the pack exports (`BUNDLED_PACK`,
  `BUNDLED_PACK_LICENSED`, `loadExampleProjectText`, `loadBundledLicenseText`,
  `createBundledPackAssets`).

## Pack layout

```
examples/<id>/animator.ron          rig document (optional per pack)
examples/<id>/parts/<name>.webp     part images, when the rig declares art
examples/<id>/license.txt           upstream terms, when the art is licensed
```

The id is the pack directory name and is also the character id the document names
through its own `skins[].id`. `parts/` exists only for a rig that declares a
`textures` map; a rig drawn from procedural shapes (the bundled Orbit example is
one) declares no `textures` at all, opens with an empty image registry and still
renders. There is no fixed character name, no per-character allowlist and no
special case for any particular rig.

## API

```ts
createBundledPack(table, { id?, label?, read? })   // from a rig table
createSourcePack(source, { id?, label?, character?, documentPath? })
await bindPackCharacter(images, pack, { character?, document, strict?, signal? })
// -> { bound, unbound } in first-use order
```

`CharacterPack.documentText` and `partFile` return `undefined` when the build or
pack lacks that rig, never an error. `CharacterPack.licensed` lists, without
reading anything, the packs that ship a `license.txt` beside the document, and
`licenseText` returns that file's text verbatim; the editor's portable writer
copies the same bytes into a saved folder or ZIP. See
[`examples/README.md`](../../../../examples/README.md) for the licensed packs and
their limits. A part path comes from the document's own
`textures` map and is validated by `texturePath` (shared `portable/path.ts`
grammar), so absolute paths, `..`, backslashes, empty or dot segments, `:`,
controls, `?`, `#` and encoded escapes fail with `PortableIoError` before any
read; bytes pass through unchanged. `bindPackCharacter` binds into a
caller-owned registry from a parsed snapshot (`session.load(text, "ron")`), never
regex-parsed text: the pack must offer the character, the document must name
that same single character through `skins[].id`, and `textures` must supply each
path, otherwise it throws `CharacterPackError` (`character_unknown`,
`character_ambiguous`, `pack_mismatch`, `texture_missing`) and binds nothing.
`strict: true` turns an id with no `textures` entry into `texture_missing`
instead of an unbound id; a part whose own read fails (a denied dev request,
a dropped fetch) throws `texture_missing` too, with the asset id and the path
in the message, and publishes nothing for that id; `packPartPaths(document)` and
`packFiles(pack, character, document)` give a save writer exactly the declared
parts with original bytes.

## Integration

`src/ProjectFiles.tsx` opens every project — portable source, loose file, draft
or example pack — and passes its bound registry as `project.images`. That is
real editable project state, not a throwaway demo: `src/main.tsx` adopts it
(`project.images ?? new ImageAssets()`) as the editor's own registry and disposes
it on unmount, so a project's images travel with that project. The seam picks the
path: a portable source reads its own images (`readImages`), an example pack
binds strictly, and a loose file or draft binds non-strictly from its `textures`.
A document that declares no `textures` asks for no art, so it opens with an empty
registry; a failed open disposes only the candidate registry, so the previous
project stays live. `undefined` from a bundled loader means the build carries no
such pack; a pack the table lists but whose document cannot be read throws with
its id, so a broken read never reads as an optional pack that is not installed.
Never populate the live registry with example art,
and report a thrown `CharacterPackError` as a plain failure line.

`src/CharacterPicker.tsx` lists `BUNDLED_PACK_CHARACTERS`; it renders nothing when
the build carries no example pack, so the menu cannot open a character the build
does not have. An entry whose pack ships a licence is marked **Noncommercial
art** and titled with the pack's own `license.txt`. The menu shows the pack's
name only: the copyright holder is credited in the notices and in that file, and
no upstream product or vendor name appears in the UI or in an importer.

## Checks

- `node --test tests/bundled-characters-pack.mjs` — Node only, no browser and no
  example tree: presence and absence, path rejection, identity, source-pack bytes,
  save part list.
- `node --test scripts/example-licenses.test.mjs` — the licensed packs, read off
  disk: the file beside the document, its exact bytes through the ZIP writer, the
  notices, and the vendor-neutral menu and pack table.
- `node tests/bundled-characters.mjs <dir>` and `tests/bundled-images.mjs <dir>
  [dist] [repro]` — browser fixtures needing `vite` and the repository's
  Playwright Chromium.
