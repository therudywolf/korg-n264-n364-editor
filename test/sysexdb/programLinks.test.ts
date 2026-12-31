import { describe, expect, it } from 'vitest';
import type { Patch } from '../../src/shared/korg/model';
import { initCombi, initProgram } from '../../src/shared/korg/patchGen';
import {
  linkedTargets,
  neededPrograms,
  programNumbers,
  type TransferDecision,
} from '../../src/shared/sysexdb/programLinks';
import {
  applyTransfer,
  includeDependencies,
  reviewTransfer,
  validateSubmission,
  type TransferOffer,
  type TransferPatch,
} from '../../src/shared/sysexdb/transfer';

// Independent byte positions catch an accidental change to the editor's map.
const fields = [40, 52, 64, 76, 88, 100, 112, 124];
const program = (i: number, prefix = 'P') => initProgram(prefix + String(i).padStart(3, '0'), i);
function combi(index: number, ...numbers: number[]) {
  const patch = initCombi('Mix ' + index, index);
  for (let i = 10; i < patch.raw.length; i++) patch.raw[i] = (i * 13 + index) & 255;
  fields.forEach((offset, t) => {
    patch.raw[offset] = numbers[t % numbers.length] ?? 0;
  });
  patch.originalRaw = patch.raw.slice();
  return patch;
}
const sourceBank = () => ({
  programs: Array.from({ length: 200 }, (_, i) => program(i)),
  combinations: Array.from({ length: 200 }, (_, i) => combi(i, i)),
});
const pack = ({ kind, index, raw }: Patch): TransferPatch => {
  if (kind !== 'program' && kind !== 'combination') throw new Error('test data');
  return { kind, index, raw: Array.from(raw) };
};
function offer(...selected: Patch[]): TransferOffer {
  const seed = sourceBank();
  return {
    id: 'review',
    title: 'Synthetic',
    model: 'N364',
    fileId: 36401,
    ...validateSubmission(includeDependencies(selected.map(pack), seed.programs), seed),
  };
}
const linked = (targets: number[], replaceApproved = false): TransferDecision => ({
  mode: 'linked',
  targets,
  replaceApproved,
});
const keep = (targets: number[], replaceApproved = false): TransferDecision => ({
  mode: 'keep',
  targets,
  replaceApproved,
});
const full = () => Array.from({ length: 200 }, (_, i) => program(i, 'Dest'));
const at = (patch: Patch, index: number) => ({ ...patch, index });

