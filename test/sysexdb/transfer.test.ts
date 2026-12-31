import { describe, expect, it } from 'vitest';
import { parseCombinations } from '../../src/shared/korg/combiParser';
import type { Patch } from '../../src/shared/korg/model';
import { parsePrograms } from '../../src/shared/korg/programParser';
import {
  applyTransfer,
  defaultTargets,
  planTransfer,
  validateSelection,
  type TransferOffer,
} from '../../src/shared/sysexdb/transfer';
import { makeFixtures } from './fixtures';

const { programRaw, combiRaw } = makeFixtures();
const programs = parsePrograms(programRaw);
const combinations = parseCombinations(combiRaw);
const seed = { programs, combinations };
const item = ({ kind, index, raw }: Patch) => ({ kind, index, raw: Array.from(raw) });

const approved = (targets: number[]) => ({ mode: 'keep' as const, targets, replaceApproved: true });

function offer(...selected: Patch[]): TransferOffer {
  return {
    id: 'test',
    fileId: 26401,
    title: 'Synthetic',
    model: 'N264',
    patches: validateSelection(selected.map(item), seed),
  };
}

describe('Checked document selection', () => {
  it('accepts 400 distinct slots and snapshots edited bytes independently of both inputs', () => {
    const payload = [...programs, ...combinations].map(item);
    payload[0].raw[0] = 88;
    const checked = validateSelection(payload, seed);
    expect(checked).toHaveLength(400);
    payload[0].raw.fill(0);
    payload[0].index = 14;
    expect(checked[0].raw[0]).toBe(88);
    expect(checked[0].index).toBe(0);
    expect(programs[0].raw[0]).toBe(80);
    expect(checked[399]).toMatchObject({ kind: 'combination', index: 199 });
  });

  it('rejects missing sections, extra fields, holes, duplicates and incorrect sizes', () => {
    const p = item(programs[0]);
    const c = item(combinations[0]);
    const sparse = p.raw.slice();
    Reflect.deleteProperty(sparse, 4);
    expect(() => validateSelection([c], { programs, combinations: [] })).toThrow();
    for (const payload of [
      null,
      [],
      new Array(401).fill(p),
      new Array(1),
      Object.assign([p], { extra: 1 }),
      [p, p],
      [p, { ...c, name: 'fake' }],
      [{ ...p, kind: 'global' }],
      [{ ...p, index: 200 }],
      [{ ...p, index: -1 }],
      [{ ...p, index: 0.5 }],
      [{ ...p, raw: sparse }],
      [{ ...p, raw: new Uint8Array(p.raw) }],
      [{ ...p, raw: Object.assign(p.raw.slice(), { message: [] }) }],
      [{ ...p, raw: c.raw }],
      [{ ...c, raw: p.raw }],
    ]) {
      expect(() => validateSelection(payload, seed)).toThrow();
    }
  });

  it('rejects invalid bytes even in the final position of the second patch', () => {
    const c = item(combinations[199]);
    for (const byte of [-1, 256, 1.5, NaN, Infinity, '0', false, null]) {
      const last = { ...c, raw: [...c.raw.slice(0, -1), byte] };
      expect(() => validateSelection([item(programs[0]), last], seed)).toThrow();
    }
  });
});

describe('Library transfer planning', () => {
  it('matches existing positions and appends independently in partial and empty banks', () => {
    const { patches } = offer(programs[150], combinations[150], programs[0], programs[170]);
    const partial = programs.slice(0, 2);
    expect(defaultTargets(patches, [], [])).toEqual([0, 0, 1, 2]);
    expect(defaultTargets(patches, partial, [])).toEqual([2, 0, 0, 3]);
    expect(defaultTargets(patches, programs, combinations)).toEqual([150, 150, 0, 170]);
    const plan = planTransfer(patches, partial, [], [3, 0, 0, 2]);
    expect(plan).toMatchObject({ valid: true, changed: 3 });
    expect(plan.rows.map((r) => r.status)).toEqual(['add', 'add', 'same', 'add']);
  });

  it('flags every colliding row, but permits the same slot number in a different section', () => {
    const request = offer(programs[1], combinations[1], programs[2]);
    const targets = [0, 0, 0];
    const plan = planTransfer(request.patches, [], [], targets);
    expect(plan.valid).toBe(false);
    expect(plan.rows.map((r) => !!r.error)).toEqual([true, false, true]);
    expect(() => applyTransfer(request, [], [], approved(targets))).toThrow();
  });

  it('rejects gaps, invalid slot numbers, missing and extra targets atomically', () => {
    const request = offer(programs[1], programs[2]);
    for (const targets of [[0, 2], [0, -1], [0, 200], [0, 1.5], [0, NaN], [0], [0, 1, 2]]) {
      const plan = planTransfer(request.patches, [], [], targets);
      expect(plan.valid).toBe(false);
      expect(plan.rows[1].error).toBeTruthy();
      expect(() => applyTransfer(request, [], [], approved(targets))).toThrow();
    }
  });

  it('recomputes the plan and refuses a transfer that has become identical', () => {
    const request = offer(programs[0]);
    expect(planTransfer(request.patches, [], [], [0]).valid).toBe(true);
    const plan = planTransfer(request.patches, programs, [], [0]);
    expect(plan).toMatchObject({ valid: false, changed: 0 });
    expect(plan.rows[0]).toMatchObject({ status: 'same', changes: [] });
    expect(() => applyTransfer(request, programs, [], approved([0]))).toThrow();
  });

  it('reports all differences, preserves the baseline and leaves identical slots alone', () => {
    const request = offer(programs[0], programs[1], combinations[3]);
    request.patches[0].raw[0] = 88;
    request.patches[0].raw[163] = 255;
    const before = { ...programs[0], raw: programs[0].raw.slice(), dirty: true };
    before.raw[71] = 128;
    const current = [before, programs[1], programs[2]];
    const targets = [0, 1, 0];
    const plan = planTransfer(request.patches, current, [], targets);
    expect(plan.changed).toBe(2);
    expect(plan.rows[0]).toMatchObject({
      name: 'X000',
      status: 'replace',
      changes: [
        { offset: 0, before: 80, after: 88 },
        { offset: 71, before: 128, after: 0 },
        { offset: 163, before: 0, after: 255 },
      ],
    });
    const next = applyTransfer(request, current, [], approved(targets));
    expect(next.programs[0]).toMatchObject({ name: 'X000', dirty: true, source: 'sysexdb:26401' });
    expect(next.programs[0].originalRaw).toEqual(before.originalRaw);
    expect(next.programs[0].originalRaw).not.toBe(before.originalRaw);
    expect(next.programs[1]).toBe(current[1]);
    expect(next.programs[2]).toBe(current[2]);
    expect(next.combis[0]).toMatchObject({ name: 'C003', index: 0, dirty: true });
    expect(next.combis[0].originalRaw).not.toBe(next.combis[0].raw);
    request.patches[0].raw.fill(0);
    expect(next.programs[0].raw[163]).toBe(255);
    expect(current[0].raw[71]).toBe(128);
  });

  it('copies the previous raw bytes when there is no baseline and reuses an untouched bank', () => {
    const before = { ...programs[0], originalRaw: undefined };
    const next = applyTransfer(offer(programs[199]), [before], combinations, approved([0]));
    expect(next.programs[0].originalRaw).toEqual(before.raw);
    expect(next.programs[0].originalRaw).not.toBe(before.raw);
    expect(next.combis).toBe(combinations);
  });
});
