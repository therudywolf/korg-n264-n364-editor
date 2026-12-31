import type { AuthView, Fault } from '../../../shared/sysexdb/service';
import { Failure, fault, Gateway, id, record } from './transport';

type Timer = ReturnType<typeof setTimeout>;
type Credentials = { access: string; refresh?: string };
const scope = 'sysex.read';
const grant = 'urn:ietf:params:oauth:grant-type:device_code';

function opaque(value: unknown): value is string {
  return typeof value === 'string' && /^[\x21-\x7e]{1,4096}$/.test(value);
}

/** Window-local Device Flow. Only the user-facing verification code crosses the bridge. */
export class DeviceSession {
  #view: AuthView = { state: 'signed-out' };
  #operation?: AbortController;
  #credentials?: Credentials;
  #expiry?: Timer;
  #poll?: Timer;
  #loggingOut = false;
  #disposed = false;
  #failure: Fault | null = null;

  constructor(
    private readonly gateway: Gateway,
    private readonly onEnd: () => void,
    private readonly decideInMock: (allow: boolean) => void,
  ) {}

  get view(): AuthView {
    // Timers can be delayed by suspension. Check time again on every read.
    if (this.#view.state !== 'signed-out' && Date.now() >= this.#view.expiresAtMs)
      this.invalidate({ code: 'expired' });
    return { ...this.#view };
  }
  get failure() {
    return this.#failure;
  }

  dismissNotice() {
    if (this.#failure && ['denied', 'cancelled', 'expired'].includes(this.#failure.code))
      this.#failure = null;
  }

  #reset() {
    this.#operation?.abort();
    this.#operation = undefined;
    clearTimeout(this.#poll);
    clearTimeout(this.#expiry);
    this.#poll = this.#expiry = undefined;
    this.#view = { state: 'signed-out' };
    this.#credentials = undefined;
    this.#failure = null;
  }

  invalidate(error: Fault) {
    this.#reset();
    this.#failure = error;
    this.onEnd();
  }

  #deadline(seconds: number) {
    clearTimeout(this.#expiry);
    this.#expiry = setTimeout(() => this.invalidate({ code: 'expired' }), seconds * 1000);
    return Date.now() + seconds * 1000;
  }

  async start() {
    if (this.#disposed) throw new Failure('stale');
    if (this.#operation || this.#loggingOut || this.view.state !== 'signed-out')
      throw new Failure('busy');
    this.#reset();
    const operation = new AbortController();
    this.#operation = operation;
    try {
      const { status, json } = await this.gateway.oauth('device', { scope }, operation.signal);
      if (operation.signal.aborted) return;
      if (status === 400 && record(json) && json.error === 'invalid_client')
        throw new Failure('client-id');
      if (status !== 200 || !record(json)) throw new Failure('invalid-response');
      const { device_code: deviceCode, user_code: userCode, expires_in: seconds, interval } = json;
      if (
        !opaque(deviceCode) ||
        typeof userCode !== 'string' ||
        !/^[A-Z0-9-]{4,32}$/.test(userCode) ||
        userCode === deviceCode ||
        !id(seconds) ||
        seconds > 3600 ||
        (interval !== undefined && (!id(interval) || interval > 3600))
      )
        throw new Failure('invalid-response');
      this.#view = {
        state: 'pending',
        userCode,
        expiresAtMs: this.#deadline(seconds),
        submitted: false,
      };
      this.#schedule(operation, deviceCode, (interval ?? 5) * 1000);
    } catch (error) {
      if (!operation.signal.aborted) this.invalidate(fault(error));
    }
  }

  decide(allow: boolean) {
    const pending = this.view;
    if (pending.state !== 'pending' || pending.submitted) throw new Failure('stale');
    // Simulate consent only. Ignore any verification URL supplied by the device response.
    this.decideInMock(allow);
    this.#view = { ...pending, submitted: true };
  }

  #schedule(operation: AbortController, code: string, delay: number) {
    if (operation.signal.aborted || this.view.state !== 'pending') return;
    this.#poll = setTimeout(() => void this.#check(operation, code, delay), delay);
  }

  async #check(operation: AbortController, code: string, delay: number) {
    const { signal } = operation;
    if (signal.aborted || this.view.state !== 'pending') return;
    try {
      const { status, json } = await this.gateway.oauth(
        'token',
        {
          grant_type: grant,
          device_code: code,
        },
        signal,
      );
      if (signal.aborted || this.view.state !== 'pending') return;
      if (!record(json)) throw new Failure('invalid-response');
      if (status === 400) {
        switch (json.error) {
          case 'authorization_pending':
            return this.#schedule(operation, code, delay);
          case 'slow_down':
            return this.#schedule(operation, code, delay + 5000);
          case 'access_denied':
            throw new Failure('denied');
          case 'expired_token':
            throw new Failure('expired');
          case 'invalid_client':
            throw new Failure('client-id');
          default:
            throw new Failure('invalid-response');
        }
      }
      const {
        access_token: access,
        refresh_token: refresh,
        token_type: kind,
        expires_in: seconds,
      } = json;
      if (json.scope !== undefined && json.scope !== scope) throw new Failure('denied');
      if (
        !opaque(access) ||
        (refresh !== undefined && !opaque(refresh)) ||
        typeof kind !== 'string' ||
        kind.toLowerCase() !== 'bearer' ||
        !id(seconds) ||
        'error' in json
      )
        throw new Failure('invalid-response');
      this.#credentials = { access, refresh };
      this.#operation = undefined;
      this.#view = { state: 'connected', expiresAtMs: this.#deadline(Math.min(seconds, 3600)) };
    } catch (error) {
      if (signal.aborted) return;
      const failure = fault(error);
      if (failure.code === 'timeout') return this.#schedule(operation, code, delay * 2);
      this.invalidate(failure);
    }
  }

  access() {
    if (this.view.state !== 'connected' || !this.#credentials) throw new Failure('sign-in');
    return this.#credentials.access;
  }

  cancel() {
    if (!this.#operation || this.#loggingOut) throw new Failure('stale');
    this.invalidate({ code: 'cancelled' });
  }

  async logout() {
    if (this.#loggingOut) throw new Failure('busy');
    const issued = this.#credentials;
    // Withdraw local authority synchronously even if the remote operation later fails.
    this.#reset();
    this.onEnd();
    if (!issued) return;
    this.#loggingOut = true;
    const task = new AbortController();
    this.#operation = task;
    try {
      let failed = false;
      for (const [hint, token] of [
        ['refresh_token', issued.refresh],
        ['access_token', issued.access],
      ] as const) {
        if (!token || task.signal.aborted) continue;
        try {
          const result = await this.gateway.oauth(
            'revoke',
            { token, token_type_hint: hint },
            task.signal,
          );
          if (result.status !== 200) failed = true;
        } catch {
          failed = true;
        }
      }
      if (failed && !task.signal.aborted) this.#failure = { code: 'revoke-failed' };
    } finally {
      this.#loggingOut = false;
      if (this.#operation === task) this.#operation = undefined;
    }
  }

  dispose() {
    this.#disposed = true;
    this.#reset();
  }
}
