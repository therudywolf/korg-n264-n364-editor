import { describe, expect, it, vi } from 'vitest';
import { SyntheticCatalog, type CatalogView, type Query } from '../../src/main/sysexdb/catalog';

const initial: Query = { source: 'catalog', model: 'N264', kind: 'all', search: '', page: 1 };

async function browse(host: SyntheticCatalog, filters: Partial<Query> = {}) {
  const view = await host.dispatch({ action: 'browse', query: { ...initial, ...filters } });
  if (!view) throw new Error('Uncontested browse was discarded');
  return view;
}

function ticketOf(view: CatalogView): string {
  const result = view.selected?.result;
  if (result?.state !== 'eligible') throw new Error('Expected an importable synthetic item');
  return result.ticket;
}

function expectSummaryOnly(view: CatalogView): void {
  expect(JSON.stringify(view)).not.toMatch(
    /"(raw|originalRaw|blocks|bytes|message|globalRaw|trailingRaw|programs|combinations)":/,
  );
  const selected = view.selected;
  if (!selected || selected.result.state === 'reject') return;
  for (const section of selected.result.sections) {
    expect(Object.keys(section).sort()).toEqual(['count', 'kind', 'names']);
    expect(section.count).toBe(200);
    expect(section.names).toHaveLength(200);
    expect(section.names.every((name) => typeof name === 'string')).toBe(true);
  }
}

describe('Synthetic catalog browsing', () => {
  it('clamps pages to the selected model and chooses the first visible item', async () => {
    const host = new SyntheticCatalog();
    const first = await browse(host, { page: 0 });
    expect(first).toMatchObject({ page: 1, pages: 2, total: 8, librarySize: 0 });
    expect(first.rows.map((row) => row.id)).toEqual([26401, 26402, 26403, 26404, 26405]);
    expect(first.selected?.item.title).toBe('Polar Drift');
    const last = await browse(host, { page: 99 });
    expect(last.page).toBe(2);
    expect(last.rows.map((row) => row.id)).toEqual([26406, 26407, 26408]);
    expect(last.selected?.item.id).toBe(26406);
    const other = await browse(host, { model: 'N364', page: 2 });
    expect(other).toMatchObject({ page: 1, pages: 1, total: 5 });
    expect(other.rows.map((row) => row.id)).toEqual([36401, 36402, 36403, 36404, 36405]);
    expect(other.selected?.item.id).toBe(36401);
  });

  it('combines case-insensitive title or ID search with kind and model', async () => {
    const host = new SyntheticCatalog();
    const title = await browse(host, { search: '  lUnAr  ', kind: 'pair' });
    expect(title.total).toBe(1);
    expect(title.selected?.item.id).toBe(26406);
    expect((await browse(host, { search: '26405' })).selected?.item.title).toBe('Signal Garden');
    for (const filters of [
      { search: 'Lunar', kind: 'program' },
      { search: '26401', model: 'N364' },
      { source: 'library' },
    ] as const) {
      expect(await browse(host, filters)).toMatchObject({
        rows: [],
        total: 0,
        page: 1,
        pages: 1,
        selected: null,
      });
    }
  });

  it.each([
    { selected: 36401 },
    { selected: 26406 },
    { selected: 26401, page: 2 },
    { selected: 26401, search: 'Glass' },
    { selected: 99999 },
  ])('refuses an item outside the visible page %j', async (filters) => {
    const host = new SyntheticCatalog();
    const old = ticketOf(await browse(host));
    const view = await browse(host, filters);
    expect(view.selected).toBeNull();
    expect(await host.dispatch({ action: 'import', ticket: old })).toBeNull();
  });
});

