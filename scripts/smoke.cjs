#!/usr/bin/env electron
/**
 * Visual smoke test with the synthetic All-Data generator used for the README.
 * Load the built renderer, simulate a dump and save the rendered view under out/.
 *
 * Run in a desktop (GUI) session with:
 *   npm run build
 *   npx electron scripts/smoke.cjs
 */
'use strict';
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out');
const OUTPNG = process.env.SMOKE_OUT || path.join(OUT, 'n364-smoke.png');

// Minimal stub handlers for the channels the renderer calls (so window.api works).
const stub = (ch, val) => ipcMain.handle(ch, () => val);
stub('midi:listPorts', { inputs: [], outputs: [], available: false });
stub('midi:openInput', false);
stub('midi:openOutput', false);
stub('midi:close', undefined);
stub('midi:send', false);
stub('midi:sendQueue', false);
stub('midi:sendAllData', false);
stub('midi:paramChange', false);
stub('file:openSyx', null);
stub('file:openSyxMany', []);
stub('file:saveSyx', null);
stub('file:exportPcg', null);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const errors = [];
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    show: false,
    webPreferences: {
      preload: path.join(OUT, 'preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  // The details come on the event ('info' | 'warning' | 'error'); Electron 45
  // marks the positional (level, message) arguments as deprecated.
  win.webContents.on('console-message', (e) => {
    if (e.level === 'warning' || e.level === 'error') errors.push(`console[${e.level}]: ${e.message}`);
  });
  win.webContents.on('render-process-gone', (_e, d) => errors.push(`render-gone: ${JSON.stringify(d)}`));

  await win.loadFile(path.join(OUT, 'renderer/index.html'));
  await sleep(1500);

  // Generate only local synthetic data. No hardware capture is read.
  const { makeDemoFrame } = await import('../tools/load-demo.mjs');
  const msg = await makeDemoFrame();
  win.webContents.send('midi:message', { bytes: msg, deltaTime: 0 });
  await sleep(1500);

  // Select the first program so the editor + interactive graphs render.
  await win.webContents
    .executeJavaScript(`(() => { const li = document.querySelector('.patchlist li'); if (li) li.click(); return !!li; })()`)
    .catch((e) => errors.push('exec: ' + e.message));
  await sleep(800);

  // Switch to a requested editor tab (default Effects) to show real controls.
  const tab = process.env.SMOKE_TAB || 'Effects';
  await win.webContents
    .executeJavaScript(
      `(() => { const b = [...document.querySelectorAll('.segmented button')].find(x => x.textContent.trim() === ${JSON.stringify(tab)}); if (b) b.click(); return !!b; })()`,
    )
    .catch((e) => errors.push('tab: ' + e.message));
  await sleep(1200);

  // Optionally click any button by exact text (e.g. the "Global" selector).
  if (process.env.SMOKE_CLICK) {
    await win.webContents
      .executeJavaScript(
        `(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === ${JSON.stringify(process.env.SMOKE_CLICK)} && !x.disabled); if (b) b.click(); return !!b; })()`,
      )
      .catch((e) => errors.push('click: ' + e.message));
    await sleep(1400);
  }

  const counts = await win.webContents
    .executeJavaScript(`({ patches: document.querySelectorAll('.patchlist li').length, params: document.querySelectorAll('.param-row').length, title: (document.querySelector('.editor h2')||{}).textContent || '' })`)
    .catch(() => ({}));

  const img = await win.webContents.capturePage();
  fs.writeFileSync(OUTPNG, img.toPNG());
  console.log('SMOKE_OK wrote ' + OUTPNG);
  console.log('COUNTS ' + JSON.stringify(counts));
  if (errors.length) console.log('RENDERER_ERRORS:\n' + errors.join('\n'));
  else console.log('RENDERER_ERRORS: none');
  app.quit();
}).catch((error) => {
  console.error('SMOKE_FAIL', error.message);
  app.exit(1);
});

app.on('window-all-closed', () => app.quit());
setTimeout(() => { console.log('SMOKE_TIMEOUT'); app.exit(1); }, 20000);
