// Real WebAssembly integration for the asset bridge `convert` action.
//
// This runs against the committed `animator/crates/wasm/pkg` by default, which
// already supports `convert_image_attachment_to_mesh`: no rebuild is needed.
// Set ANIMATOR_WASM to a freshly built package (for example
// `runs/wasm-build-pkg/avengine_animator_wasm_bg.wasm`, produced by
// `animator/crates/wasm/build.sh <out-dir>`) to check a candidate build first;
// only such an explicit build may be skipped as predating the conversion, while
// a committed package without it fails the test.
//
// It exercises a real session and document store: a v1 image attachment is
// bound from a PNG, converted, then checked for identity preservation, schema
// upgrade, undo/redo, stale `base_revision` rejection and atomic failures for
// an empty mask and an over-limit region.
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'vite';

const { chromium } = createRequire(import.meta.url)('playwright');
const explicitWasm = process.env.ANIMATOR_WASM;
const wasmPath = resolve(explicitWasm ?? '../crates/wasm/pkg/avengine_animator_wasm_bg.wasm');
const wasm = await readFile(wasmPath);
if (!wasm.includes(Buffer.from('convert_image_attachment_to_mesh'))) {
  // A committed package must support the conversion this test and the editor
  // bridge rely on; only a candidate build supplied for comparison may skip.
  if (explicitWasm === undefined) {
    throw Error(`${wasmPath} predates convert_image_attachment_to_mesh; regenerate the committed package with animator/crates/wasm/build.sh`);
  }
  console.log(`SKIP image conversion: ${wasmPath} predates convert_image_attachment_to_mesh; rebuild the WASM package with animator/crates/wasm/build.sh and set ANIMATOR_WASM`);
  process.exit(0);
}

