import type { Patch } from '../../shared/korg/model';
import {
  catalogItems,
  generateSyx,
  type CatalogItem,
  type Kind,
  type Model,
} from '../../shared/sysexdb/synthetic';
import { OfflinePreview, type OfflineLibrary, type Preview } from './preview';
import { validateDetails } from './validateFile';

// Independent reference values for deterministic synthetic originals. 26408 deliberately
// advertises the wrong digest. Never replace this table with a hash of the received bytes.
export const digests: Readonly<Record<number, string>> = {
  26401: '182aa7ac6558bddb6fd7a43965b1c707de9ab72570a34867f978e7eaa9d352d2',
  26402: '0d402c0583392405813be5e9152b93d9d4145b1b580dc022e19c7cc532eb0041',
  26403: 'a5ad6af55104a65a06415cde3bee2411a88390b9b659ad4557b5e4f36abd868a',
  26404: 'b2fda711080f03049d4a0088f4cf9861e710e2d26e00b4ae5793bd59db43e315',
  26405: 'd0ff80d50fae5a81ee174d7f6d8e44d8b85545bd2b912ea7a27083aecd535bf9',
  26406: '6354df47daefc0a9350101bc84471e1ace8ad04b062f65ca8762bc33b798f13a',
  26407: '745224f5f1b71edfe1634eac4defa0784a6d84ae5f0cb0e16e9a0d0669c1ce8c',
  26408: '037092e80a1e925fc7f6a7b91c8ffe0a48dea443aa1300dfd97f3c9f78df134b',
  36401: '20558bb20fa8a09427f6ff743f4e5a9a1facc785216eebd34689062218523f51',
  36402: '21069578cfee5a29c5b486cede9946d2b10d37244682501565366e0112e3c264',
  36403: '79142f8070b6e19de0791215f692e2b426d7184d8a1080f622fd238f16383d46',
  36404: 'c47f2b184925c7580411dd09a7e32c7d45d99386f655df7fe7e123b2c285c567',
  36405: '059ebb3da28dc9cc7ff05f2dfd26f5546f43680ac9ef3ab2eda7ab5414c1592e',
};

export type Query = {
  source: 'catalog' | 'library';
  model: Model;
  kind: Kind | 'all';
  search: string;
  page: number;
  selected?: number;
};

export type CatalogAction =
  | { action: 'browse'; query: Query }
  | { action: 'import'; ticket: string }
  | { action: 'edit'; ticket: string }
  | { action: 'remove'; id: number };

/** Host-only document. The original channel is zero-based, including channel 0. */
export type DocumentSeed = OfflineLibrary & { title: string; channel: number };

type Saved = Omit<Extract<Preview, { state: 'eligible' }>, 'state' | 'ticket'> & { state: 'saved' };
type Row = CatalogItem & { saved: boolean };
export interface CatalogView {
  rows: Row[];
  page: number;
  pages: number;
  total: number;
  librarySize: number;
  selected: { item: Row; sha256: string; result: Preview | Saved } | null;
  editTicket?: string;
  notice?: 'imported' | 'expired' | 'removed' | 'opened' | 'open-failed';
}
export type Request = { serial: number; command: CatalogAction };
export type Reply = { serial: number; view: CatalogView | null };

const PAGE_SIZE = 5;
const EDIT_LIFETIME_MS = 5 * 60 * 1000;
const devices = { N264: 900001, N364: 900002 };

function metadata(item: CatalogItem) {
  const { id, model, size, messageCount } = item;
  return {
    id,
    isPrivate: false,
    status: 'uploaded',
    fileFormat: 'syx',
    sizeInBytes: size,
    device: { id: devices[model], name: model, manufacturer: 'Korg' },
    analysis: {
      manufacturerId: '42',
      modelId: '35',
      checksum: 'notChecked',
      problems: [],
      sha256: digests[id],
      messageCount,
    },
  };
}

function savedSummary(doc: OfflineLibrary, channel: number): Saved {
  const sections: Saved['sections'] = [];
  if (doc.programs.length)
    sections.push({ kind: 'program', count: 200, names: doc.programs.map((p) => p.name) });
  if (doc.combinations.length)
    sections.push({ kind: 'combination', count: 200, names: doc.combinations.map((p) => p.name) });
  const warnings: Saved['warnings'] = ['shared-model-id', 'checksum-unverified'];
  if (!doc.programs.length) warnings.push('programs-not-included');
  return { state: 'saved', channel, sections, warnings };
}

function documentSeed(item: CatalogItem, doc: OfflineLibrary): DocumentSeed {
  const copy = ({ kind, index, name, raw, source }: Patch): Patch => ({
    kind,
    index,
    name,
    source,
    raw: new Uint8Array(raw),
    originalRaw: new Uint8Array(raw),
  });
  return {
    fileId: item.id,
    model: item.model,
    title: item.title,
    channel: item.channel,
    programs: doc.programs.map(copy),
    combinations: doc.combinations.map(copy),
  };
}

