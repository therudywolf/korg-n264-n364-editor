// Run both modes of the built editor with window doubles and headless offline DOMs.
// The main, IPC, preload, React, validation and document handoff code is the actual build.
// No native Electron, MIDI, screenshots, system input, real dialogs or external traffic.
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [mode, folder, pin, ...extra] = process.argv.slice(2);
const packaged = mode === '--packaged';
const inputs = new Map();
if (packaged) {
  assert.equal(extra.length, 0);
  const project = JSON.parse(await readFile('package.json', 'utf8'));
  assert.equal(path.basename(folder), `Korg-N264-N364-Editor-${project.version}-offline-win-x64`);
  assert.match(pin ?? '', /^[a-f0-9]{64}$/);
  const manifest = await readFile(path.resolve(folder, 'SHA256SUMS.txt'), 'utf8');
  assert.equal(createHash('sha256').update(manifest).digest('hex'), pin);
  for (const line of manifest.trimEnd().split('\n')) {
    if (!line.slice(66).startsWith('resources/app/out/')) continue;
    const name = line.slice(66 + 'resources/app/out/'.length);
    assert(!inputs.has(name));
    inputs.set(name, line.slice(0, 64));
  }
  assert.equal(inputs.size, 10);
} else assert.equal(mode, undefined);
const root = packaged ? path.resolve(folder, 'resources/app/out') : path.resolve('out');
const seen = new Set();
async function readAsset(file) {
  const relative = path.relative(root, file).replaceAll('\\', '/');
  assert(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
  const contents = await readFile(file);
  if (packaged)
    assert.equal(
      createHash('sha256').update(contents).digest('hex'),
      inputs.get(relative),
      relative,
    );
  seen.add(relative);
  return contents.toString('utf8');
}
const requireQA = createRequire(path.resolve('node_modules/.cache/catalog-ui/check.cjs'));
const { chromium } = requireQA('playwright-core');
const browser = await chromium.launch({
  channel: process.env.CATALOG_BROWSER || 'chrome',
  headless: true,
  chromiumSandbox: true,
  args: [
    '--disable-background-networking',
    '--disable-sync',
    '--disable-component-update',
    '--disable-extensions',
    '--disable-gpu',
    '--no-first-run',
  ],
});
const errors = [];
const windows = [];
const created = new EventEmitter();
const flags = new Set();
const calls = [];
const app = Object.assign(new EventEmitter(), {
  isPackaged: packaged,
  commandLine: { hasSwitch: (key) => flags.has(key), appendSwitch: (key) => flags.add(key) },
  whenReady: async () => {},
  quit: () => {
    errors.push('Unexpected quit');
  },
});

class WindowStub extends EventEmitter {
  id = windows.length + 1;
  destroyed = false;
  visible = false;
  constructor(options) {
    super();
    this.options = options;
    const ipc = Object.assign(new EventEmitter(), {
      handle: (key, handler) => ipc.on(key, handler),
    });
    this.webContents = Object.assign(new EventEmitter(), {
      ipc,
      mainFrame: {},
      setWindowOpenHandler() {},
      getURL: () => pathToFileURL(this.file).href,
      isDestroyed: () => this.destroyed,
      send: (channel, offer) => {
        assert.equal(channel, 'transfer:offer');
        void this.page
          .evaluate((value) => window['transfer:offer'](null, value), offer)
          .catch((error) => errors.push(error.message));
      },
    });
    windows.push(this);
  }
  setMenu() {}
  focus() {}
  isMinimized() {
    return false;
  }
  show() {
    this.visible = true;
  }
  isDestroyed() {
    return this.destroyed;
  }
  isVisible() {
    return this.visible && !this.destroyed;
  }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('closed');
  }
  async loadFile(file) {
    try {
      this.file = file;
      const { sandbox, contextIsolation, nodeIntegration, webSecurity, session, preload } =
        this.options.webPreferences;
      assert.deepEqual(
        [sandbox, contextIsolation, nodeIntegration, webSecurity],
        [true, true, false, true],
      );
      const allowed = new Set(['catalog/index.html', 'renderer/index.html', 'service/index.html']);
      assert(allowed.has(path.relative(root, file).replaceAll('\\', '/')));
      assert(
        ['document.js', 'catalog.js', 'index.js', 'service.js'].includes(path.basename(preload)),
      );
      const local = session ?? defaultSession;
      if (local.check) {
        local.check({ url: 'https://blocked.invalid/', resourceType: 'xhr' }, ({ cancel }) =>
          assert.equal(cancel, true),
        );
        local.check({ url: pathToFileURL(file).href, resourceType: 'mainFrame' }, ({ cancel }) =>
          assert.equal(cancel, false),
        );
      }
      const html = await readAsset(file);
      const code = await readAsset(preload);
      const args = this.options.webPreferences.additionalArguments ?? [];
      assert(!/access_token|refresh_token|device_code|local-synthetic-client/.test(code + html));
      const page = (this.page = await browser.newPage({
        offline: true,
        serviceWorkers: 'block',
        viewport: { width: 1160, height: 800 },
      }));
      page.setDefaultTimeout(5000);
      page.on('pageerror', (err) => errors.push(err.message));
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text().slice(0, 160));
      });
      const origin = 'https://local.invalid/';
      await page.route('**/*', async (route) => {
        if (route.request().url() === origin && route.request().isNavigationRequest()) {
          return route.fulfill({ contentType: 'text/html', body: html });
        }
        const url = route.request().url();
        const asset = url.startsWith(origin) ? url.slice(origin.length) : '';
        if (/^assets\/index-[\w-]+\.(js|css)$/.test(asset) && html.includes('"./' + asset + '"')) {
          const resource = path.resolve(path.dirname(file), asset);
          local.check?.(
            { url: pathToFileURL(resource).href, resourceType: route.request().resourceType() },
            ({ cancel }) => assert.equal(cancel, false),
          );
          return route.fulfill({
            contentType: asset.endsWith('.js') ? 'application/javascript' : 'text/css',
            body: await readAsset(resource),
          });
        }
        errors.push('Unexpected request');
        return route.abort();
      });
      const sender = this.webContents;
      await page.exposeFunction('invokeStub', async (key, ...args) => {
        calls.push(key);
        const handler = sender.ipc.listeners(key)[0];
        if (
          !handler ||
          key.startsWith('file:') ||
          (key.startsWith('midi:') && key !== 'midi:listPorts')
        ) {
          errors.push('Unexpected channel ' + key);
          throw Error('Disallowed test operation');
        }
        const result = await handler({ sender, senderFrame: sender.mainFrame }, ...args);
        if (key === 'catalog:service') {
          assert(
            !/access_token|refresh_token|device_code|local-synthetic-client|Bearer|"raw"|"bytes"/.test(
              JSON.stringify(result),
            ),
          );
        }
        return key === 'document:load'
          ? JSON.parse(
              JSON.stringify(result, (_, value) =>
                value instanceof Uint8Array ? Array.from(value) : value,
              ),
            )
          : result;
      });
      await page.addInitScript({
        content:
          '(function(require,process){' +
          code +
          '\n})(()=>({contextBridge:{exposeInMainWorld:(name,value)=>window[name]=value},' +
          'ipcRenderer:{on:(n,cb)=>window[n]=cb,removeListener:n=>delete window[n],send:window.invokeStub,' +
          'invoke:async(key,...args)=>{const value=await window.invokeStub(key,...args);' +
          'if(key==="document:load")for(const p of [...value.programs,...value.combinations]){' +
          'p.raw=Uint8Array.from(p.raw);p.originalRaw=Uint8Array.from(p.originalRaw)}return value}}}),{argv:' +
          JSON.stringify(args) +
          '});',
      });
      await page.goto(origin);
      this.emit('ready-to-show');
      created.emit('loaded', this);
    } catch (error) {
      errors.push(error.message);
      created.emit('error', error);
      throw error;
    }
  }
}

