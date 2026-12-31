import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebContents } from 'electron';
import { bindCatalog } from '../../../src/main/sysexdb/service/ipc';
import { demoConfig } from '../../../src/main/sysexdb/service/fixture';
import { Budget, type Request, type Transport } from '../../../src/main/sysexdb/service/transport';
import { ServiceSession } from '../../../src/main/sysexdb/service/session';
import type { ServiceCommand, ServiceView } from '../../../src/shared/sysexdb/service';
import type { DocumentSeed } from '../../../src/main/sysexdb/catalog';
import { deferred } from './fixtures';

function harness(
  options: {
    wrap?: (transport: Transport) => Transport;
    open?: (doc: DocumentSeed) => Promise<void>;
    disabled?: boolean;
  } = {},
) {
  const calls: Request[] = [];
  const output: ServiceView[] = [];
  const requests: ServiceCommand[] = [];
  const handle = vi.fn();
  const contents = { ipc: { handle }, mainFrame: {} } as unknown as WebContents;
  const event = { sender: contents, senderFrame: contents.mainFrame };
  const source = demoConfig(new Budget());
  const transport = options.wrap?.(source.transport) ?? source.transport;
  const open = vi.fn<(doc: DocumentSeed) => Promise<void>>(options.open ?? (async () => {}));
  const service = new ServiceSession(
    {
      ...source,
      enabled: !options.disabled,
      transport: async (req) => {
        calls.push(req);
        return transport(req);
      },
    },
    open,
  );
  const close = bindCatalog(contents, open, service);
  const [[channel, listener]] = handle.mock.calls;
  const dispatch = async (command: ServiceCommand): Promise<ServiceView> => {
    requests.push(command);
    const response = structuredClone(await listener(event, command));
    output.push(response);
    return response;
  };
  const status = () => dispatch({ action: 'status' });
  const list = (page = 1) => dispatch({ action: 'list', model: 'N264', page });
  const select = async (index = 0) => {
    const data = await list(1 + Math.floor(index / 5));
    const entry = data.page!.items[index % 5].entry;
    const view = await dispatch({ action: 'details', entry });
    expect(view.detail?.entry).toBe(entry);
    return entry;
  };
  const login = async () => {
    expect((await dispatch({ action: 'startAuth' })).auth.state).toBe('pending');
    await dispatch({ action: 'activate' });
    await vi.advanceTimersByTimeAsync(2000);
    expect((await status()).auth.state).toBe('connected');
  };
  return {
    calls,
    requests,
    output,
    open,
    channel,
    listener,
    event,
    dispatch,
    status,
    list,
    select,
    login,
    close,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('A → C → B · private catalog bridge', () => {
  it('B2 keeps device, access and refresh values, diagnostic data and original bytes out of IPC and logs', async () => {
    const logs = (['error', 'warn', 'info', 'log', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    );
    const h = harness();
    expect(h.channel).toBe('catalog:service');
    const entry = await h.select();
    const before = h.calls.length;
    expect((await h.dispatch({ action: 'download', entry })).error).toEqual({ code: 'sign-in' });
    expect(h.calls).toHaveLength(before);
    await h.login();
    expect(h.calls.some((c) => c.path.endsWith('format=original'))).toBe(false);
    expect(h.open).not.toHaveBeenCalled();
    const result = await h.dispatch({ action: 'download', entry });
    if (result.preview?.state !== 'eligible') throw Error('Missing bank');
    expect(h.open).not.toHaveBeenCalled();
    expect((await h.dispatch({ action: 'import', ticket: result.preview.ticket })).opened).toBe(
      true,
    );
    expect(
      (await h.dispatch({ action: 'import', ticket: result.preview.ticket })).error?.code,
    ).toBe('stale');
    expect(h.open).toHaveBeenCalledOnce();
    const doc = h.open.mock.calls[0][0];
    expect(doc.programs).toHaveLength(200);
    expect(doc.combinations).toHaveLength(200);
    expect(doc.fileId).toBe(26401);
    expect(doc.programs[0].originalRaw).not.toBe(doc.programs[0].raw);
    expect(doc).not.toHaveProperty('message');
    expect((await h.dispatch({ action: 'logout' })).auth.state).toBe('signed-out');
    const secrets = [
      h.calls.find((c) => c.path === '/connect/token')!.form!.device_code,
      ...h.calls.filter((c) => c.path === '/connect/revoke').map((c) => c.form!.token),
    ];
    expect(new Set(secrets).size).toBe(3);
    const messages = JSON.stringify([h.requests, h.output, logs.map((spy) => spy.mock.calls)]);
    for (const secret of secrets) expect(messages.includes(secret)).toBe(false);
    expect(messages).not.toMatch(
      /device_code|access_token|refresh_token|Bearer|"raw"|"bytes"|originalRaw|local-synthetic-client/,
    );
    expect(logs.every((log) => !log.mock.calls.length)).toBe(true);
    expect(h.calls.map((c) => c.path)).toEqual([
      '/api/v1/devices?q=Korg%20N-264&page=1&pageSize=50',
      '/api/v1/devices/900001/sysex?page=1&pageSize=5',
      '/api/v1/sysex/26401',
      '/connect/device',
      '/connect/token',
      '/api/v1/sysex/26401',
      '/api/v1/sysex/26401/content?format=original',
      '/connect/revoke',
      '/connect/revoke',
    ]);
    expect(h.calls[5].headers).toEqual({ 'SysexDB-Client-Id': 'local-synthetic-client' });
    expect(h.calls[6].headers).toEqual({ Authorization: 'Bearer ' + secrets[2] });
    h.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('B2 checks the sender, frame, command and arguments before making requests', async () => {
    const h = harness();
    const { event, listener } = h;
    const request = { action: 'list', model: 'N264', page: 1 };
    await expect(listener({ ...event, sender: {} }, request)).rejects.toThrow();
    await expect(listener({ ...event, senderFrame: {} }, request)).rejects.toThrow();
    await expect(listener(event, request, {})).rejects.toThrow();
    for (const input of [
      null,
      [],
      {},
      { ...request, page: 0 },
      { ...request, model: 'other' },
      { ...request, headers: {} },
      { action: 'startAuth', scope: 'profile' },
      { action: 'activate', url: 'https://example.invalid' },
      { action: 'details', entry: 26401 },
      { action: 'download', entry: '26401' },
      { action: 'import', ticket: crypto.randomUUID(), path: 'file.syx' },
      { action: 'send' },
      { action: 'status', token: 'fake' },
      { action: 'logout', client_id: 'other' },
    ])
      await expect(listener(event, input)).rejects.toThrow('Invalid service request');
    const forged = await h.dispatch({ action: 'download', entry: crypto.randomUUID() });
    expect(forged.error?.code).toBe('stale');
    expect(h.calls).toHaveLength(0);
    h.close();
    await expect(listener(event, request)).rejects.toThrow('Invalid service request');
  });

  it('A1 rejects all entry points with disabled configuration and never initiates login', async () => {
    const h = harness({ disabled: true });
    for (const command of [
      { action: 'list', model: 'N264', page: 1 },
      { action: 'startAuth' },
      { action: 'activate' },
      { action: 'download', entry: crypto.randomUUID() },
      { action: 'logout' },
    ] as const)
      expect((await h.dispatch(command)).error?.code).toBe('disabled');
    expect(h.calls).toHaveLength(0);
    h.close();
  });

  it('B1 cancellation keeps the public page and does not start a later download', async () => {
    const h = harness();
    const entry = await h.select();
    await h.dispatch({ action: 'startAuth' });
    const cancelled = await h.dispatch({ action: 'cancelAuth' });
    expect(cancelled.detail?.entry).toBe(entry);
    await vi.runAllTimersAsync();
    expect(h.calls.at(-1)?.path).toBe('/connect/device');
    await h.login();
    const empty = await h.dispatch({ action: 'list', model: 'N364', page: 1 });
    expect(empty.page).toMatchObject({ model: 'N364', items: [], totalCount: 0 });
    expect(h.calls.some((c) => c.headers.Authorization)).toBe(false);
    h.close();
  });

  it('honors refusal at the next poll and keeps the selected public card', async () => {
    const h = harness();
    const entry = await h.select();
    await h.dispatch({ action: 'startAuth' });
    expect((await h.dispatch({ action: 'deny' })).auth).toMatchObject({
      state: 'pending',
      submitted: true,
    });
    expect((await h.dispatch({ action: 'activate' })).error?.code).toBe('stale');
    await vi.advanceTimersByTimeAsync(1999);
    expect((await h.status()).auth.state).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(await h.status()).toMatchObject({
      auth: { state: 'signed-out' },
      detail: { entry },
      error: { code: 'denied' },
      preview: null,
    });
    expect((await h.dispatch({ action: 'details', entry })).error).toBeNull();
    expect(h.calls.some((c) => c.headers.Authorization)).toBe(false);
    expect(h.open).not.toHaveBeenCalled();
    h.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps a public card in flight when the authorization expires', async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const h = harness({
      wrap: (transport) => async (request) => {
        if (request.path === '/api/v1/sysex/26401') {
          entered.resolve();
          await release.promise;
        }
        return transport(request);
      },
    });
    await h.login();
    await vi.advanceTimersByTimeAsync(3_599_000);
    const entry = (await h.list()).page!.items[0].entry;
    const reading = h.dispatch({ action: 'details', entry });
    await entered.promise;
    await vi.advanceTimersByTimeAsync(1000);
    expect((await h.status()).auth.state).toBe('signed-out');
    release.resolve();
    expect(await reading).toMatchObject({
      auth: { state: 'signed-out' },
      detail: { entry, id: 26401 },
      error: { code: 'expired' },
    });
    expect((await h.dispatch({ action: 'download', entry })).error?.code).toBe('sign-in');
    expect(h.calls.some((c) => c.headers.Authorization)).toBe(false);
    h.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('consumes the ticket once even if opening a document fails', async () => {
    const h = harness({
      open: async () => {
        throw Error('private window error');
      },
    });
    const entry = await h.select();
    await h.login();
    const { preview } = await h.dispatch({ action: 'download', entry });
    if (preview?.state !== 'eligible') throw Error('Expected ticket');
    const command = { action: 'import', ticket: preview.ticket } as const;
    const result = await h.dispatch(command);
    expect(result).toMatchObject({ error: { code: 'unavailable' }, opened: false, preview: null });
    expect(JSON.stringify(result)).not.toContain('private window error');
    expect((await h.dispatch(command)).error?.code).toBe('stale');
    expect(h.open).toHaveBeenCalledOnce();
    h.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['logout', 'discard', 'change', 'expire', 'close'])(
    'clears the ticket and timers on %s',
    async (action) => {
      const h = harness();
      const entry = await h.select();
      await h.login();
      const { preview } = await h.dispatch({ action: 'download', entry });
      if (preview?.state !== 'eligible') throw Error('Expected ticket');
      const request = { action: 'import', ticket: preview.ticket } as const;
      if (action === 'close') {
        h.close();
        await expect(h.dispatch(request)).rejects.toThrow();
      } else {
        if (action === 'expire') {
          const end = Date.now() + 300_000;
          expect((await h.status()).previewExpiresAtMs).toBe(end);
          await vi.advanceTimersByTimeAsync(299_999);
          expect((await h.status()).previewExpiresAtMs).toBe(end);
          await vi.advanceTimersByTimeAsync(1);
          expect((await h.status()).previewExpiresAtMs).toBeNull();
        } else if (action === 'change') await h.select(2);
        else if (action === 'discard') await h.dispatch({ action: 'discard' });
        else await h.dispatch({ action: 'logout' });
        expect((await h.status()).preview).toBeNull();
        expect((await h.dispatch(request)).opened).toBe(false);
        h.close();
      }
      expect(h.open).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(['logout', 'discard', 'change', 'close'])(
    'drops an uncooperative download after %s',
    async (action) => {
      const entered = deferred<void>(),
        late = deferred<void>();
      const h = harness({
        wrap: (transport) => async (req) => {
          if (req.headers.Authorization) {
            entered.resolve();
            await late.promise;
          }
          return transport(req);
        },
      });
      const entry = await h.select();
      await h.login();
      const pending = h.dispatch({ action: 'download', entry }).catch(() => null);
      await entered.promise;
      expect((await h.dispatch({ action: 'download', entry })).error?.code).toBe('busy');
      if (action === 'change') await h.select(2);
      else if (action === 'close') h.close();
      else if (action === 'logout') await h.dispatch({ action: 'logout' });
      else await h.dispatch({ action: 'discard' });
      late.resolve();
      expect((await pending)?.preview).toBeFalsy();
      expect(h.calls.filter((c) => c.headers.Authorization)).toHaveLength(1);
      expect(h.open).not.toHaveBeenCalled();
      h.close();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('distinguishes a revoked credential from a public client failure without starting another request', async () => {
    const h = harness({
      wrap: (transport) => async (req) =>
        req.headers.Authorization ? { status: 401 } : transport(req),
    });
    const entry = await h.select();
    await h.login();
    const result = await h.dispatch({ action: 'download', entry });
    expect(result.error).toEqual({ code: 'sign-in' });
    expect(result.auth.state).toBe('signed-out');
    expect(result.preview).toBeNull();
    expect(h.calls.filter((c) => c.headers.Authorization)).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    h.close();
  });

  it('checks all nine mock cards with no automatic import or content for .mid', async () => {
    const h = harness();
    await h.login();
    const results = [];
    for (let i = 0; i < 9; i++) {
      const entry = await h.select(i);
      const result = await h.dispatch({ action: 'download', entry });
      results.push(result.error?.code ?? result.preview?.state);
      if (i === 2) expect(result.preview?.warnings).toContain('programs-not-included');
      if (i === 3) expect(result.preview).not.toHaveProperty('ticket');
    }
    expect(results).toEqual([
      'eligible',
      'eligible',
      'eligible',
      'inspect',
      'eligible',
      'eligible',
      'invalid-frame',
      'integrity',
      'unsupported',
    ]);
    expect(h.calls.filter((c) => c.headers.Authorization)).toHaveLength(8);
    expect(h.open).not.toHaveBeenCalled();
    h.close();
  });
});