describe('Selected and referenced snapshots', () => {
  it('uses all eight timbres, including a zero-level timbre, without guessing its mode', () => {
    const patch = combi(5, 0, 1, 23, 99, 100, 101, 175, 199);
    patch.raw[41] = 0;
    patch.raw[51] = 255;
    expect(programNumbers(patch.raw)).toEqual([0, 1, 23, 99, 100, 101, 175, 199]);
    expect(neededPrograms([pack(patch), pack(program(1))])).toEqual([
      0, 23, 99, 100, 101, 175, 199,
    ]);
  });

  it('shares each source slot once across two Combis and an explicit Program', () => {
    const seed = sourceBank();
    const selected = [program(0), combi(12, 0, 150, 0, 3), combi(42, 150, 3)].map(pack);
    seed.programs[3].raw[75] = 254;
    const submission = includeDependencies(selected, seed.programs);
    const checked = validateSubmission(submission, seed);
    expect(checked.dependencies.map((p) => p.index)).toEqual([3, 150]);
    expect(checked.patches).toHaveLength(3);
    seed.programs[3].raw[75] = 0;
    selected[1].raw[40] = 66;
    if (Array.isArray(submission)) throw Error('missing Programs');
    submission.dependencies[0].raw[75] = 22;
    expect(checked.dependencies[0].raw[75]).toBe(254);
    expect(checked.patches[1].raw[40]).toBe(0);
  });

  it('rejects omissions, extra slots, explicit duplicates and changes of kind', () => {
    const seed = sourceBank();
    const patches = [pack(combi(5, 4, 8)), pack(program(4))];
    for (const dependencies of [
      [],
      [pack(program(8)), pack(program(7))],
      [pack(program(9))],
      [pack(program(4))],
      [pack(combi(8))],
      [pack(program(8)), pack(program(8))],
    ]) {
      expect(() => validateSubmission({ patches, dependencies }, seed)).toThrow();
    }
    expect(() => validateSubmission(patches, seed)).toThrow();
    expect(() =>
      validateSubmission({ patches, dependencies: [pack(program(8))], unknown: 1 }, seed),
    ).toThrow();
    expect(() =>
      validateSubmission({ patches, dependencies: [pack(program(8))] }, { ...seed, programs: [] }),
    ).toThrow();
  });

  it('rejects sparse arrays, accessors and malformed dependent bytes without reading getters', () => {
    const seed = sourceBank();
    const patches = [pack(combi(0, 7))];
    let reads = 0;
    const accessor = Object.defineProperty({ patches }, 'dependencies', {
      get() {
        reads++;
        return [];
      },
    });
    expect(() => validateSubmission(accessor, seed)).toThrow();
    expect(() => validateSubmission({ patches, dependencies: new Array(1) }, seed)).toThrow();
    for (const bad of [256, -1, 0.2, NaN]) {
      const row = pack(program(7));
      row.raw[87] = bad;
      expect(() => validateSubmission({ patches, dependencies: [row] }, seed)).toThrow();
    }
    const row = pack(program(7));
    Object.defineProperty(row.raw, 42, {
      get() {
        reads++;
        return 0;
      },
    });
    expect(() => validateSubmission({ patches, dependencies: [row] }, seed)).toThrow();
    expect(reads).toBe(0);
  });

  it('accepts a complete 200 + 200 transfer without requesting a second copy', () => {
    const seed = sourceBank();
    const all = [...seed.programs, ...seed.combinations].map(pack);
    const submission = includeDependencies(all, seed.programs);
    expect(submission).toBe(all);
    const checked = validateSubmission(submission, seed);
    expect(checked.patches).toHaveLength(400);
    expect(checked.dependencies).toHaveLength(0);
  });
});