const outDir = await mkdtemp(join(tmpdir(), 'image-conversion-'));
let browser;
try {
  await build({
    configFile: false, publicDir: false, logLevel: 'error',
    plugins: [{
      name: 'convert-test',
      resolveId: id => id === 'convert-test' ? resolve('convert-test.ts') : null,
      load: id => id === resolve('convert-test.ts') ? `
        import { createAssets } from './src/bridge/assets';
        import { createAnimatorSession } from './src/session';
        import { ImageAssets } from './src/imageAssets';
        window.api = { createAssets, createAnimatorSession, ImageAssets };
      ` : null,
    }],
    build: { outDir, target: 'esnext', minify: false, rollupOptions: {
      input: 'convert-test', output: { entryFileNames: 'test.js' },
    } },
  });
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage();
  page.on('pageerror', error => console.error(error.message));
  await page.route('**/*', route => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== 'https://convert.test') return route.abort();
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<script type="module" src="/test.js"></script>' });
    if (pathname === '/fixture.wasm') return route.fulfill({ contentType: 'application/wasm', body: wasm });
    if (pathname !== '/test.js') return route.abort();
    return route.fulfill({ path: join(outDir, pathname) });
  });
  await page.goto('https://convert.test');
  const report = await page.evaluate(async () => {
    const { createAssets, createAnimatorSession, ImageAssets } = window.api;
    const assert = (ok, message) => { if (!ok) throw Error(message); };
    // Same v1 document as the Rust conversion tests: one slot, one image
    // attachment with a non-zero pivot and a whole-image region.
    const RON = `(
      schema_version: 1,
      name: "image_rig",
      units: (pixels_per_unit: 1.0),
      skeleton: (nodes: [(
        id: "root", name: "Root", parent: None,
        rest: (translation: (x: 3.0, y: 4.0), rotation_rad: 0.25, scale: (x: 1.0, y: 1.0)),
        local: (translation: (x: 3.0, y: 4.0), rotation_rad: 0.25, scale: (x: 1.0, y: 1.0)),
        length: None,
      )]),
      slots: [(
        id: "body", name: "Body", bone: "root", layer: "base",
        default_attachment: Some("body_image"), draw_order: 0,
      )],
      skins: [(
        id: "default", name: "Default", slots: [(
          slot: "body",
          attachments: [(
            id: "body_image", name: "Hero Body",
            pivot: (offset: (x: 0.25, y: -0.5), rotation_rad: 0.125),
            kind: (kind: "image", asset: "hero_body", region: None, size: (x: 4.0, y: 4.0)),
          )],
        )],
      )],
      default_skin: "default",
      layers: [(id: "base", name: "Base", visible: true, locked: false, mask: None)],
    )`;

    let session = await createAnimatorSession({ moduleOrPath: 'https://convert.test/fixture.wasm' });
    let images = new ImageAssets(), epoch = 0, ghost, opens = 0;
    const applied = [];
    const host = {
      current: () => ({ session, images, epoch }),
      async confirmOpen() { return true; },
      open(next) { images.dispose(); session.dispose(); opens++; ({ session, images } = next); },
      replaceImages(next) { images.dispose(); images = next; },
      reference(file) { ghost = file; epoch++; },
      applied(revision) { applied.push(revision); },
    };
    const bridge = createAssets(host);
    session.loadRon(RON);
    async function run(action, args = {}, fail = false) {
      const result = await bridge.call({ action, ...args });
      const text = result.content[0].text;
      assert(result.isError === fail, `${action}: ${text.slice(0, 256)}`);
      return JSON.parse(text);
    }
    async function state() {
      const { revision, state: token } = await run('list');
      return { revision, state: token };
    }
    async function upload(action, raw, mime, extra = {}) {
      const { transfer, chunk } = await run(action, { ...await state(), size: raw.length, mime, ...extra });
      for (let offset = 0; offset < raw.length; offset += chunk) {
        const data = btoa(raw.slice(offset, offset + chunk));
        await run('write', { transfer, offset, data });
      }
      return { transfer };
    }
    const raw = async file => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let text = '';
      for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return text;
    };
    const attachment = () => session.snapshot().document.skins[0].slots[0].attachments[0];
    try {
      // 4x4 source: transparent except a 2x2 opaque square at (1,1), with one
      // half-transparent pixel, so contour tracing keeps a real boundary.
      const canvas = new OffscreenCanvas(4, 4);
      const context = canvas.getContext('2d');
      context.fillStyle = '#ffffff';
      context.fillRect(1, 1, 2, 2);
      const pixels = context.getImageData(0, 0, 4, 4);
      pixels.data[(1 * 4 + 1) * 4 + 3] = 128;
      context.putImageData(pixels, 0, 0);
      const png = await raw(await canvas.convertToBlob());
      const emptyCanvas = new OffscreenCanvas(4, 4);
      emptyCanvas.getContext('2d');
      const emptyPng = await raw(await emptyCanvas.convertToBlob());

      await run('finish', await upload('bind', png, 'image/png', { asset: 'hero_body' }));
      assert(images.file('hero_body') instanceof File, 'bound artwork');
      const before = session.snapshot().document;
      const original = structuredClone(attachment());
      assert(original.kind.kind === 'image', 'v1 image attachment');

      const converted = await run('convert', { ...await state(), slot: 'body', attachment: 'body_image' });
      assert(converted.revision === 1, `converted revision ${converted.revision}`);
      assert(converted.vertices > 0 && converted.triangles > 0, 'mesh counts');
      const after = session.snapshot().document;
      assert(after.schema_version === 2, 'mesh attachment upgrades to v2');
      const mesh = attachment();
      assert(mesh.id === original.id && mesh.name === original.name, 'id and name preserved');
      assert(JSON.stringify(mesh.pivot) === JSON.stringify(original.pivot), 'pivot preserved');
      assert(mesh.kind.kind === 'mesh', 'mesh kind stored');
      assert(mesh.kind.asset === 'hero_body' && mesh.kind.region === null, 'asset and region preserved');
      assert(session.snapshot().document.skins[0].slots[0].slot === 'body', 'slot unchanged');
      assert(mesh.kind.vertices.length === converted.vertices && mesh.kind.triangles.length === converted.triangles, 'counts match stored mesh');
      assert(applied.length === 1 && applied[0] === converted.revision, 'applied refresh');

      // Undo restores the exact image attachment and the v1 schema version;
      // redo returns the mesh, so one call is one history entry.
      const undone = session.undo(converted.revision);
      assert(JSON.stringify(session.snapshot().document) === JSON.stringify(before), 'undo restores the image document');
      assert(attachment().kind.kind === 'image', 'undo restores image kind');
      const redone = session.redo(undone);
      assert(attachment().kind.kind === 'mesh' && redone === undone + 1, 'redo restores the mesh');
      const beforeStale = session.snapshot();

      // A stale base_revision is rejected by the real store before any edit.
      let stale;
      try {
        session.apply(beforeStale.revision - 1, {
          type: 'convert_image_attachment_to_mesh', slot: 'body', attachment: 'body_image',
          alpha: { width: 4, height: 4, coverage: Array(16).fill(1) },
        });
      } catch (error) { stale = error; }
      assert(stale && stale.code === 'stale_revision', `stale base revision: ${stale && stale.code}`);
      assert(JSON.stringify(session.snapshot()) === JSON.stringify(beforeStale), 'stale revision left the document untouched');

      // An empty mask fails inside the real command with no revision and no
      // history entry, so undo still has nothing to remove.
      session.loadRon(RON);
      await run('finish', await upload('bind', emptyPng, 'image/png', { asset: 'hero_body' }));
      const emptyState = await state();
      const emptyError = await run('convert', { ...emptyState, slot: 'body', attachment: 'body_image' }, true);
      assert(/no solid pixel/i.test(emptyError.error), `empty mask: ${emptyError.error}`);
      assert(session.snapshot().revision === 0 && attachment().kind.kind === 'image', 'empty mask changed the document');
      let undoError;
      try { session.undo(0); } catch (error) { undoError = error; }
      assert(undoError && undoError.code === 'invalid_argument', 'empty mask wrote history');

      // An over-limit region is rejected before the decoder and never edits.
      session.loadRon(RON.replace('region: None', 'region: Some((0, 0, 8193, 1))'));
      await run('finish', await upload('bind', png, 'image/png', { asset: 'hero_body' }));
      const limitState = await state();
      const limitError = await run('convert', { ...limitState, slot: 'body', attachment: 'body_image' }, true);
      assert(/pixels per axis/.test(limitError.error), `over-limit region: ${limitError.error}`);
      assert(session.snapshot().revision === 0 && attachment().kind.kind === 'image', 'over-limit region changed the document');
      let limitUndo;
      try { session.undo(0); } catch (error) { limitUndo = error; }
      assert(limitUndo && limitUndo.code === 'invalid_argument', 'over-limit region wrote history');
      return { revision: converted.revision, vertices: converted.vertices, triangles: converted.triangles };
    } finally { bridge.close(); images.dispose(); session.dispose(); }
  });
  console.log('image conversion PASS', report);
} finally {
  try { await browser?.close(); } finally { await rm(outDir, { recursive: true, force: true }); }
}
