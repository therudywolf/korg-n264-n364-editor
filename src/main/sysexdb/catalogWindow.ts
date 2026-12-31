import { BrowserWindow } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { CatalogResult } from '../../shared/ipc';
import { bindCatalog } from './catalogIpc';
import { bindCatalog as bindService } from './service/ipc';
import { openBankDocument } from './documentWindow';
import { localSession, restrictWindow } from './isolatedWindow';
import type { RequestTransfer } from './transferBroker';

const catalogs = {
  offline: { name: 'catalog', title: 'SysexDB · Offline', bind: bindCatalog },
  service: { name: 'service', title: 'SysexDB · Mock', bind: bindService },
} as const;
type Kind = keyof typeof catalogs;

/** The modal owns a private catalog host. Its narrow bridge has no editor or file methods. */
export class CatalogWindow {
  requestTransfer?: RequestTransfer;
  private readonly partitions: Partial<Record<Kind, Electron.Session>> = {};
  private child: BrowserWindow | null = null;
  private locked = false;

  constructor(
    private readonly owner: BrowserWindow,
    readonly serviceEnabled = false,
  ) {}

  get active(): boolean {
    return this.locked;
  }

  /** Temporarily expose the destination without dropping the catalog's private session. */
  presentEditor(): () => void {
    const child = this.child;
    if (this.active && (!child || child.isDestroyed() || !child.isVisible())) {
      throw new Error('Catalog is opening or closing');
    }
    if (child) child.hide();
    if (this.owner.isMinimized()) this.owner.restore();
    this.owner.focus();
    return () => {
      if (child && !child.isDestroyed() && !this.owner.isDestroyed()) child.show();
    };
  }

  async open(kind: Kind = 'offline'): Promise<CatalogResult> {
    if (kind !== 'offline' && (kind !== 'service' || !this.serviceEnabled)) return 'failed';
    if (this.active) {
      if (this.child && !this.child.isDestroyed() && this.child.isVisible()) this.child.focus();
      return 'busy';
    }
    this.locked = true;
    try {
      const { name, title, bind } = catalogs[kind];
      const page = join(__dirname, '../' + name + '/index.html');
      const partition = (this.partitions[kind] ??= localSession(
        kind + '-catalog-' + this.owner.id,
        pathToFileURL(page).href,
      ));
      const child = new BrowserWindow({
        parent: this.owner,
        modal: true,
        show: false,
        width: 1190,
        height: 800,
        minWidth: 720,
        minHeight: 540,
        backgroundColor: '#0c1012',
        title,
        webPreferences: {
          preload: join(__dirname, '../preload/' + name + '.js'),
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
      this.child = child;
      const destroy = () => {
        if (!child.isDestroyed()) child.destroy();
      };
      this.owner.once('closed', destroy);
      let dispose: (() => void) | undefined;
      try {
        restrictWindow(child);
        const contents = child.webContents;
        dispose = bind(contents, (seed) => openBankDocument(seed, child, this.requestTransfer));
        let failed = false;
        contents.once('render-process-gone', () => {
          failed = true;
          destroy();
        });
        const closed = new Promise<void>((resolve) => child.once('closed', () => resolve()));
        await Promise.race([child.loadFile(page), closed]);
        if (!child.isDestroyed()) child.show();
        await closed;
        return failed ? 'failed' : 'closed';
      } finally {
        dispose?.();
        this.owner.removeListener('closed', destroy);
        destroy();
        this.child = null;
        await partition.clearData();
      }
    } catch {
      return 'failed';
    } finally {
      this.locked = false;
    }
  }
}
