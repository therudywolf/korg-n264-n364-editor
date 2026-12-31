import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeviceSession } from '../../../src/main/sysexdb/service/auth';
import { Gateway, type Request, type Response } from '../../../src/main/sysexdb/service/transport';
import { config, deferred, ok, sequence } from './fixtures';

const device = {
  user_code: 'DEMO-SAFE',
  device_code: 'internal-test-device-code',
  expires_in: 120,
  verification_uri: 'https://example.invalid/ignore-me',
};
const credentials = {
  access_token: 'internal-test-access',
  refresh_token: 'internal-test-refresh',
  expires_in: 3600,
  scope: 'sysex.read',
  token_type: 'Bearer',
};
const waiting = { status: 400, json: { error: 'authorization_pending' } };
const slow = { status: 400, json: { error: 'slow_down' } };

function setup(...responses: Response[]) {
  const { transport, calls } = sequence(...responses);
  const onEnd = vi.fn(),
    approve = vi.fn();
  const auth = new DeviceSession(new Gateway(config(transport)), onEnd, approve);
  return { auth, onEnd, approve, calls };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('B1 Device Flow on simulated time', () => {
  it('distinguishes device registration failure before a code is issued', async () => {
    const { auth, calls } = setup({ status: 400, json: { error: 'invalid_client' } });
    await auth.start();
    expect(auth.failure).toEqual({ code: 'client-id' });
    expect(auth.view).toEqual({ state: 'signed-out' });
    expect(calls).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('uses one scope, no secret, a fixed local approval and exact pending/slow_down intervals', async () => {
    const { auth, approve, calls } = setup(ok(device), waiting, slow, waiting, ok(credentials));
    expect(calls).toHaveLength(0);
    await auth.start();
    expect(calls[0].form).toEqual({ client_id: 'example-test-id', scope: 'sysex.read' });
    expect(auth.view).toEqual({
      state: 'pending',
      userCode: 'DEMO-SAFE',
      expiresAtMs: 120_000,
      submitted: false,
    });
    expect(() => auth.access()).toThrow('sign-in');
    await expect(auth.start()).rejects.toThrow('busy');
    expect(approve).not.toHaveBeenCalled();
    auth.decide(true);
    expect(approve.mock.calls).toEqual([[true]]);
    expect(() => auth.decide(false)).toThrow('stale');
    for (const [index, ms] of [5_000, 5_000, 10_000, 10_000].entries()) {
      await vi.advanceTimersByTimeAsync(ms - 1);
      expect(calls).toHaveLength(index + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(calls).toHaveLength(index + 2);
      expect(calls[index + 1].form).toEqual({
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: device.device_code,
        client_id: 'example-test-id',
      });
    }
    expect(auth.view).toEqual({ state: 'connected', expiresAtMs: 3_630_000 });
    expect(auth.access()).toBe(credentials.access_token);
    expect(calls.map((c) => c.path)).toEqual([
      '/connect/device',
      ...Array(4).fill('/connect/token'),
    ]);
    for (const c of calls) {
      expect(c.method).toBe('POST');
      expect(c.headers).toEqual({ 'Content-Type': 'application/x-www-form-urlencoded' });
    }
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(auth.view).toEqual({ state: 'signed-out' });
    expect(auth.failure).toEqual({ code: 'expired' });
    expect(() => auth.access()).toThrow('sign-in');
    expect(calls).toHaveLength(5);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('uses the supplied interval and doubles it following a timeout', async () => {
    const calls: Request[] = [];
    const auth = new DeviceSession(
      new Gateway({
        ...config(async (r) => {
          calls.push(r);
          if (calls.length === 1) return ok({ ...device, interval: 2 });
          if (calls.length === 2) return new Promise<Response>(() => {});
          return ok(credentials);
        }),
        timeoutMs: 1000,
      }),
      vi.fn(),
      vi.fn(),
    );
    await auth.start();
    await vi.advanceTimersByTimeAsync(1999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1001);
    expect(calls[1].signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(3999);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(auth.view.state).toBe('connected');
    auth.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ['access_denied', 'denied'],
    ['expired_token', 'expired'],
    ['invalid_client', 'client-id'],
    ['unexpected', 'invalid-response'],
  ])('stops polling after %s', async (error, code) => {
    const { auth, calls } = setup(ok(device), {
      status: 400,
      json: { error, error_description: 'not displayed' },
    });
    await auth.start();
    await vi.runAllTimersAsync();
    expect(calls).toHaveLength(2);
    expect(auth.failure).toEqual({ code });
    expect(auth.view).toEqual({ state: 'signed-out' });
  });

  it.each([
    { interval: 0 },
    { interval: null },
    { expires_in: 0 },
    { device_code: '' },
    { user_code: device.device_code },
    { user_code: '<b>123</b>' },
  ])('rejects a bad device result %#', async (change) => {
    const { auth, calls } = setup(ok({ ...device, ...change }));
    await auth.start();
    expect(auth.failure?.code).toBe('invalid-response');
    expect(calls).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    { token_type: 'other' },
    { access_token: '' },
    { refresh_token: 5 },
    { expires_in: 0 },
    { scope: 'sysex.read profile' },
  ])('rejects malformed or broader grants %#', async (change) => {
    const { auth } = setup(ok(device), ok({ ...credentials, ...change }));
    await auth.start();
    await vi.runAllTimersAsync();
    expect(auth.view.state).toBe('signed-out');
    expect(auth.failure?.code).toBe('scope' in change ? 'denied' : 'invalid-response');
    expect(() => auth.access()).toThrow('sign-in');
  });

  it('expires while waiting without one last poll', async () => {
    const { auth, calls } = setup(ok({ ...device, expires_in: 5 }));
    await auth.start();
    await vi.runAllTimersAsync();
    expect(auth.failure).toEqual({ code: 'expired' });
    expect(calls).toHaveLength(1);
  });

  it.each(['cancel', 'dispose', 'logout', 'expire'])(
    'cannot accept a late grant after %s',
    async (action) => {
      const late = deferred<Response>();
      const auth = new DeviceSession(
        new Gateway(
          config(async (req) =>
            req.path === '/connect/device' ? ok({ ...device, expires_in: 6 }) : late.promise,
          ),
        ),
        vi.fn(),
        vi.fn(),
      );
      await auth.start();
      await vi.advanceTimersByTimeAsync(5000);
      if (action === 'expire') await vi.advanceTimersByTimeAsync(1000);
      else if (action === 'logout') await auth.logout();
      else if (action === 'dispose') auth.dispose();
      else auth.cancel();
      late.resolve(ok(credentials));
      await vi.advanceTimersByTimeAsync(0);
      expect(auth.view).toEqual({ state: 'signed-out' });
      expect(() => auth.access()).toThrow('sign-in');
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(['success', 'offline', 'denied'])(
    'withdraws local access before both revocations, %s',
    async (mode) => {
      const calls: Request[] = [];
      const pending = deferred<Response>();
      const onEnd = vi.fn();
      const auth = new DeviceSession(
        new Gateway(
          config(async (req) => {
            calls.push(req);
            if (req.path === '/connect/device') return ok(device);
            if (req.path === '/connect/token') return ok(credentials);
            if (calls.length === 3) return pending.promise;
            if (mode === 'offline') throw Error('not displayed');
            return { status: 200 };
          }),
        ),
        onEnd,
        vi.fn(),
      );
      await auth.start();
      await vi.advanceTimersByTimeAsync(5000);
      const logout = auth.logout();
      expect(auth.view).toEqual({ state: 'signed-out' });
      expect(() => auth.access()).toThrow('sign-in');
      await expect(auth.start()).rejects.toThrow('busy');
      expect(onEnd).toHaveBeenCalledOnce();
      pending.resolve({ status: mode === 'denied' ? 403 : 200 });
      await logout;
      expect(calls.slice(2).map((c) => [c.path, c.form])).toEqual([
        [
          '/connect/revoke',
          {
            client_id: 'example-test-id',
            token: credentials.refresh_token,
            token_type_hint: 'refresh_token',
          },
        ],
        [
          '/connect/revoke',
          {
            client_id: 'example-test-id',
            token: credentials.access_token,
            token_type_hint: 'access_token',
          },
        ],
      ]);
      expect(auth.failure).toEqual(mode === 'success' ? null : { code: 'revoke-failed' });
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('uses the wall-clock expiry after a pause even if the timer did not fire', async () => {
    const { auth } = setup(ok(device), ok(credentials));
    await auth.start();
    await vi.advanceTimersByTimeAsync(5000);
    vi.setSystemTime(3_605_001);
    expect(() => auth.access()).toThrow('sign-in');
    expect(auth.failure).toEqual({ code: 'expired' });
    expect(vi.getTimerCount()).toBe(0);
  });
});
