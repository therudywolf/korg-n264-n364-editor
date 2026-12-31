import { ALL_DATA_PATCH_COUNT as SLOTS } from '../korg/allData';
import type { Patch } from '../korg/model';
import { COMBI_SIZE, PROGRAM_SIZE } from '../korg/paramMap';
import { decodeName } from '../korg/text';
import {
  incomingPatches,
  inspectLinks,
  neededPrograms,
  type TransferChoice,
  type TransferDecision,
} from './programLinks';

export type TransferPatch = {
  kind: 'program' | 'combination';
  index: number;
  raw: number[];
};

export interface TransferSelection {
  patches: TransferPatch[];
  dependencies: TransferPatch[];
}

export type TransferSubmission = TransferPatch[] | TransferSelection;

export type TransferOffer = {
  id: string;
  fileId: number;
  title: string;
  model: string;
  patches: TransferPatch[];
  dependencies?: TransferPatch[];
};

export type TransferRow = {
  source: TransferPatch;
  target: number;
  before?: Patch;
  name: string;
  status: 'add' | 'replace' | 'same';
  changes: { offset: number; before: number; after: number }[];
  error?: string;
};

export type TransferPlan = { rows: TransferRow[]; valid: boolean; changed: number };

function inRange(value: unknown, limit: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < limit;
}

// Require each named field and each array index to be an own data property.
function field(object: object, key: PropertyKey): unknown {
  const entry = Object.getOwnPropertyDescriptor(object, key);
  if (!entry || !('value' in entry)) throw new TypeError('Missing selection data');
  return entry.value;
}

function checkedArray(value: unknown, min: number, max: number): unknown[] {
  if (
    !Array.isArray(value) ||
    value.length < min ||
    value.length > max ||
    Reflect.ownKeys(value).length !== value.length + 1
  ) {
    throw new TypeError('Invalid selection array');
  }
  return value;
}

/** Snapshot edited bytes only for slots actually present in this document. */
export function validateSelection(
  payload: unknown,
  seed: { programs: Patch[]; combinations: Patch[] },
): TransferPatch[] {
  const entries = checkedArray(payload, 1, 2 * SLOTS);
  const seen = new Set<string>();
  const patches: TransferPatch[] = [];
  for (let i = 0; i < entries.length; i++) {
    const item = field(entries, i);
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      Reflect.ownKeys(item).length !== 3
    ) {
      throw new TypeError('Expected only kind, index and raw');
    }
    const kind = field(item, 'kind');
    const index = field(item, 'index');
    if ((kind !== 'program' && kind !== 'combination') || !inRange(index, SLOTS)) {
      throw new RangeError('Invalid source slot');
    }
    const source = (kind === 'program' ? seed.programs : seed.combinations)[index];
    const size = kind === 'program' ? PROGRAM_SIZE : COMBI_SIZE;
    if (source?.kind !== kind || source.index !== index || source.raw.length !== size) {
      throw new RangeError('Source slot is not in this document');
    }
    const key = kind + ':' + index;
    if (seen.has(key)) throw new Error('Duplicate source slot');
    seen.add(key);

    const bytes = checkedArray(field(item, 'raw'), size, size);
    const raw: number[] = [];
    for (let offset = 0; offset < size; offset++) {
      const byte = field(bytes, offset);
      if (!inRange(byte, 256)) throw new RangeError('Invalid patch byte');
      raw.push(byte);
    }
    patches.push({ kind, index, raw });
  }
  return patches;
}

// Absent source slots stay visible as unresolved links in the numbers-only preview.
function availableDependencies(patches: TransferPatch[], programs: Patch[]) {
  return neededPrograms(patches).filter((index) => Object.hasOwn(programs, index));
}

/** Send edited copies of referenced Programs only. Never send the whole unselected bank. */
export function includeDependencies(
  patches: TransferPatch[],
  programs: Patch[],
): TransferSubmission {
  const required = availableDependencies(patches, programs);
  if (!required.length) return patches;
  return {
    patches,
    dependencies: required.map((index) => ({
      kind: 'program',
      index,
      raw: Array.from(programs[index].raw),
    })),
  };
}

/** Enforce the exact dependency set at the window boundary before presenting anything. */
export function validateSubmission(
  payload: unknown,
  seed: { programs: Patch[]; combinations: Patch[] },
): TransferSelection {
  let selected: unknown = payload;
  let additional: unknown = [];
  if (!Array.isArray(payload)) {
    if (!payload || typeof payload !== 'object' || Reflect.ownKeys(payload).length !== 2) {
      throw new TypeError('Invalid transfer submission');
    }
    selected = field(payload, 'patches');
    additional = field(payload, 'dependencies');
  }
  const patches = validateSelection(selected, seed);
  const required = new Set(availableDependencies(patches, seed.programs));
  const entries = checkedArray(additional, required.size, required.size);
  const dependencies = entries.length ? validateSelection(entries, seed) : [];
  for (const patch of dependencies) {
    if (patch.kind !== 'program' || !required.delete(patch.index)) {
      throw new TypeError('Unexpected linked Program');
    }
  }
  return { patches, dependencies };
}

