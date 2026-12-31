/** Pure, opt-in validation for external N264/N364 files. Never merges or sends data. */
import {
  ALL_DATA_PATCH_COUNT,
  COMBI_SECTION_SIZE,
  GLOBAL_SECTION_SIZE,
  PROGRAM_SECTION_SIZE,
  TRAILING_SECTION_OFFSET,
  buildAllData,
  parseAllData,
} from '../korg/allData';
import { Func, SYSEX_END, SYSEX_START } from '../korg/constants';
import type { Patch } from '../korg/model';
import { packKorg } from '../korg/packing';
import { COMBI_SIZE, PROGRAM_SIZE } from '../korg/paramMap';
import { buildBankDump, buildBankRawStrict } from '../korg/patchBank';
import { isKorgN364 } from '../korg/sysex';
import { parseSyx } from '../library/syxFile';

// x3-crossref: accept only the editor's one-byte bank header (docs/SYSEX.md §8).
// Accepting headerless banks would also accept a truncated bank.
const PROGRAM_BYTES = 37_493;
const COMBI_BYTES = 31_093;
// confirmed for the N364 capture in §13. Meaning of tail and companion remains todo.
const ALL_BYTES = 74_764;
const TRAILING_BYTES = 3_702;
const COMPANION_BYTES = 2_933;
export const MAX_SYX_BYTES = ALL_BYTES + COMPANION_BYTES;

/** Expected count for a supported original .syx file size, before reading its body. */
export function expectedMessageCount(size: number): 1 | 2 | null {
  if (size === PROGRAM_BYTES || size === COMBI_BYTES || size === ALL_BYTES) return 1;
  if (size === PROGRAM_BYTES + COMBI_BYTES || size === MAX_SYX_BYTES) return 2;
  return null;
}

type Bank = 'program' | 'combination';
type Section = { kind: Bank; count: typeof ALL_DATA_PATCH_COUNT; names: string[] };
type Block = { kind: Bank; index: number; name: string; raw: Uint8Array };
type Warning =
  | 'shared-model-id'
  | 'checksum-unverified'
  | 'programs-not-included'
  | 'opaque-companion';
type Summary = { channel: number; sections: Section[]; warnings: Warning[] };
type Reason =
  | 'size'
  | 'framing'
  | 'status-byte'
  | 'wrong-device'
  | 'channel-mismatch'
  | 'sequence'
  | 'frame-size'
  | 'header'
  | 'packing'
  | 'decode'
  | 'round-trip';
type Rejection = { state: 'reject'; reason: Reason };

// Only the host may retain eligible blocks. A preview must omit them.
export type Inspection =
  | Rejection
  | (Summary & { state: 'inspect'; companion: boolean })
  | (Summary & { state: 'eligible'; blocks: Block[] });

