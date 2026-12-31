import { describe, expect, it } from 'vitest';
import type { Patch } from '../../src/shared/korg/model';
import { assertPcgLayout, parseContainer, patchPcgInPlace } from '../../src/shared/library/pcgFile';

import { pcgFixture as fixture } from './pcgFixture';

const edges = [0, 99, 100, 199];
const encoder = new TextEncoder();

describe('Strict KORG5 preservation', () => {
  it('returns an independent, byte-identical copy when no patches changed', () => {
    const { bytes, programs, combinations } = fixture();
    assertPcgLayout(bytes);
    const saved = patchPcgInPlace(bytes, programs, combinations);
    expect(Buffer.from(saved).equals(bytes)).toBe(true);
    saved[4088] ^= 1;
    expect(saved[4088]).not.toBe(bytes[4088]);
  });

  it.each([4088, 4136, 36776, 6776 + 12, 53016 + 12])(
    'prefers the PCG layout over a complete SysEx lookalike at byte %i',
    (offset) => {
      const { bytes } = fixture();
      const marker = Uint8Array.of(0xf0, 0x42, 0x30, 0x35, 0x41, 0, 1, 2, 3, 0xf7);
      bytes.set(marker, offset);
      assertPcgLayout(bytes);
      const dumps = parseContainer(bytes, 'synthetic.pcg');
      expect(dumps.map((d) => d.kind)).toEqual(['program', 'combination']);
      for (const dump of dumps) {
        expect(dump.source).toBe('synthetic.pcg');
        expect(dump.patches).toHaveLength(200);
      }
      const [p, c] = dumps;
      const saved = patchPcgInPlace(bytes, p.patches, c.patches);
      expect(Buffer.from(saved).equals(bytes)).toBe(true);
    },
  );

  it('edits A00/A99/B00/B99 and both name tables without touching the source Buffer view', () => {
    const { bytes, programs, combinations } = fixture();
    const storage = Buffer.alloc(bytes.length + 17, 0xab);
    storage.set(bytes, 7);
    const original = storage.subarray(7, -10);
    const snapshot = Buffer.from(storage);
    const expected = bytes.slice();
    for (const index of edges) {
      for (const patch of [programs[index], combinations[index]]) {
        const program = patch.kind === 'program';
        const base = program ? (index < 100 ? 20376 : 53016) : index < 100 ? 6776 : 39416;
        const offset = base + (index % 100) * (program ? 164 : 136);
        const name = (program ? 'EditP' : 'EditC') + String(index).padStart(3, '0') + '!!';
        patch.raw.set(encoder.encode(name));
        patch.raw[10] ^= 0xff;
        patch.raw[patch.raw.length - 1] ^= 0x80;
        expected.set(patch.raw, offset);
        expected.set(encoder.encode(name), (program ? 2088 : 88) + index * 10);
      }
    }
    const saved = patchPcgInPlace(original, programs, combinations);
    expect(storage.equals(snapshot)).toBe(true);
    expect(Buffer.from(saved).equals(expected)).toBe(true);
    for (const [start, end] of [
      [4088, 4136],
      [4136, 6776],
      [36776, 39416],
    ]) {
      expect(Buffer.from(saved.subarray(start, end)).equals(bytes.subarray(start, end))).toBe(true);
    }
    assertPcgLayout(saved);
    const [p, c] = parseContainer(saved);
    for (const index of edges) {
      expect(p.patches[index].raw).toEqual(programs[index].raw);
      expect(c.patches[index].raw).toEqual(combinations[index].raw);
    }
  });

  it('rejects wrong length, every header byte change and every shifted section or size', () => {
    const { bytes, programs, combinations } = fixture();
    const reject = (bad: Uint8Array) => {
      expect(() => assertPcgLayout(bad)).toThrow();
      expect(() => patchPcgInPlace(bad, programs, combinations)).toThrow();
    };
    reject(bytes.subarray(0, -1));
    const extended = new Uint8Array(bytes.length + 1);
    extended.set(bytes);
    reject(extended);
    for (let offset = 0; offset < 88; offset += offset < 16 ? 1 : 4) {
      const bad = bytes.slice();
      bad[offset] ^= 1;
      reject(bad);
    }
  });

  it('refuses inconsistent names in either direction instead of silently repairing them', () => {
    const { bytes, programs, combinations } = fixture();
    for (const offset of [88, 2087, 2088, 4087, 6776, 20376, 39416, 53016]) {
      const bad = Buffer.from(bytes);
      bad[offset] ^= 1;
      const snapshot = Buffer.from(bad);
      expect(() => assertPcgLayout(bad)).toThrow();
      expect(() => patchPcgInPlace(bad, programs, combinations)).toThrow();
      expect(bad.equals(snapshot)).toBe(true);
    }
  });

  it.each(['programs', 'combinations'] as const)('rejects malformed %s atomically', (key) => {
    const { bytes, programs, combinations } = fixture();
    const original = Buffer.from(bytes);
    const bank = { programs, combinations }[key];
    const last = bank[199];
    const sparse = bank.slice();
    Reflect.deleteProperty(sparse, 99);
    programs[0].raw[15] = 255;
    for (const invalid of [
      bank.slice(0, 199),
      [...bank, last],
      sparse,
      [...bank.slice(0, 199), { ...last, index: 0 }],
      [...bank.slice(0, 199), { ...last, kind: 'global' as const }],
      [...bank.slice(0, 199), { ...last, raw: Array.from(last.raw) } as unknown as Patch],
      [...bank.slice(0, 199), { ...last, raw: last.raw.slice(1) }],
      [...bank.slice(0, 199), { ...last, raw: new Uint8Array(last.raw.length + 1) }],
    ]) {
      const p = key === 'programs' ? invalid : programs;
      const c = key === 'combinations' ? invalid : combinations;
      expect(() => patchPcgInPlace(original, p, c)).toThrow();
      expect(original.equals(bytes)).toBe(true);
    }
  });
});
