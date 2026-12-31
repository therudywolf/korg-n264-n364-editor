// E1/E2/G1. Exercise the current React entry points and preload bridges in memory.
// No Electron, native port, server, screen capture, input driver or user profile.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const requireQA = createRequire(
  new URL('../node_modules/.cache/catalog-ui/check.cjs', import.meta.url),
);
const { chromium } = requireQA('playwright-core');
const failures = [];
const calls = [];
const outputs = ['send', 'sendQueue', 'sendAllData', 'paramChange'];
const sends = outputs.map((method) => 'midi:' + method);
const sent = () => calls.filter(({ channel }) => sends.includes(channel));
const seen = (channel) => calls.filter((entry) => entry.channel === channel);

async function bundle(options) {
  const result = await build({ bundle: true, write: false, metafile: true, ...options });
  for (const file of Object.keys(result.metafile.inputs)) {
    assert.doesNotMatch(file, /MidiService|@julusian|initTemplates/i);
  }
  return result.outputFiles[0].text;
}

const helpers = await bundle({
  stdin: {
    contents: [
      "export * from './src/shared/sysexdb/synthetic';",
      "export { SyntheticCatalog } from './src/main/sysexdb/catalog';",
      "export { validateSubmission } from './src/shared/sysexdb/transfer';",
      "export { pcgFixture } from './test/sysexdb/pcgFixture';",
    ].join('\n'),
    resolveDir: process.cwd(),
  },
  format: 'esm',
});
const { catalogItems, generateSyx, SyntheticCatalog, pcgFixture, validateSubmission } =
  await import('data:text/javascript;base64,' + Buffer.from(helpers).toString('base64'));
const fixture = (id) => Buffer.from(generateSyx(catalogItems.find((item) => item.id === id)));
const pair = fixture(26401);
const single = pair.subarray(0, 37_493);
assert.equal(single.at(-1), 0xf7);
assert.equal(pair[37_493], 0xf0);

const render = (entry) =>
  bundle({
    entryPoints: [entry],
    format: 'iife',
    jsx: 'automatic',
    loader: { '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"', __CATALOG_WORKER__: '""' },
    plugins: [
      {
        name: 'synthetic-only',
        setup(plugin) {
          plugin.onLoad({ filter: /[/\\]patchGen\.ts$/ }, () => ({
            contents:
              'export function initProgram(){throw Error("unexpected generator")} export {initProgram as initCombi, initProgram as randomizePatch}',
          }));
        },
      },
    ],
  });
const editorUI = await render('src/renderer/main.tsx');
const catalogUI = await render('src/renderer/sysexdb/App.tsx');
const preloads = {};
for (const name of ['index', 'catalog', 'document']) {
  preloads[name] = await bundle({
    entryPoints: ['src/preload/' + name + '.ts'],
    format: 'cjs',
    external: ['electron'],
  });
}

const browser = await chromium.launch({
  channel: process.env.CATALOG_BROWSER || 'chrome',
  headless: true,
  chromiumSandbox: true,
  args: [
    '--disable-background-networking',
    '--disable-sync',
    '--no-first-run',
    '--disable-component-update',
    '--disable-extensions',
    '--disable-gpu',
  ],
});

