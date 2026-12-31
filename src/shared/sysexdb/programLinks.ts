import { ALL_DATA_PATCH_COUNT as SLOTS } from '../korg/allData';
import type { Patch } from '../korg/model';
import { COMBI_PARAMS, COMBI_SIZE, PROGRAM_SIZE } from '../korg/paramMap';
import { decodeName } from '../korg/text';
import type { TransferOffer, TransferPatch, TransferRow } from './transfer';

export type TransferMode = 'keep' | 'linked';
export type TransferChoice = { mode: TransferMode; targets: number[] };
export type TransferDecision = TransferChoice & { replaceApproved: boolean };

// Read the same eight unsigned fields as the timbre selectors. Channel/mode
// flags are unverified, so we never infer that a timbre can be discarded.
const offsets = Array.from({ length: 8 }, (_, i) => {
  const def = COMBI_PARAMS.find((item) => item.id === `t${i + 1}_program`);
  if (
    !def ||
    def.type !== 'uint8' ||
    def.size !== 1 ||
    def.mask !== undefined ||
    def.min !== 0 ||
    def.max !== SLOTS - 1 ||
    def.confidence === 'todo' ||
    def.offset < 0 ||
    def.offset >= COMBI_SIZE
  )
    throw new Error('Unsupported Combi layout');
  return def.offset;
});

export function isSlot(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value < SLOTS;
}

export function programNumbers(raw: ArrayLike<number>): number[] {
  return offsets.map((offset) => raw[offset]);
}

/** A referenced slot is requested once, even across Combis or explicit selections. */
export function neededPrograms(patches: TransferPatch[]): number[] {
  const requested = new Set<number>();
  for (const patch of patches) {
    if (patch.kind !== 'combination') continue;
    for (const index of programNumbers(patch.raw)) if (isSlot(index)) requested.add(index);
  }
  for (const patch of patches) if (patch.kind === 'program') requested.delete(patch.index);
  return [...requested].sort((a, b) => a - b);
}

function sameBytes(a: ArrayLike<number>, b: ArrayLike<number>) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sourcePrograms(offer: TransferOffer) {
  const bank = new Map<number, TransferPatch>();
  for (const patch of [...offer.patches, ...(offer.dependencies ?? [])]) {
    if (patch.kind === 'program') bank.set(patch.index, patch);
  }
  return bank;
}

/** Never silently replace a loaded patch, even an unnamed or zero-filled one. */
function allocate(
  rows: TransferPatch[],
  targets: number[],
  kind: TransferPatch['kind'],
  current: Patch[],
  manual: ReadonlyMap<number, number> = new Map(),
  unresolved: ReadonlySet<number> = new Set(),
) {
  const used = new Set<number>();
  const pending: number[] = [];
  rows.forEach(({ kind: type }, i) => {
    if (type !== kind) return;
    if (!manual.has(i)) {
      pending.push(i);
      return;
    }
    const target = manual.get(i)!;
    targets[i] = target;
    if (isSlot(target)) used.add(target);
  });
  function matches(source: TransferPatch, index: number) {
    const patch = current[index];
    return (
      isSlot(index) &&
      !used.has(index) &&
      patch?.kind === kind &&
      patch.index === index &&
      sameBytes(patch.raw, source.raw)
    );
  }

  // Reserve exact original locations first. An earlier identical patch must
  // not displace a later source that can keep its own slot.
  for (const i of pending) {
    const source = rows[i];
    if (!unresolved.has(i) && matches(source, source.index)) {
      targets[i] = source.index;
      used.add(source.index);
    }
  }
  let next = current.length;
  for (const i of pending) {
    if (targets[i] !== -1) continue;
    const match = unresolved.has(i) ? -1 : current.findIndex((_, index) => matches(rows[i], index));
    while (used.has(next)) next++;
    const target = match !== -1 ? match : next < SLOTS ? next++ : -1;
    targets[i] = target;
    if (isSlot(target)) used.add(target);
  }
}

function mapTargets(patches: TransferPatch[], targets: number[]) {
  const mapping = new Map<number, number>();
  patches.forEach(({ kind, index }, i) => {
    if (kind === 'program' && Object.hasOwn(targets, i) && isSlot(targets[i])) {
      mapping.set(index, targets[i]);
    }
  });
  return mapping;
}

function remap(patches: TransferPatch[], mapping: ReadonlyMap<number, number>) {
  return patches.map((source) => {
    if (source.kind !== 'combination') return source;
    const raw = source.raw.slice();
    for (const offset of offsets) {
      const target = mapping.get(source.raw[offset]);
      if (target !== undefined) raw[offset] = target;
    }
    return { ...source, raw };
  });
}

