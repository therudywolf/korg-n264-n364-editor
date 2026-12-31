import { session, type BrowserWindow } from 'electron';

/** A private non-persistent storage partition. Never change the editor's session. */
export function localSession(key: string, pageURL: string, assets?: string): Electron.Session {
  const isolated = session.fromPartition(key, { cache: false });
  isolated.setPermissionCheckHandler(() => false);
  isolated.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
  isolated.on('will-download', (event) => event.preventDefault());
  isolated.webRequest.onBeforeRequest(({ resourceType, url }, respond) => {
    const allowed =
      resourceType === 'mainFrame'
        ? url === pageURL
        : !!assets &&
          (resourceType === 'script' || resourceType === 'stylesheet') &&
          url.startsWith(assets) &&
          /^[a-zA-Z0-9_-]+\.(js|css)$/.test(url.slice(assets.length));
    respond({ cancel: !allowed });
  });
  return isolated;
}

export function restrictWindow(win: BrowserWindow): void {
  win.setMenu(null);
  const contents = win.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-frame-navigate', (event) => event.preventDefault());
  contents.on('will-attach-webview', (event) => event.preventDefault());
}
