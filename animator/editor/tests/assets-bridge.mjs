import { createRequire } from 'node:module';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'vite';

const { chromium } = createRequire(import.meta.url)('playwright');
const schema = JSON.parse(await readFile('src/bridge/assets.schema.json', 'utf8'));
const outDir = await mkdtemp(join(tmpdir(), 'assets-bridge-'));
let browser;
try {
  await build({
    configFile: false, publicDir: false, logLevel: 'error', esbuild: { jsx: 'automatic' },
    plugins: [{
      name: 'asset-test',
      resolveId: id => id === 'asset-test' ? resolve('asset-test.ts') : null,
      load: id => id === resolve('asset-test.ts') ? `
        import { createAssets } from './src/bridge/assets';
        import { createAnimatorSession } from './src/session';
        import { ImageAssets } from './src/imageAssets';
        import { newRig } from './src/RigSetup';
        window.api = { createAssets, createAnimatorSession, ImageAssets, newRig };
      ` : null,
    }],
    build: { outDir, target: 'esnext', minify: false, rollupOptions: {
      input: 'asset-test', output: { entryFileNames: 'test.js' },
    } },
  });
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage();
  page.on('pageerror', error => console.error(error.message));
  await page.route('**/*', route => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== 'https://assets.test') return route.abort();
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<script type="module" src="/test.js"></script>' });
    if (!/^\/(test\.js|assets\/[\w.-]+)$/.test(pathname)) return route.abort();
    return route.fulfill({ path: join(outDir, pathname) });
  });
  await page.goto('https://assets.test');
  const report = await page.evaluate(async actions => {
    const { createAssets, createAnimatorSession, ImageAssets, newRig } = window.api;
    const assert = (ok, message) => { if (!ok) throw Error(message); };
    let session = await createAnimatorSession(), images = new ImageAssets(), epoch = 0;
    session.loadJson(JSON.stringify(newRig()));
    let ghost, confirm = () => true, opens = 0, rejected = 0;
    const applied = [];
    const bridge = createAssets({
      current: () => ({ session, images, epoch }),
      async confirmOpen() { return confirm(); },
      open(next) {
        images.dispose(); session.dispose(); opens++;
        ({ session, images } = next);
      },
      replaceImages(next) { images.dispose(); images = next; },
      reference(file) { ghost = file; epoch++; },
      applied(revision) { applied.push(revision); },
    });
    const seen = new Set();
    async function run(action, args = {}, fail = false) {
      seen.add(action);
      const result = await bridge.call({ action, ...args });
      const text = result.content[0].text;
      assert(result.isError === fail, `${action}: ${text.slice(0, 256)}`);
      if (fail) rejected++;
      return JSON.parse(text);
    }
    async function state() {
      const { revision, state } = await run('list');
      return { revision, state };
    }
    // One image attachment per skin; the fake store records the exact command
    // and answers with a mesh so the bridge summary can be checked without a
    // WASM rebuild that supports the conversion.
    const imageDocument = (asset, kind = { kind: 'image', asset, region: null, size: { x: 2, y: 2 } }) => ({
      textures: {},
      skins: [{ id: 'skin', slots: [{ slot: 'body', attachments: [{
        id: 'part', name: 'part',
        pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 }, kind,
      }] }] }],
    });
    function fakeSession(document) {
      const state = { revision: 0, document, applies: [] };
      return {
        get revision() { return state.revision; },
        get applies() { return state.applies; },
        snapshot() { return { revision: state.revision, document: state.document }; },
        bump() { state.revision += 1; },
        apply(base, command) {
          if (base !== state.revision) throw Error('stale revision');
          state.applies.push({ base, command });
          state.revision += 1;
          const { width, height } = command.alpha;
          const mesh = {
            kind: 'mesh', asset: command.alpha.asset ?? 'test', region: null,
            vertices: [[0, 0], [width, 0], [width, height]],
            uvs: [[0, 0], [1, 0], [1, 1]], triangles: [[0, 1, 2]],
            bone_influences: [],
          };
          const [slotSkin] = state.document.skins[0].slots;
          state.document = { ...state.document, skins: [{ id: 'skin', slots: [{
            ...slotSkin,
            attachments: [{ ...slotSkin.attachments[0], kind: mesh }],
          }] }] };
          return state.revision;
        },
      };
    }
    async function upload(action, raw, mime, extra = {}) {
      const { transfer, chunk } = await run(action, { ...await state(), size: raw.length, mime, ...extra });
      for (let offset = 0; offset < raw.length; offset += chunk) {
        const data = btoa(raw.slice(offset, offset + chunk));
        const response = await run('write', { transfer, offset, data });
        assert(response.offset === Math.min(offset + chunk, raw.length), 'offset');
      }
      return { transfer };
    }
    const raw = async file => new Response(file).arrayBuffer().then(buffer => {
      const bytes = new Uint8Array(buffer);
      let text = '';
      for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return text;
    });
    try {
      const canvas = new OffscreenCanvas(512, 512);
      const ctx = canvas.getContext('2d');
      const pixels = ctx.createImageData(512, 512);
      for (let i = 0; i < pixels.data.length; i += 65536) crypto.getRandomValues(pixels.data.subarray(i, i + 65536));
      ctx.putImageData(pixels, 0, 0);
      const png = await raw(await canvas.convertToBlob());
      const tiny = new OffscreenCanvas(2, 2);
      tiny.getContext('2d').fillRect(0, 0, 2, 2);
      const webp = await raw(await tiny.convertToBlob({ type: 'image/webp' }));
      // Just over the 1 048 576 pixel conversion payload bound, so the cap is
      // checked before the coverage grid expands into a JavaScript array.
      const big = new OffscreenCanvas(1025, 1024);
      big.getContext('2d').fillRect(0, 0, 2, 2);
      const bigPng = await raw(await big.convertToBlob());
      const bind = { ...await state(), size: png.length, mime: 'image/png', asset: 'test' };
      for (const bad of [{ asset: '../x' }, { size: 2 ** 25 }, { mime: 'text/html' }, { path: '/x' }, { url: 'https://x' }])
        await run('bind', { ...bind, ...bad }, true);
      const { transfer } = await run('bind', { ...bind, size: 2 });
      await run('finish', { transfer }, true);
      await run('read', { transfer, offset: 0 }, true);
      for (const [offset, data] of [[1,'YQ=='], [0,'?'], [0,'YWJj'], [0,'a'.repeat(1048577)]])
        await run('write', { transfer, offset, data }, true);
      await run('cancel', { transfer });
      await run('finish', { transfer }, true);
      await run('finish', await upload('bind', webp, 'image/png', { asset: 'test' }), true);
      assert(!images.ids().length, 'failed bind published');
      const stale = await upload('bind', webp, 'image/webp', { asset: 'test' });
      const original = window.createImageBitmap;
      window.createImageBitmap = async (...args) => { epoch++; return original(...args); };
      try { await run('finish', stale, true); } finally { window.createImageBitmap = original; }
      assert(!images.ids().length, 'stale decode published');
      await run('finish', await upload('bind', png, 'image/png', { asset: 'test' }));
      assert((await run('list')).textures[0].bound, 'binding missing');
      await run('finish', await upload('bind', webp, 'image/webp', { asset: 'second' }));
      assert(await raw(images.file('test')) === png, 'existing texture lost');
      await run('finish', await upload('bind', bigPng, 'image/png', { asset: 'big' }));
      // Bound mesh artwork keeps its declared pixel region: a replacement that
      // cannot hold it is refused with the previous texture, the document and
      // the history untouched.
      const meshDocument = region => ({ textures: {}, skins: [{ id: 'skin', slots: [{ slot: 'body', attachments: [{
        id: 'part', name: 'part', pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
        kind: { kind: 'mesh', asset: 'test', region, vertices: [[0, 0], [1, 0], [1, 1]],
          uvs: [[0, 0], [1, 0], [1, 1]], triangles: [[0, 1, 2]], bone_influences: [] },
      }] }] }] });
      const originalSession = session;
      const guarded = fakeSession(meshDocument([0, 0, 512, 512]));
      session = guarded;
      const refused = await run('finish', await upload('bind', webp, 'image/webp', { asset: 'test' }), true);
      assert(refused.error.includes('mesh region 512×512') && refused.error.includes('body / part'), `mesh refusal: ${refused.error}`);
      assert(await raw(images.file('test')) === png && !guarded.applies.length, 'mesh refusal changed state');
      // A region the image can hold and a whole-image mesh stay bindable.
      session = fakeSession(meshDocument([0, 0, 2, 2]));
      await run('finish', await upload('bind', webp, 'image/webp', { asset: 'test' }));
      assert((await raw(images.file('test'))).slice(0, 4) === 'RIFF', 'fitting region bound');
      session = fakeSession(meshDocument(null));
      await run('finish', await upload('bind', png, 'image/png', { asset: 'test' }));
      assert(await raw(images.file('test')) === png, 'whole-image mesh bound');
      session = originalSession;
      await state();
      const changed = await upload('reference', webp, 'image/webp');
      images.clear('second');
      await run('finish', changed, true);
      assert(!ghost, 'registry changed while uploading');
      await run('finish', await upload('reference', webp, 'image/webp'));
      assert(await raw(ghost) === webp, 'ghost bytes');
      await run('clear_reference', await state());
      assert(!ghost, 'ghost not cleared');
      const zip = await run('export', await state());
      let bytes = '', reads = 0;
      do {
        const part = await run('read', { transfer: zip.transfer, offset: bytes.length });
        bytes += atob(part.data); reads++;
        assert(part.offset === bytes.length && part.done === (bytes.length === zip.size), 'download offsets');
      } while (bytes.length < zip.size);
      assert(reads > 1 && bytes.startsWith('PK'), 'multi-chunk ZIP');
      await run('unbind', { ...await state(), asset: 'test' });
      assert(!images.file('test'), 'unbind');
      const before = session;
      const incoming = data => upload('import', data, 'application/zip');
      await run('finish', await incoming('bad zip'), true);
      confirm = () => false;
      await run('finish', await incoming(bytes), true);
      confirm = () => {
        session.apply(session.revision, { type: 'replace_document', document: { ...newRig(), name: 'Changed' } });
        return true;
      };
      await run('finish', await incoming(bytes), true);
      assert(session === before && !opens, 'unexpected open');
      confirm = () => true;
      await run('finish', await incoming(bytes));
      assert(session !== before && opens === 1 && await raw(images.file('test')) === png, 'ZIP texture roundtrip');
      // Conversion routing: the committed WASM predates the command, so a fake
      // store records the exact edit while the bound artwork is decoded for real.
      const realSession = session;
      const plain = fakeSession(imageDocument('test'));
      session = plain;
      const plainState = await state();
      const converted = await run('convert', { ...plainState, slot: 'body', attachment: 'part' });
      assert(converted.revision === 1 && converted.vertices === 3 && converted.triangles === 1, 'convert summary');
      assert(!('coverage' in converted) && !('alpha' in converted) && !('pixels' in converted), 'pixels leaked');
      assert(applied.length === 1 && applied[0] === 1, 'convert refresh');
      assert(plain.applies.length === 1, 'convert apply count');
      const [{ base, command }] = plain.applies;
      assert(base === plainState.revision, 'convert base revision');
      assert(command.type === 'convert_image_attachment_to_mesh' && command.slot === 'body' && command.attachment === 'part', 'convert command shape');
      assert(command.alpha.width === 512 && command.alpha.height === 512 && command.alpha.coverage.length === 512 * 512, 'alpha shape');
      assert(command.alpha.coverage.every(value => typeof value === 'number' && value >= 0 && value <= 1), 'alpha range');
      assert(!('threshold' in command.alpha) && !('grid_step' in command.alpha), 'defaults omitted');
      await run('convert', { ...await state(), slot: 'body', attachment: 'part' }, true);
      assert(plain.applies.length === 1, 'converted an existing mesh');
      const optioned = fakeSession(imageDocument('test'));
      session = optioned;
      const optionState = await state();
      const stepped = await run('convert', { ...optionState, slot: 'body', attachment: 'part', threshold: 0.4, grid_step: 2 });
      assert(stepped.revision === 1, 'convert with options');
      assert(optioned.applies[0].base === optionState.revision, 'option base revision');
      assert(optioned.applies[0].command.alpha.threshold === 0.4 && optioned.applies[0].command.alpha.grid_step === 2, 'option passthrough');
      const invalid = fakeSession(imageDocument('test'));
      session = invalid;
      const listed = await state();
      for (const extra of [{ threshold: 2 }, { threshold: Number.NaN }, { grid_step: 0 }, { grid_step: 1.5 }, { grid_step: 65536 }, { path: '/x' }])
        await run('convert', { ...listed, slot: 'body', attachment: 'part', ...extra }, true);
      for (const target of [{ slot: 'body', attachment: 'missing' }, { slot: 'other', attachment: 'part' }, { slot: '../x', attachment: 'part' }])
        await run('convert', { ...listed, ...target }, true);
      assert(!invalid.applies.length, 'invalid convert applied');
      const oversized = fakeSession(imageDocument('big'));
      session = oversized;
      const oversizedState = await state();
      const payload = await run('convert', { ...oversizedState, slot: 'body', attachment: 'part' }, true);
      assert(payload.error.includes('1048576'), `payload cap: ${payload.error}`);
      assert(!oversized.applies.length, 'oversized coverage applied');
      session = fakeSession(imageDocument('test', { kind: 'rect', size: { x: 1, y: 1 } }));
      await run('convert', { ...await state(), slot: 'body', attachment: 'part' }, true);
      session = fakeSession(imageDocument('not-bound'));
      await run('convert', { ...await state(), slot: 'body', attachment: 'part' }, true);
      const staleImage = fakeSession(imageDocument('test'));
      session = staleImage;
      const staleConvert = await state();
      const decodeBitmap = window.createImageBitmap;
      window.createImageBitmap = async (...args) => { epoch++; return decodeBitmap(...args); };
      try { await run('convert', { ...staleConvert, slot: 'body', attachment: 'part' }, true); }
      finally { window.createImageBitmap = decodeBitmap; }
      assert(!staleImage.applies.length, 'stale image state applied');
      const staleRevision = fakeSession(imageDocument('test'));
      session = staleRevision;
      const staleListed = await state();
      staleRevision.bump();
      await run('convert', { ...staleListed, slot: 'body', attachment: 'part' }, true);
      assert(!staleRevision.applies.length, 'stale document revision applied');
      session = realSession;
      assert(applied.length === 2, 'unexpected convert refresh');
      const expiring = await upload('reference', webp, 'image/webp');
      Object.defineProperty(performance, 'now', { value: () => Number.MAX_SAFE_INTEGER, configurable: true });
      try { await run('finish', expiring, true); } finally { delete performance.now; }
      assert(!ghost, 'expired ghost');
      const pending = await upload('reference', webp, 'image/webp');
      bridge.close();
      await run('finish', pending, true);
      assert(!ghost && actions.every(a => seen.has(a)), 'cleanup or coverage');
      return { actions: seen.size, reads, zipBytes: bytes.length, opens, rejected };
    } finally { bridge.close(); images.dispose(); session.dispose(); }
  }, schema.properties.action.enum);
  console.log('assets bridge PASS', report);
} finally {
  try { await browser?.close(); } finally { await rm(outDir, { recursive: true, force: true }); }
}
