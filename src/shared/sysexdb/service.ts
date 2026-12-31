/** The service demo has its own preload. No request URLs, headers, raw dumps or tokens. */
import type { Model } from './synthetic';
import type { Preview } from '../../main/sysexdb/preview';

export const mockSwitch = '--sysexdb-mock';

/** Opt in for this launch only. No environment, file, URL or persisted preference. */
export function serviceMockEnabled(args: readonly string[]): boolean {
  const end = args.indexOf('--');
  const switches = (end < 0 ? args : args.slice(0, end)).filter(
    (arg) => arg === mockSwitch || arg.startsWith(mockSwitch + '='),
  );
  return switches.length === 1 && switches[0] === mockSwitch;
}

export type CatalogRow = {
  entry: string;
  model: Model;
  id: number;
  type: string | null;
  uploadedOn: string | null;
  status: string;
  fileFormat: string;
};
export type CatalogPage = {
  model: Model;
  items: CatalogRow[];
  page: number;
  pageSize: number;
  totalCount: number;
};
export type Credit =
  | { license: 'CC-BY-SA-4.0'; author: string; text: string }
  | { license: 'LicenseRef-SysexDB-Terms'; text: string };
export type CatalogDetail = CatalogRow & {
  source: string | null;
  credit: Credit | null;
  size: number | null;
  messageCount: number | null;
  checksum: 'valid' | 'invalid' | 'notChecked' | null;
  modelId: string | null;
  sha256: string | null;
  blocked: 'unsupported' | 'analysis' | null;
};
export type FaultCode =
  | 'disabled'
  | 'wrong-device'
  | 'ambiguous'
  | 'catalog-changed'
  | 'invalid-response'
  | 'stale'
  | 'busy'
  | 'unsupported'
  | 'analysis'
  | 'integrity'
  | 'mime'
  | 'invalid-frame'
  | 'client-id'
  | 'sign-in'
  | 'denied'
  | 'missing'
  | 'rate-limited'
  | 'unavailable'
  | 'redirect'
  | 'network'
  | 'timeout'
  | 'cancelled'
  | 'expired'
  | 'revoke-failed';
export type Fault = { code: FaultCode; retryAtMs?: number };
export type AuthView =
  | { state: 'signed-out' }
  | { state: 'pending'; userCode: string; expiresAtMs: number; submitted: boolean }
  | { state: 'connected'; expiresAtMs: number };
export type ServiceCommand =
  | { action: 'list'; model: Model; page: number }
  | { action: 'details' | 'download'; entry: string }
  | { action: 'import'; ticket: string }
  | { action: 'startAuth' | 'activate' | 'deny' | 'cancelAuth' | 'logout' | 'status' | 'discard' };
export type ServiceView = {
  page: CatalogPage | null;
  detail: CatalogDetail | null;
  auth: AuthView;
  preview: Exclude<Preview, { state: 'reject' }> | null;
  previewExpiresAtMs: number | null;
  error: Fault | null;
  opened: boolean;
};
export type ServiceBridge = { dispatch(command: ServiceCommand): Promise<ServiceView> };