async function mount(name, invoke) {
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block' });
  page.setDefaultTimeout(4000);
  page.on('pageerror', (err) => failures.push(name + ': ' + err.message));
  page.on('console', (m) => {
    if (m.type() === 'error') failures.push(name + ': ' + m.text());
  });
  const origin = 'https://fixture.invalid/';
  await page.route('**/*', (route) => {
    if (route.request().url() === origin && route.request().isNavigationRequest()) {
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data:"><div id="root"></div>',
      });
    }
    failures.push('Unexpected request: ' + route.request().url());
    return route.abort();
  });
  await page.exposeFunction('invokeStub', (channel, ...args) => {
    calls.push({ channel, args });
    return invoke(channel, ...args);
  });
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  await page.goto(origin);
  await page.evaluate(() => {
    const schedule = window.setTimeout;
    const cancel = window.clearTimeout;
    const pending = new Map();
    window.delays = [];
    window.pending = () => Array.from(pending.values());
    window.setTimeout = (fn, ms, ...args) => {
      window.delays.push(ms);
      const id = schedule(() => {
        pending.delete(id);
        fn(...args);
      }, ms);
      pending.set(id, ms);
      return id;
    };
    window.clearTimeout = (id) => {
      pending.delete(id);
      cancel(id);
    };
    window.fakeElectron = {
      contextBridge: {
        exposeInMainWorld: (key, value) => {
          window[key] = value;
        },
      },
      ipcRenderer: {
        invoke: async (channel, ...args) => {
          const value = await window.invokeStub(channel, ...args);
          // Electron's structured clone preserves typed arrays. Restore them after JSON transport.
          if (channel === 'document:load') {
            for (const patch of [...value.programs, ...value.combinations]) {
              patch.raw = Uint8Array.from(patch.raw);
              patch.originalRaw = Uint8Array.from(patch.originalRaw);
            }
          }
          return value;
        },
        send: window.invokeStub,
        on(key, cb) {
          window[key] = cb;
        },
        removeListener(key) {
          delete window[key];
        },
      },
    };
  });
  await page.addScriptTag({
    content: '(function(require){' + preloads[name] + '\n})(()=>window.fakeElectron);',
  });
  // Count synchronous UI calls separately from the IPC calls received by the stub.
  if (name === 'index') {
    await page.evaluate((methods) => {
      window.outputCalls = [];
      for (const key of methods) {
        const original = window.api[key];
        window.api[key] = (...args) => {
          window.outputCalls.push(key);
          return original(...args);
        };
      }
    }, outputs);
  }
  await page.addScriptTag({ content: name === 'catalog' ? catalogUI : editorUI });
  return page;
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
const press = (target) =>
  target.evaluate((el) => {
    if (el.disabled || el.closest('[inert]')) throw Error('Disabled control: ' + el.textContent);
    el.click();
  });
const choose = (page, name) => press(button(page, name));
const status = (page, hasText) =>
  page.locator('footer.status [role="status"]').filter({ hasText }).waitFor();
const cutoff = (page) =>
  page
    .locator('.param-row')
    .filter({ hasText: 'OSC1 VDF Cutoff' })
    .first()
    .locator('input[type="number"]');
async function change(field, value) {
  await field.evaluate((el, next) => {
    if (el.disabled || el.closest('[inert]')) throw Error('Disabled field');
    const select = el instanceof HTMLSelectElement;
    const proto = select ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, next);
    el.dispatchEvent(new Event(select ? 'change' : 'input', { bubbles: true }));
  }, String(value));
  await field.filter({ visible: true }).waitFor();
  assert.equal(await field.inputValue(), String(value));
}
async function drain(page) {
  await page.clock.runFor(301_000);
  assert.deepEqual(await page.evaluate(() => window.pending()), []);
  assert.deepEqual(failures, []);
}
function unexpected(channel) {
  failures.push('Unexpected IPC: ' + channel);
  throw Error(failures.at(-1));
}
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

let inputFile;
let queue;
let catalog;
let transfer;
async function startEditor() {
  const page = await mount('index', (channel, arg, reply) => {
    switch (channel) {
      case 'midi:listPorts':
        return {
          available: true,
          inputs: [{ index: 0, name: 'Stub in' }],
          outputs: [{ index: 0, name: 'Stub out' }],
        };
      case 'midi:openOutput':
      case 'midi:openInput':
      case 'midi:closeInput':
      case 'midi:send':
      case 'midi:paramChange':
      case 'midi:sendAllData':
        return true;
      case 'midi:sendQueue':
        return queue?.promise ?? true;
      case 'file:openSyxMany':
        return [inputFile];
      case 'file:saveSyx':
      case 'file:saveBytes':
      case 'file:exportPcg':
        return 'memory/' + reply;
      case 'catalog:openOffline':
        return catalog?.promise ?? unexpected(channel);
      case 'transfer:reply':
        if (arg !== 'synthetic-offer') return unexpected(channel);
        if (reply !== 'review' && reply !== 'commit') transfer.resolve(reply);
        return true;
      default:
        return unexpected(channel);
    }
  });
  await page.locator('.devicebar select:enabled').first().waitFor();
  await change(page.locator('.devicebar select').nth(1), 0);
  await page
    .locator('.devicebar select option:checked')
    .filter({ hasText: 'Stub out' })
    .waitFor({ state: 'attached' });
  return page;
}
async function load(page, name, bytes, expected) {
  inputFile = { name, bytes: Array.from(bytes) };
  await choose(page, 'Import');
  await status(page, expected);
  await press(page.locator('.patchlist li').first());
  await choose(page, 'Filter');
}
async function save(page, label = 'Export Library', channel = 'file:saveSyx') {
  const before = seen(channel).length;
  await choose(page, label);
  await status(page, 'memory/');
  assert.equal(seen(channel).length, before + 1);
  return Buffer.from(seen(channel).at(-1).args[0]);
}
function same(actual, expected, label) {
  assert.equal(actual.length, expected.length, label + ' size');
  const diff = actual.findIndex((byte, i) => byte !== expected[i]);
  assert.equal(diff, -1, label + ' first different byte ' + diff);
}

