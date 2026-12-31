import type {
  CatalogDetail,
  CatalogPage,
  CatalogRow,
  Credit,
} from '../../../shared/sysexdb/service';
import type { Model } from '../../../shared/sysexdb/synthetic';
import { validateDetails, type PublicSelection } from '../validateFile';
import { DeviceMoved, Failure, Gateway, id, record, requireActive } from './transport';

function invalid(): never {
  throw new Failure('invalid-response');
}
function normalized(value: unknown): Model | null {
  if (typeof value !== 'string') return null;
  const name = value
    .trim()
    .toUpperCase()
    .replace(/^KORG +/, '')
    .replace(/^N[ -]/, 'N');
  return name === 'N264' || name === 'N364' ? name : null;
}
function korg(value: unknown) {
  return typeof value === 'string' && value.trim().toLowerCase() === 'korg';
}

function pageOf(data: unknown, page: number, pageSize: number) {
  if (
    !record(data) ||
    !Array.isArray(data.items) ||
    data.page !== page ||
    data.pageSize !== pageSize ||
    typeof data.totalCount !== 'number' ||
    !Number.isSafeInteger(data.totalCount) ||
    data.totalCount < 0 ||
    data.totalCount > 0x7fffffff
  )
    invalid();
  const remaining = Math.max(0, data.totalCount - (page - 1) * pageSize);
  if (data.items.length !== Math.min(pageSize, remaining) || (page > 1 && !remaining)) invalid();
  return { items: data.items as unknown[], totalCount: data.totalCount };
}

function optional(value: unknown, maxLength: number): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || value.length > maxLength) invalid();
  return value;
}

function rowOf(data: unknown, deviceId: number, model: Model, entry: string): CatalogRow {
  if (!record(data) || !id(data.id) || data.isPrivate !== false)
    throw new Failure('catalog-changed');
  const device = data.device;
  if (
    !record(device) ||
    device.id !== deviceId ||
    !korg(device.manufacturer) ||
    normalized(device.name) !== model
  )
    throw new Failure('wrong-device');
  const fileFormat = optional(data.fileFormat, 32);
  const status = optional(data.status, 64);
  if (!fileFormat?.trim() || !status?.trim()) invalid();
  const uploadedOn = optional(data.uploadedOn, 64);
  if (uploadedOn !== null && !Number.isFinite(Date.parse(uploadedOn))) invalid();
  return {
    entry,
    model,
    id: data.id,
    fileFormat,
    status,
    type: optional(data.type, 128),
    uploadedOn,
  };
}

function attribution(item: Record<string, unknown>, source: string | null): Credit | null {
  const { description: text, descriptionLicense: license, uploadedBy: author } = item;
  if (!source || typeof text !== 'string' || !text.trim() || text.length > 10_000) return null;
  if (license === 'LicenseRef-SysexDB-Terms') return { license, text };
  if (
    license === 'CC-BY-SA-4.0' &&
    typeof author === 'string' &&
    author.trim() &&
    author.length <= 160
  )
    return { license, author, text };
  return null;
}

export type Selected = {
  selection: PublicSelection;
  card: CatalogDetail;
  // Sanitized validator input stays in main. Never keep the original response.
  metadata: ReturnType<typeof metadata>;
};

function metadata(data: Record<string, unknown>, model: Model, deviceId: number) {
  const analysis = record(data.analysis) ? data.analysis : {};
  const checksum: CatalogDetail['checksum'] =
    analysis.checksum === 'notChecked' ||
    analysis.checksum === 'valid' ||
    analysis.checksum === 'invalid'
      ? analysis.checksum
      : null;
  return {
    id: data.id,
    isPrivate: false,
    status: data.status,
    fileFormat: data.fileFormat,
    device: { id: deviceId, manufacturer: 'Korg', name: model },
    sizeInBytes: id(data.sizeInBytes) ? data.sizeInBytes : null,
    analysis: {
      manufacturerId: analysis.manufacturerId === '42' ? '42' : null,
      // Missing and explicitly null have different meanings in the validator.
      modelId:
        analysis.modelId === null
          ? null
          : typeof analysis.modelId === 'string' && /^[0-9a-f]{2}$/i.test(analysis.modelId)
            ? analysis.modelId
            : undefined,
      checksum,
      messageCount: id(analysis.messageCount) ? analysis.messageCount : null,
      problems: Array.isArray(analysis.problems) && !analysis.problems.length ? [] : ['unverified'],
      sha256:
        typeof analysis.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(analysis.sha256)
          ? analysis.sha256.toLowerCase()
          : null,
    },
  };
}

