// Native check using only a local Electron runtime, the built application and synthetic data.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { reviewBatch, testEmptyLibrary, verifyBatch } from './transfer-checks.mjs';
import { verifyPcgEdits } from './pcg-checks.mjs';

const requireQA = createRequire(
  new URL('../node_modules/.cache/catalog-ui/check.cjs', import.meta.url),
);
const { _electron } = requireQA('playwright-core');
const root = path.resolve('node_modules/.cache/catalog-ui');
const shots = path.join(root, 'screenshots');
await mkdir(shots, { recursive: true });
const runtime = path.resolve('node_modules/electron');
const binary = (await readFile(path.join(runtime, 'path.txt'), 'utf8')).trim();
const packaged = process.argv.includes('--packaged');
let executablePath = path.join(runtime, 'dist', binary);
let appPath = process.cwd();
if (packaged) {
  const { appDir, exeName, release, verifyRelease } = await import('./offline-files.mjs');
  await verifyRelease();
  executablePath = path.join(release, exeName);
  appPath = path.join(release, appDir);
}
const pkg = JSON.parse(await readFile(path.join(runtime, 'package.json'), 'utf8'));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.ELECTRON_RENDERER_URL;
const fixture = await build({
  stdin: {
    contents:
      "export * from './src/shared/sysexdb/synthetic.ts'; export * from './src/shared/sysexdb/inspect.ts'; export {parseSyx} from './src/shared/library/syxFile.ts'; export {parseContainer} from './src/shared/library/pcgFile.ts'; export {pcgFixture} from './test/sysexdb/pcgFixture.ts';",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: 'esm',
});
const { catalogItems, generateSyx, inspectSyx, parseSyx, parseContainer, pcgFixture } =
  await import(
    'data:text/javascript;base64,' + Buffer.from(fixture.outputFiles[0].contents).toString('base64')
  );
const pair = generateSyx(catalogItems.find((item) => item.title === 'Polar Drift'));
const folder = await mkdtemp(path.join(root, 'native-'));
const profile = path.join(folder, 'profile');
const sample = path.join(folder, 'Synthetic.syx');
const issues = [];
let instance;

try {
  await writeFile(sample, pair);
  instance = await _electron.launch({
    executablePath,
    env,
    chromiumSandbox: true,
    timeout: 20000,
    args: [
      ...(packaged ? [] : ['.']),
      '--no-midi',
      '--user-data-dir=' + profile,
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--no-first-run',
    ],
  });
  const context = instance.context();
  context.setDefaultTimeout(7500);
  await context.setOffline(true);
  context.on('request', (request) => {
    if (!/^(file|blob|data):/.test(request.url()))
      issues.push(request.resourceType() + ' external request');
  });
  context.on('weberror', (error) => issues.push(error.error().message));
  const editor = await instance.firstWindow();
  const startup = await instance.evaluate(({ app }) => ({
    version: process.versions.electron,
    packaged: app.isPackaged,
    root: app.getAppPath(),
    offline: process.argv.includes('--no-midi'),
    profile: app.getPath('userData'),
    sandbox: !app.commandLine.hasSwitch('no-sandbox'),
  }));
  assert.equal(startup.version, pkg.version);
  assert.equal(startup.packaged, packaged);
  assert.equal(path.resolve(startup.root), appPath);
  assert.equal(startup.offline, true);
  assert.equal(startup.sandbox, true);
  assert.equal(path.resolve(startup.profile), profile);
  await editor.getByText('File mode · MIDI disabled', { exact: true }).waitFor();
  assert.equal(editor.url(), pathToFileURL(path.join(appPath, 'out/renderer/index.html')).href);
  assert(await editor.locator('.live-toggle input').isDisabled());
  assert(await editor.locator('.devicebar button.primary').isDisabled());
  assert.deepEqual(await editor.evaluate(() => window.api.listPorts()), {
    disabled: true,
    available: false,
    inputs: [],
    outputs: [],
  });
  console.log('Electron ' + startup.version + ' · --no-midi · file mode · isolated user data');

  // Only the operating system file choosers are replaced. Exercise the actual
  // preload, IPC, parser, editor, exporter and file operations in the temp folder.
  await instance.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    // Let this disposable profile close even if a test stops with unsaved edits.
    dialog.showMessageBoxSync = () => 1;
  }, sample);
  const button = (page, name) => page.getByRole('button', { name, exact: true });
  const click = (name) => button(editor, name).click();
  const snapshot = async (label, ext = 'syx') => {
    const name = label + '.' + ext;
    const file = path.join(folder, name);
    await instance.evaluate(({ dialog }, file) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
    }, file);
    await click(ext === 'syx' ? 'Export Library' : 'Export .' + ext.toUpperCase());
    await editor.locator('footer.status').filter({ hasText: name }).waitFor();
    return readFile(file);
  };
  await testEmptyLibrary(instance, editor, button);
  if (packaged) {
    await click('New Program');
    await click('New Combi');
    const small = await snapshot('empty-templates');
    const exl = await snapshot('short', 'exl');
    assert.equal(exl.readUInt16LE(15), small.length);
    assert(exl.subarray(18).equals(small));
    const dumps = parseSyx(new Uint8Array(small));
    assert.deepEqual(
      dumps.map((d) => d.patches.length),
      [1, 1],
    );
    const patches = dumps.map((d) => d.patches[0]);
    assert.deepEqual(
      patches.map((p) => p.raw.length),
      [164, 136],
    );
    for (const patch of patches) assert(patch.raw.slice(10).every((byte) => byte === 0));
    await editor.keyboard.press('Control+z');
    await editor.keyboard.press('Control+z');
    assert(await button(editor, 'Export Library').isDisabled());
    console.log('Packaged synthetic New Program and New Combi · all parameter bytes zero');
  }
  await click('Import');
  const first = editor.locator('.pname').first();
  await first.dblclick();
  const rename = editor.locator('.inline-rename');
  const original = await rename.inputValue();
  const edited = 'TestPad';
  await rename.fill(edited);
  await editor.keyboard.press('Enter');
  const selection = editor.locator('.sel .pname');
  assert.equal(await selection.textContent(), edited);
  await editor.screenshot({ path: path.join(shots, 'electron-editor.png') });
  const before = await snapshot('before');
  assert.equal(before.byteLength, pair.byteLength);
  assert(before.includes(edited));
  console.log('Synthetic pair imported and edited · ' + before.byteLength + ' bytes');
  if (packaged) {
    await editor.evaluate(() => {
      window.savedConfirm = window.confirm;
      window.confirm = (text) => /Global and both Drum/.test(text);
    });
    const pcg = await snapshot('pair', 'pcg');
    await editor.evaluate(() => {
      window.confirm = window.savedConfirm;
      delete window.savedConfirm;
    });
    assert.equal(pcg.length, 69416);
    const parsed = parseContainer(new Uint8Array(pcg));
    assert.deepEqual(
      parsed.map((d) => d.raw),
      parseSyx(new Uint8Array(before)).map((d) => d.raw),
    );
    await instance.evaluate(({ dialog }) => {
      dialog.showSaveDialog = async () => {
        throw new Error('Oversized EXL reached the save dialog');
      };
    });
    await click('Export .EXL');
    await editor.locator('footer.status').filter({ hasText: 'Too large for .EXL' }).waitFor();
    console.log(
      'Packaged file export · small EXL exact · pair EXL blocked before write · PCG sections exact',
    );
  }

  const editButton = 'Открыть в редакторе';
  const openDocument = async (catalog, title) => {
    await button(catalog, editButton).click();
    await catalog.locator('dialog').filter({ hasText: title }).waitFor();
    const [page] = await Promise.all([
      instance.waitForEvent('window', { timeout: 10000 }),
      button(catalog, 'Открыть документ').click(),
    ]);
    await page.locator('.document-source').filter({ hasText: title }).waitFor();
    assert(
      await page.evaluate(
        () =>
          !!window.bankDocument &&
          !window.api &&
          !window.catalogHost &&
          !window.opener &&
          !window.require &&
          localStorage.getItem('isolation-check') === null,
      ),
    );
    assert.equal(await page.locator('.live-toggle,.learn-btn,.devicebar,.monitor').count(), 0);
    assert.equal(await page.locator('.patchlist .pname').count(), 100);
    assert(
      await instance.evaluate(({ BrowserWindow }) => {
        const windows = BrowserWindow.getAllWindows();
        return new Set(windows.map((w) => w.webContents.session)).size === windows.length;
      }),
    );
    return page;
  };
  const renameDocument = async (page, name) => {
    const selected = page.locator('.sel .pname');
    const prior = await selected.textContent();
    await selected.dblclick();
    await page.locator('.inline-rename').fill(name);
    await page.keyboard.press('Enter');
    await page.getByText('Unsaved changes', { exact: true }).waitFor();
    await button(page, 'Undo').click();
    assert.equal(await selected.textContent(), prior);
    await button(page, 'Redo').click();
    assert.equal(await selected.textContent(), name);
    return prior;
  };
  const saveDocument = async (page, name, source, inline = false) => {
    const file = path.join(folder, name + '.syx');
    await instance.evaluate(({ dialog }, file) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
    }, file);
    if (inline) {
      await page.locator('.sel .pname').dblclick();
      await page.locator('.inline-rename').fill(name);
      await page.keyboard.press('Control+s');
    } else {
      await button(page, 'Save copy…').click();
    }
    await page.getByText('Copy saved', { exact: true }).waitFor();
    const saved = await readFile(file);
    const original = generateSyx(catalogItems.find((item) => item.title === source));
    assert.equal(saved.length, original.length);
    assert.equal(saved[2], original[2]);
    const checked = inspectSyx(new Uint8Array(saved));
    assert.equal(checked.state, 'eligible');
    assert.equal(checked.blocks[0].name.trim(), name);
    if (source === 'Polar Drift') assert.equal(checked.blocks[0].raw[50], 47);
    const baseline = inspectSyx(original);
    assert.equal(baseline.state, 'eligible');
    for (const [i, block] of checked.blocks.entries()) {
      const expected = baseline.blocks[i].raw.slice();
      if (i === 0) {
        expected.set(block.raw.subarray(0, 10));
        if (source === 'Polar Drift') expected[50] = 47;
      }
      assert.deepEqual(block.raw, expected);
    }
    assert(!saved.equals(original));
    console.log(source + ' · saved independent copy · ' + saved.length + ' bytes');
  };
  const closeDocument = async (page) => {
    const win = await instance.browserWindow(page);
    await Promise.all([page.waitForEvent('close'), win.evaluate((w) => w.close())]);
  };

  await editor.evaluate(() => localStorage.setItem('isolation-check', 'editor'));
  const open = editor.locator('.offline-catalog');
  for (let pass = 0; pass < 2; pass++) {
    const [child] = await Promise.all([
      instance.waitForEvent('window', { timeout: 10000 }),
      open.click(),
    ]);
    await editor.locator('.app[inert]').waitFor();
    await child.locator('main[aria-busy=false]').waitFor();
    await child.getByRole('heading', { name: 'Polar Drift' }).waitFor();
    assert.equal(child.url(), pathToFileURL(path.join(appPath, 'out/catalog/index.html')).href);
    assert(
      await child.evaluate(
        () =>
          !!window.catalogHost &&
          !window.api &&
          !window.bankDocument &&
          !window.opener &&
          !window.require &&
          !window.process,
      ),
    );
    assert.equal(await child.evaluate(() => localStorage.getItem('isolation-check')), null);
    await child.evaluate(() => localStorage.setItem('isolation-check', 'child'));
    assert.equal(await child.locator('nav .count').innerText(), '0');
    const isolation = await instance.evaluate(({ BrowserWindow }) => {
      const windows = BrowserWindow.getAllWindows();
      const modal = windows.find((win) => win.isModal());
      const owner = modal?.getParentWindow();
      return {
        count: windows.length,
        visible: modal?.isVisible(),
        disabledParent: !owner?.isEnabled(),
        isolated: !!owner && owner.webContents.session !== modal.webContents.session,
        persistent: modal?.webContents.session.isPersistent(),
      };
    });
    assert.deepEqual(isolation, {
      count: 2,
      visible: true,
      disabledParent: true,
      isolated: true,
      persistent: false,
    });
    let remaining;
    if (!pass) {
      assert.equal(await editor.evaluate(() => window.api.openOfflineCatalog()), 'busy');
      assert.equal(
        await instance.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
        2,
      );
      const choose = (name) => button(child, name).click();
      await choose('Подробности проверки');
      assert.match(await child.locator('.hash code').innerText(), /^[0-9a-f]{64}$/);
      await child.keyboard.press('Escape');
      await choose(editButton);
      await choose('Отмена');
      assert.equal(instance.windows().length, 2);
      await choose('В библиотеку');
      await choose('Импортировать');
      await child.locator('nav .count').filter({ hasText: '1' }).waitFor();
      await choose('В библиотеке');
      await child.getByRole('heading', { name: 'Моя библиотека' }).waitFor();
      const copy = await openDocument(child, 'Polar Drift');
      const untouched = await renameDocument(copy, 'BankCopy');
      await button(copy, 'Revert').click();
      assert.equal(await copy.locator('.sel .pname').textContent(), untouched);
      await button(copy, 'Undo').click();
      await button(copy, 'Filter').click();
      const cutoff = copy.getByTitle('offset 50 · confirmed').getByRole('spinbutton');
      await cutoff.fill('47');
      await cutoff.blur();
      assert.equal(await cutoff.inputValue(), '47');
      await button(copy, 'General').click();
      await copy.screenshot({ path: path.join(shots, 'document-editor.png') });
      await instance.evaluate(({ dialog }) => {
        dialog.showSaveDialog = async () => ({ canceled: true });
      });
      await button(copy, 'Save copy…').click();
      await copy.getByText('Save cancelled').waitFor();
      // Decline a close request once. Restore automatic discard for test cleanup.
      const keepEditing = await instance.evaluateHandle(({ dialog }) => {
        const discard = dialog.showMessageBoxSync;
        let notify;
        const asked = new Promise((resolve) => {
          notify = resolve;
        });
        dialog.showMessageBoxSync = () => {
          dialog.showMessageBoxSync = discard;
          notify(true);
          return 0;
        };
        return async () => {
          const result = await Promise.race([
            asked,
            new Promise((resolve) => setTimeout(() => resolve(false), 3000)),
          ]);
          dialog.showMessageBoxSync = discard;
          return result;
        };
      });
      const copyWindow = await instance.browserWindow(copy);
      await copyWindow.evaluate((w) => w.close());
      const confirmed = await keepEditing.evaluate((restore) => restore());
      await keepEditing.dispose();
      assert(confirmed && !copy.isClosed(), 'An unsaved document must allow cancelling close');
      await saveDocument(copy, 'BankCopy', 'Polar Drift');
      await copy.locator('.library .tabs button').filter({ hasText: 'Combis' }).click();
      await copy.locator('.library .tabs button').filter({ hasText: 'Bank B' }).click();
      await copy.getByText('COMBINATION B00', { exact: true }).waitFor();
      const other = await openDocument(child, 'Polar Drift');
      assert.equal(await other.locator('.sel .pname').textContent(), untouched);
      await reviewBatch(instance, editor, copy, other, shots);
      await closeDocument(other);
      await closeDocument(copy);
      assert.equal(await child.locator('.patch-list').getByText('BankCopy').count(), 0);
      await choose('Каталог');
      await child.locator('.row').filter({ hasText: 'Deep Meridian' }).click();
      await child.locator('.read-only').waitFor();
      assert.equal(await button(child, 'В библиотеку').count(), 0);
      assert.equal(await button(child, editButton).count(), 0);
      await choose('Korg N364');
      await child.getByRole('heading', { name: 'Violet Current' }).waitFor();
      await child.screenshot({ path: path.join(shots, 'electron-catalog.png') });
      const program = await openDocument(child, 'Violet Current');
      assert(
        await program.locator('.library .tabs button').filter({ hasText: 'Combis' }).isDisabled(),
      );
      await renameDocument(program, 'OnlyProg');
      await saveDocument(program, 'CtrlSave', 'Violet Current', true);
      await closeDocument(program);
      await child.locator('.row').filter({ hasText: 'Quiet Fault' }).click();
      await child.locator('.error').waitFor();
      assert.equal(await button(child, 'В библиотеку').count(), 0);
      assert.equal(await button(child, editButton).count(), 0);
    } else {
      await child.locator('.row').filter({ hasText: 'Twin Orbits' }).click();
      await child.getByRole('heading', { name: 'Twin Orbits' }).waitFor();
      remaining = await openDocument(child, 'Twin Orbits');
      await remaining.locator('.document-warning').waitFor();
      assert(
        await remaining
          .locator('.library .tabs button')
          .filter({ hasText: 'Programs' })
          .isDisabled(),
      );
    }
    await instance.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((win) => win.isModal())
        .close(),
    );
    await editor.locator('.app:not([inert])').waitFor();
    if (remaining) {
      await renameDocument(remaining, 'OnlyCombi');
      await saveDocument(remaining, 'OnlyCombi', 'Twin Orbits');
      await closeDocument(remaining);
    }
    assert(
      await instance.evaluate(({ BrowserWindow }) => {
        const windows = BrowserWindow.getAllWindows();
        return windows.length === 1 && windows[0].isEnabled();
      }),
    );
    if (!pass) await verifyBatch(editor, before, snapshot, inspectSyx, folder);
    assert.equal(await selection.textContent(), edited);
    assert.equal(await editor.evaluate(() => localStorage.getItem('isolation-check')), 'editor');
    console.log(
      'Modal session ' + (pass + 1) + ' · isolated · started empty · closed · parent restored',
    );
  }
  assert(before.equals(await snapshot('after')));
  await editor.keyboard.press('Control+z');
  assert.equal(await selection.textContent(), original);
  await editor.keyboard.press('Control+y');
  assert.equal(await selection.textContent(), edited);
  assert(before.equals(await snapshot('redo')));
  const single = generateSyx(catalogItems.find((item) => item.title === 'Violet Current'));
  await verifyPcgEdits(instance, editor, folder, pcgFixture().bytes, single, sample, {
    openDocument,
    closeDocument,
    firstIncoming: inspectSyx(pair).blocks[0].raw,
  });
  const nativeLoaded = await instance.evaluate(() => {
    const modules = process.getBuiltinModule('node:module')._cache;
    return Object.keys(modules).some((file) =>
      file.replaceAll('\\', '/').includes('/@julusian/midi/'),
    );
  });
  assert.equal(nativeLoaded, false);
  assert.deepEqual(issues, []);
  console.log(
    'PASS · matching exports incl. Undo/Redo · no MIDI addon loaded · no external page requests',
  );
} finally {
  if (instance) await instance.close();
  if (path.dirname(folder) === root && path.basename(folder).startsWith('native-')) {
    await rm(folder, { recursive: true, force: true, maxRetries: 3 });
  }
}