async function files(page) {
  await load(page, 'Program.syx', single, '1 dump(s)');
  same(await save(page), single, 'SYX');
  const exl = await save(page, 'Export .EXL', 'file:saveBytes');
  const header = Buffer.alloc(18);
  header.write('KORG5');
  header.writeUInt16LE(single.length, 15);
  same(exl, Buffer.concat([header, single]), 'EXL header and payload');
  await change(cutoff(page), 17);
  assert.ok(!(await save(page)).equals(single));
  await load(page, 'Program.EXL', exl, '1 dump(s)');
  same(await save(page), single, 'EXL reload over edited program');
  const original = Buffer.from(pcgFixture().bytes);
  await load(page, 'Library.PCG', original, 'Loaded PCG');
  const pcg = () => save(page, 'Export .PCG', 'file:exportPcg');
  same(await pcg(), original, 'PCG');
  const changed = Buffer.from(original);
  changed[20_376 + 50] = 37; // Program A00, OSC1 cutoff. All other bytes must survive.
  await change(cutoff(page), 37);
  same(await pcg(), changed, 'PCG edit');
  await choose(page, 'Undo');
  same(await pcg(), original, 'PCG Undo');
  await choose(page, 'Redo');
  same(await pcg(), changed, 'PCG Redo');
  await load(page, 'Pair.syx', pair, '2 dump(s)');
  same(await save(page), pair, 'paired SYX');
  const count = seen('file:saveBytes').length;
  await choose(page, 'Export .EXL');
  await status(page, 'Too large for .EXL');
  assert.equal(seen('file:saveBytes').length, count);
  await drain(page);
  assert.equal(sent().length, 0);
  console.log(
    'PASS G1 files: SYX 37493/68586, EXL 37511 + overflow refused, PCG 69416 edit/Undo/Redo',
  );
}

