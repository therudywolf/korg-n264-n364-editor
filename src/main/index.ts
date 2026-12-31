/** Electron main entry: creates a hardened window and wires IPC. */

import { app, BrowserWindow, session, shell } from 'electron';
import { join } from 'node:path';
import { registerIpc } from './ipc';
import { MidiService } from './midi/MidiService';
import { CatalogWindow } from './sysexdb/catalogWindow';
import { offlinePackage } from '../shared/offlinePackage';
import { mockSwitch, serviceMockEnabled } from '../shared/sysexdb/service';

const isDev = !app.isPackaged;
const sysexDbMock = serviceMockEnabled(process.argv.slice(1));
const isolated = offlinePackage || sysexDbMock;
const fileOnly = isolated || process.argv.includes('--no-midi');

if (isolated) {
  for (const option of [
    'no-midi',
    'disable-background-networking',
    'disable-component-update',
    'disable-sync',
  ]) {
    if (!app.commandLine.hasSwitch(option)) app.commandLine.appendSwitch(option);
  }
}

function createWindow(): void {
  const mockSession = sysexDbMock
    ? session.fromPartition('sysexdb-mock-editor', { cache: false })
    : undefined;
  if (isolated) {
    const local = mockSession ?? session.defaultSession;
    local.setPermissionCheckHandler(() => false);
    local.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
    local.webRequest.onBeforeRequest(({ url }, respond) => {
      respond({ cancel: !/^(file|blob|data):/.test(url) });
    });
  }
  const win = new BrowserWindow({
    width: 1320,
    height: 820,
    minWidth: 1080,
    minHeight: 600,
    show: false,
    title: offlinePackage ? 'N364 Offline' : 'N364 Editor & Librarian',
    backgroundColor: '#15171b',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      ...(mockSession && { session: mockSession, additionalArguments: [mockSwitch] }),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  // File-only launches must never construct the service or load its native addon.
  const service = fileOnly ? null : new MidiService();
  registerIpc(win, new CatalogWindow(win, sysexDbMock), service);
  win.once('ready-to-show', () => win.show());

  // Security: deny popups and block navigation to anything but our renderer.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!fileOnly) void shell.openExternal(url);
    return { action: 'deny' };
  });
  const devUrl = isDev && !fileOnly && process.env['ELECTRON_RENDERER_URL'];
  win.webContents.on('will-navigate', (event) => {
    if (devUrl && new URL(event.url).origin === new URL(devUrl).origin) return;
    event.preventDefault();
  });

  if (devUrl) void win.loadURL(devUrl);
  else void win.loadFile(join(__dirname, '../renderer/index.html'));
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