describe('Free slots and remapping', () => {
  it('appends in order across A99 → B00 and never mutates the source, even on repeat review', () => {
    const dest = full().slice(0, 99);
    const patch = combi(111, 199, 0, 199, 0, 0, 199, 199, 0);
    const request = offer(patch);
    const original = structuredClone(request);
    const targets = linkedTargets(request, dest, []);
    expect(targets).toEqual([0, 99, 100]);
    const preview = reviewTransfer(request, dest, [], linked(targets));
    expect(preview).toMatchObject({
      changed: 3,
      valid: true,
      links: { total: 2, rewrites: 8, reused: 0 },
    });
    expect(preview.links.byCombi.get(111)).toMatchObject([
      { timbres: [1, 3, 6, 7], source: 199, target: 100, status: 'add' },
      { timbres: [2, 4, 5, 8], source: 0, target: 99, status: 'add' },
    ]);
    const result = applyTransfer(request, dest, [], linked(targets));
    expect(programNumbers(result.combis[0].raw)).toEqual([100, 99, 100, 99, 99, 100, 100, 99]);
    expect(result.programs[99].name).toBe('P000');
    expect(result.programs[100].name).toBe('P199');
    expect(dest).toHaveLength(99);
    for (let i = 0; i < patch.raw.length; i++)
      if (!fields.includes(i)) expect(result.combis[0].raw[i]).toBe(patch.raw[i]);
    expect(result.combis[0].raw).toEqual(Uint8Array.from(preview.rows[0].source.raw));
    expect(result.combis[0].originalRaw).toEqual(result.combis[0].raw);
    expect(result.combis[0].originalRaw).not.toBe(result.combis[0].raw);
    result.programs[99].raw.fill(255);
    expect(request).toEqual(original);
  });

  it('uses an exact match elsewhere, not just the same name or an empty-looking patch', () => {
    const request = offer(combi(12, 0, 4));
    const a = program(0);
    a.raw[163] = 19;
    const dest = [a, at(program(0), 1), initProgram('', 2), program(3)];
    expect(linkedTargets(request, dest, [])).toEqual([0, 1, 4]);
    const preview = reviewTransfer(request, dest, [], linked([0, 1, 4]));
    expect(preview.links.reused).toBe(1);
    expect(preview.rows.map((r) => r.status)).toEqual(['add', 'same', 'add']);
    const result = applyTransfer(request, dest, [], linked([0, 1, 4]));
    dest.forEach((p, i) => expect(result.programs[i]).toBe(p));
    expect(programNumbers(result.combis[0].raw)).toEqual([1, 4, 1, 4, 1, 4, 1, 4]);
  });

  it('reserves an original match before distributing identical sources to distinct slots', () => {
    const first = at(program(2), 0);
    const request = offer(first, program(2), combi(11, 0, 2));
    const dest = [program(15, 'Dest'), program(3, 'Dest'), program(2), at(program(2), 3)];
    expect(linkedTargets(request, dest, [])).toEqual([3, 2, 0]);
    const result = applyTransfer(request, dest, [], linked([3, 2, 0]));
    expect(result.programs).toBe(dest);
    expect(programNumbers(result.combis[0].raw)).toEqual([3, 2, 3, 2, 3, 2, 3, 2]);
  });

  it('uses explicitly selected edits and recomputes every Combi after a manual reassignment', () => {
    const explicit = program(144);
    explicit.raw[88] = 37;
    const request = offer(explicit, combi(7, 144, 3), combi(12, 3, 144));
    const targets = linkedTargets(request, [], []);
    expect(targets).toEqual([0, 0, 1, 1]);
    const result = applyTransfer(request, [], [], linked([1, 0, 1, 0]));
    expect(result.programs).toHaveLength(2);
    expect(result.programs[1].raw[88]).toEqual(37);
    expect(programNumbers(result.combis[0].raw)).toEqual([1, 0, 1, 0, 1, 0, 1, 0]);
    expect(programNumbers(result.combis[1].raw)).toEqual([0, 1, 0, 1, 0, 1, 0, 1]);
  });

  it('compares the final Combi bytes after remapping and refuses an all-identical action', () => {
    const request = offer(combi(7, 8));
    const dest = [at(program(8), 0)];
    const combis = [at(combi(7, 0), 0)];
    const targets = linkedTargets(request, dest, combis);
    expect(targets).toEqual([0, 0]);
    expect(reviewTransfer(request, dest, combis, linked(targets))).toMatchObject({
      valid: false,
      changed: 0,
    });
    expect(() => applyTransfer(request, dest, combis, linked(targets))).toThrow();
  });

  it('never reuses a Combi before its last Program has a destination', () => {
    const request = offer(combi(0, 5));
    const programs = full();
    const combis = [combi(0, 5)];
    expect(linkedTargets(request, programs, combis)).toEqual([1, -1]);
    expect(linkedTargets(request, programs, combis, new Map([[1, 5]]))).toEqual([0, 5]);
    const reassigned = linkedTargets(request, programs, combis, new Map([[1, 199]]));
    expect(reassigned).toEqual([1, 199]);
    const preview = reviewTransfer(request, programs, combis, linked(reassigned));
    expect(preview.rows.map((row) => row.status)).toEqual(['add', 'replace']);
  });

  it('recomputes automatic Combi matches after a Program edit and respects explicit targets', () => {
    const request = offer(combi(0, 0), combi(1, 0));
    const programs = [program(0)];
    const combis = [combi(0, 0), combi(1, 0)];
    expect(linkedTargets(request, programs, combis)).toEqual([0, 1, 0]);
    const manual = new Map([[2, 1]]);
    expect(linkedTargets(request, programs, combis, manual)).toEqual([2, 3, 1]);
    manual.set(1, 2);
    expect(linkedTargets(request, programs, combis, manual)).toEqual([3, 2, 1]);
    manual.set(1, 1);
    const targets = linkedTargets(request, programs, combis, manual);
    expect(targets).toEqual([2, 1, 1]);
    expect(() => applyTransfer(request, programs, combis, linked(targets))).toThrow(/replace/i);
    manual.set(0, -1);
    expect(linkedTargets(request, programs, combis, manual)).toEqual([-1, 1, 1]);
  });

  it('keeps reference numbers unchanged by default and shows projected differences', () => {
    const request = offer(combi(2, 0, 1, 7));
    const dest = [program(0), program(1, 'Other')];
    const plan = reviewTransfer(request, dest, [], keep([0]));
    expect(plan.links.byCombi.get(2)?.map((x) => x.status)).toEqual(['same', 'different', 'empty']);
    expect(plan.links.mismatches).toBe(2);
    const result = applyTransfer(request, dest, [], keep([0]));
    expect(result.programs).toBe(dest);
    expect(result.combis[0].raw).toEqual(Uint8Array.from(request.patches[0].raw));
  });
});