async function busy(page) {
  const open = page.locator('.offline-catalog');
  const live = page.locator('.live-toggle input');
  const receive = page.locator('.devicebar select').first();
  const blocked = async (reason) => {
    await press(open);
    await status(page, reason);
    assert.equal(seen('catalog:openOffline').length, 0);
  };
  queue = deferred();
  await choose(page, 'Send to N364');
  await page.locator('.offline-catalog:disabled').waitFor();
  await open.evaluate((el) => el.click());
  assert.equal(seen('catalog:openOffline').length, 0);
  const items = seen('midi:sendQueue')[0].args[0];
  assert.deepEqual(
    items.map((item) => item.delayMs),
    [160, 160],
  );
  same(Buffer.concat(items.map((item) => Buffer.from(item.bytes))), pair, 'manual queue');
  queue.resolve(true);
  await status(page, 'Sent 2 dump(s)');
  queue = null;
  await change(receive, 0);
  await status(page, 'Listening on Stub in');
  await blocked('Select Receive off');
  assert.equal(await receive.inputValue(), '0');

  const learn = page.locator('.param-row:not(:has(.live-badge)) .learn-btn').first();
  await press(learn);
  await blocked('Finish or cancel MIDI learn');
  await page.evaluate(() =>
    window['midi:message'](null, {
      bytes: [0xf0, 0x42, 0x30, 0x35, 0x41, 77, 0, 1, 0, 0xf7],
      deltaTime: 0,
    }),
  );
  await change(receive, '');
  await status(page, 'Receive off');
  await page.clock.runFor(2499);
  await blocked('Finish or cancel MIDI learn');
  await page.clock.runFor(1);
  await page.locator('[aria-label="live parameter 77"]').waitFor();
  assert.equal(seen('midi:closeInput').length, 1);

  await press(live);
  await blocked('Turn off Live edit');
  assert.equal(await live.isChecked(), true);
  assert.deepEqual(seen('midi:send')[0].args[0], [0xf0, 0x42, 0x30, 0x35, 0x4e, 3, 0, 0xf7]);
  await change(cutoff(page), 32);
  await page.clock.runFor(40);
  await change(cutoff(page), 47);
  await press(live);
  assert.equal(await live.isChecked(), false);
  assert.deepEqual(await page.evaluate(() => window.pending()), [80]);
  await page.clock.runFor(40); // Old deadline after a second edit.
  await blocked('Wait for the current send');
  await page.clock.runFor(39);
  await blocked('Wait for the current send');
  assert.equal(seen('midi:paramChange').length, 0);
  await page.clock.runFor(1);
  assert.deepEqual(
    seen('midi:paramChange').map(({ args }) => args[0].bytes),
    [[0xf0, 0x42, 0x30, 0x35, 0x41, 25, 0, 47, 0, 0xf7]],
  );
  assert.deepEqual(
    sent().map((entry) => entry.channel),
    ['midi:sendQueue', 'midi:send', 'midi:paramChange'],
  );
  assert.deepEqual(await page.evaluate(() => window.outputCalls), [
    'sendQueue',
    'send',
    'paramChange',
  ]);
  assert.deepEqual(await page.evaluate(() => window.pending()), []);
  console.log(
    'PASS E1: queue, receive, learn 2499/2500 ms, Live, re-edit, 79 ms blocked, 80 ms one original edit',
  );
}

