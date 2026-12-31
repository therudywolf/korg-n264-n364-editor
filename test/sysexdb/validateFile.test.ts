import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OfflinePreview } from '../../src/main/sysexdb/preview';
import {
  sha256,
  validateDetails,
  validateFile,
  type PublicSelection,
} from '../../src/main/sysexdb/validateFile';
import { inspectSyx } from '../../src/shared/sysexdb/inspect';
import { makeFixtures } from './fixtures';

const selection: PublicSelection = { fileId: 900004, deviceId: 900001, model: 'N264' };
const files = Object.fromEntries(makeFixtures().cases.map(([id, bytes]) => [id, bytes]));

function details(bytes: Uint8Array, messageCount = 1) {
  return {
    id: selection.fileId,
    isPrivate: false,
    device: { id: selection.deviceId, name: 'N-264', manufacturer: 'Korg' },
    status: 'uploaded',
    fileFormat: 'syx',
    sizeInBytes: bytes.length,
    analysis: {
      manufacturerId: '42',
      modelId: '35',
      messageCount,
      checksum: 'notChecked',
      problems: [],
      sha256: createHash('sha256').update(bytes).digest('hex'),
    },
  };
}

const card = details(files.program);

describe('Separate offline preview and import', () => {
  const session = new OfflinePreview();
  afterEach(() => {
    session.discard();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  async function prepare(id = 'program', count = 1) {
    const bytes = files[id];
    const result = await session.preview(selection, details(bytes, count), bytes);
    if (result.state !== 'eligible') throw new Error(result.state);
    return result;
  }

  it('exposes names only, then imports independent copies exactly once', async () => {
    const view = await prepare('reversed', 2);
    expect(Object.keys(view).sort()).toEqual([
      'channel',
      'sections',
      'state',
      'ticket',
      'warnings',
    ]);
    expect(JSON.stringify(view)).not.toMatch(/"(raw|blocks|message)":/);
    view.sections[0].names[0] = 'edited preview';
    expect(new OfflinePreview().importOffline(view.ticket)).toBeNull();
    const doc = session.importOffline(view.ticket);
    expect(session.importOffline(view.ticket)).toBeNull();
    if (!doc) throw new Error('Expected an offline document');
    expect(doc.programs).toHaveLength(200);
    expect(doc.combinations).toHaveLength(200);
    expect(doc.combinations[0].name).toBe('C000');
    expect(doc.programs[0].source).toBe('sysexdb:900004');
    doc.programs[0].raw.fill(0);
    expect(doc.programs[0].originalRaw?.[0]).toBe('P'.charCodeAt(0));
    expect(Object.keys(doc).sort()).toEqual(['combinations', 'fileId', 'model', 'programs']);
  });

  it('invalidates old previews without filling in a missing bank', async () => {
    const old = await prepare();
    const next = await prepare('combi');
    expect(session.importOffline(old.ticket)).toBeNull();
    expect(session.importOffline(next.ticket)?.programs).toEqual([]);
    const cancelled = await prepare();
    session.discard();
    expect(session.importOffline(cancelled.ticket)).toBeNull();
  });

  it('issues no ticket for All-Data or invalid input and drops the previous selection', async () => {
    for (const bytes of [files.all, files.missingEnd]) {
      const old = await prepare();
      const view = await session.preview(selection, details(bytes), bytes);
      expect(view.state).toBe(bytes === files.all ? 'inspect' : 'reject');
      expect(view).not.toHaveProperty('ticket');
      expect(view).not.toHaveProperty('blocks');
      expect(session.importOffline(old.ticket)).toBeNull();
    }
  });

  it.each(['program', 'all', 'missingEnd'])('discards an in-flight %s preview', async (id) => {
    vi.useFakeTimers();
    const bytes = files[id];
    const pending = session.preview(selection, details(bytes), bytes);
    session.discard();
    await expect(pending).resolves.toEqual({ state: 'reject', reason: 'superseded' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the newer ticket when an earlier digest finishes last', async () => {
    let finish!: (digest: ArrayBuffer) => void;
    const delayed = new Promise<ArrayBuffer>((resolve) => {
      finish = resolve;
    });
    vi.spyOn(globalThis.crypto.subtle, 'digest').mockReturnValueOnce(delayed);
    const old = session.preview(selection, card, files.program);
    const latest = await prepare('combi');
    finish(new Uint8Array(Buffer.from(card.analysis.sha256, 'hex')).buffer);
    await expect(old).resolves.toEqual({ state: 'reject', reason: 'superseded' });
    expect(session.importOffline(latest.ticket)?.combinations).toHaveLength(200);
  });

  it('supersedes an unfinished bank even when the new selection is refused', async () => {
    const pending = session.preview(selection, card, files.program);
    const refused = session.preview(selection, { ...card, isPrivate: true }, files.program);
    await expect(refused).resolves.toEqual({ state: 'reject', reason: 'not-public' });
    await expect(pending).resolves.toEqual({ state: 'reject', reason: 'superseded' });
  });

  it('binds source and bytes before waiting for the digest', async () => {
    const selected = { ...selection };
    const bytes = files.program.slice();
    const pending = session.preview(selected, card, bytes);
    selected.fileId++;
    selected.deviceId++;
    selected.model = 'N364';
    bytes.fill(0);
    const view = await pending;
    if (view.state !== 'eligible') throw new Error(view.state);
    const doc = session.importOffline(view.ticket);
    expect(doc?.fileId).toBe(selection.fileId);
    expect(doc?.model).toBe(selection.model);
    expect(doc?.programs[0]).toMatchObject({ name: 'P000', source: 'sysexdb:900004' });
  });

  it('refuses import when Web Crypto cannot verify the digest', async () => {
    vi.spyOn(globalThis.crypto.subtle, 'digest').mockRejectedValueOnce(new Error('unavailable'));
    await expect(session.preview(selection, card, files.program)).resolves.toEqual({
      state: 'reject',
      reason: 'integrity',
    });
  });

  it('expires at five minutes even if the host timer was delayed', async () => {
    vi.useFakeTimers();
    const first = await prepare();
    vi.advanceTimersByTime(300_000);
    expect(session.importOffline(first.ticket)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    const second = await prepare();
    vi.setSystemTime(Date.now() + 300_000);
    expect(session.importOffline(second.ticket)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('SysexDB public file checks without a transport', () => {
  it('hashes only the requested view and returns lowercase SHA-256 hex', async () => {
    const bytes = new Uint8Array(files.program.length + 2);
    bytes.set(files.program, 1);
    await expect(sha256(bytes.subarray(1, -1))).resolves.toBe(card.analysis.sha256);
  });

  it.each([
    ['program', 1, 'eligible'],
    ['combi', 1, 'eligible'],
    ['pair', 2, 'eligible'],
    ['all', 1, 'inspect'],
    ['all+companion', 2, 'inspect'],
  ] as const)('checks the original %s size, message count and digest', async (id, count, state) => {
    const bytes = files[id];
    const detail = details(bytes, count);
    expect((await validateFile(selection, detail, bytes)).state).toBe(state);
    expect(validateDetails(selection, details(bytes, count === 1 ? 2 : 1)).state).toBe('reject');
    for (const delta of [-1, 1]) {
      expect(
        validateDetails(selection, { ...detail, sizeInBytes: bytes.length + delta }).state,
      ).toBe('reject');
    }
  });

  it('accepts a matching N364, nullable model analysis and uppercase digest with warnings', async () => {
    const detail = {
      ...card,
      status: 'confirmedWorking',
      device: { ...card.device, name: 'N364' },
      analysis: { ...card.analysis, modelId: null, sha256: card.analysis.sha256.toUpperCase() },
    };
    const result = await validateFile({ ...selection, model: 'N364' }, detail, files.program);
    expect(result).toMatchObject({
      state: 'eligible',
      warnings: ['shared-model-id', 'checksum-unverified'],
    });
  });

  it.each([
    ['missing detail', null, 'not-public'],
    ['different item', { ...card, id: 1 }, 'not-public'],
    ['private item', { ...card, isPrivate: true }, 'not-public'],
    ['unknown privacy', { ...card, isPrivate: undefined }, 'not-public'],
    ['different device', { ...card, device: { ...card.device, id: 2 } }, 'wrong-device'],
    ['different model', { ...card, device: { ...card.device, name: 'N364' } }, 'wrong-device'],
    ['partial match', { ...card, device: { ...card.device, name: 'N264X' } }, 'wrong-device'],
    ['wrong maker', { ...card, device: { ...card.device, manufacturer: 'Other' } }, 'wrong-device'],
    ['MIDI file', { ...card, fileFormat: 'mid' }, 'unsupported'],
    ['negative report', { ...card, status: 'reportedNotWorking' }, 'unsupported'],
    ['unknown status', { ...card, status: 'other' }, 'unsupported'],
    ['missing analysis', { ...card, analysis: null }, 'analysis'],
  ] as const)('blocks %s', (_label, detail, reason) => {
    expect(validateDetails(selection, detail)).toEqual({ state: 'reject', reason });
  });

  it.each([
    { manufacturerId: '43' },
    { modelId: '34' },
    { modelId: undefined },
    { messageCount: '1' },
    { checksum: 'invalid' },
    { checksum: 'unknown' },
    { problems: ['checksumMismatch'] },
    { problems: null },
    { sha256: 'too-short' },
    { sha256: 'x'.repeat(64) },
  ])('refuses inconsistent analysis %j', async (patch) => {
    const detail = { ...card, analysis: { ...card.analysis, ...patch } };
    expect(await validateFile(selection, detail, files.program)).toEqual({
      state: 'reject',
      reason: 'analysis',
    });
  });

  it('detects changed bytes even if the new bank still passes structural validation', async () => {
    const changed = files.program.slice();
    changed[30] ^= 1;
    expect(inspectSyx(changed).state).toBe('eligible');
    for (const bytes of [changed, files.program.subarray(1), files.pair]) {
      expect(await validateFile(selection, card, bytes)).toEqual({
        state: 'reject',
        reason: 'integrity',
      });
    }
  });

  it('does not trust a matching digest or the first message alone', async () => {
    const bytes = files.foreignSecond;
    expect(await validateFile(selection, details(bytes, 2), bytes)).toEqual({
      state: 'reject',
      reason: 'wrong-device',
    });
  });
});
