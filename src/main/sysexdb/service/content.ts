import type { ServiceView } from '../../../shared/sysexdb/service';
import { MAX_SYX_BYTES } from '../../../shared/sysexdb/inspect';
import type { DocumentSeed } from '../catalog';
import { OfflinePreview } from '../preview';
import type { PublicCatalog, Selected } from './catalog';
import { Failure, Gateway, requireActive, type Response } from './transport';

async function readOriginal(response: Response, signal: AbortSignal, size: number) {
  const { contentType, contentLength, body } = response;
  if (
    typeof contentType !== 'string' ||
    contentType.split(';', 1)[0].trim().toLowerCase() !== 'application/octet-stream'
  ) {
    throw new Failure('mime');
  }
  if (
    !body ||
    (contentLength != null && contentLength !== size) ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > MAX_SYX_BYTES
  ) {
    throw new Failure('integrity');
  }
  const bytes = new Uint8Array(size);
  let length = 0;
  for await (const chunk of body) {
    requireActive(signal);
    if (!(chunk instanceof Uint8Array) || !chunk.byteLength || chunk.byteLength > size - length) {
      throw new Failure('integrity');
    }
    bytes.set(chunk, length);
    length += chunk.byteLength;
  }
  requireActive(signal);
  if (length !== size) throw new Failure('integrity');
  return bytes;
}

type Ready = NonNullable<ServiceView['preview']>;

/** One explicit request, one private validator and at most one importable ticket. */
export class Content {
  readonly #host = new OfflinePreview();
  #active?: AbortController;
  #document?: { title: string; channel: number; ticket: string };

  constructor(
    private readonly gateway: Gateway,
    private readonly catalog: PublicCatalog,
  ) {}

  discard() {
    this.#active?.abort();
    this.#active = undefined;
    this.#document = undefined;
    this.#host.discard();
  }

  async download(selected: Selected, authorize: () => string): Promise<Ready> {
    if (this.#active || this.#document) throw new Failure('busy');
    const { card } = selected;
    if (card.blocked) throw new Failure(card.blocked);
    const task = new AbortController();
    this.#active = task;
    const { signal } = task;
    try {
      // Re-read public metadata without a token after the user's explicit click.
      const current = await this.catalog.details(card.entry, signal);
      requireActive(signal);
      const { selection, metadata, card: fresh } = current;
      if (
        fresh.blocked ||
        fresh.size === null ||
        fresh.id !== card.id ||
        fresh.sha256 !== card.sha256 ||
        fresh.size !== card.size ||
        fresh.messageCount !== card.messageCount ||
        fresh.modelId !== card.modelId ||
        fresh.checksum !== card.checksum ||
        fresh.source !== card.source
      )
        throw new Failure('catalog-changed');
      const size = fresh.size;
      const bytes = await this.gateway.content(
        selection.fileId,
        authorize(),
        signal,
        (response, reading) => readOriginal(response, reading, size),
      );
      requireActive(signal);
      const preview = await this.#host.preview(selection, metadata, bytes);
      requireActive(signal);
      if (preview.state === 'reject') {
        throw new Failure(preview.reason === 'integrity' ? 'integrity' : 'invalid-frame');
      }
      if (preview.state === 'eligible') {
        this.#document = {
          title: 'SysexDB #' + selection.fileId,
          channel: preview.channel,
          ticket: preview.ticket,
        };
      }
      return preview;
    } finally {
      if (this.#active === task) this.#active = undefined;
    }
  }

  consume(ticket: string): DocumentSeed {
    const doc = this.#document;
    if (!doc || doc.ticket !== ticket) throw new Failure('stale');
    this.#document = undefined;
    const library = this.#host.importOffline(ticket);
    if (!library) throw new Failure('expired');
    return { ...library, title: doc.title, channel: doc.channel };
  }
}
