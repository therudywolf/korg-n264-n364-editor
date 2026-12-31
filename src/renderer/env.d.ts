/// <reference types="vite/client" />
import type { RendererApi } from '../shared/ipc';
import type { CatalogHost, BankDocumentApi } from '../shared/sysexdb/desktop';

declare global {
  interface Window {
    api: RendererApi;
    catalogHost?: CatalogHost;
    bankDocument?: BankDocumentApi;
  }
}

export {};