describe('Catalog preview policy', () => {
  it.each([
    [26401, 'eligible'],
    [26402, 'eligible'],
    [26403, 'eligible'],
    [26404, 'inspect'],
    [26405, 'eligible'],
    [26406, 'eligible'],
    [26407, 'header'],
    [26408, 'integrity'],
    [36401, 'eligible'],
    [36402, 'eligible'],
    [36403, 'eligible'],
    [36404, 'inspect'],
    [36405, 'header'],
  ] as const)('checks the synthetic file %i before exposing names', async (id, expected) => {
    const host = new SyntheticCatalog();
    const view = await browse(host, {
      model: id < 30000 ? 'N264' : 'N364',
      search: String(id),
      selected: id,
    });
    expect(view.librarySize).toBe(0);
    expectSummaryOnly(view);
    const selected = view.selected;
    if (!selected) throw new Error('Missing selected row');
    expect(selected.item.id).toBe(id);
    expect(selected.sha256).toMatch(/^[a-f0-9]{64}$/);
    const { result } = selected;
    if (expected === 'eligible') {
      expect(ticketOf(view)).toBeTruthy();
    } else {
      expect(result).not.toHaveProperty('ticket');
      if (expected === 'inspect') {
        expect(result).toMatchObject({ state: 'inspect', companion: id === 36404 });
      } else {
        expect(result).toEqual({ state: 'reject', reason: expected });
      }
      const refused = await host.dispatch({ action: 'import', ticket: 'no-ticket' });
      expect(refused?.librarySize).toBe(0);
    }
  });
});

describe('Catalog session isolation', () => {
  it('imports only on confirmation and permits removal only from the selected library row', async () => {
    const host = new SyntheticCatalog();
    const before = await browse(host);
    const ticket = ticketOf(before);
    const saved = await host.dispatch({ action: 'import', ticket });
    if (!saved) throw new Error('Missing import summary');
    expectSummaryOnly(saved);
    expect(saved).toMatchObject({
      notice: 'imported',
      librarySize: 1,
      selected: { item: { id: 26401, saved: true }, result: { state: 'saved' } },
    });
    expect(saved.selected?.result).not.toHaveProperty('ticket');
    const replay = await host.dispatch({ action: 'import', ticket });
    expect(replay).toMatchObject({ notice: 'expired', librarySize: 1 });
    expect(await host.dispatch({ action: 'remove', id: 26401 })).toBeNull();
    expect(await browse(host, { source: 'library', model: 'N364' })).toMatchObject({
      selected: null,
      total: 0,
      librarySize: 1,
    });
    const library = await browse(host, { source: 'library' });
    expectSummaryOnly(library);
    expect(library.selected?.item.id).toBe(26401);
    expect(await host.dispatch({ action: 'remove', id: 26402 })).toBeNull();
    const removed = await host.dispatch({ action: 'remove', id: 26401 });
    expect(removed).toMatchObject({ notice: 'removed', librarySize: 0, selected: null, rows: [] });
    expect((await browse(host)).selected?.result.state).toBe('eligible');
  });

  it('keeps tickets and library contents private to each host', async () => {
    const host = new SyntheticCatalog();
    const other = new SyntheticCatalog();
    const ticket = ticketOf(await browse(host));
    await browse(other);
    const refused = await other.dispatch({ action: 'import', ticket });
    expect(refused).toMatchObject({ notice: 'expired', librarySize: 0 });
    expect((await host.dispatch({ action: 'import', ticket }))?.librarySize).toBe(1);
    expect((await browse(other, { source: 'library' })).total).toBe(0);
  });

  it('invalidates an old ticket even after returning to the same page', async () => {
    const host = new SyntheticCatalog();
    const ticket = ticketOf(await browse(host));
    await browse(host, { page: 2 });
    expect(ticketOf(await browse(host))).not.toBe(ticket);
    expect(await host.dispatch({ action: 'import', ticket })).toMatchObject({
      notice: 'expired',
      librarySize: 0,
    });
  });

  it('drops a late preview without losing the newer selection or its ticket', async () => {
    const host = new SyntheticCatalog();
    const subtle = globalThis.crypto.subtle;
    const digest = subtle.digest.bind(subtle);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const delayed = vi.spyOn(subtle, 'digest').mockImplementationOnce(async (algorithm, bytes) => {
      await gate;
      return digest(algorithm, bytes);
    });
    try {
      const stale = host.dispatch({ action: 'browse', query: initial });
      const latest = await browse(host, { model: 'N364' });
      release();
      expect(await stale).toBeNull();
      const imported = await host.dispatch({ action: 'import', ticket: ticketOf(latest) });
      expect(imported).toMatchObject({
        notice: 'imported',
        librarySize: 1,
        selected: { item: { id: 36401 } },
      });
    } finally {
      release();
      delayed.mockRestore();
    }
  });
});