/** One host per catalog window or worker. Only metadata and names cross the UI boundary. */
export class SyntheticCatalog {
  #session = new OfflinePreview();
  #library = new Map<number, OfflineLibrary>();
  #generation = 0;
  #current?: { query: Query; item: CatalogItem; edit?: { ticket: string; expiresAt: number } };
  #opening = false;
  #disposed = false;

  constructor(private readonly openDocument?: (seed: DocumentSeed) => Promise<void>) {}

  dispose(): void {
    this.#disposed = true;
    this.#generation++;
    this.#session.discard();
    this.#current = undefined;
    this.#library.clear();
  }

  async dispatch(command: CatalogAction): Promise<CatalogView | null> {
    if (this.#disposed) return null;
    if (command.action === 'browse') return this.#browse({ ...command.query });
    if (!this.#current) return null;
    const { query, item, edit } = this.#current;
    this.#current.edit = undefined;
    if (command.action === 'edit') {
      if (!this.openDocument) return null;
      if (
        this.#opening ||
        !edit ||
        edit.ticket !== command.ticket ||
        Date.now() >= edit.expiresAt
      ) {
        return this.#browse(query, 'expired');
      }
      const doc = this.#library.get(item.id) ?? this.#session.importOffline(command.ticket);
      if (!doc || doc.fileId !== item.id || doc.model !== item.model) {
        return this.#browse(query, 'expired');
      }

      // Consume before the first await. A later selection or disposal wins over this reply.
      this.#current = undefined;
      const generation = ++this.#generation;
      this.#opening = true;
      let notice: 'opened' | 'open-failed';
      try {
        await this.openDocument(documentSeed(item, doc));
        notice = 'opened';
      } catch {
        notice = 'open-failed';
      } finally {
        this.#opening = false;
      }
      return generation === this.#generation ? this.#browse(query, notice) : null;
    }
    if (command.action === 'import') {
      const doc = this.#session.importOffline(command.ticket);
      if (
        !doc ||
        doc.fileId !== item.id ||
        doc.model !== item.model ||
        this.#library.has(item.id)
      ) {
        return this.#browse(query, 'expired');
      }
      this.#library.set(item.id, doc);
      return this.#browse(query, 'imported');
    }
    if (command.action === 'remove' && query.source === 'library' && command.id === item.id) {
      this.#library.delete(item.id);
      return this.#browse({ ...query, selected: undefined }, 'removed');
    }
    return null;
  }

  async #browse(query: Query, notice?: CatalogView['notice']): Promise<CatalogView | null> {
    const generation = ++this.#generation;
    this.#session.discard();
    this.#current = undefined;
    const term = query.search.trim().toLowerCase();
    const matches = catalogItems.filter(
      (row) =>
        row.model === query.model &&
        (query.source === 'catalog' || this.#library.has(row.id)) &&
        (query.kind === 'all' || query.kind === row.kind) &&
        (row.title + ' ' + row.id).toLowerCase().includes(term),
    );
    const total = matches.length;
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const page = Math.max(1, Math.min(pages, Number.isInteger(query.page) ? query.page : 1));
    const rows = matches
      .slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
      .map((row) => ({ ...row, saved: this.#library.has(row.id) }));
    const view: CatalogView = {
      rows,
      page,
      pages,
      total,
      selected: null,
      librarySize: this.#library.size,
      notice,
    };
    // A renderer can choose only among results from this device and this page.
    const item = query.selected === undefined ? rows[0] : rows.find((r) => r.id === query.selected);
    if (!item) return view;
    const doc = this.#library.get(item.id);
    let result: Preview | Saved;
    if (doc) {
      result = savedSummary(doc, item.channel);
    } else {
      const detail = metadata(item);
      const selection = { model: item.model, deviceId: devices[item.model], fileId: item.id };
      const checked = validateDetails(selection, detail);
      result =
        checked.state === 'reject'
          ? checked
          : await this.#session.preview(selection, detail, generateSyx(item));
    }
    if (generation !== this.#generation) return null;
    this.#current = { query: { ...query, page, selected: item.id }, item: { ...item } };
    if (this.openDocument && (result.state === 'eligible' || result.state === 'saved')) {
      const ticket = result.state === 'eligible' ? result.ticket : globalThis.crypto.randomUUID();
      this.#current.edit = { ticket, expiresAt: Date.now() + EDIT_LIFETIME_MS };
      view.editTicket = ticket;
    }
    view.selected = { item, sha256: digests[item.id], result };
    return view;
  }
}