describe('An unresolved or unsafe transfer is atomic', () => {
  it('keeps numbers available for a partial source but never copies an incomplete set', () => {
    const seed = { programs: [program(0)], combinations: [combi(0, 0, 1)] };
    const selection = includeDependencies([pack(seed.combinations[0])], seed.programs);
    const request = { ...offer(combi(0, 0, 1)), ...validateSubmission(selection, seed) };
    expect(request.dependencies?.map((p) => p.index)).toEqual([0]);
    const preview = reviewTransfer(request, [], [], keep([0]));
    expect(preview.valid).toBe(true);
    expect(preview.links.missing).toBe(1);
    expect(() => applyTransfer(request, [], [], linked([0, 0], true))).toThrow();
    expect(() => validateSubmission(request.patches, seed)).toThrow();
  });

  it('reports an existing Combi that references an empty slot before an addition', () => {
    const request = offer(combi(5, 9));
    const existing = [combi(0, 0), combi(1, 1)];
    const preview = reviewTransfer(request, [], existing, linked([2, 0]));
    expect(preview.links.affected.get(0)).toEqual([0]);
    const result = applyTransfer(request, [], existing, linked([2, 0]));
    expect(result.combis[0]).toBe(existing[0]);
    expect(result.combis[1]).toBe(existing[1]);
  });

  it('refuses an inconsistent destination even with permission to replace', () => {
    const request = offer(combi(0, 1));
    const programs = [program(1)];
    const preview = reviewTransfer(request, programs, [], linked([0, 0], true));
    expect(preview.rows[1].error).toMatch(/compatible/);
    expect(() => applyTransfer(request, programs, [], linked([0, 0], true))).toThrow();
  });

  it('requires an explicit target and replacement consent when a Program bank is full', () => {
    const dest = full();
    const before = structuredClone(dest);
    const request = offer(combi(63, 5));
    const auto = linkedTargets(request, dest, []);
    expect(auto).toEqual([0, -1]);
    expect(reviewTransfer(request, dest, [], linked(auto)).valid).toBe(false);
    expect(() => applyTransfer(request, dest, [], linked(auto, true))).toThrow();
    expect(() => applyTransfer(request, dest, [], linked([0, 199]))).toThrow(/replace/i);
    const result = applyTransfer(request, dest, [], linked([0, 199], true));
    expect(result.programs[199].originalRaw).toEqual(dest[199].originalRaw);
    expect(result.programs[199].raw).toEqual(program(5).raw);
    expect(programNumbers(result.combis[0].raw)).toEqual(Array(8).fill(199));
    expect(dest).toEqual(before);
  });

  it('never chooses a Combi replacement silently when the Combi section is full', () => {
    const current = sourceBank().combinations;
    const request = offer(combi(7, 42));
    const auto = linkedTargets(request, [], current);
    expect(auto).toEqual([-1, 0]);
    expect(() => applyTransfer(request, [], current, linked(auto, true))).toThrow();
    expect(() => applyTransfer(request, [], current, linked([7, 0]))).toThrow(/replace/i);
    const result = applyTransfer(request, [], current, linked([7, 0], true));
    expect(result.combis[7].raw).toEqual(combi(7, 0).raw);
    expect(result.combis[6]).toBe(current[6]);
  });

  it('does not count the same referenced destination Combi twice, or alter unrelated Combis', () => {
    const dest = [program(0, 'Dst')];
    const current = [combi(0, 0), combi(1, 0, 1), combi(2, 1)];
    const request = offer(combi(20, 32));
    const preview = reviewTransfer(request, dest, current, linked([0, 0], true));
    expect(preview.links.affected.get(0)).toEqual([1]);
    const result = applyTransfer(request, dest, current, linked([0, 0], true));
    expect(result.combis[1]).toBe(current[1]);
    expect(result.combis[2]).toBe(current[2]);
    expect(result.combis[0].originalRaw).toEqual(current[0].raw);
  });

  it.each([200, 255])('never guesses the meaning of an unsupported Program number %i', (value) => {
    const request = offer(combi(44, 0, value));
    expect(request.dependencies?.map((p) => p.index)).toEqual([0]);
    expect(reviewTransfer(request, [], [], linked([0, 0])).links.missing).toBe(1);
    expect(() => applyTransfer(request, [], [], linked([0, 0], true))).toThrow();
    expect(applyTransfer(request, [], [], keep([0])).combis[0].raw[52]).toBe(value);
  });

  it('refuses to infer dependencies from the destination in a Combi-only file', () => {
    const bank = sourceBank();
    const selected = [pack(combi(7, 7))];
    const request = {
      ...offer(combi(7, 7)),
      ...validateSubmission(selected, { ...bank, programs: [] }),
    };
    const plan = reviewTransfer(request, bank.programs, [], keep([0]));
    expect(plan.links.byCombi.get(7)?.[0].status).toBe('missing');
    expect(plan.valid).toBe(true);
    expect(() => applyTransfer(request, bank.programs, [], linked([0]))).toThrow();
  });

  it('rejects duplicate assignments, invalid targets, gaps and attempts to drop dependencies', () => {
    const request = offer(combi(52, 1, 2));
    for (const targets of [
      [0, 0, 0],
      [0, 2, 0],
      [0, 0, 200],
      [0, NaN, 1],
      [0, 0],
      [0, 0, 1, 2],
    ]) {
      const current: Patch[] = [];
      const preview = reviewTransfer(request, current, [], linked(targets));
      expect(preview.valid).toBe(false);
      expect(() => applyTransfer(request, current, [], linked(targets, true))).toThrow();
      expect(current).toEqual([]);
    }
  });

  it('reuses all 200 identical patches in a full destination and handles 1,600 references', () => {
    const seed = sourceBank();
    const selected = seed.combinations.map((_, i) => combi(i, i, (i + 1) % 200));
    const request = offer(...selected);
    const dest = seed.programs.map((_, i) => at(seed.programs[199 - i], i));
    const targets = linkedTargets(request, dest, []);
    const rows = reviewTransfer(request, dest, [], linked(targets));
    expect(rows.rows).toHaveLength(400);
    expect(rows.links).toMatchObject({ total: 200, reused: 200, rewrites: 1600 });
    const result = applyTransfer(request, dest, [], linked(targets));
    expect(result.programs).toBe(dest);
    result.combis.forEach((c, i) => {
      expect(programNumbers(c.raw)).toEqual(programNumbers(selected[i].raw).map((n) => 199 - n));
    });
  });
});
