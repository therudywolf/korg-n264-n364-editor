import { describe, expect, it, vi } from 'vitest';
import { PublicCatalog } from '../../../src/main/sysexdb/service/catalog';
import { Gateway, type Response } from '../../../src/main/sysexdb/service/transport';
import { parseSyx } from '../../../src/shared/library/syxFile';
import {
  active,
  config,
  deferred,
  detail,
  device,
  ok,
  other,
  page,
  row,
  sample,
  sequence,
} from './fixtures';

function client(...responses: Response[]) {
  const { calls, transport } = sequence(...responses);
  const catalog = new PublicCatalog(new Gateway(config(transport)));
  return { calls, catalog };
}
async function inspect(data: unknown, listed: unknown = row) {
  const { catalog } = client(page([device]), page([listed]), ok(data));
  const result = await catalog.list('N264', 1, active());
  return (await catalog.details(result.items[0].entry, active())).card;
}

describe('A1 disabled service', () => {
  it.each([
    { enabled: false },
    { clientId: undefined },
    { clientId: ' ' },
    { clientId: 'bad\nvalue' },
  ])('does not invoke the transport for %o and leaves local import available', async (options) => {
    const transport = vi.fn();
    const gateway = new Gateway({ ...config(transport), ...options });
    await expect(new PublicCatalog(gateway).list('N264', 1, active())).rejects.toMatchObject({
      code: 'disabled',
    });
    expect(transport).not.toHaveBeenCalled();
    expect(parseSyx(sample).map((dump) => dump.patches.length)).toEqual([200, 200]);
  });
});

describe('A2 exact device resolution', () => {
  it.each(['Korg N-264', 'N264', 'n 264'])(
    'accepts %s and ignores similar devices',
    async (name) => {
      const { calls, catalog } = client(
        page([
          { ...device, id: 10, name: 'N264 Pro' },
          { ...device, id: 11, manufacturer: { name: 'Other' } },
          other,
          { ...device, name },
        ]),
        page([row]),
      );
      const result = await catalog.list('N264', 1, active());
      expect(result.items[0]).toMatchObject({ id: 26401, model: 'N264' });
      expect(calls.map((c) => c.path)).toEqual([
        '/api/v1/devices?q=Korg%20N-264&page=1&pageSize=50',
        '/api/v1/devices/900001/sysex?page=1&pageSize=50',
      ]);
    },
  );
  it('tries only the second N264 spelling after a miss', async () => {
    const { calls, catalog } = client(page([other]), page([device]), page([]));
    expect((await catalog.list('N264', 1, active())).totalCount).toBe(0);
    expect(calls[1].path).toContain('q=Korg%20N264&');
  });
  it('rejects candidates on different pages instead of choosing the first', async () => {
    const { calls, catalog } = client(
      page([device, ...Array(49).fill(other)], 1, 51),
      page([{ ...device, id: 7 }], 2, 51),
    );
    await expect(catalog.list('N264', 1, active())).rejects.toMatchObject({ code: 'ambiguous' });
    expect(calls).toHaveLength(2);
  });
  it('never substitutes N264 for N364', async () => {
    const { calls, catalog } = client(page([device]));
    await expect(catalog.list('N364', 1, active())).rejects.toMatchObject({ code: 'wrong-device' });
    expect(calls).toHaveLength(1);
  });
  it('resolves a moved device via search exactly once without using Location', async () => {
    const moved = { status: 301, json: { location: 'https://example.invalid/' } };
    const { calls, catalog } = client(
      page([device]),
      moved,
      page([{ ...device, id: 42 }]),
      page([]),
    );
    await catalog.list('N264', 1, active());
    expect(calls[3].path).toContain('/devices/42/sysex');
    expect(calls.every((c) => c.redirect === 'error' && !c.path.includes('://'))).toBe(true);
    const loop = client(page([device]), moved, page([device]), moved);
    await expect(loop.catalog.list('N264', 1, active())).rejects.toMatchObject({
      code: 'catalog-changed',
    });
    expect(loop.calls).toHaveLength(4);
  });
});

