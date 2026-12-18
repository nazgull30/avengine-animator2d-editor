# Portable project IO

A project folder holds `animator.ron` at its root plus the PNG/WebP files its
optional top-level `textures` map names. This directory opens that folder from a
`FileSystemDirectoryHandle`, a `<input webkitdirectory>` `FileList` or a ZIP
blob, hands out the document bytes and a lazy texture lookup, and writes it back
without re-encoding a payload byte.

The UI contract is the typed surface in `io.ts`; nothing outside this directory
re-implements its path or limit checks.

## Files

- `errors.ts` — `PortableIoError` with a stable code, the path that failed and,
  for a failed write, the files already written; `PortableIoLimits` and
  `DEFAULT_LIMITS`.
- `path.ts` — the identifier and relative-path grammar shared with the schema
  (`animator/crates/schema/src/validate.rs`): forward slashes, no absolute paths,
  no dot or empty segments, no `\ : % ? #`, no control characters, `.png`/`.webp`
  for textures, duplicate and case-collision detection.
- `zip.ts` — ZIP container codec. `fflate` supplies `deflateSync`/`inflateSync`
  only; the central-directory parse, size and offset bounds, CRC32 and the
  header writer live here.
- `directory.ts` — the File System Access subset (`getFileHandle`,
  `createWritable`, `values`, `queryPermission`), a bounded walk, permission and
  conflict checks, and file writes.
- `io.ts` — `openProjectDirectory`, `openProjectFileList`, `openProjectZip`,
  `planProjectWrite`, `inspectProjectTarget`, `writeProjectDirectory`,
  `buildProjectZip`.

## Guarantees

- No network access, no absolute paths, no path escape, no extraction of a ZIP
  to disk.
- Limits are applied before bytes are allocated: entry count, archive size,
  document size, texture size, total bytes, path length, path segments and walk
  depth.
- A ZIP entry is inflated only when requested, into a buffer of its declared
  size plus one byte, so a payload that lies about its length is rejected rather
  than silently truncated; the declared CRC32 and length are both verified.
- Saving collects every byte first, reuses unchanged payloads exactly, writes
  `animator.ron` last, requires `readwrite` permission, asks the caller before
  replacing an existing file, and never deletes. A failed texture write throws
  `write_failed` with `partial` and leaves the previous document in place.
- Old v1 and v2 documents open unchanged; `textures` is optional and
  `bindTextures({})` is valid.
- Third-party terms travel with the project. `license.txt` beside the document
  is written byte for byte: a save reuses the source file unchanged, and a
  caller that holds the terms already (a rig opened from an example pack) passes
  them as `license` in `planProjectWrite`. They sit before `animator.ron`, are
  bounded like the document, and a project without them writes none.

## Checks

```sh
node --test tests/portable-paths.mjs tests/portable-source.mjs tests/portable-write.mjs
npx tsc --noEmit
```

The tests transpile these modules to a temporary ESM copy, use synthetic PNG and
WebP bytes and directory-handle mocks, and never start a browser.