export class PublicCatalog {
  readonly #devices = new Map<Model, number>();
  #rows = new Map<string, { row: CatalogRow; deviceId: number }>();
  #generation = 0;
  constructor(
    private readonly gateway: Gateway,
    private readonly pageSize = 50,
  ) {
    if (!id(pageSize) || pageSize > 100) invalid();
  }

  clear() {
    this.#generation++;
    this.#rows.clear();
  }

  async #resolve(model: Model, signal: AbortSignal, generation: number) {
    const cached = this.#devices.get(model);
    if (cached) return cached;
    const matches = new Set<number>();
    const query = model === 'N264' ? 'Korg N-264' : 'Korg N364';
    for (const term of model === 'N264' ? [query, 'Korg N264'] : [query]) {
      let total;
      for (let page = 1; ; page++) {
        const path = 'devices?q=' + encodeURIComponent(term) + '&page=' + page + '&pageSize=50';
        const data = pageOf(await this.gateway.catalog(path, signal), page, 50);
        requireActive(signal);
        if (generation !== this.#generation) throw new Failure('stale');
        if ((total !== undefined && total !== data.totalCount) || data.totalCount > 500) invalid();
        total = data.totalCount;
        for (const item of data.items) {
          if (
            !record(item) ||
            !id(item.id) ||
            !record(item.manufacturer) ||
            typeof item.manufacturer.name !== 'string' ||
            typeof item.name !== 'string'
          )
            invalid();
          if (korg(item.manufacturer.name) && normalized(item.name) === model) matches.add(item.id);
        }
        if (matches.size > 1) throw new Failure('ambiguous');
        if (page * 50 >= total) break;
      }
      if (matches.size) break;
    }
    const match = [...matches][0];
    if (!match) throw new Failure('wrong-device');
    this.#devices.set(model, match);
    return match;
  }

  async list(model: Model, page: number, signal: AbortSignal): Promise<CatalogPage> {
    this.clear();
    const generation = this.#generation;
    if ((model !== 'N264' && model !== 'N364') || !id(page)) invalid();
    const pageSize = this.pageSize;
    for (let attempt = 0; ; attempt++) {
      try {
        const deviceId = await this.#resolve(model, signal, generation);
        requireActive(signal);
        if (generation !== this.#generation) throw new Failure('stale');
        const path = 'devices/' + deviceId + '/sysex?page=' + page + '&pageSize=' + pageSize;
        const data = pageOf(await this.gateway.catalog(path, signal), page, pageSize);
        requireActive(signal);
        if (generation !== this.#generation) throw new Failure('stale');
        const items = data.items.map((v) => rowOf(v, deviceId, model, crypto.randomUUID()));
        if (new Set(items.map((r) => r.id)).size !== items.length) invalid();
        this.#rows = new Map(items.map((row) => [row.entry, { row: { ...row }, deviceId }]));
        return { model, items, page, pageSize, totalCount: data.totalCount };
      } catch (error) {
        if (!(error instanceof DeviceMoved) || generation !== this.#generation || signal.aborted)
          throw error;
        this.#devices.delete(model);
        // Only a device move may trigger one new lookup. Never follow a Location header.
        if (attempt) throw error;
      }
    }
  }

  async details(entry: string, signal: AbortSignal): Promise<Selected> {
    const saved = this.#rows.get(entry);
    if (!saved) throw new Failure('stale');
    const { row, deviceId } = saved;
    const data = await this.gateway.catalog('sysex/' + row.id, signal);
    requireActive(signal);
    if (this.#rows.get(entry) !== saved) throw new Failure('stale');
    if (!record(data)) invalid();
    const next = rowOf(data, deviceId, row.model, entry);
    if (next.id !== row.id || next.fileFormat !== row.fileFormat || next.status !== row.status)
      throw new Failure('catalog-changed');
    const selection = { model: row.model, deviceId, fileId: row.id };
    const meta = metadata(data, row.model, deviceId);
    const result = validateDetails(selection, meta);
    const { messageCount, modelId, checksum, sha256 } = meta.analysis;
    // Only the fictitious, ID-bound route in our fixture is recognized. No shell.openExternal.
    const expected = 'https://www.sysexdb.com/test-only/' + row.id;
    const source = data.url === expected ? expected : null;
    const card: CatalogDetail = {
      ...next,
      source,
      credit: attribution(data, source),
      size: meta.sizeInBytes,
      messageCount,
      modelId: modelId ?? null,
      checksum,
      sha256,
      blocked:
        result.state === 'ready'
          ? null
          : result.reason === 'unsupported'
            ? 'unsupported'
            : 'analysis',
    };
    return { selection, card, metadata: meta };
  }
}