const partitionStub = () => {
  const partition = Object.assign(new EventEmitter(), {
    setPermissionCheckHandler() {},
    setPermissionRequestHandler() {},
    clearData: async () => {},
    webRequest: {
      onBeforeRequest(fn) {
        partition.check = fn;
      },
    },
  });
  return partition;
};
const defaultSession = partitionStub();
const session = {
  defaultSession,
  fromPartition: (key, options) => {
    assert(!key.startsWith('persist:'));
    assert.equal(options.cache, false);
    return partitionStub();
  },
};
const nextWindow = () =>
  once(created, 'loaded', { signal: AbortSignal.timeout(8000) }).then(([win]) => win);
const press = (locator) =>
  locator.evaluate((el) => {
    if (el.disabled || el.closest('[inert]')) throw Error('Control unavailable');
    el.click();
  });
const choose = (page, name) => press(page.getByRole('button', { name, exact: true }));
const has = (page, text) => page.getByText(text, { exact: false }).first().waitFor();
const emptyStorage = async (page) => {
  const state = await page.evaluate(async () => [
    localStorage.length,
    sessionStorage.length,
    (await indexedDB.databases()).length,
    (await caches.keys()).length,
    document.cookie.length,
  ]);
  assert.deepEqual(state, [0, 0, 0, 0, 0]);
};
const entry = async (page, id) => {
  await press(page.locator('.entry').filter({ hasText: '#' + id }));
  await page
    .locator('.hero small')
    .filter({ hasText: '#' + id })
    .waitFor();
};
const loadMain = async (args) => {
  const js = await readAsset(path.join(root, 'main/index.js'));
  app.removeAllListeners();
  flags.clear();
  if (packaged) assert(!/@julusian|new MidiService|\.openExternal\(/.test(js));
  const limited = (key) => {
    if (key === 'electron') return { app, BrowserWindow: WindowStub, session };
    if (key === 'node:fs/promises') return Object.freeze({});
    if (['node:crypto', 'node:path', 'node:url', 'node:timers/promises'].includes(key))
      return requireQA(key);
    errors.push('Unexpected dependency: ' + key);
    throw Error('Unexpected dependency');
  };
  const editor = nextWindow();
  new Function('require', '__dirname', 'module', 'exports', 'process', 'fetch', js)(
    limited,
    path.join(root, 'main'),
    { exports: {} },
    {},
    { argv: ['electron', ...args], env: {}, platform: 'win32' },
    () => {
      errors.push('Unexpected network request');
      throw Error('Network disabled');
    },
  );
  return (await editor).page;
};

// Operate only on isolated in-memory DOMs. The app supplies the real preloads,
// main broker and document editing code. No screenshots or native input.
async function linkedTransfer(editor, doc) {
  const change = async (control, value) => {
    await control.evaluate((element, next) => {
      if (element.disabled || element.closest('[inert]')) throw Error('Disabled control');
      const select = element instanceof HTMLSelectElement;
      const proto = select ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(element, next);
      element.dispatchEvent(new Event(select ? 'change' : 'input', { bubbles: true }));
    }, String(value));
    assert.equal(await control.inputValue(), String(value));
  };
  const selects = (page) =>
    page
      .locator('.param-row')
      .filter({ hasText: /Timbre \d Program/ })
      .locator('select');
  const numbers = (page) =>
    selects(page).evaluateAll((controls) => controls.map((el) => Number(el.value)));
  const mark = doc.locator('[data-patch-key="combination:2"]');
  const review = editor.locator('dialog.transfer-dialog[open]');
  const target = (i) => review.locator('[data-program="' + i + '"]');
  const confirm = review.locator('.transfer-confirm');
  const consent = review.locator('.transfer-consent');
  const actions = async () => {
    await choose(doc, 'Review transfer 1');
    await review.waitFor();
    assert.equal(await review.locator('.transfer-row').count(), 1);
    await has(review, '3 missing or different');
    await choose(review, 'Include linked Programs');
    await has(review, '1 reused');
    assert.equal(await review.locator('.linked-badge').count(), 3);
    assert.deepEqual(
      await review.locator('.transfer-target').evaluateAll((els) => els.map((el) => el.value)),
      ['A00', 'A01', 'A00', 'A02'],
    );
  };

  await choose(doc, 'Combis 200');
  await press(doc.locator('.patchlist .pname').nth(2));
  await choose(doc, 'Timbres');
  assert.equal(await selects(doc).count(), 8);
  await change(selects(doc).nth(0), 7);
  await change(selects(doc).nth(2), 199);
  const original = [7, 0, 199, 0, 0, 0, 0, 0];
  assert.deepEqual(await numbers(doc), original);
  await press(mark);
  await actions();
  for (const [width, height] of [
    [1080, 640],
    [800, 570],
    [1320, 720],
  ]) {
    await editor.setViewportSize({ width, height });
    assert(
      await review.evaluate((dialog) => {
        const area = dialog.getBoundingClientRect();
        const list = dialog.querySelector('.transfer-list');
        const footer = dialog.querySelector('footer').getBoundingClientRect();
        return (
          area.left >= 0 &&
          area.right <= innerWidth &&
          area.top >= 0 &&
          footer.bottom <= innerHeight &&
          dialog.scrollWidth <= dialog.clientWidth + 1 &&
          list.scrollWidth <= list.clientWidth + 1 &&
          list.clientHeight >= 120 &&
          dialog.scrollHeight <= dialog.clientHeight + 1
        );
      }),
      'Transfer review overflow at ' + width,
    );
  }
  await press(review.locator('.link-route').first());
  assert.equal(await target(7).evaluate((el) => el === document.activeElement), true);
  await change(target(0), 'A00');
  // Both colliding slots and the gap left before A02 must be resolved.
  const problems = review.locator('.transfer-error');
  assert.equal(await problems.filter({ hasText: 'Multiple patches' }).count(), 2);
  assert.equal(await problems.filter({ hasText: 'gaps' }).count(), 1);
  assert(await confirm.isDisabled());
  await change(target(7), 'A01');
  assert(await confirm.isDisabled());
  await press(consent);
  assert(await confirm.isEnabled());
  await change(target(7), 'A02');
  assert(await confirm.isDisabled());
  await change(target(199), 'A01');
  assert.equal(await consent.isChecked(), false);
  await press(consent);
  await choose(review, 'Keep numbers');
  await choose(review, 'Include linked Programs');
  assert.equal(await consent.count(), 0);
  await choose(review, 'Cancel');
  await has(doc, 'Transfer cancelled');
  assert(await mark.isChecked());
  await has(editor, 'Programs 1');
  await has(editor, 'Combis 0');

  await actions();
  await change(target(0), 'A02');
  await change(target(199), 'A01');
  await has(review, '8 timbres remapped');
  await press(review.locator('.transfer-details').first());
  await has(review.locator('.transfer-diff'), 'Timbre 1 Program');
  await choose(review, 'Add 3');
  await has(doc, 'Copied 3 patches');
  assert.equal(await mark.isChecked(), false);
  assert.deepEqual(await numbers(doc), original);
  await has(editor, 'Programs 3');
  await choose(editor, 'Combis 1');
  await press(editor.locator('.patchlist .pname').first());
  await choose(editor, 'Timbres');
  const remapped = [0, 2, 1, 2, 2, 2, 2, 2];
  assert.deepEqual(await numbers(editor), remapped);
  await choose(editor, 'Undo');
  await has(editor, 'Programs 1');
  await has(editor, 'Combis 0');
  await choose(editor, 'Redo');
  await has(editor, 'Programs 3');
  await has(editor, 'Combis 1');
  await choose(editor, 'Timbres');
  assert.deepEqual(await numbers(editor), remapped);
  assert.deepEqual(await numbers(doc), original);
  console.log(
    'PASS linked transfer · 3 Programs, exact reuse, choice, conflict, cancel, 8 remapped timbres, Undo/Redo, 3 sizes',
  );
}

try {
  const regular = await loadMain(['--no-midi']);
  await has(regular, 'File mode · MIDI disabled');
  assert.equal(await regular.locator('.service-catalog').count(), 0);
  assert.equal(await regular.evaluate(() => typeof window.api.openServiceMock), 'undefined');
  assert.equal(windows[0].webContents.ipc.listenerCount('catalog:openServiceMock'), 0);
  const normalOpening = nextWindow();
  await press(regular.locator('.offline-catalog'));
  const normalCatalog = await normalOpening;
  await has(normalCatalog.page, 'Polar Drift');
  assert.equal(await normalCatalog.page.evaluate(() => typeof window.sysexDemo), 'undefined');
  assert.equal(calls.filter((key) => key === 'catalog:service').length, 0);
  normalCatalog.destroy();
  await regular.locator('.app:not([inert])').waitFor();
  windows[0].destroy();
  for (const win of windows.splice(0)) await win.page.close();
  console.log('PASS default · original offline catalog, no mock button, bridge or IPC handler');

  const editor = await loadMain(['--sysexdb-mock']);
  await has(editor, 'File mode · MIDI disabled');
  assert(flags.has('no-midi'));
  assert(flags.has('disable-background-networking'));
  assert.equal(await editor.locator('.offline-catalog').count(), 1);
  assert.equal(await editor.locator('.service-catalog').count(), 1);
  assert.equal(await editor.evaluate(() => typeof window.api.openServiceMock), 'function');
  assert.equal(calls.filter((key) => key === 'catalog:service').length, 0);
  for (const width of [1080, 1320]) {
    await editor.setViewportSize({ width, height: 600 });
    assert(
      await editor.locator('.devicebar').evaluate((bar) => {
        const actions = [...bar.querySelectorAll('.offline-catalog, .service-catalog')];
        return (
          bar.scrollWidth <= bar.clientWidth + 1 &&
          actions.length === 2 &&
          actions.every((item) => {
            const box = item.getBoundingClientRect();
            return (
              box.width > 0 &&
              box.height > 0 &&
              box.left >= 0 &&
              box.right <= innerWidth &&
              box.top >= 0 &&
              box.bottom <= innerHeight
            );
          })
        );
      }),
      'Both catalogs must fit the main toolbar at width ' + width,
    );
  }
  const child = nextWindow();
  await press(editor.locator('.service-catalog'));
  const win = await child;
  const catalog = win.page;
  await catalog.locator('.entry').first().waitFor();
  assert.equal(await catalog.locator('.entry').count(), 5);
  assert.equal(await catalog.evaluate(() => typeof window.api), 'undefined');
  assert.equal(await catalog.evaluate(() => typeof window.catalogHost), 'undefined');
  assert.equal(await editor.evaluate(() => window.api.openOfflineCatalog()), 'busy');
  assert.equal(await editor.evaluate(() => window.api.openServiceMock()), 'busy');
  await choose(catalog, 'Korg N364');
  await has(catalog, 'У этой модели пока нет публичных файлов.');
  assert.equal(await catalog.locator('.entry').count(), 0);
  await choose(catalog, 'Korg N264');
  await entry(catalog, 26402);
  await has(catalog, 'LicenseRef-SysexDB-Terms');
  await has(catalog, '<em>Glass Valley</em>');
  assert.equal(await catalog.locator('.credit em').count(), 0);
  await entry(catalog, 26403);
  assert.equal(await catalog.locator('.credit p').count(), 0);
  await entry(catalog, 26401);
  await has(catalog, 'CC-BY-SA-4.0');
  await has(catalog, 'N-Series Demo');
  await has(catalog, 'sysex.read');
  assert.equal(await catalog.locator('a,iframe,img,form').count(), 0);
  for (const width of [720, 1190]) {
    await catalog.setViewportSize({ width, height: 620 });
    assert(
      await catalog.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll('main,aside')].every(
          (el) => el.scrollWidth <= el.clientWidth + 1,
        ),
      ),
    );
  }
  console.log('PASS A · empty model, public pages, credits, isolated preload, widths 720/1190');
  await choose(catalog, 'Тестовый вход');
  await has(catalog, 'DEMO-0264');
  await emptyStorage(catalog);
  await choose(catalog, 'Отменить вход');
  await has(catalog, 'Вход отменён');
  await choose(catalog, 'Тестовый вход');
  await choose(catalog, 'Отказать в доступе');
  await has(catalog, 'Доступ не предоставлен');
  await has(catalog, 'Без входа');
  assert.match(await catalog.locator('.hero small').innerText(), /#26401/);
  assert.equal(await catalog.locator('.patches').count(), 0);
  await emptyStorage(catalog);
  await choose(catalog, 'Тестовый вход');
  await choose(catalog, 'Подтвердить код');
  await has(catalog, 'Получить для проверки');
  await emptyStorage(catalog);
  assert.equal(await catalog.locator('.patches').count(), 0);
  assert.equal(windows.length, 2);
  console.log('PASS B · cancel, refusal, explicit approval, empty storage, no automatic preview');
  await choose(catalog, 'Получить для проверки');
  await choose(catalog, 'Отменить получение');
  await has(catalog, 'Получить для проверки');
  assert.equal(await catalog.locator('.patches').count(), 0);
  assert.equal(windows.length, 2);
  await choose(catalog, 'Получить для проверки');
  await has(catalog, 'Структура и SHA-256 проверены');
  await choose(catalog, 'Combi 200');
  await choose(catalog, 'Банк B');
  assert.equal(await catalog.locator('.slots li').count(), 100);
  await has(catalog, 'B99');
  assert.equal(windows.length, 2);
  const createdDoc = nextWindow();
  await choose(catalog, 'Импортировать отдельно');
  const doc = await createdDoc;
  await has(catalog, 'Отдельный документ открыт');
  await has(doc.page, 'Original library unchanged');
  assert.equal(await doc.page.evaluate(() => typeof window.api), 'undefined');
  assert.equal(await doc.page.locator('.patch-mark').count(), 100);
  await choose(doc.page, 'Combis 200');
  await choose(doc.page, 'Programs 200');
  await has(editor, 'Programs 0');
  await has(editor, 'Combis 0');
  await entry(catalog, 26404);
  await choose(catalog, 'Получить для проверки');
  await has(catalog, 'Только просмотр');
  assert.equal(await catalog.getByText('Импортировать отдельно').count(), 0);
  await choose(catalog, 'Сбросить');
  await choose(catalog, 'Следующая страница');
  await entry(catalog, 26407);
  await choose(catalog, 'Получить для проверки');
  await has(catalog, 'Структура SysEx повреждена');
  await entry(catalog, 26408);
  await choose(catalog, 'Получить для проверки');
  await has(catalog, 'не совпадает с карточкой');
  await entry(catalog, 26409);
  await has(catalog, 'Доступна только карточка');
  assert.equal(await catalog.getByText('Получить для проверки').count(), 0);
  await choose(catalog, 'Выйти');
  await has(catalog, 'Без входа');
  await emptyStorage(catalog);
  assert.equal(windows.length, 3);
  assert.equal(calls.filter((key) => key === 'document:load').length, 1);
  win.destroy();
  await editor.locator('.app:not([inert])').waitFor();
  assert.equal(doc.isVisible(), true);
  const reopened = nextWindow();
  await press(editor.locator('.service-catalog'));
  const fresh = await reopened;
  await has(fresh.page, 'Без входа');
  await fresh.page.locator('.entry').first().waitFor();
  assert.equal(await fresh.page.locator('.patches').count(), 0);
  await emptyStorage(fresh.page);
  fresh.webContents.emit('render-process-gone');
  await editor.locator('.app:not([inert])').waitFor();
  await has(editor, 'SysexDB Mock unavailable. Your edits are unchanged.');
  assert(fresh.isDestroyed());
  assert.equal(await doc.page.locator('.patch-mark').count(), 100);
  await has(editor, 'Programs 0');
  await has(editor, 'Combis 0');
  // An import cannot silently change the library. Only a separate, approved offer can.
  const original = await doc.page.locator('.patchlist .pname').nth(7).textContent();
  await press(doc.page.locator('input.patch-mark[data-patch-key="program:7"]'));
  await choose(doc.page, 'Review transfer 1');
  const review = editor.locator('dialog.transfer-dialog[open]');
  await review.waitFor();
  assert.equal(await review.locator('.transfer-target').inputValue(), 'A00');
  const patches = editor.locator('.patchlist .pname');
  assert.equal(await patches.count(), 0);
  await choose(review, 'Add 1');
  await has(doc.page, 'Copied 1 of 1');
  assert.equal(await patches.textContent(), original);
  await choose(editor, 'Undo');
  await has(editor, 'Programs 0');
  assert.equal(await patches.count(), 0);
  await choose(editor, 'Redo');
  await has(editor, 'Programs 1');
  assert.equal(await patches.textContent(), original);
  assert.equal(calls.filter((key) => key === 'document:review').length, 1);
  console.log(
    'PASS editor · toolbar 1080/1320, clean reopen, crash, document survives, reviewed A07 → A00, Undo/Redo',
  );
  await linkedTransfer(editor, doc.page);
  assert.equal(calls.filter((key) => key === 'document:review').length, 3);
  assert.equal(seen.size, 10);
  if (packaged) assert.deepEqual([...seen].sort(), [...inputs.keys()].sort());
  assert.deepEqual(errors, []);
  console.log(
    'PASS C · cancel, explicit document 200+200, unchanged editor, read-only All-Data, frame/digest/MID refusals, logout',
  );
} catch (error) {
  if (errors.length) console.error(errors);
  throw error;
} finally {
  for (const win of windows.reverse()) if (!win.destroyed) win.destroy();
  await browser.close();
}
