import { contextBridge, ipcRenderer } from 'electron';
import type { ServiceBridge } from '../shared/sysexdb/service';

const service: ServiceBridge = {
  dispatch: (command) => ipcRenderer.invoke('catalog:service', command),
};
contextBridge.exposeInMainWorld('sysexDemo', service);