/** Existing positions take priority. Append other slots in selection order per kind. */
export function defaultTargets(
  patches: TransferPatch[],
  programs: Patch[],
  combis: Patch[],
): number[] {
  const lengths = { program: programs.length, combination: combis.length };
  const next = { ...lengths };
  return patches.map(({ kind, index }) => (index < lengths[kind] ? index : next[kind]++));
}

/** Input patches are snapshots returned by validateSelection. Targets remain editable. */
export function planTransfer(
  patches: TransferPatch[],
  programs: Patch[],
  combis: Patch[],
  targets: number[],
): TransferPlan {
  const banks = { program: programs, combination: combis };
  const counts = {
    program: Array<number>(SLOTS).fill(0),
    combination: Array<number>(SLOTS).fill(0),
  };
  patches.forEach(({ kind }, i) => {
    if (inRange(targets[i], SLOTS)) counts[kind][targets[i]]++;
  });
  // Check all additions together. A later selection may fill an earlier slot.
  const gap = {
    program: counts.program.indexOf(0, programs.length),
    combination: counts.combination.indexOf(0, combis.length),
  };
  const rows = patches.map((source, i): TransferRow => {
    const { kind, raw } = source;
    const target = Object.hasOwn(targets, i) ? targets[i] : -1;
    const before = inRange(target, SLOTS) ? banks[kind][target] : undefined;
    const name = decodeName(Uint8Array.from(raw), 0, 10);
    const changes: TransferRow['changes'] = [];
    let error: string | undefined;
    if (targets.length > patches.length || !inRange(target, SLOTS)) {
      error = 'Choose one target from A00 to B99 for each patch.';
    } else if (counts[kind][target] > 1) {
      error = 'Multiple patches use this target. Choose different slots.';
    } else if (gap[kind] !== -1 && target > gap[kind]) {
      error = 'Fill earlier slots first. A bank cannot contain gaps.';
    } else if (
      target < banks[kind].length &&
      (before?.kind !== kind || before.index !== target || before.raw.length !== raw.length)
    ) {
      error = 'The target slot does not contain a compatible patch.';
    }
    if (before && before.raw.length === raw.length) {
      raw.forEach((after, offset) => {
        const previous = before.raw[offset];
        if (previous !== after) changes.push({ offset, before: previous, after });
      });
    }
    const status = !before ? 'add' : changes.length ? 'replace' : 'same';
    return { source, target, before, name, status, changes, error };
  });
  const changed = rows.filter((row) => !row.error && row.status !== 'same').length;
  return { rows, valid: changed > 0 && rows.every((row) => !row.error), changed };
}

export function reviewTransfer(
  offer: TransferOffer,
  programs: Patch[],
  combis: Patch[],
  choice: TransferChoice,
) {
  const patches = incomingPatches(offer, choice);
  const plan = planTransfer(patches, programs, combis, choice.targets);
  const links = inspectLinks(offer, plan.rows, choice.mode, programs, combis);
  const supported =
    choice.mode === 'keep' || (choice.mode === 'linked' && links.total > 0 && !links.missing);
  return { ...plan, links, valid: plan.valid && supported };
}

/** Recheck against the current library before creating a single immutable update. */
export function applyTransfer(
  offer: TransferOffer,
  programs: Patch[],
  combis: Patch[],
  decision: TransferDecision,
): { programs: Patch[]; combis: Patch[] } {
  const plan = reviewTransfer(offer, programs, combis, decision);
  if (decision.replaceApproved !== true && plan.rows.some((row) => row.status === 'replace')) {
    throw new Error('Review replacements before applying the transfer');
  }
  if (!plan.valid) throw new Error('Invalid transfer or no changes');

  function applyBank(kind: TransferPatch['kind'], current: Patch[]): Patch[] {
    const updates = plan.rows.filter((row) => row.source.kind === kind && row.status !== 'same');
    if (!updates.length) return current;
    const next = current.slice();
    for (const { source, target, name, before } of updates) {
      const raw = Uint8Array.from(source.raw);
      next[target] = {
        kind,
        index: target,
        name,
        raw,
        originalRaw: new Uint8Array(before?.originalRaw ?? before?.raw ?? raw),
        source: `sysexdb:${offer.fileId}`,
        dirty: true,
      };
    }
    return next;
  }

  return { programs: applyBank('program', programs), combis: applyBank('combination', combis) };
}
