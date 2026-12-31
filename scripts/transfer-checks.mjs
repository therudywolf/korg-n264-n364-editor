import assert from 'node:assert/strict';
import path from 'node:path';

const mark = (page, key) => page.locator('input.patch-mark[data-patch-key="' + key + '"]');
const tab = (page, label) =>
  page.locator('.library .tabs button').filter({ hasText: label }).click();

async function review(instance, editor, source) {
  await source.locator('.review-transfer').click();
  const dialog = editor.locator('dialog.transfer-dialog[open]');
  await dialog.waitFor();
  const owner = await instance.browserWindow(editor);
  assert(
    await owner.evaluate((w) => w.isVisible() && w.isEnabled()),
    'Editor must be usable while reviewing',
  );
  return dialog;
}

export async function testEmptyLibrary(instance, editor, button) {
  const close = async (page) => {
    const window = await instance.browserWindow(page);
    await Promise.all([page.waitForEvent('close'), window.evaluate((w) => w.close())]);
  };
  const [catalog] = await Promise.all([
    instance.waitForEvent('window', { timeout: 10000 }),
    editor.locator('.offline-catalog').click(),
  ]);
  await button(catalog, 'Открыть в редакторе').click();
  const [source] = await Promise.all([
    instance.waitForEvent('window', { timeout: 10000 }),
    button(catalog, 'Открыть документ').click(),
  ]);
  await source.locator('.document-source').waitFor();
  await close(catalog);
  await editor.locator('.app:not([inert])').waitFor();
  const library = editor.locator('.patchlist .pname');
  assert.equal(await library.count(), 0);
  const patch = mark(source, 'program:7');
  const name = await source.locator('.patchlist .pname').nth(7).textContent();
  await source.locator('input.search').fill('a07');
  assert.equal(await source.locator('.patchlist .pname').count(), 1);
  await patch.check();
  await source.locator('input.search').clear();
  const dialog = await review(instance, editor, source);
  const target = dialog.locator('.transfer-target');
  assert.equal(await target.inputValue(), 'A00');
  assert.equal(await dialog.locator('.transfer-consent').count(), 0);
  await target.fill('A01');
  assert.match(await dialog.locator('.transfer-error').innerText(), /gaps/);
  assert(await dialog.locator('.transfer-confirm').isDisabled());
  await button(dialog, 'Reset targets').click();
  await button(dialog, 'Add 1').click();
  await dialog.waitFor({ state: 'hidden' });
  await source.locator('.app:not([inert])').waitFor();
  assert.equal(await library.textContent(), name);
  await button(editor, 'Undo').click();
  assert.equal(await library.count(), 0);
  await button(editor, 'Redo').click();
  assert.equal(await library.textContent(), name);
  await patch.check();
  await review(instance, editor, source);
  await target.fill('A00');
  assert(await button(dialog, 'No changes').isDisabled());
  await target.fill('A01');
  assert(await button(dialog, 'Add 1').isEnabled());
  await close(source);
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await library.textContent(), name);
  await editor.keyboard.press('Control+z');
  await library.waitFor({ state: 'detached' });
  console.log(
    'Transfer · empty library · gaps blocked · identical skipped · Undo/Redo · closed source withdrawn',
  );
}

export async function reviewBatch(instance, editor, source, other, shots) {
  const count = source.locator('.transfer-count');
  assert(await source.locator('.review-transfer').isDisabled());
  await mark(source, 'combination:100').check();
  await tab(source, 'Programs');
  await tab(source, 'Bank A');
  const search = source.locator('input.search');
  await search.fill('BankCopy');
  await source.locator('.mark-visible').check();
  assert.equal(await count.textContent(), '2');
  await search.clear();
  await mark(source, 'program:1').check();
  assert.equal(await count.textContent(), '3');
  await source.screenshot({ path: path.join(shots, 'transfer-selection.png') });
  const first = await review(instance, editor, source);
  assert.equal(await first.locator('[data-status=same]').count(), 2);
  assert.equal(await first.locator('.transfer-row .transfer-dirty').count(), 1);
  assert(await first.locator('.transfer-confirm').isDisabled());
  await mark(other, 'program:0').check();
  await other.locator('.review-transfer').click();
  await other.locator('footer').filter({ hasText: 'Editor busy' }).waitFor();
  assert(await mark(other, 'program:0').isChecked());
  await other.locator('.clear-transfer').click();
  assert.equal(await other.locator('.transfer-count').textContent(), '0');
  assert.equal(await first.locator('.transfer-row').count(), 3);
  await editor.keyboard.press('Escape');
  await source.locator('.app:not([inert])').waitFor();
  assert.equal(await count.textContent(), '3');
  assert.equal(await editor.locator('.sel .pname').textContent(), 'TestPad');

  const dialog = await review(instance, editor, source);
  const target = dialog.locator('.transfer-target');
  const confirm = dialog.locator('.transfer-confirm');
  const consent = dialog.locator('.transfer-consent');
  await consent.check();
  await target.nth(1).fill('A00');
  assert.equal(await dialog.locator('.transfer-error').count(), 2);
  assert(await confirm.isDisabled());
  await target.nth(1).fill('A04');
  assert(!(await consent.isChecked()));
  await consent.check();
  await target.nth(2).fill('B01');
  assert(!(await consent.isChecked()));
  assert(await confirm.isDisabled());
  assert.equal(await dialog.locator('[data-status=replace]').count(), 3);
  await dialog.locator('.transfer-details').first().click();
  assert.match(await dialog.locator('.transfer-diff').innerText(), /VDF Cutoff/);
  await editor.screenshot({ path: path.join(shots, 'transfer-details.png') });
  await dialog.locator('.transfer-details').first().click();
  await editor.screenshot({ path: path.join(shots, 'transfer-preview.png') });
  await consent.check();
  await confirm.click();
  await dialog.waitFor({ state: 'hidden' });
  await source.locator('.app:not([inert])').waitFor();
  assert.equal(await count.textContent(), '0');
  assert.equal(await editor.locator('.sel .pname').textContent(), 'BankCopy');
  assert.equal(await source.locator('.sel .pname').textContent(), 'BankCopy');
  assert.notEqual(await other.locator('.sel .pname').textContent(), 'BankCopy');
  console.log('Transfer · concurrent request blocked · second document unchanged');
}

export async function verifyBatch(editor, before, snapshot, inspectSyx, folder) {
  const { readFile } = await import('node:fs/promises');
  const parse = (bytes) => {
    const result = inspectSyx(new Uint8Array(bytes));
    assert.equal(result.state, 'eligible');
    return result.blocks;
  };
  const expected = parse(before);
  const source = parse(await readFile(path.join(folder, 'BankCopy.syx')));
  const result = await snapshot('transferred');
  const actual = parse(result);
  assert.equal(actual.length, 400);
  const slots = new Map([
    [0, 0],
    [4, 1],
    [301, 300],
  ]);
  for (const [i, patch] of actual.entries()) {
    assert.deepEqual(patch.raw, slots.has(i) ? source[slots.get(i)].raw : expected[i].raw);
  }
  await editor.keyboard.press('Control+z');
  assert((await snapshot('undo-transfer')).equals(before));
  await editor.keyboard.press('Control+y');
  assert((await snapshot('redo-transfer')).equals(result));
  await editor.keyboard.press('Control+z');
  assert((await snapshot('restored')).equals(before));
  console.log(
    'Transfer · 3 slots across Program and Combi · all 400 checked · one Undo/Redo · original restored',
  );
}
