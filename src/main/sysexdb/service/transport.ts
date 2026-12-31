import type { Fault, FaultCode } from '../../../shared/sysexdb/service';

// Main only. A transport is injected explicitly. There is no default HTTP implementation.
export type Request = {
  method: 'GET' | 'POST';
  path: string;
  headers: Readonly<Record<string, string>>;
  form?: Readonly<Record<string, string>>;
  redirect: 'error';
  signal: AbortSignal;
};
export type Response = {
  status: number;
  json?: unknown;
  retryAfter?: string;
  contentType?: string;
  contentLength?: number | null;
  body?: AsyncIterable<Uint8Array>;
};
export type Transport = (request: Request) => Promise<Response>;

export class Failure extends Error {
  constructor(
    readonly code: FaultCode,
    readonly retryAtMs?: number,
  ) {
    super(code);
  }
}
export class DeviceMoved extends Failure {
  constructor() {
    super('catalog-changed');
  }
}
export function fault(error: unknown): Fault {
  if (!(error instanceof Failure)) return { code: 'network' };
  const { code, retryAtMs } = error;
  return retryAtMs === undefined ? { code } : { code, retryAtMs };
}

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export function id(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 0x7fffffff;
}
export function requireActive(signal: AbortSignal) {
  if (signal.aborted) throw new Failure('cancelled');
}

// The timeout covers reading the body, even if a test transport ignores abort.
async function bounded<T>(
  parent: AbortSignal,
  timeoutMs: number,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  requireActive(parent);
  const controller = new AbortController();
  const cancel = () => controller.abort(new Failure('cancelled'));
  parent.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => controller.abort(new Failure('timeout')), timeoutMs);
  const { signal } = controller;
  const stopped = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  try {
    return await Promise.race([work(signal), stopped]);
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    throw error instanceof Failure ? error : new Failure('network');
  } finally {
    clearTimeout(timer);
    parent.removeEventListener('abort', cancel);
    controller.abort();
  }
}

function retryAt(value: string | undefined, now: number): number {
  const hint = value?.trim() ?? '';
  const time = /^\d+$/.test(hint)
    ? now + Number(hint) * 1000
    : hint.endsWith(' GMT')
      ? Date.parse(hint)
      : NaN;
  return Number.isSafeInteger(time) && time <= 8.64e15 && time > now ? time : now + 60_000;
}

// Share a budget between successive child windows, never share their tickets or credentials.
export class Budget {
  #blockedUntil = 0;
  #public: number[] = [];
  #authorized: number[] = [];
  #downloads = new Map<number, number>();

  check(authorized: boolean, fileId?: number) {
    const now = Date.now();
    const limited = (until: number) => {
      throw new Failure('rate-limited', until);
    };
    if (now < this.#blockedUntil) limited(this.#blockedUntil);
    const calls = authorized ? this.#authorized : this.#public;
    while (calls.length && calls[0] <= now - 60_000) calls.shift();
    // A single client stays under the stricter public IP quota as well as the app quota.
    if (calls.length >= (authorized ? 120 : 60)) limited(calls[0] + 60_000);
    if (fileId !== undefined) {
      for (const [file, time] of this.#downloads) {
        if (time <= now - 3_600_000) this.#downloads.delete(file);
      }
      const times = Array.from(this.#downloads.values());
      for (const [span, limit] of [
        [60_000, 30],
        [3_600_000, 50],
      ]) {
        const recent = times.filter((t) => t > now - span);
        if (recent.length >= limit && (this.#downloads.get(fileId) ?? -Infinity) <= now - span)
          limited(Math.min(...recent) + span);
      }
      this.#downloads.set(fileId, now);
    }
    calls.push(now);
  }

  throttle(value?: string): never {
    this.#blockedUntil = Math.max(this.#blockedUntil, retryAt(value, Date.now()));
    throw new Failure('rate-limited', this.#blockedUntil);
  }
}

export type Config = {
  enabled: boolean;
  clientId?: string;
  transport: Transport;
  budget?: Budget;
  timeoutMs?: number;
};

export class Gateway {
  readonly #config: Config;
  readonly #budget: Budget;
  constructor(config: Config) {
    this.#config = { ...config };
    this.#budget = config.budget ?? new Budget();
  }
  get clientId() {
    const { enabled, clientId } = this.#config;
    if (!enabled || typeof clientId !== 'string' || !/^[a-zA-Z0-9._-]{1,128}$/.test(clientId))
      throw new Failure('disabled');
    return clientId;
  }
  async #run<T>(
    parent: AbortSignal,
    request: Omit<Request, 'signal' | 'redirect'>,
    read: (response: Response, signal: AbortSignal) => Promise<T>,
    fileId?: number,
  ): Promise<T> {
    const { transport, timeoutMs = 15_000 } = this.#config;
    const oauth = request.method === 'POST';
    return bounded(parent, timeoutMs, async (signal) => {
      this.#budget.check(fileId !== undefined, fileId);
      const response = await transport({ ...request, signal, redirect: 'error' });
      requireActive(signal);
      const { status } = response;
      if (status === 429) this.#budget.throttle(response.retryAfter);
      if (status >= 300 && status < 400) {
        if (status === 301 && request.path.startsWith('/api/v1/devices/')) throw new DeviceMoved();
        throw new Failure('redirect');
      }
      if (status === 401) throw new Failure(fileId !== undefined ? 'sign-in' : 'client-id');
      if (status === 403) throw new Failure('denied');
      if (status === 404) throw new Failure('missing');
      if (status >= 500) throw new Failure('unavailable');
      if (status !== 200 && !(oauth && status === 400)) throw new Failure('invalid-response');
      return read(response, signal);
    });
  }

  catalog(path: string, signal: AbortSignal) {
    if (
      !/^(?:devices\?q=Korg%20N-?(?:264|364)&page=\d+&pageSize=50|devices\/\d+\/sysex\?page=\d+&pageSize=\d+|sysex\/\d+)$/.test(
        path,
      )
    )
      throw new Failure('invalid-response');
    return this.#run(
      signal,
      {
        method: 'GET',
        path: '/api/v1/' + path,
        headers: { 'SysexDB-Client-Id': this.clientId },
      },
      async (response) => response.json,
    );
  }

  content<T>(
    fileId: number,
    token: string,
    signal: AbortSignal,
    read: (response: Response, signal: AbortSignal) => Promise<T>,
  ) {
    if (!this.clientId || !id(fileId) || !token) throw new Failure('sign-in');
    return this.#run(
      signal,
      {
        method: 'GET',
        path: '/api/v1/sysex/' + fileId + '/content?format=original',
        headers: { Authorization: 'Bearer ' + token },
      },
      read,
      fileId,
    );
  }

  oauth(
    endpoint: 'device' | 'token' | 'revoke',
    form: Record<string, string>,
    signal: AbortSignal,
  ) {
    return this.#run(
      signal,
      {
        method: 'POST',
        path: '/connect/' + endpoint,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        form: { ...form, client_id: this.clientId },
      },
      async ({ status, json }) => ({ status, json }),
    );
  }
}
