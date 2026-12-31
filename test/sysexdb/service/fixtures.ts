import type { Request, Response, Transport } from '../../../src/main/sysexdb/service/transport';
import { catalogItems, generateSyx } from '../../../src/shared/sysexdb/synthetic';

export const sample = generateSyx(catalogItems[0]);
export const device = { id: 900001, name: 'N-264', manufacturer: { id: 900003, name: 'Korg' } };
export const other = { ...device, id: 900002, name: 'N364' };
export const row = {
  id: 26401,
  url: 'https://www.sysexdb.com/test-only/26401',
  device: { id: device.id, name: 'N264', manufacturer: 'Korg' },
  type: null,
  uploadedOn: null,
  uploadedBy: 'Synthetic author',
  fileFormat: 'syx',
  status: 'uploaded',
  isPrivate: false,
  description: '<img src=x onerror=alert(0)>',
  descriptionLicense: 'CC-BY-SA-4.0',
};
export const detail = {
  ...row,
  sizeInBytes: 68_586,
  analysis: {
    manufacturerId: '42',
    modelId: '35',
    checksum: 'notChecked',
    problems: [],
    messageCount: 2,
    sha256: '182aa7ac6558bddb6fd7a43965b1c707de9ab72570a34867f978e7eaa9d352d2',
  },
};
export const ok = (json: unknown): Response => ({ status: 200, json });
export const page = (items: unknown[], number = 1, totalCount = items.length, pageSize = 50) =>
  ok({ items, page: number, totalCount, pageSize });
export const stream = (chunks: Uint8Array[] = [sample]): Response => ({
  status: 200,
  contentType: 'application/octet-stream',
  body: (async function* () {
    for (const part of chunks) yield part;
  })(),
});
export const active = () => new AbortController().signal;
export const config = (transport: Transport) => ({
  enabled: true,
  clientId: 'example-test-id',
  transport,
});
export function sequence(...responses: Response[]) {
  const calls: Request[] = [];
  const transport: Transport = async (request) => {
    calls.push(request);
    const response = responses.shift();
    if (!response) throw Error('Unexpected request');
    return response;
  };
  return { calls, transport };
}
export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}
