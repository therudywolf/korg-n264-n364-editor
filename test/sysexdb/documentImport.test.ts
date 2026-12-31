import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SyntheticCatalog,
  type CatalogView,
  type DocumentSeed,
  type Query,
} from '../../src/main/sysexdb/catalog';

const hosts: SyntheticCatalog[] = [];
const initial: Query = { source: 'catalog', model: 'N264', kind: 'all', search: '', page: 1 };

function desktop() {
  const open = vi.fn<(seed: DocumentSeed) => Promise<void>>().mockResolvedValue(undefined);
  const host = new SyntheticCatalog(open);
  hosts.push(host);
  return { host, open };
}

afterEach(() => {
  hosts.splice(0).forEach((host) => host.dispose());
  vi.useRealTimers();
});

async function browse(host: SyntheticCatalog, query: Partial<Query> = {}) {
  const view = await host.dispatch({ action: 'browse', query: { ...initial, ...query } });
  if (!view) throw new Error('Missing catalog response');
  return view;
}

function ticket(view: CatalogView | null): string {
  if (!view?.editTicket) throw new Error('Missing desktop edit ticket');
  expect(JSON.stringify(view)).not.toMatch(/"(raw|originalRaw|blocks|message|dumps|bytes)":/);
  return view.editTicket;
}

const edit = (host: SyntheticCatalog, key: string) =>
  host.dispatch({ action: 'edit', ticket: key });

describe('Open a synthetic bank in a separate desktop editor', () => {
  it('keeps worker-only previews and saved rows free of edit capabilities', async () => {
    const host = new SyntheticCatalog();
    hosts.push(host);
    const view = await browse(host);
    const row = view.selected?.result;
    if (row?.state !== 'eligible') throw new Error('Expected a pair');
    expect(view).not.toHaveProperty('editTicket');
    expect(await edit(host, row.ticket)).toBeNull();
    const saved = await host.dispatch({ action: 'import', ticket: row.ticket });
    expect(saved?.notice).toBe('imported');
    expect(saved).not.toHaveProperty('editTicket');
  });

  it('derives both banks and channel zero from the host, ignoring changes to the view', async () => {
    const { host, open } = desktop();
    const view = await browse(host);
    const key = ticket(view);
    const row = view.selected;
    if (row?.result.state !== 'eligible') throw new Error('Expected a pair');
    row.item.title = 'changed';
    row.item.channel = 15;
    row.result.sections[0].names[0] = 'changed';
    const reply = await edit(host, key);
    expect(reply).toMatchObject({ notice: 'opened', librarySize: 0 });
    expect(ticket(reply)).not.toBe(key);
    const seed = open.mock.calls[0][0];
    expect(Object.keys(seed).sort()).toEqual([
      'channel',
      'combinations',
      'fileId',
      'model',
      'programs',
      'title',
    ]);
    expect(seed).toMatchObject({ channel: 0, fileId: 26401, model: 'N264', title: 'Polar Drift' });
    expect(seed.programs).toHaveLength(200);
    expect(seed.combinations).toHaveLength(200);
    expect(seed.programs[0].name).not.toBe('changed');
    expect(seed.programs[0].raw).toHaveLength(164);
    expect(seed.combinations[199].raw).toHaveLength(136);
    expect((await edit(host, key))?.notice).toBe('expired');
    expect(open).toHaveBeenCalledOnce();
  });

  it('takes fresh snapshots from a saved bank on every open, preserving the revert baseline', async () => {
    const { host, open } = desktop();
    const view = await browse(host, { selected: 26405 });
    const row = view.selected?.result;
    if (row?.state !== 'eligible') throw new Error('Expected programs');
    const saved = await host.dispatch({ action: 'import', ticket: row.ticket });
    expect(ticket(saved)).not.toBe(ticket(view));
    const library = await browse(host, { source: 'library' });
    const reply = await edit(host, ticket(library));
    const first = open.mock.calls[0][0];
    expect(first.channel).toBe(15);
    expect(first.combinations).toEqual([]);
    const patch = first.programs[0];
    const raw = patch.raw.slice();
    const name = patch.name;
    patch.raw.fill(0);
    expect(patch.originalRaw).toEqual(raw);
    patch.originalRaw!.fill(0);
    patch.name = 'changed';
    first.programs.length = 1;
    expect((await edit(host, ticket(reply)))?.notice).toBe('opened');
    const next = open.mock.calls[1][0];
    expect(next.programs).toHaveLength(200);
    expect(next.programs[0]).toMatchObject({ name, raw, originalRaw: raw });
  });

  it.each([26404, 26407, 26408, 36404, 36405])(
    'does not open inspect-only or rejected %i',
    async (id) => {
      const { host, open } = desktop();
      const old = ticket(await browse(host));
      const view = await browse(host, { model: id < 30000 ? 'N264' : 'N364', search: String(id) });
      expect(view.selected?.item.id).toBe(id);
      expect(view).not.toHaveProperty('editTicket');
      expect((await edit(host, old))?.notice).toBe('expired');
      expect(open).not.toHaveBeenCalled();
    },
  );

  it('expires eligible and saved tickets after five minutes, including delayed timers', async () => {
    vi.useFakeTimers();
    const { host, open } = desktop();
    const key = ticket(await browse(host));
    vi.setSystemTime(Date.now() + 300_000);
    const fresh = await edit(host, key);
    expect(fresh?.notice).toBe('expired');
    const row = fresh?.selected?.result;
    if (row?.state !== 'eligible') throw new Error('Expected a fresh preview');
    const saved = await host.dispatch({ action: 'import', ticket: row.ticket });
    vi.advanceTimersByTime(300_000);
    expect((await edit(host, ticket(saved)))?.notice).toBe('expired');
    expect(open).not.toHaveBeenCalled();
  });

  it('rejects tickets across selections and hosts and allows retry after a failed open', async () => {
    const { host, open } = desktop();
    const other = desktop();
    const old = ticket(await browse(host));
    await browse(other.host);
    expect((await edit(other.host, old))?.notice).toBe('expired');
    expect(other.open).not.toHaveBeenCalled();
    await browse(host, { selected: 26403 });
    const current = await edit(host, old);
    expect(current?.notice).toBe('expired');
    open.mockRejectedValueOnce(new Error('private failure details'));
    const failed = await edit(host, ticket(current));
    expect(failed?.notice).toBe('open-failed');
    expect(JSON.stringify(failed)).not.toContain('private failure details');
    expect(ticket(failed)).not.toBe(ticket(current));
    expect((await edit(host, ticket(failed)))?.notice).toBe('opened');
    expect(open.mock.calls[1][0].programs).toHaveLength(0);
  });

  it('consumes before awaiting, rejects duplicate opens and discards late results after disposal', async () => {
    const { host, open } = desktop();
    let release!: () => void;
    open.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    const key = ticket(await browse(host));
    const pending = edit(host, key);
    expect(await edit(host, key)).toBeNull();
    const other = ticket(await browse(host, { selected: 26402 }));
    expect((await edit(host, other))?.notice).toBe('expired');
    expect(open).toHaveBeenCalledOnce();
    host.dispose();
    release();
    expect(await pending).toBeNull();
    expect(await host.dispatch({ action: 'browse', query: initial })).toBeNull();
    expect(await edit(host, other)).toBeNull();
  });
});