async function offline(editor) {
  const snapshot = await save(editor);
  assert.equal(await cutoff(editor).inputValue(), '47');
  const start = sent().length;
  const before = await editor.evaluate(() => window.delays.length);
  const open = editor.locator('.offline-catalog');
  const present = async () => {
    catalog = deferred();
    await press(open);
    await editor.locator('.app[inert]').waitFor();
  };
  const finish = async (result) => {
    catalog.resolve(result);
    await editor.locator('.app:not([inert])').waitFor();
    catalog = null;
  };
  await present();
  assert.equal(seen('catalog:openOffline').length, 1);
  let seed;
  const host = new SyntheticCatalog(async (data) => {
    seed = data;
  });
  const preview = await mount('catalog', async (channel, request) => {
    if (channel !== 'catalog:dispatch') return unexpected(channel);
    return { serial: request.serial, view: await host.dispatch(request.command) };
  });
  const title = (hasText) => preview.locator('h1').filter({ hasText }).waitFor();
  await title('Polar Drift');
  assert.equal(await preview.evaluate(() => typeof window.api), 'undefined');
  await choose(preview, 'Korg N364');
  await title('Violet Current');
  await choose(preview, 'Korg N264');
  await title('Polar Drift');
  await press(preview.locator('.sections button').nth(1));
  await choose(preview, 'Банк B');
  assert.equal(await preview.locator('.patch-list li').count(), 100);
  assert.match(await preview.locator('.patch-list li').first().textContent(), /^B00/);
  await choose(preview, 'В библиотеку');
  await choose(preview, 'Отмена');
  assert.deepEqual(
    seen('catalog:dispatch').map((call) => call.args[0].command.action),
    ['browse', 'browse', 'browse'],
  );
  await choose(preview, 'В библиотеку');
  await choose(preview, 'Импортировать');
  await choose(preview, 'В библиотеке');
  await preview.getByText('Моя библиотека', { exact: true }).waitFor();
  await title('Polar Drift');
  await choose(preview, 'Открыть в редакторе');
  await choose(preview, 'Открыть документ');
  await preview.getByText('Документ открыт в отдельном окне редактора.').waitFor();
  assert.equal(seed.fileId, 26401);
  const doc = await mount('document', async (channel, patches) => {
    if (channel === 'document:load') {
      return JSON.parse(
        JSON.stringify(seed, (_, v) => (v instanceof Uint8Array ? Array.from(v) : v)),
      );
    }
    if (channel === 'document:ready') return;
    if (channel !== 'document:review') return unexpected(channel);
    transfer = deferred();
    await editor.evaluate((offer) => window['transfer:offer'](null, offer), {
      id: 'synthetic-offer',
      fileId: seed.fileId,
      model: seed.model,
      title: seed.title,
      ...validateSubmission(patches, seed),
    });
    return transfer.promise;
  });
  await choose(doc, 'Combis 200');
  await choose(doc, 'Programs 200');
  assert.equal(await doc.evaluate(() => typeof window.api), 'undefined');
  assert.equal(await doc.locator('.devicebar,.learn-btn,.live-toggle').count(), 0);
  await choose(doc, 'Filter');
  await change(cutoff(doc), 61);
  await choose(doc, 'Undo');
  assert.equal(await cutoff(doc).inputValue(), '0');
  await choose(doc, 'Redo');
  assert.equal(await cutoff(doc).inputValue(), '61');
  await press(doc.locator('.patch-mark').first());
  await choose(doc, 'Review transfer 1');
  await editor.locator('dialog.transfer-dialog[open]').waitFor();
  assert.equal(seen('document:review')[0].args[0][0].raw[50], 61);
  assert.equal(seed.programs[0].raw[50], 0);
  // A modal dialog escapes an inert ancestor, matching the destination's normal review.
  await editor.locator('dialog[open] .transfer-cancel:enabled').evaluate((el) => el.click());
  await status(doc, 'Transfer cancelled');
  assert.deepEqual(
    seen('transfer:reply').map((call) => call.args[1]),
    ['review', 'cancelled'],
  );
  assert.equal(await doc.locator('.patch-mark').first().isChecked(), true);
  await drain(preview);
  assert.equal(await preview.evaluate(() => window.delays.includes(80)), false);
  await preview.close();
  host.dispose();
  await finish('closed');
  await drain(editor);
  same(await save(editor), snapshot, 'library after cancellation');

  // A ready document survives the catalog. Review against an unlocked editor
  // with the same simulated output selected, then undo the approved replacement.
  await choose(doc, 'Review transfer 1');
  await editor.locator('dialog[open] .transfer-confirm:disabled').waitFor();
  await press(editor.locator('dialog[open] .transfer-consent'));
  await press(editor.locator('dialog[open] .transfer-confirm:enabled'));
  await status(doc, 'Copied 1 of 1');
  assert.deepEqual(
    seen('transfer:reply').map((call) => call.args[1]),
    ['review', 'cancelled', 'review', 'commit', 1],
  );
  assert.equal(await cutoff(editor).inputValue(), '61');
  const applied = await save(editor);
  assert.ok(!applied.equals(snapshot));
  await choose(editor, 'Undo');
  same(await save(editor), snapshot, 'transfer Undo');
  await choose(editor, 'Redo');
  same(await save(editor), applied, 'transfer Redo');
  await choose(editor, 'Undo');
  await drain(doc);
  assert.equal(await doc.evaluate(() => window.delays.includes(80)), false);
  await present();
  await finish('failed'); // Real main crash handling is exercised in catalogWindow.test.ts.
  await status(editor, 'Offline catalog unavailable');
  await drain(editor);
  same(await save(editor), snapshot, 'library after renderer failure');
  await linkedPcg(editor, doc, seed);
  await drain(doc);
  await drain(editor);
  await doc.close();
  assert.equal(seen('catalog:openOffline').length, 2);
  assert.equal(await editor.locator('.devicebar select').nth(1).inputValue(), '0');
  assert.deepEqual(await editor.evaluate((i) => window.delays.slice(i), before), []);
  assert.deepEqual(await editor.evaluate((i) => window.outputCalls.slice(i), start), []);
  assert.deepEqual(
    sent()
      .slice(start)
      .map((entry) => entry.channel),
    [],
  );
  console.log(
    'PASS E2: models, preview, edit, cancel, close, transfer, Undo/Redo, crash, timers drained, no output',
  );
}