function reject(reason: Reason): Rejection {
  return { state: 'reject', reason };
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/** Account for every byte before invoking the tolerant file decoder. */
function scan(bytes: Uint8Array): Uint8Array[] | Rejection {
  const frames: Uint8Array[] = [];
  let pos = 0;
  while (pos < bytes.length) {
    if (frames.length === 2) return reject('sequence');
    if (bytes[pos] !== SYSEX_START) return reject('framing');
    const end = bytes.indexOf(SYSEX_END, pos + 1);
    if (end < pos + 5) return reject('framing');
    const frame = bytes.subarray(pos, end + 1);
    if (frame.subarray(1, -1).some((b) => b >= 0x80)) return reject('status-byte');
    if (!isKorgN364(frame)) return reject('wrong-device');
    if (frames.length && frame[2] !== frames[0][2]) return reject('channel-mismatch');
    frames.push(frame);
    pos = end + 1;
  }
  return frames;
}

function validBank(patches: Patch[], kind: Bank): boolean {
  const size = kind === 'program' ? PROGRAM_SIZE : COMBI_SIZE;
  return (
    patches.length === ALL_DATA_PATCH_COUNT &&
    patches.every((p, index) => p.index === index && p.kind === kind && p.raw.length === size)
  );
}

function summary(kind: Bank, patches: Patch[]): Section {
  return { kind, count: ALL_DATA_PATCH_COUNT, names: patches.map((p) => p.name) };
}

function inspectAllData(frames: Uint8Array[], channel: number, warnings: Warning[]): Inspection {
  const [frame, companion] = frames;
  if (companion && companion[4] !== Func.ALL_PATTERN_DUMP) return reject('sequence');
  if (frame.length !== ALL_BYTES || (companion && companion.length !== COMPANION_BYTES)) {
    return reject('frame-size');
  }
  if (frame[5] || frame[6] || frame[7]) return reject('header');
  const parts = parseAllData(frame);
  if (
    parts.raw.length !== TRAILING_SECTION_OFFSET + TRAILING_BYTES ||
    parts.globalRaw.length !== GLOBAL_SECTION_SIZE ||
    parts.trailingRaw.length !== TRAILING_BYTES ||
    !validBank(parts.combinations, 'combination') ||
    !validBank(parts.programs, 'program')
  ) {
    return reject('decode');
  }
  if (!equal(packKorg(parts.raw), frame.subarray(8, -1))) return reject('packing');
  if (!equal(buildAllData(parts, channel), frame)) return reject('round-trip');

  // The companion is opaque. Never decode it or expose Global, tail or any wire bytes.
  if (companion) warnings.push('opaque-companion');
  return {
    state: 'inspect',
    channel,
    warnings,
    companion: !!companion,
    sections: [summary('combination', parts.combinations), summary('program', parts.programs)],
  };
}

function inspectBanks(frames: Uint8Array[], channel: number, warnings: Warning[]): Inspection {
  if (
    frames.some((f) => f[4] !== Func.PROGRAM_PARAM_DUMP && f[4] !== Func.COMBI_PARAM_DUMP) ||
    frames[0][4] === frames[1]?.[4]
  ) {
    return reject('sequence');
  }

  const sections: Section[] = [];
  const blocks: Block[] = [];
  for (const frame of frames) {
    const program = frame[4] === Func.PROGRAM_PARAM_DUMP;
    const kind = program ? 'program' : 'combination';
    const bank = program ? 'programs' : 'combinations';
    if (frame.length !== (program ? PROGRAM_BYTES : COMBI_BYTES)) return reject('frame-size');
    if (frame[5] !== 0) return reject('header');
    const dumps = parseSyx(frame, 'sysexdb');
    const dump = dumps[0];
    if (
      dumps.length !== 1 ||
      dump.func !== frame[4] ||
      dump.kind !== kind ||
      dump.globalChannel !== channel ||
      dump.diagnostics.some((d) => d.level !== 'info') ||
      dump.raw.length !== (program ? PROGRAM_SECTION_SIZE : COMBI_SECTION_SIZE) ||
      !validBank(dump.patches, kind)
    ) {
      return reject('decode');
    }

    // Repack the decoded payload to catch unused high bits in the last bucket.
    if (!equal(packKorg(dump.raw), frame.subarray(6, -1))) return reject('packing');
    if (
      !equal(buildBankRawStrict(bank, dump.patches), dump.raw) ||
      !equal(buildBankDump(bank, dump.patches, channel), frame)
    ) {
      return reject('round-trip');
    }

    sections.push(summary(kind, dump.patches));
    for (const { index, name, raw } of dump.patches) {
      blocks.push({ kind, index, name, raw: new Uint8Array(raw) });
    }
  }
  if (sections.length === 1 && sections[0].kind === 'combination') {
    warnings.push('programs-not-included');
  }
  return { state: 'eligible', channel, warnings, sections, blocks };
}

/** Structural validity is independent of file provenance and transport integrity. */
export function inspectSyx(bytes: Uint8Array): Inspection {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > MAX_SYX_BYTES) {
    return reject('size');
  }
  try {
    const frames = scan(bytes);
    if (!Array.isArray(frames)) return frames;
    const channel = frames[0][2] & 0x0f;
    const warnings: Warning[] = ['shared-model-id', 'checksum-unverified'];
    return frames[0][4] === Func.ALL_DATA_DUMP
      ? inspectAllData(frames, channel, warnings)
      : inspectBanks(frames, channel, warnings);
  } catch {
    // Any decoder or encoder failure invalidates the whole input, including a valid first frame.
    return reject('decode');
  }
}