describe('A3 paging and selection lifetime', () => {
  it('does not cache a superseded device lookup over a newer result for the same model', async () => {
    const late = deferred<Response>();
    const paths: string[] = [];
    const catalog = new PublicCatalog(
      new Gateway(
        config(async ({ path }) => {
          paths.push(path);
          if (paths.length === 1) return late.promise;
          return path.includes('?q=') ? page([device]) : page([]);
        }),
      ),
    );
    const first = catalog.list('N264', 1, active());
    await catalog.list('N264', 1, active());
    late.resolve(page([{ ...device, id: 923 }]));
    await expect(first).rejects.toMatchObject({ code: 'stale' });
    await catalog.list('N264', 1, active());
    expect(paths.at(-1)).toContain('/devices/900001/sysex');
    expect(paths).toHaveLength(4);
  });

  it('uses the server total, caches only the device and invalidates earlier handles', async () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({ ...row, id: row.id + i }));
    const { calls, transport } = sequence(
      page([device]),
      page(rows.slice(0, 2), 1, 5, 2),
      page(rows.slice(2, 4), 2, 5, 2),
      page(rows.slice(4), 3, 5, 2),
      page([other]),
      page([], 1, 0, 2),
    );
    const catalog = new PublicCatalog(new Gateway(config(transport)), 2);
    const first = await catalog.list('N264', 1, active());
    expect(first).toMatchObject({ page: 1, pageSize: 2, totalCount: 5 });
    expect((await catalog.list('N264', 2, active())).items[0].id).toBe(26403);
    expect((await catalog.list('N264', 3, active())).items).toHaveLength(1);
    expect(await catalog.list('N364', 1, active())).toMatchObject({
      items: [],
      totalCount: 0,
      model: 'N364',
    });
    await expect(catalog.details(first.items[0].entry, active())).rejects.toMatchObject({
      code: 'stale',
    });
    expect(calls.map((c) => c.path.split('?')[0])).toEqual([
      '/api/v1/devices',
      ...Array(3).fill('/api/v1/devices/900001/sysex'),
      '/api/v1/devices',
      '/api/v1/devices/900002/sysex',
    ]);
  });
  it('ignores a late reply even when transport ignores abort', async () => {
    const slow = deferred<Response>();
    const started = deferred<void>();
    const catalog = new PublicCatalog(
      new Gateway(
        config(async ({ path }) => {
          if (path.includes('900001')) {
            started.resolve();
            return slow.promise;
          }
          if (path.includes('900002')) return page([]);
          return page([device, other]);
        }),
      ),
    );
    const first = catalog.list('N264', 1, active());
    await started.promise;
    expect((await catalog.list('N364', 1, active())).items).toEqual([]);
    slow.resolve(page([row]));
    await expect(first).rejects.toMatchObject({ code: 'stale' });
  });
  it.each([page([row], 2, 51), page([], 1, 1), page([row], 1, 1, 0), page([row, row]), ok(null)])(
    'refuses a page with inconsistent shape %#',
    async (response) => {
      const { catalog } = client(page([device]), response);
      await expect(catalog.list('N264', 1, active())).rejects.toMatchObject({
        code: 'invalid-response',
      });
    },
  );
});

describe('A4 public list and detail', () => {
  it('maps only public fields and sends no other header', async () => {
    const { calls, catalog } = client(
      page([device]),
      page([{ ...row, extra: 1 }]),
      ok({ ...detail, extra: { unknown: true } }),
    );
    const first = await catalog.list('N264', 1, active());
    const entry = first.items[0].entry;
    expect(JSON.stringify(first)).not.toContain('description');
    await expect(catalog.details('26401', active())).rejects.toMatchObject({ code: 'stale' });
    const { card } = await catalog.details(entry, active());
    expect(card).toMatchObject({ uploadedOn: null, type: null, entry, size: 68586, blocked: null });
    expect(card).not.toHaveProperty('extra');
    expect(calls).toHaveLength(3);
    for (const request of calls) {
      expect(request.method).toBe('GET');
      expect(request.headers).toEqual({ 'SysexDB-Client-Id': 'example-test-id' });
    }
  });
  it.each([
    null,
    { isPrivate: true },
    { isPrivate: null },
    { id: 0 },
    { id: '26401' },
    { device },
    { type: {} },
    { status: null },
    { fileFormat: [] },
    { uploadedOn: 'wrong' },
  ])('rejects malformed or private rows and details %#', async (change) => {
    const bad = change === null ? null : { ...row, ...change };
    await expect(inspect(detail, bad)).rejects.toHaveProperty('code');
    await expect(inspect(change === null ? null : { ...detail, ...change })).rejects.toHaveProperty(
      'code',
    );
  });
  it.each([
    { id: 26402 },
    { fileFormat: 'mid' },
    { status: 'invalid' },
    { device: { ...row.device, name: 'N364' } },
    { device: { ...row.device, id: 17 } },
  ])('rejects changed identity or status %#', async (change) => {
    await expect(inspect({ ...detail, ...change })).rejects.toHaveProperty('code');
  });
});

describe('A5 credits without navigation', () => {
  it('preserves licensed plain text and ties the credit to the selected source', async () => {
    expect((await inspect(detail)).credit).toEqual({
      license: 'CC-BY-SA-4.0',
      author: row.uploadedBy,
      text: row.description,
    });
    const terms = await inspect({
      ...detail,
      descriptionLicense: 'LicenseRef-SysexDB-Terms',
      uploadedBy: null,
    });
    expect(terms.source).toBe(row.url);
    expect(terms.credit).toEqual({ license: 'LicenseRef-SysexDB-Terms', text: row.description });
  });
  it.each([
    { uploadedBy: null },
    { uploadedBy: ' ' },
    { descriptionLicense: 'unknown' },
    { descriptionLicense: null },
    { url: 'http://www.sysexdb.com/test-only/26401' },
    { url: 'https://x@www.sysexdb.com/test-only/26401' },
    { url: 'https://www.sysexdb.com.evil.invalid/test-only/26401' },
    { url: 'https://www.sysexdb.com/test-only/26402' },
    { url: row.url + '?next=1' },
  ])('hides unlicensed or unattributable text %#', async (change) => {
    const card = await inspect({ ...detail, ...change });
    expect(card.credit).toBeNull();
    expect(JSON.stringify(card)).not.toContain(row.description);
    if ('url' in change) expect(card.source).toBeNull();
  });
});
