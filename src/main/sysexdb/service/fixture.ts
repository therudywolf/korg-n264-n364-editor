/** The opt-in demo's only transport. Everything here is synthetic, including authorization. */
import { setTimeout as delay } from 'node:timers/promises';
import { catalogItems, generateSyx, type CatalogItem } from '../../../shared/sysexdb/synthetic';
import { digests as pins } from '../catalog';
import { Budget, type Transport } from './transport';

const clientId = 'local-synthetic-client';
const budget = new Budget();
const devices = [
  { id: 900001, name: 'N-264', manufacturer: { name: 'Korg' } },
  { id: 900002, name: 'N364', manufacturer: { name: 'Korg' } },
];
// The empty N364 page is deliberate and says nothing about the live catalog.
const available = catalogItems.filter((item) => item.model === 'N264');
const unavailable = {
  ...available[0],
  id: 26409,
  title: 'Static Garden',
  description: 'Синтетическая карточка файла .mid. Содержимое недоступно.',
};
const items = [...available, unavailable];

function info(item: CatalogItem) {
  return {
    id: item.id,
    device: { id: devices[0].id, manufacturer: 'Korg', name: devices[0].name },
    url: 'https://www.sysexdb.com/test-only/' + item.id,
    type: item.title,
    uploadedOn: '2026-01-02T00:00:00Z',
    uploadedBy: 'N-Series Demo',
    isPrivate: false,
    status: 'uploaded',
    fileFormat: item.id === 26409 ? 'mid' : 'syx',
    description:
      item.id === 26402 ? 'Пример текста с разметкой <em>Glass Valley</em>.' : item.description,
    descriptionLicense:
      item.id === 26403 ? null : item.id % 2 === 0 ? 'LicenseRef-SysexDB-Terms' : 'CC-BY-SA-4.0',
  };
}

export function demoConfig(shared = budget, firstChunkDelayMs = 0) {
  let approved: boolean | undefined;
  let code = '';
  let access = '';
  let refresh = '';
  const transport: Transport = async ({ path, form, headers, signal }) => {
    if (path === '/connect/device' && form?.client_id === clientId && form.scope === 'sysex.read') {
      approved = undefined;
      code = crypto.randomUUID();
      return {
        status: 200,
        json: {
          user_code: 'DEMO-0264',
          device_code: code,
          expires_in: 180,
          interval: 2,
        },
      };
    }
    if (
      path === '/connect/token' &&
      code &&
      form?.device_code === code &&
      form.client_id === clientId
    ) {
      if (approved === undefined) return { status: 400, json: { error: 'authorization_pending' } };
      code = '';
      if (!approved) return { status: 400, json: { error: 'access_denied' } };
      access = crypto.randomUUID();
      refresh = crypto.randomUUID();
      return {
        status: 200,
        json: {
          access_token: access,
          refresh_token: refresh,
          token_type: 'Bearer',
          expires_in: 3600,
          scope: 'sysex.read',
        },
      };
    }
    if (path === '/connect/revoke' && form?.client_id === clientId) {
      if (form.token === access) access = '';
      if (form.token === refresh) refresh = '';
      return { status: 200 };
    }
    const original = /^\/api\/v1\/sysex\/(\d+)\/content\?format=original$/.exec(path);
    if (original) {
      if (!access || headers.Authorization !== 'Bearer ' + access) return { status: 401 };
      const item = available.find((item) => item.id === Number(original[1]));
      if (!item) return { status: 404 };
      return {
        status: 200,
        contentType: 'application/octet-stream',
        body: (async function* () {
          // Give the person using the demo time to cancel before synthesizing any data.
          if (firstChunkDelayMs) await delay(firstChunkDelayMs, undefined, { signal });
          if (signal.aborted) return;
          const bytes = generateSyx(item);
          for (let i = 0; i < bytes.length && !signal.aborted; i += 4096)
            yield bytes.subarray(i, i + 4096);
        })(),
      };
    }
    if (headers['SysexDB-Client-Id'] !== clientId || headers.Authorization) return { status: 401 };
    const [route, query] = path.split('?');
    const params = new URLSearchParams(query);
    const page = Number(params.get('page')),
      pageSize = Number(params.get('pageSize'));
    const list = (rows: unknown[]) => ({
      status: 200,
      json: {
        items: rows.slice((page - 1) * pageSize, page * pageSize),
        page,
        pageSize,
        totalCount: rows.length,
      },
    });
    if (route === '/api/v1/devices') return list(devices);
    if (route === '/api/v1/devices/900002/sysex') return list([]);
    if (route === '/api/v1/devices/900001/sysex') return list(items.map(info));
    const item = items.find((item) => route === '/api/v1/sysex/' + item.id);
    if (!item) return { status: 404 };
    return {
      status: 200,
      json: {
        ...info(item),
        sizeInBytes: item.size,
        analysis:
          item.id === 26409
            ? null
            : {
                manufacturerId: '42',
                modelId: item.id === 26405 ? null : '35',
                messageCount: item.messageCount,
                checksum: 'notChecked',
                problems: [],
                sha256: pins[item.id],
              },
      },
    };
  };
  return {
    enabled: true,
    clientId,
    pageSize: 5,
    budget: shared,
    transport,
    decideInMock: (allow: boolean) => {
      approved = allow;
    },
  };
}
