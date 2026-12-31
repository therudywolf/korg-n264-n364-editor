import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DocumentSeed } from '../../src/main/sysexdb/catalog';
import { serializeDocument } from '../../src/main/sysexdb/documentExport';
import { parseCombinations } from '../../src/shared/korg/combiParser';
import * as banks from '../../src/shared/korg/patchBank';
import { parsePrograms } from '../../src/shared/korg/programParser';
import { inspectSyx } from '../../src/shared/sysexdb/inspect';
import { makeFixtures } from './fixtures';

const { cases, programRaw, combiRaw } = makeFixtures();
const files = Object.fromEntries(cases.map(([id, bytes]) => [id, bytes]));

function document(kind: 'program' | 'combi' | 'pair' = 'program', channel = 0) {
  const seed: DocumentSeed = {
    fileId: 900004,
    model: 'N264',
    title: 'Synthetic',
    channel,
    programs: kind === 'combi' ? [] : parsePrograms(programRaw),
    combinations: kind === 'program' ? [] : parseCombinations(combiRaw),
  };
  const edits = {
    programs: seed.programs.map((p) => Array.from(p.raw)),
    combinations: seed.combinations.map((p) => Array.from(p.raw)),
  };
  return { seed, edits };
}

afterEach(() => vi.restoreAllMocks());

describe('Separate document .syx export', () => {
  it.each(['program', 'combi', 'pair'] as const)('rebuilds the exact %s fixture', (kind) => {
    const { seed, edits } = document(kind);
    expect(Buffer.from(serializeDocument(seed, edits)).equals(files[kind])).toBe(true);
  });

  it('preserves channel 15 and both edited banks without touching the inputs', () => {
    const { seed, edits } = document('pair', 15);
    edits.programs[0][0] = 88;
    edits.combinations[199][135] = 255;
    const before = JSON.stringify({ seed, edits });
    const result = inspectSyx(serializeDocument(seed, edits));
    if (result.state !== 'eligible') throw new Error(result.state);
    expect(result.channel).toBe(15);
    expect(result.blocks).toHaveLength(400);
    expect(result.blocks[0].name).toBe('X000');
    expect(result.blocks[399].raw[135]).toBe(255);
    expect(JSON.stringify({ seed, edits })).toBe(before);
  });

  it('rejects extra fields, missing banks, sparse arrays and changed dimensions', () => {
    const { seed, edits } = document();
    const rows = edits.programs;
    const first = rows[0];
    const sparse = first.slice();
    Reflect.deleteProperty(sparse, 1);
    for (const invalid of [
      null,
      { programs: rows },
      { ...edits, channel: 1 },
      { ...edits, combinations: document('combi').edits.combinations },
      { ...edits, programs: rows.slice(1) },
      { ...edits, programs: new Array(200) },
      { ...edits, programs: Object.assign(rows.slice(), { message: [] }) },
    ]) {
      expect(() => serializeDocument(seed, invalid)).toThrow();
    }
    for (const row of [
      first.slice(1),
      [...first, 0],
      sparse,
      new Uint8Array(first),
      Object.assign(first.slice(), { extra: true }),
    ]) {
      const programs = [row, ...rows.slice(1)];
      expect(() => serializeDocument(seed, { ...edits, programs })).toThrow();
    }
  });

  it.each([-1, 256, 1.5, NaN, Infinity, '0', null, false])('rejects invalid byte %s', (bad) => {
    const { seed, edits } = document('combi');
    const combinations = [[bad, ...edits.combinations[0].slice(1)], ...edits.combinations.slice(1)];
    expect(() => serializeDocument(seed, { ...edits, combinations })).toThrow();
  });

  it('rejects an empty or partial seed and an out-of-range channel', () => {
    const { seed, edits } = document();
    expect(() => serializeDocument({ ...seed, channel: 16 }, edits)).toThrow();
    for (const count of [0, 199]) {
      const partial = { ...seed, programs: seed.programs.slice(0, count) };
      const subset = { ...edits, programs: edits.programs.slice(0, count) };
      expect(() => serializeDocument(partial, subset)).toThrow();
    }
  });

  it('refuses a valid frame if an encoder drops the edits', () => {
    const { seed, edits } = document();
    edits.programs[199][163] ^= 1;
    vi.spyOn(banks, 'buildBankDump').mockReturnValueOnce(files.program);
    expect(() => serializeDocument(seed, edits)).toThrow(/does not match/);
  });
});