// A full destination needs two manual choices. Compare the entire PCG, including
// the two name directories and the opaque Global and Drum blocks.
async function linkedPcg(editor, doc, seed) {
  const original = Buffer.from(pcgFixture().bytes);
  await load(editor, 'Linked.PCG', original, 'Loaded PCG');
  const savePcg = () => save(editor, 'Export .PCG', 'file:exportPcg');
  same(await savePcg(), original, 'Linked PCG baseline');
  await choose(doc, 'Combis 200');
  await press(doc.locator('[data-patch-key="combination:6"]'));
  await choose(doc, 'Review transfer 1');
  const dialog = editor.locator('dialog.transfer-dialog[open]');
  await dialog.waitFor();
  await choose(dialog, 'Include linked Programs');
  assert.equal(await dialog.locator('.transfer-error').filter({ hasText: 'No free' }).count(), 2);
  const apply = dialog.locator('.transfer-confirm');
  assert(await apply.isDisabled());
  const dest = dialog.locator('.transfer-target');
  await change(dest.nth(0), 'A04');
  await change(dest.nth(1), 'A00');
  const consent = dialog.locator('.transfer-consent');
  assert.match(await dialog.locator('.program-impact summary').innerText(), /199 other Combis/);
  assert(await apply.isDisabled());
  await press(consent);
  assert(await apply.isEnabled());
  await change(dest.nth(1), 'B99');
  assert(await apply.isDisabled());
  assert.equal(await consent.isChecked(), false);
  assert.equal(await dialog.locator('.program-impact').count(), 0);
  assert.match(await dialog.locator('.link-summary').innerText(), /8 timbres remapped/);
  await press(consent);
  await press(apply);
  await status(doc, 'Copied 2 patches');

  const expected = Buffer.from(original);
  const prg = Buffer.from(seed.programs[0].raw);
  prg[50] = 61; // Unsaved edit from E2, intentionally different from the seed.
  const combo = Buffer.from(seed.combinations[6].raw);
  for (let t = 0; t < 8; t++) combo[40 + t * 12] = 199;
  prg.copy(expected, 53016 + 99 * 164);
  prg.copy(expected, 2088 + 199 * 10, 0, 10);
  combo.copy(expected, 6776 + 4 * 136);
  combo.copy(expected, 88 + 4 * 10, 0, 10);
  same(await savePcg(), expected, 'Linked PCG copy');
  await choose(editor, 'Undo');
  same(await savePcg(), original, 'Linked PCG Undo');
  await choose(editor, 'Redo');
  same(await savePcg(), expected, 'Linked PCG Redo');
  await choose(editor, 'Undo');
  same(await savePcg(), original, 'Linked PCG original');
  assert.equal(seed.programs[0].raw[50], 0);
  assert.equal(seed.combinations[6].raw[40], 0);
  console.log(
    'PASS linked PCG · full banks, 199 affected Combis, consent reset, A04 + B99, 69,416 bytes, Undo/Redo',
  );
}

async function manual(page) {
  const start = sent().length;
  const all = fixture(26404);
  all[2] = 0x30; // The editor emits on the default channel.
  await page.evaluate(
    (bytes) => window['midi:dump'](null, { bytes, func: 0x50, source: 'stub' }),
    Array.from(all),
  );
  await status(page, 'Received ALL_DATA');
  same(await save(page, 'Export All-Data'), all, 'All-Data export');
  await choose(page, 'Send All-Data');
  await status(page, 'Sent All-Data dump');
  const items = seen('midi:sendQueue').at(-1).args[0];
  assert.equal(items.length, 1);
  assert.equal(items[0].delayMs, 160);
  same(Buffer.from(items[0].bytes), all, 'manual All-Data');
  assert.equal(
    await page.evaluate((bytes) => window.api.sendAllData(bytes), Array.from(all)),
    true,
  );
  same(Buffer.from(seen('midi:sendAllData').at(-1).args[0]), all, 'preload All-Data');
  await drain(page);
  assert.deepEqual(await page.evaluate((i) => window.outputCalls.slice(i), start), [
    'sendQueue',
    'sendAllData',
  ]);
  assert.deepEqual(
    sent()
      .slice(start)
      .map((entry) => entry.channel),
    ['midi:sendQueue', 'midi:sendAllData'],
  );
  console.log(
    'PASS G1 manual controls: queued banks, mode, parameter and 74764-byte All-Data via stub only',
  );
}

try {
  const editor = await startEditor();
  await files(editor);
  await busy(editor);
  await offline(editor);
  await manual(editor);
  assert.deepEqual(failures, []);
} catch (error) {
  if (failures.length) console.error(failures);
  throw error;
} finally {
  await browser.close();
}
