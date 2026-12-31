import { BrowserWindow, dialog } from 'electron';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DocumentSeed } from './catalog';
import { serializeDocument } from './documentExport';
import { localSession, restrictWindow } from './isolatedWindow';
import type { RequestTransfer } from './transferBroker';

const page = join(__dirname, '../renderer/index.html');
const pageURL = pathToFileURL(page).href;
const documents = new Set<BrowserWindow>();

/** Only this document can propose its own edits to its original owner. */
export async function openBankDocument(
  seed: DocumentSeed,
  catalog: BrowserWindow,
  requestTransfer?: RequestTransfer,
): Promise<void> {
  if (catalog.isDestroyed()) throw new Error('Catalog closed');
  const partition = localSession(
    'bank-document-' + randomUUID(),
    pageURL,
    new URL('assets/', pageURL).href,
  );
  const win = new BrowserWindow({
    title: seed.title + ' · SysexDB Offline',
    width: 1160,
    height: 800,
    minWidth: 1000,
    minHeight: 610,
    backgroundColor: '#15171b',
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/document.js'),
      session: partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      webSecurity: true,
      webviewTag: false,
      devTools: false,
    },
  });
  documents.add(win);
  const destroy = () => {
    if (!win.isDestroyed()) win.destroy();
  };
  win.once('closed', () => {
    documents.delete(win);
    void partition.clearData().catch(() => undefined);
  });
  // Closing a catalog cancels pending opens. A ready document has no parent.
  catalog.once('closed', destroy);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    restrictWindow(win);
    const contents = win.webContents;
    const valid = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
      event.sender === contents &&
      event.senderFrame === contents.mainFrame &&
      contents.getURL() === pageURL;
    let loaded = false;
    let saving = false;
    let reviewing = false;
    contents.ipc.handle('document:load', (event) => {
      if (!valid(event) || loaded) throw new Error('Document unavailable');
      loaded = true;
      return seed;
    });
    contents.ipc.handle('document:review', async (event, selection: unknown) => {
      if (!valid(event) || !loaded || !requestTransfer) return 'unavailable';
      if (reviewing || saving) return 'busy';
      reviewing = true;
      try {
        return await requestTransfer(win, seed, selection);
      } finally {
        reviewing = false;
      }
    });
    contents.ipc.handle('document:save', async (event, edits: unknown) => {
      if (!valid(event) || !loaded || saving || reviewing) return 'failed';
      saving = true;
      try {
        const bytes = serializeDocument(seed, edits);
        const choice = await dialog.showSaveDialog(win, {
          title: 'Save bank copy',
          defaultPath: seed.model + ' - ' + seed.title + '.syx',
          filters: [{ name: 'Korg SysEx', extensions: ['syx'] }],
        });
        if (choice.canceled || !choice.filePath || win.isDestroyed()) return 'cancelled';
        if (extname(choice.filePath).toLowerCase() !== '.syx') return 'failed';
        await writeFile(choice.filePath, bytes);
        return 'saved';
      } catch {
        return 'failed';
      } finally {
        saving = false;
      }
    });
    win.on('close', (event) => {
      if (saving) event.preventDefault();
    });
    contents.on('will-prevent-unload', (event) => {
      const answer = dialog.showMessageBoxSync(win, {
        type: 'warning',
        buttons: ['Keep editing', 'Discard changes'],
        defaultId: 0,
        cancelId: 0,
        message: 'Discard changes to ' + seed.title + '?',
        detail: 'Use Save copy to keep your edits in a .syx file.',
      });
      if (answer === 1) event.preventDefault();
    });
    contents.once('render-process-gone', destroy);
    const ready = new Promise<void>((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('Document load timed out')), 15000);
      contents.ipc.once('document:ready', (event) => {
        if (valid(event) && loaded) resolve();
        else reject(new Error('Unexpected document frame'));
      });
      win.once('closed', () => reject(new Error('Closed during setup')));
    });
    await Promise.all([win.loadFile(page), ready]);
    if (catalog.isDestroyed() || win.isDestroyed()) throw new Error('Closed during setup');
    win.show();
  } catch (error) {
    destroy();
    throw error;
  } finally {
    clearTimeout(timeout);
    catalog.removeListener('closed', destroy);
  }
}
