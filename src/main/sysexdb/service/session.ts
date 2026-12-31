import type {
  CatalogDetail,
  CatalogPage,
  Fault,
  ServiceCommand,
  ServiceView,
} from '../../../shared/sysexdb/service';
import type { DocumentSeed } from '../catalog';
import { DeviceSession } from './auth';
import { PublicCatalog, type Selected } from './catalog';
import { Content } from './content';
import { Failure, fault, Gateway, type Config } from './transport';

export type OpenDocument = (seed: DocumentSeed) => Promise<void>;

/** One instance per catalog window. Never expose this object through contextBridge. */
export class ServiceSession {
  readonly #gateway: Gateway;
  readonly #catalog: PublicCatalog;
  readonly #content: Content;
  readonly #auth: DeviceSession;
  #page: CatalogPage | null = null;
  #selected?: Selected;
  #preview: ServiceView['preview'] = null;
  #deadline = 0;
  #pending?: AbortController;
  #reading = false;
  #opening = false;
  #opened = false;
  #disposed = false;
  #error: Fault | null = null;

  constructor(
    config: Config & { decideInMock: (allow: boolean) => void; pageSize?: number },
    private readonly open: OpenDocument,
  ) {
    this.#gateway = new Gateway(config);
    this.#catalog = new PublicCatalog(this.#gateway, config.pageSize);
    this.#content = new Content(this.#gateway, this.#catalog);
    this.#auth = new DeviceSession(
      this.#gateway,
      () => {
        // Public pages and cards do not depend on device authorization.
        if (this.#reading || this.#preview) this.#discard();
      },
      config.decideInMock,
    );
  }

  #discard() {
    this.#pending?.abort();
    this.#pending = undefined;
    this.#reading = false;
    this.#content.discard();
    this.#preview = null;
    this.#opened = false;
    this.#deadline = 0;
  }

  #view(error?: Fault): ServiceView {
    const auth = this.#auth.view;
    if (this.#preview && Date.now() >= this.#deadline) {
      this.#discard();
      this.#error = { code: 'expired' };
    }
    const detail: CatalogDetail | null = this.#selected?.card ?? null;
    return {
      page: this.#page,
      detail,
      auth,
      preview: this.#preview,
      previewExpiresAtMs: this.#preview ? this.#deadline : null,
      opened: this.#opened,
      error: error ?? this.#error ?? this.#auth.failure,
    };
  }

  async #select(
    command: Extract<ServiceCommand, { action: 'list' }> | { action: 'details'; entry: string },
  ) {
    this.#discard();
    this.#selected = undefined;
    this.#auth.dismissNotice();
    const pending = new AbortController();
    this.#pending = pending;
    const { signal } = pending;
    try {
      if (command.action === 'list') {
        this.#page = null;
        const page = await this.#catalog.list(command.model, command.page, signal);
        if (!signal.aborted) this.#page = page;
      } else {
        const selected = await this.#catalog.details(command.entry, signal);
        if (!signal.aborted) this.#selected = selected;
      }
    } catch (error) {
      if (!signal.aborted) this.#error = fault(error);
    } finally {
      if (this.#pending === pending) this.#pending = undefined;
    }
  }

  async #download(entry: string) {
    if (this.#reading || this.#preview) throw new Failure('busy');
    const selected = this.#selected;
    if (!selected || entry !== selected.card.entry) throw new Failure('stale');
    if (selected.card.blocked) throw new Failure(selected.card.blocked);
    if (this.#auth.view.state !== 'connected') throw new Failure('sign-in');
    const pending = new AbortController();
    this.#pending = pending;
    this.#reading = true;
    try {
      const result = await this.#content.download(selected, () => this.#auth.access());
      if (pending.signal.aborted) return;
      this.#preview = result;
      this.#deadline = Date.now() + 300_000;
    } catch (error) {
      if (pending.signal.aborted) return;
      const failure = fault(error);
      if (failure.code === 'sign-in') this.#auth.invalidate(failure);
      if (['missing', 'catalog-changed', 'wrong-device'].includes(failure.code))
        this.#selected = undefined;
      this.#error = failure;
    } finally {
      if (this.#pending === pending) {
        this.#reading = false;
        this.#pending = undefined;
      }
    }
  }

  async #import(ticket: string) {
    if (this.#auth.view.state !== 'connected') throw new Failure('sign-in');
    if (this.#preview?.state !== 'eligible' || this.#preview.ticket !== ticket)
      throw new Failure('stale');
    this.#preview = null;
    const seed = this.#content.consume(ticket);
    this.#opening = true;
    try {
      await this.open(seed);
      this.#opened = !this.#disposed;
    } catch {
      throw new Failure('unavailable');
    } finally {
      this.#opening = false;
    }
  }

  async dispatch(command: ServiceCommand): Promise<ServiceView> {
    if (this.#disposed) return this.#view({ code: 'stale' });
    if (command.action === 'status') return this.#view();
    if (this.#opening) return this.#view({ code: 'busy' });
    this.#opened = false;
    this.#error = null;
    try {
      // Check configuration before touching authorization or consuming any entry handle.
      if (!this.#gateway.clientId) throw new Failure('disabled');
      switch (command.action) {
        case 'list':
          await this.#select(command);
          break;
        case 'details':
          await this.#select({ action: 'details', entry: command.entry });
          break;
        case 'download':
          await this.#download(command.entry);
          break;
        case 'import':
          await this.#import(command.ticket);
          break;
        case 'discard':
          this.#discard();
          break;
        case 'startAuth':
          await this.#auth.start();
          break;
        case 'activate':
        case 'deny':
          this.#auth.decide(command.action === 'activate');
          break;
        case 'cancelAuth':
          this.#auth.cancel();
          break;
        case 'logout':
          await this.#auth.logout();
          break;
      }
    } catch (error) {
      return this.#view(fault(error));
    }
    return this.#view();
  }

  dispose() {
    this.#disposed = true;
    this.#auth.dispose();
    this.#discard();
    this.#catalog.clear();
    this.#selected = undefined;
    this.#page = null;
  }
}
