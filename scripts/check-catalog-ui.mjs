// Optional local-only UI check. See docs/SYSEXDB.md for the isolated Playwright dependency.
import { createRequire } from 'node:module';
import path from 'node:path';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { mkdir } from 'node:fs/promises';
const requireQA = createRequire(
  new URL('../node_modules/.cache/catalog-ui/check.cjs', import.meta.url),
);
const { chromium } = requireQA('playwright-core');
const output = path.resolve('node_modules/.cache/catalog-ui/screenshots');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  channel: process.env.CATALOG_BROWSER || 'chrome',
  headless: true,
  args: [
    '--disable-background-networking',
    '--disable-sync',
    '--no-first-run',
    '--disable-default-apps',
    '--disable-component-update',
    '--disable-extensions',
    '--disable-breakpad',
    '--disable-gpu',
  ],
});
try {
  const context = await browser.newContext({
    offline: true,
    serviceWorkers: 'block',
    viewport: { width: 1366, height: 840 },
    locale: 'ru-RU',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const issues = [],
    requests = [];
  page.on('console', (m) => {
    if (['warning', 'error'].includes(m.type())) issues.push(m.text());
  });
  page.on('pageerror', (e) => issues.push(e.message));
  page.on('request', (req) => {
    if (!req.url().startsWith('file:') && !req.url().startsWith('blob:')) requests.push(req.url());
  });
  const artifact = pathToFileURL(path.resolve('out/catalog/index.html')).href;
  const shot = async (label) => page.screenshot({ path: path.join(output, label + '.png') });
  const ready = async () => page.locator('main[aria-busy=false]').waitFor({ state: 'attached' });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const row = (name) => page.locator('.row').filter({ hasText: name });
  const title = async (value) => {
    await ready();
    assert.equal(await page.locator('h1').textContent(), value);
  };
  const width = async () =>
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
      false,
    );
  await page.goto(artifact);
  try {
    await ready();
    await shot('desktop');

    await title('Polar Drift');
    assert.equal(await button('Открыть в редакторе').count(), 0);
    await width();
    await page.setViewportSize({ width: 390, height: 844 });
    await shot('phone');
    await row('Polar Drift').click();
    await title('Polar Drift');
    await shot('phone-preview');
    await width();
    await page.setViewportSize({ width: 1366, height: 840 });
    const text = (s) => page.locator(s).innerText();
    const click = async (locator) => {
      await locator.click();
      await ready();
    };
    const absent = async (name) => assert.equal(await button(name).count(), 0);
    await click(button('Банк B'));
    assert((await text('.patch-list')).startsWith('B00'));
    await page.locator('.sections button').last().click();
    await page.getByLabel('Поиск патча', { exact: true }).fill('A00');
    assert.equal(await page.locator('.patch-list li').count(), 1);
    assert.match(await text('.patch-list'), /Polar Arch/);
    await button('Подробности проверки').click();
    assert.match(await text('.hash code'), /^[0-9a-f]{64}$/);
    await shot('details');
    await page.keyboard.press('Escape');
    await button('В библиотеку').click();
    await button('Отмена').click();
    assert.equal(await text('nav .count'), '0');
    await button('В библиотеку').click();
    await shot('confirm');
    await click(button('Импортировать'));
    assert.equal(await text('nav .count'), '1');
    await click(button('В библиотеке'));
    await title('Polar Drift');
    await button('Удалить').click();
    await click(page.locator('dialog .primary'));
    assert.equal(await text('nav .count'), '0');
    await shot('removed');
    assert.equal(await page.getByLabel('Поиск банка', { exact: true }).inputValue(), '');
    assert.equal(await text('main h2'), 'Библиотека пуста');
    await click(button('Каталог'));
    await click(row('Twin Orbits'));
    assert.match(await text('.inline-warning'), /нет программ/);
    await click(row('Deep Meridian'));
    await absent('В библиотеку');
    assert.match(await text('.read-only'), /Только просмотр/);
    await click(row('Signal Garden'));
    assert.match(await text('.stats'), /Канал 16/);
    await click(button('Далее'));
    await title('Lunar Atlas');
    await click(row('Broken Compass'));
    await absent('В библиотеку');
    assert.match(await text('.error'), /Заголовок/);
    await click(row('Lost Echo'));
    await absent('В библиотеку');
    assert.match(await text('.error'), /SHA-256/);
    await shot('bad');
    await click(button('Korg N364'));
    await title('Violet Current');
    await click(row('Quiet Fault'));
    await absent('В библиотеку');
    assert.match(await text('.error'), /Заголовок/);
    await page.getByLabel('Тип файла').selectOption('all-data');
    await title('Solar Archive');
    assert.match(await text('.inline-warning'), /0x56/);
    await absent('В библиотеку');
    await shot('all');
    await page.getByLabel('Поиск банка', { exact: true }).fill('Zzz');
    await ready();
    assert.equal(await page.locator('.row').count(), 0);
    await page.locator('main .secondary').click();
    await title('Violet Current');
    await page.getByLabel('Поиск банка', { exact: true }).fill('36402');
    await title('Silver Crossing');
    await click(button('В библиотеку'));
    await click(button('Импортировать'));
    await click(page.locator('nav button').last());
    await title('Silver Crossing');
    assert.equal(await text('nav .count'), '1');
    await page.reload();
    await title('Polar Drift');
    assert.equal(await text('nav .count'), '0');
    for (const [w, h] of [
      [1024, 720],
      [832, 600],
      [768, 1024],
      [390, 844],
      [320, 640],
    ]) {
      await page.setViewportSize({ width: w, height: h });
      if (w <= 815) {
        await click(button('Каталог'));
        await click(row('Glass Valley'));
        await title('Glass Valley');
        await width();
        await button('К списку').click();
        await click(row('Polar Drift'));
      }
      await width();
      await title('Polar Drift');
      await shot('size' + w);
      if (w === 390) {
        await button('В библиотеку').click();
        await click(button('Импортировать'));
        await click(button('В библиотеке'));
        await button('Удалить').click();
        await click(page.locator('dialog .primary'));
        await shot('phone-removed');
        assert.match(await text('.file-list'), /Здесь пока нет банков/);
        await click(button('Каталог'));
      }
    }
    console.log(
      'UI: search, A/B, Combi, details, confirmations, isolated library, deletion, errors, 0x56, refresh and adaptive layout OK',
    );
    assert.deepEqual(issues, []);
    assert.deepEqual(requests, []);
    console.log('PASS, no runtime errors and no network requests');
  } catch (e) {
    await shot('failed');
    console.log(issues, requests);
    throw e;
  }
} finally {
  await browser.close();
}
