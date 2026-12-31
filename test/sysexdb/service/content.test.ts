import { afterEach, describe, expect, it, vi } from 'vitest';
import { PublicCatalog } from '../../../src/main/sysexdb/service/catalog';
import { Content } from '../../../src/main/sysexdb/service/content';
import { Budget, Gateway, fault, type Response } from '../../../src/main/sysexdb/service/transport';
import {
  active,
  config,
  deferred,
  detail,
  device,
  ok,
  page,
  row,
  sample,
  sequence,
  stream,
} from './fixtures';

afterEach(() => vi.useRealTimers());

async function scenario(response: Response, next: Response = ok(detail)) {
  const { calls, transport } = sequence(page([device]), page([row]), ok(detail), next, response);
  const gateway = new Gateway(config(transport));
  const catalog = new PublicCatalog(gateway);
  const [first] = (await catalog.list('N264', 1, active())).items;
  const selected = await catalog.details(first.entry, active());
  const content = new Content(gateway, catalog);
  const access = vi.fn(() => 'fake-access');
  const download = () => content.download(selected, access);
  return { calls, content, access, download, selected, catalog };
}

describe('C1 bounded, single-use original', () => {
  it.each([undefined, null, sample.length])(
    'validates streamed chunks when Content-Length is %s',
    async (contentLength) => {
      const ctx = await scenario({
        ...stream([sample.subarray(0, 7), sample.subarray(7)]),
        contentLength,
      });
      const result = await ctx.download();
      if (result.state !== 'eligible') throw Error('Expected pair');
      const { calls, content } = ctx;
      expect(calls.slice(0, 4).every((r) => !('Authorization' in r.headers))).toBe(true);
      expect(calls[4]).toMatchObject({
        method: 'GET',
        path: '/api/v1/sysex/26401/content?format=original',
        headers: { Authorization: 'Bearer fake-access' },
        redirect: 'error',
      });
      expect(result.sections).toHaveLength(2);
      expect(JSON.stringify(result)).not.toMatch(/raw|device_code|fake-access/);
      expect(() => content.consume('other')).toThrow('stale');
      await expect(ctx.download()).rejects.toMatchObject({ code: 'busy' });
      const doc = content.consume(result.ticket);
      expect(doc.programs).toHaveLength(200);
      expect(doc.combinations).toHaveLength(200);
      expect(doc.programs[0].originalRaw).not.toBe(doc.programs[0].raw);
      expect(() => content.consume(result.ticket)).toThrow('stale');
      expect(calls).toHaveLength(5);
    },
  );
  it.each([
    ['missing MIME', () => ({ ...stream(), contentType: undefined }), 'mime'],
    ['MIME', () => ({ ...stream(), contentType: 'text/html' }), 'mime'],
    ['single excess byte', () => stream([sample, Uint8Array.of(0)]), 'integrity'],
    ['huge chunk', () => stream([new Uint8Array(77_698)]), 'integrity'],
    ['short', () => stream([sample.slice(1)]), 'integrity'],
    ['empty chunk', () => stream([new Uint8Array(), sample]), 'integrity'],
    ['false length', () => ({ ...stream(), contentLength: 1 }), 'integrity'],
    ['missing stream', () => ({ ...stream(), body: undefined }), 'integrity'],
    ['SHA-256', () => stream([sample.slice().reverse()]), 'integrity'],
    ['partial response', () => ({ ...stream(), status: 206 }), 'invalid-response'],
    ['redirect', () => ({ ...stream(), status: 301 }), 'redirect'],
    ['redirect 307', () => ({ ...stream(), status: 307 }), 'redirect'],
  ] as const)('rejects %s without another attempt', async (_name, make, code) => {
    const ctx = await scenario(make());
    await expect(ctx.download()).rejects.toMatchObject({ code });
    expect(ctx.calls).toHaveLength(5);
    expect(ctx.calls.at(-1)?.signal.aborted).toBe(true);
    expect(() => ctx.content.consume('other')).toThrow('stale');
  });
  it('terminates the producer before reading past the limit', async () => {
    const later = vi.fn(),
      closed = vi.fn();
    const response = stream();
    response.body = (async function* () {
      try {
        yield sample;
        yield Uint8Array.of(1);
        later();
      } finally {
        closed();
      }
    })();
    const ctx = await scenario(response);
    await expect(ctx.download()).rejects.toThrow('integrity');
    expect(closed).toHaveBeenCalledOnce();
    expect(later).not.toHaveBeenCalled();
  });
  it('strips upstream exception details on abrupt stream termination', async () => {
    const response = stream();
    response.body = (async function* () {
      yield sample.slice(0, 10);
      throw Error('private-error');
    })();
    const ctx = await scenario(response);
    expect(await ctx.download().catch(fault)).toEqual({ code: 'network' });
    expect(ctx.calls).toHaveLength(5);
  });
  it.each(['cancel', 'timeout'])(
    'ignores a late body after %s, including duplicate clicks',
    async (mode) => {
      vi.useFakeTimers();
      const next = deferred<void>(),
        entered = deferred<void>();
      const ctx = await scenario({
        ...stream(),
        body: (async function* () {
          entered.resolve();
          await next.promise;
          yield sample;
        })(),
      });
      const result = ctx.download().catch(fault);
      await entered.promise;
      await expect(ctx.download()).rejects.toThrow('busy');
      if (mode === 'timeout') await vi.advanceTimersByTimeAsync(15_000);
      else ctx.content.discard();
      expect(await result).toEqual({ code: mode === 'cancel' ? 'cancelled' : 'timeout' });
      expect(ctx.calls.at(-1)?.signal.aborted).toBe(true);
      next.resolve();
      await vi.runAllTimersAsync();
      expect(ctx.calls).toHaveLength(5);
      expect(vi.getTimerCount()).toBe(0);
    },
  );
  it.each([
    { isPrivate: true },
    { id: 17 },
    { device: { ...row.device, id: 22 } },
    { fileFormat: 'mid' },
    { analysis: { ...detail.analysis, sha256: 'f'.repeat(64) } },
    { analysis: { ...detail.analysis, messageCount: 1 } },
    { analysis: { ...detail.analysis, modelId: null } },
    { sizeInBytes: 77_697 },
  ])('does not request access if the fresh card has changed %#', async (change) => {
    const ctx = await scenario(stream(), ok({ ...detail, ...change }));
    await expect(ctx.download()).rejects.toHaveProperty('code');
    expect(ctx.calls).toHaveLength(4);
    expect(ctx.access).not.toHaveBeenCalled();
  });
  it('keeps the original deadline and invalidates a ticket on discard', async () => {
    vi.useFakeTimers();
    for (const action of ['expire', 'discard']) {
      const ctx = await scenario(stream());
      const result = await ctx.download();
      if (result.state !== 'eligible') throw Error('Expected pair');
      if (action === 'expire') await vi.advanceTimersByTimeAsync(300_000);
      else ctx.content.discard();
      expect(() => ctx.content.consume(result.ticket)).toThrow(
        action === 'expire' ? 'expired' : 'stale',
      );
    }
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('C2 explicit, sanitized failures and backoff', () => {
  it.each([
    [401, 'sign-in'],
    [403, 'denied'],
    [404, 'missing'],
    [500, 'unavailable'],
    [503, 'unavailable'],
  ] as const)('maps content status %i once', async (status, code) => {
    const ctx = await scenario({
      status,
      json: { status, title: 'Do not echo', detail: 'private-error' },
    });
    expect(await ctx.download().catch(fault)).toEqual({ code });
    expect(ctx.calls).toHaveLength(5);
  });
  it('distinguishes an invalid public client ID from an expired OAuth session', async () => {
    const ctx = await scenario(stream(), { status: 401 });
    expect(await ctx.download().catch(fault)).toEqual({ code: 'client-id' });
    expect(ctx.access).not.toHaveBeenCalled();
  });
  it.each(['7', 'Thu, 01 Jan 2026 00:00:07 GMT', 'bad'])(
    'respects Retry-After %s without scheduling a download',
    async (retryAfter) => {
      vi.useFakeTimers();
      const now = Date.UTC(2026, 0, 1);
      vi.setSystemTime(now);
      const wait = retryAfter === 'bad' ? 60_000 : 7000;
      const ctx = await scenario({ status: 429, retryAfter });
      const expected = { code: 'rate-limited', retryAtMs: now + wait };
      expect(await ctx.download().catch(fault)).toEqual(expected);
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(await ctx.download().catch(fault)).toEqual(expected);
      expect(ctx.calls).toHaveLength(5);
      await vi.advanceTimersByTimeAsync(1);
      expect(ctx.calls).toHaveLength(5);
      // A new manual call is now allowed. The test transport has no further response.
      expect(await ctx.download().catch(fault)).toEqual({ code: 'network' });
      expect(ctx.calls).toHaveLength(6);
    },
  );
  it.each([false, true])('caps per-minute requests (bearer = %s)', (authorized) => {
    vi.useFakeTimers();
    const budget = new Budget();
    for (let i = 0; i < (authorized ? 120 : 60); i++) budget.check(authorized);
    expect(() => budget.check(authorized)).toThrow('rate-limited');
    vi.advanceTimersByTime(60_000);
    expect(() => budget.check(authorized)).not.toThrow();
  });
  it('counts unique files over rolling minute/hour windows and extends on revisits', () => {
    vi.useFakeTimers();
    const budget = new Budget();
    for (let i = 1; i <= 30; i++) budget.check(true, i);
    budget.check(true, 30);
    expect(() => budget.check(true, 31)).toThrow('rate-limited');
    vi.advanceTimersByTime(60_000);
    for (let i = 31; i <= 50; i++) budget.check(true, i);
    expect(() => budget.check(true, 51)).toThrow('rate-limited');
    vi.advanceTimersByTime(3_540_000);
    expect(() => budget.check(true, 51)).not.toThrow();
  });
});

describe('C3 metadata stays visible without a content request', () => {
  it.each([
    { fileFormat: 'mid' },
    { fileFormat: 'pcg' },
    { fileFormat: 'other' },
    { status: 'reportedNotWorking' },
    { status: 'unknown' },
    { sizeInBytes: null },
    { analysis: null },
    { analysis: { ...detail.analysis, checksum: 'invalid' } },
    { analysis: { ...detail.analysis, checksum: 'other' } },
    { analysis: { ...detail.analysis, problems: ['untrusted'] } },
    { analysis: { ...detail.analysis, modelId: '34' } },
    { analysis: { ...detail.analysis, modelId: undefined } },
    { analysis: { ...detail.analysis, messageCount: 1 } },
  ])('blocks unsupported metadata %#', async (change) => {
    const data = { ...detail, ...change };
    const { calls, transport } = sequence(page([device]), page([data]), ok(data));
    const gateway = new Gateway(config(transport));
    const catalog = new PublicCatalog(gateway);
    const [item] = (await catalog.list('N264', 1, active())).items;
    const selected = await catalog.details(item.entry, active());
    expect(selected.card.id).toBe(26401);
    expect(selected.card.blocked).not.toBeNull();
    const access = vi.fn();
    await expect(new Content(gateway, catalog).download(selected, access)).rejects.toHaveProperty(
      'code',
    );
    expect(access).not.toHaveBeenCalled();
    expect(calls).toHaveLength(3);
  });
  it('keeps unknown model and unchecked checksum explicit and still validates the entire file', async () => {
    const data = { ...detail, analysis: { ...detail.analysis, modelId: null } };
    const { transport } = sequence(page([device]), page([row]), ok(data), ok(data), stream());
    const gateway = new Gateway(config(transport));
    const catalog = new PublicCatalog(gateway);
    const [item] = (await catalog.list('N264', 1, active())).items;
    const selected = await catalog.details(item.entry, active());
    expect(selected.card).toMatchObject({ modelId: null, checksum: 'notChecked', blocked: null });
    const content = new Content(gateway, catalog);
    expect((await content.download(selected, () => 'test')).warnings).toEqual(
      expect.arrayContaining(['shared-model-id', 'checksum-unverified']),
    );
    content.discard();
  });
});