function withPrograms(offer: TransferOffer) {
  return [...offer.patches, ...(offer.dependencies ?? [])];
}

/** Manual choices are keyed by row. Program conflicts stay visible. A new
 * mapping can change which Combis match, but never moves a manual Combi. */
export function linkedTargets(
  offer: TransferOffer,
  programs: Patch[],
  combis: Patch[],
  manual: ReadonlyMap<number, number> = new Map(),
) {
  const sources = withPrograms(offer);
  const targets = sources.map(() => -1);
  allocate(sources, targets, 'program', programs);
  for (const [i, target] of manual) {
    if (sources[i]?.kind === 'program') targets[i] = target;
  }
  const mapping = mapTargets(sources, targets);
  const unresolved = new Set<number>();
  sources.forEach((source, i) => {
    if (source.kind === 'combination' && programNumbers(source.raw).some((n) => !mapping.has(n))) {
      unresolved.add(i);
    }
  });
  allocate(remap(sources, mapping), targets, 'combination', combis, manual, unresolved);
  return targets;
}

export function incomingPatches(offer: TransferOffer, choice: TransferChoice) {
  if (choice.mode !== 'linked') return offer.patches;
  const patches = withPrograms(offer);
  return remap(patches, mapTargets(patches, choice.targets));
}

export type LinkStatus =
  | 'same'
  | 'add'
  | 'replace'
  | 'different'
  | 'empty'
  | 'missing'
  | 'unsupported'
  | 'conflict';
export interface ProgramLink {
  timbres: number[];
  source: number;
  target: number;
  name?: string;
  currentName?: string;
  status: LinkStatus;
}

export function inspectLinks(
  offer: TransferOffer,
  rows: TransferRow[],
  mode: TransferMode,
  programs: Patch[],
  combis: Patch[],
) {
  const originals = sourcePrograms(offer);
  const providers = new Map<number, TransferRow>();
  const writes = new Map<number, TransferRow>();
  const replacedCombis = new Set<number>();
  for (const row of rows) {
    if (row.source.kind === 'program') {
      providers.set(row.source.index, row);
      if (!row.error) writes.set(row.target, row);
    } else if (!row.error && row.status === 'replace') replacedCombis.add(row.target);
  }

  // An empty slot may already be referenced by a destination Combi.
  const affected = new Map<number, number[]>();
  combis.forEach((patch, index) => {
    if (replacedCombis.has(index)) return;
    for (const number of new Set(programNumbers(patch.raw))) {
      const write = writes.get(number);
      if (!write || write.status === 'same') continue;
      const list = affected.get(number) ?? [];
      list.push(index);
      affected.set(number, list);
    }
  });

  const byCombi = new Map<number, ProgramLink[]>();
  const unique = new Map<number, LinkStatus>();
  let rewrites = 0;
  for (const patch of offer.patches) {
    if (patch.kind !== 'combination') continue;
    const grouped = new Map<number, ProgramLink>();
    programNumbers(patch.raw).forEach((source, i) => {
      const existing = grouped.get(source);
      if (existing) {
        existing.timbres.push(i + 1);
        return;
      }
      const original = originals.get(source);
      const provider = providers.get(source);
      const target = mode === 'keep' ? source : (provider?.target ?? -1);
      const destination = isSlot(target) ? programs[target] : undefined;
      const write = writes.get(target);
      const result = write?.source ?? destination;
      let status: LinkStatus;
      if (!isSlot(source)) status = 'unsupported';
      else if (!original || original.raw.length !== PROGRAM_SIZE) status = 'missing';
      else if (mode === 'linked')
        status = !provider || provider.error ? 'conflict' : provider.status;
      else if (!result) status = 'empty';
      else status = sameBytes(original.raw, result.raw) ? 'same' : 'different';

      unique.set(source, status);
      grouped.set(source, {
        timbres: [i + 1],
        source,
        target,
        status,
        name: original && decodeName(Uint8Array.from(original.raw), 0, 10),
        currentName: mode === 'keep' ? (write?.name ?? destination?.name) : destination?.name,
      });
    });
    const links = [...grouped.values()];
    for (const link of links) {
      if (
        mode === 'linked' &&
        isSlot(link.target) &&
        link.source !== link.target &&
        link.status !== 'conflict'
      ) {
        rewrites += link.timbres.length;
      }
    }
    byCombi.set(patch.index, links);
  }
  const statuses = [...unique.values()];
  return {
    byCombi,
    affected,
    rewrites,
    total: statuses.length,
    missing: statuses.filter((status) => status === 'missing' || status === 'unsupported').length,
    mismatches: statuses.filter((status) => status !== 'same').length,
    reused: statuses.filter((status) => status === 'same').length,
  };
}
