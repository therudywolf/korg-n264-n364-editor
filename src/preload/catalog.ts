import { contextBridge, ipcRenderer } from 'electron';
import type { CatalogHost } from '../shared/sysexdb/desktop';

// Only summary requests and one-use tickets. No editor bridge or document bytes.
const host: CatalogHost = {
  dispatch: (request) => ipcRenderer.invoke('catalog:dispatch', request),
};
contextBridge.exposeInMainWorld('catalogHost', host);
