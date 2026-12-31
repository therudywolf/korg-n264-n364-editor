// Browser check of the built renderer, preload contract and standalone catalog.
// No Electron runtime or native addon. All privileged host actions are test doubles.
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const requireQA = createRequire(
  new URL('../node_modules/.cache/catalog-ui/check.cjs', import.meta.url),
);
const { chromium } = requireQA('playwright-core');
const output = path.resolve('node_modules/.cache/catalog-ui/screenshots');
await mkdir(output, { recursive: true });
const fixture = await build({
  stdin: {
    contents: `export * from './src/shared/sysexdb/synthetic.ts';
               export { parseAllData } from './src/shared/korg/allData.ts';
               export { inspectSyx } from './src/shared/sysexdb/inspect.ts';`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: 'esm',
});
const { catalogItems, generateSyx, parseAllData, inspectSyx } = await import(
  'data:text/javascript;base64,' + Buffer.from(fixture.outputFiles[0].contents).toString('base64')
);
const bytes = generateSyx(catalogItems.find((item) => item.title === 'Deep Meridian'));
const pair = generateSyx(catalogItems.find((item) => item.title === 'Polar Drift'));
const preload = await readFile('out/preload/index.js', 'utf8');
const assets = new Set((await readdir('out/renderer/assets')).map((file) => 'assets/' + file));
assets.add('index.html');
const browser = await chromium.launch({
  channel: process.env.CATALOG_BROWSER || 'chrome',
  headless: true,
  args: [
    '--disable-background-networking',
    '--disable-sync',
    '--no-first-run',
    '--disable-component-update',
    '--disable-extensions',
    '--disable-gpu',
  ],
});
const errors = [];
const options = { offline: true, serviceWorkers: 'block', viewport: { width: 1320, height: 820 } };
const watch = (page) => {
  page.setDefaultTimeout(5000);
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
};
try {
  const parent = await browser.newContext(options);
  // Fulfil only the local Vite assets in memory. No server, DNS or external requests.
  const origin = 'https://editor.invalid/';
  await parent.route('**/*', async (route) => {
    const url = route.request().url();
    const file = url.slice(origin.length);
    if (url.startsWith(origin) && assets.has(file)) {
      return route.fulfill({ path: path.join('out/renderer', file) });
    }
    errors.push(url);
    return route.abort();
  });
  const calls = [];
  const replies = [];
  let delayReview;
  let reviewReceived;
  let simulatePorts = false;
  let saved;
  let release;
  let nextResult;
  await parent.exposeFunction('invokeEditor', (channel, ...args) => {
    calls.push(channel);
    switch (channel) {
      case 'transfer:reply':
        replies.push(args[1]);
        if (args[1] === 'review' && delayReview) {
          reviewReceived();
          return delayReview;
        }
        return true;
      case 'midi:listPorts':
        if (!simulatePorts) return { available: false, disabled: true, inputs: [], outputs: [] };
        return {
          available: true,
          inputs: [{ index: 0, name: 'Test input' }],
          outputs: [{ index: 0, name: 'Test output' }],
        };
      case 'midi:openOutput':
      case 'midi:openInput':
      case 'midi:closeInput':
        return true;
      case 'file:openSyxMany':
        return [{ name: 'Synthetic.syx', bytes: Array.from(pair) }];
      case 'file:saveSyx':
        saved(Buffer.from(args[0]));
        return null;
      case 'catalog:openOffline':
        assert.equal(args.length, 0);
        if (nextResult) return nextResult;
        return new Promise((resolve) => {
          release = resolve;
        });
      default:
        errors.push(channel);
        return false;
    }
  });
  await parent.addInitScript({
    content:
      '(function(require){' +
      preload +
      '\n})(() => ({contextBridge:{ exposeInMainWorld:(name, api)=>window[name]=api },ipcRenderer:{invoke:window.invokeEditor,on(name,cb){window[name]=cb},removeListener(name){delete window[name]}}}));',
  });
  const editor = await parent.newPage();
  watch(editor);
  await editor.goto(origin + 'index.html');
  const button = (name) => editor.getByRole('button', { name, exact: true });
  const open = editor.locator('.offline-catalog');
  const status = editor.locator('footer').first();
  const unlocked = async () => editor.locator('.app:not([inert])').waitFor();
  await button('Import').click();
  const selected = editor.locator('.sel .pname');
  const first = editor.locator('.pname').first();
  await first.waitFor();
  // The legacy editor expands All-Data only on the assembled dump event.
  // Seed the editor through the mock before any catalog request.
  await editor.evaluate(
    (bytes) => window['midi:dump'](null, { bytes, func: 0x50, source: 'synthetic' }),
    Array.from(bytes),
  );
  await button('Export All-Data').waitFor();
  await first.dblclick();
  const original = await editor.locator('.inline-rename').inputValue();
  const edited = 'TestPad';
  await editor.locator('.inline-rename').fill(edited);
  await editor.keyboard.press('Enter');
  assert.equal(await selected.textContent(), edited);
  const snapshot = async () => {
    const bytes = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Missing All-Data export')), 5000);
      saved = (value) => {
        clearTimeout(timeout);
        resolve(value);
      };
    });
    await button('Export All-Data').click();
    return bytes;
  };
  const initial = await snapshot();
  const incoming = inspectSyx(pair).blocks[7];
  const offer = (id) =>
    editor.evaluate((payload) => window['transfer:offer'](null, payload), {
      id,
      title: 'Polar Drift',
      model: 'N264',
      fileId: 26401,
      patches: [{ kind: 'program', index: 7, raw: Array.from(incoming.raw) }],
    });
  assert.equal(initial.length, bytes.length);
  for (const width of [1080, 1320]) {
    await editor.setViewportSize({ width, height: 820 });
    assert(await open.isVisible());
    assert(await editor.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await editor.screenshot({ path: path.join(output, 'editor.png') });
  const live = editor.locator('.live-toggle');
  assert(await live.locator('input').isDisabled());
  assert(await editor.locator('.devicebar button.primary').isDisabled());
  // Verify a complete round trip in file-only mode, then challenge the same UI
  // with synthetic input and output states. No backend is involved.
  await open.click();
  await editor.locator('.app[inert]').waitFor();
  await editor.waitForFunction(() => document.activeElement?.tagName !== 'BUTTON');
  assert.deepEqual(calls.splice(0), [
    'midi:listPorts',
    'file:openSyxMany',
    'file:saveSyx',
    'catalog:openOffline',
  ]);
  release('closed');
  await unlocked();
  simulatePorts = true;
  await button('Refresh').click();
  await editor.locator('.devicebar select:enabled').first().waitFor();
  await button('Filter').click();
  const learn = editor.locator('.learn-btn').first();
  await learn.click();
  await open.click();
  assert.match(await status.textContent(), /cancel MIDI learn/);
  await learn.click();
  await live.click();
  await open.click();
  assert.match(await status.textContent(), /Live edit/);
  await offer('busy');
  assert.deepEqual(replies.splice(0), ['busy']);
  await live.click();
  const input = editor.locator('.devicebar select').first();
  await input.selectOption('0');
  await editor.getByText('Listening', { exact: true }).waitFor();
  await open.click();
  assert.match(await status.textContent(), /Receive off/);
  await input.selectOption('');
  await editor.locator('.devicebar .traffic').getByText('Receive off').waitFor();
  assert(!calls.includes('catalog:openOffline'));
  await editor.locator('.devicebar select').last().selectOption('0');
  await editor.locator('.devicebar button.primary:enabled').waitFor();
  const start = calls.length;
  for (let pass = 0; pass < 2; pass++) {
    await open.click();
    await editor.locator('.app[inert]').waitFor();
    assert.equal(calls.at(-1), 'catalog:openOffline');
    await editor.keyboard.press('Control+z');
    assert.equal(await selected.textContent(), edited);
    const child = await browser.newContext(options);
    const page = await child.newPage();
    watch(page);
    const local = pathToFileURL(path.resolve('out/catalog/index.html')).href;
    page.on('request', (req) => {
      if (req.url() !== local && !req.url().startsWith('blob:')) errors.push(req.url());
    });
    await page.goto(local);
    await page.getByRole('heading', { name: 'Polar Drift' }).waitFor();
    assert(await page.evaluate(() => !window.api && !window.opener && !window.require));
    assert.equal(await page.locator('nav .count').innerText(), '0');
    if (!pass) {
      const click = async (name) => page.getByRole('button', { name, exact: true }).click();
      await click('В библиотеку');
      await click('Импортировать');
      await page.locator('nav .count').filter({ hasText: '1' }).waitFor();
      await click('Korg N364');
      await page.getByRole('heading', { name: 'Violet Current' }).waitFor();
      await page.screenshot({ path: path.join(output, 'editor-catalog.png') });
    }
    await child.close();
    release('closed');
    await unlocked();
    assert.equal(await selected.textContent(), edited);
  }
  assert.deepEqual(calls.slice(start), ['catalog:openOffline', 'catalog:openOffline']);
  for (const [result, message] of [
    ['busy', /busy/],
    ['failed', /unavailable/],
  ]) {
    nextResult = result;
    await open.click();
    await status.filter({ hasText: message }).waitFor();
    await unlocked();
    assert.match(await status.textContent(), message);
  }
  assert((await snapshot()).equals(initial), 'Original All-Data changed');
  await editor.keyboard.press('Control+z');
  assert.equal(await selected.textContent(), original);
  await editor.keyboard.press('Control+y');
  assert.equal(await selected.textContent(), edited);
  assert((await snapshot()).equals(initial), 'Redo did not restore original edited bytes');
  // Hold the mock owner reply to exercise a change between capture and review.
  let ready;
  const reviewing = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Missing review request')), 5000);
    reviewReceived = () => {
      clearTimeout(timer);
      resolve();
    };
  });
  delayReview = new Promise((resolve) => {
    ready = resolve;
  });
  const pending = offer('old');
  await reviewing;
  await editor.keyboard.press('Control+z');
  assert.equal(await selected.textContent(), original);
  ready(true);
  await pending;
  delayReview = undefined;
  const dialog = editor.locator('dialog.transfer-dialog[open]');
  const accept = async () => {
    await dialog.locator('.transfer-consent').check();
    await dialog.locator('.transfer-confirm').click();
    await dialog.waitFor({ state: 'hidden' });
  };
  await accept();
  assert.deepEqual(replies.splice(0), ['review', 'commit', 'stale']);
  await editor.keyboard.press('Control+y');
  assert((await snapshot()).equals(initial), 'Stale proposal damaged history');
  await offer('current');
  await accept();
  assert.deepEqual(replies, ['review', 'commit', 1]);
  const changed = await snapshot();
  const before = parseAllData(new Uint8Array(initial));
  const after = parseAllData(new Uint8Array(changed));
  assert.deepEqual(after.globalRaw, before.globalRaw);
  assert.deepEqual(after.trailingRaw, before.trailingRaw);
  assert.deepEqual(after.combinations, before.combinations);
  for (const [i, patch] of after.programs.entries()) {
    assert.deepEqual(patch.raw, i === 7 ? incoming.raw : before.programs[i].raw);
  }
  await editor.keyboard.press('Control+z');
  assert((await snapshot()).equals(initial), 'Transfer Undo changed All-Data');
  await editor.keyboard.press('Control+y');
  assert((await snapshot()).equals(changed), 'Transfer Redo changed All-Data');
  console.log(
    'Transfer · Live blocked · stale proposal rejected · All-Data retained global, tail and 399 other slots',
  );
  assert(!calls.some((name) => /^midi:(send|paramChange)/.test(name)));
  assert.deepEqual(errors, []);
  console.log(
    'Offline Chrome · editor + isolated catalog · two sessions · busy + failure · Undo/Redo · ' +
      initial.length +
      ' matching All-Data bytes · no sends',
  );
} finally {
  await browser.close();
}
