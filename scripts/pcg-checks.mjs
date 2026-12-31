import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Exercise the packaged preload and main-process guard as well as the UI importer.
// Neither invalid B99 may reach the save picker or produce a file.
async function rejectBadProgram(instance, editor, file, open, status, bytes) {
  const mismatch = Buffer.from(bytes);
  mismatch[53016 + 99 * 164] ^= 1;
  const shortened = bytes.subarray(0, -1);
  for (const [label, invalid, importReason, exportReason] of [
    ['name', mismatch, 'name directory does not match', 'Invalid PCG layout'],
    ['short', shortened, 'damaged .PCG layout', 'Invalid PCG file size'],
  ]) {
    const source = file('b99-' + label + '.pcg');
    const output = file('refused-' + label + '.pcg');
    await writeFile(source, invalid, { flag: 'wx' });
    await instance.evaluate(({ dialog }, filePath) => {
      let calls = 0;
      dialog.showSaveDialog = async () => {
        calls++;
        return { canceled: false, filePath };
      };
      dialog.showSaveDialog.count = () => calls;
    }, output);
    await open(source);
    await status(importReason);
    await assert.rejects(
      editor.evaluate((data) => window.api.exportPcgFile(data, 'invalid.pcg'), Array.from(invalid)),
      (error) => error.message.includes(exportReason),
    );
    assert.equal(await instance.evaluate(({ dialog }) => dialog.showSaveDialog.count()), 0);
    await assert.rejects(readFile(output), { code: 'ENOENT' });
    assert((await readFile(source)).equals(invalid));
  }
  console.log('PCG · mismatched and truncated Program B99 refused · no save dialog or output');
}

// Exercise the real editor, both IPC directions and disk IO. Dialog choices are synthetic.
export async function verifyPcgEdits(instance, editor, folder, fixture, single, pairPath, catalog) {
  const button = (name) => editor.getByRole('button', { name, exact: true });
  const status = (text) => editor.locator('footer.status').filter({ hasText: text }).waitFor();
  const file = (name) => path.join(folder, name);
  const bytes = Buffer.from(fixture);
  assert.equal(bytes.length, 69416);
  const sections = [
    [4088, 48],
    [4136, 2640],
    [36776, 2640],
  ];
  for (const [start, size] of sections) {
    assert(bytes.subarray(start, start + size).every((byte) => byte !== 0));
  }
  bytes.set([0xf0, 0x42, 0x30, 0x35, 0xf7], 4136);
  const other = Buffer.from(bytes);
  other[4088] ^= 0xff;
  const malformed = Buffer.from(bytes);
  malformed[16]++;
  for (const [name, data] of [
    ['original.pcg', bytes],
    ['other.pcg', other],
    ['bad.pcg', malformed],
    ['single.syx', single],
  ]) {
    await writeFile(file(name), data, { flag: 'wx' });
  }
  const open = async (...paths) => {
    await instance.evaluate(({ dialog }, filePaths) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths });
    }, paths);
    await button('Import').click();
  };
  const save = async (name, expected) => {
    await instance.evaluate(
      ({ dialog }, filePath) => {
        dialog.showSaveDialog = async () =>
          filePath ? { canceled: false, filePath } : { canceled: true };
      },
      name ? file(name) : null,
    );
    await button('Export .PCG').click();
    await status(expected);
  };
  const verify = async (name, expected) => {
    await save(name, name);
    assert((await readFile(file(name))).equals(expected), 'Unexpected bytes in ' + name);
    assert((await readFile(file('original.pcg'))).equals(bytes), 'Source file changed');
  };
  await open(file('original.pcg'));
  await status('Loaded PCG');
  await save(null, 'PCG export cancelled');
  await verify('unchanged.pcg', bytes);
  const first = editor.locator('.patchlist .pname').first();
  assert.equal(await first.textContent(), 'P000');
  await first.dblclick();
  await editor.locator('.inline-rename').fill('R5Edit');
  await editor.keyboard.press('Enter');
  const edited = Buffer.from(bytes);
  for (const start of [2088, 20376]) edited.write('R5Edit    ', start, 'ascii');
  await save('original.pcg', 'PCG file already exists');
  await verify('edited.pcg', edited);
  await open(file('bad.pcg'));
  await status('Import refused');
  await rejectBadProgram(instance, editor, file, open, status, bytes);
  await open(file('original.pcg'), file('other.pcg'));
  await status('Open one .PCG at a time');
  await verify('after-refusal.pcg', edited);
  await editor.keyboard.press('Control+z');
  await verify('undo.pcg', bytes);
  await editor.keyboard.press('Control+y');
  await verify('redo.pcg', edited);

  // Loading a different PCG between edits must never pair old patches with its drum data.
  await open(file('other.pcg'));
  await status('Loaded PCG');
  await verify('second.pcg', other);
  await editor.keyboard.press('Control+z');
  await verify('first-history.pcg', bytes);
  await editor.keyboard.press('Control+y');
  await verify('second-history.pcg', other);
  const [child] = await Promise.all([
    instance.waitForEvent('window', { timeout: 10000 }),
    editor.locator('.offline-catalog').click(),
  ]);
  const document = await catalog.openDocument(child, 'Polar Drift');
  await catalog.closeDocument(child);
  await editor.locator('.app:not([inert])').waitFor();
  await document.locator('input[data-patch-key="program:0"]').check();
  await document.locator('.review-transfer').click();
  await editor.locator('.transfer-consent').check();
  await editor.locator('.transfer-confirm').click();
  await document.locator('.app:not([inert])').waitFor();
  await catalog.closeDocument(document);
  const transferred = Buffer.from(other);
  transferred.set(catalog.firstIncoming, 20376);
  transferred.set(catalog.firstIncoming.subarray(0, 10), 2088);
  await verify('transfer.pcg', transferred);
  await editor.keyboard.press('Control+z');
  await verify('undo-transfer.pcg', other);
  console.log('PCG · catalog A00 transfer and Undo retained all opaque sections');
  await open(file('single.syx'));
  await status('Loaded 1 file');
  await save('ambiguous.pcg', 'Mixed sources');
  await assert.rejects(readFile(file('ambiguous.pcg')), { code: 'ENOENT' });

  await open(pairPath);
  await status('Loaded 1 file');
  // Exercise explicit consent for NEW containers. No fallback from a rejected PCG.
  await editor.evaluate(() => {
    window.savedConfirm = window.confirm;
    window.confirm = (text) => {
      window.creationText = text;
      return false;
    };
  });
  await save('declined.pcg', 'PCG export cancelled');
  assert.match(await editor.evaluate(() => window.creationText), /Global and both Drum/);
  await assert.rejects(readFile(file('declined.pcg')), { code: 'ENOENT' });
  await editor.evaluate(() => {
    window.confirm = () => true;
  });
  await save('new.pcg', 'New file with empty Global and Drum');
  await editor.evaluate(() => {
    window.confirm = window.savedConfirm;
    delete window.savedConfirm;
    delete window.creationText;
  });
  const created = await readFile(file('new.pcg'));
  assert.equal(created.length, 69416);
  for (const [start, size] of sections) {
    assert(created.subarray(start, start + size).every((byte) => byte === 0));
  }
  assert((await readFile(file('original.pcg'))).equals(bytes));
  assert((await readFile(file('other.pcg'))).equals(other));
  console.log(
    'PCG · 69416 exact bytes · source protected · edits, Undo/Redo and template switches verified · ambiguous saves blocked',
  );
}
