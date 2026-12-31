import { ALL_DATA_PATCH_COUNT } from '../../shared/korg/allData';
import type { Patch } from '../../shared/korg/model';
import {
  buildBankDump,
  patchKindForBankKind,
  patchSizeForBankKind,
} from '../../shared/korg/patchBank';
import { serializeSyx } from '../../shared/library/syxFile';
import { inspectSyx } from '../../shared/sysexdb/inspect';
import type { DocumentSeed } from './catalog';

// Require own data properties at every index. Array iteration alone can skip holes.
function field(value: object, key: PropertyKey): unknown {
  const entry = Object.getOwnPropertyDescriptor(value, key);
  if (!entry || !('value' in entry)) throw new TypeError('Missing document data');
  return entry.value;
}

function arrayOfLength(value: unknown, length: number): unknown[] {
  // The only non-index property allowed on the array is its length.
  if (
    !Array.isArray(value) ||
    value.length !== length ||
    Reflect.ownKeys(value).length !== length + 1
  ) {
    throw new TypeError('Unexpected document array shape');
  }
  return value;
}

/** Rebuild only the original bank kinds, then check every edited byte before saving. */
export function serializeDocument(seed: DocumentSeed, edits: unknown): Uint8Array {
  if (
    !edits ||
    typeof edits !== 'object' ||
    Array.isArray(edits) ||
    Reflect.ownKeys(edits).length !== 2
  ) {
    throw new TypeError('Expected only programs and combinations');
  }
  const { channel } = seed;
  if (!Number.isInteger(channel) || channel < 0 || channel > 15) {
    throw new RangeError('Invalid document channel');
  }

  const frames: Uint8Array[] = [];
  const expected: { kind: Patch['kind']; index: number; row: unknown[] }[] = [];
  for (const bank of ['programs', 'combinations'] as const) {
    const source = seed[bank];
    if (!Array.isArray(source) || (source.length !== 0 && source.length !== ALL_DATA_PATCH_COUNT)) {
      throw new RangeError('Invalid source bank size');
    }
    const rows = arrayOfLength(field(edits, bank), source.length);
    if (!rows.length) continue;

    const kind = patchKindForBankKind(bank);
    const size = patchSizeForBankKind(bank);
    const patches: Patch[] = [];
    for (let index = 0; index < rows.length; index++) {
      const patch = source[index];
      if (patch?.kind !== kind || patch.index !== index || patch.raw.length !== size) {
        throw new TypeError('Invalid source patch');
      }
      const row = arrayOfLength(field(rows, index), size);
      const raw = new Uint8Array(size);
      for (let i = 0; i < size; i++) {
        const byte = field(row, i);
        if (typeof byte !== 'number' || !Number.isInteger(byte) || byte < 0 || byte > 255) {
          throw new RangeError('Invalid patch byte');
        }
        raw[i] = byte;
      }
      expected.push({ kind, index, row });
      patches.push({ kind, index, name: patch.name, raw });
    }
    frames.push(buildBankDump(bank, patches, channel));
  }

  if (!frames.length) throw new RangeError('Empty document');
  const bytes = serializeSyx(frames);
  const checked = inspectSyx(bytes);
  if (
    checked.state !== 'eligible' ||
    checked.channel !== channel ||
    checked.blocks.length !== expected.length
  ) {
    throw new Error('Document export failed structural validation');
  }
  for (const [position, { kind, index, row }] of expected.entries()) {
    const block = checked.blocks[position];
    if (
      block.kind !== kind ||
      block.index !== index ||
      block.raw.length !== row.length ||
      block.raw.some((byte, i) => byte !== row[i])
    ) {
      throw new Error('Document export does not match the edited patches');
    }
  }
  return bytes;
}
