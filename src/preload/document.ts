import { contextBridge, ipcRenderer } from 'electron';
import type { BankDocumentApi } from '../shared/sysexdb/desktop';

const bankDocument: BankDocumentApi = {
  load: () => ipcRenderer.invoke('document:load'),
  ready: () => ipcRenderer.send('document:ready'),
  review: (patches) => ipcRenderer.invoke('document:review', patches),
  save: (edits) => ipcRenderer.invoke('document:save', edits),
};
contextBridge.exposeInMainWorld('bankDocument', bankDocument);
