/**
 * Best-effort reader for Korg "KORG5" container files (.PCG and .EXL) used by the
 * X3 / N364 family.
 *
 * The .EXL container (a SysEx wrapper) per community docs (korgx3.free.fr) is an
 * 18-byte header followed by raw SysEx:
 *   bytes 0..4   "KORG5" magic
 *   byte  5      file type
 *   bytes 6..14  reserved / padding
 *   bytes 15..16 payload length (little-endian)   [exact split TO CONFIRM]
 *   bytes 17..   raw SysEx data (F0..F7 ...)
 *
 * The binary .PCG layout is partially documented. A generic read may be
 * best-effort, but editing requires the exact nine-section layout below.
 */

import { parseSyx } from './syxFile';
import type { ChecksumDiagnostic, ParseDiagnostic, Patch, SysExDump } from '../korg/model';
import { Func } from '../korg/constants';
import { parsePrograms } from '../korg/programParser';
import { parseCombinations } from '../korg/combiParser';
import { COMBI_SIZE, PROGRAM_SIZE } from '../korg/paramMap';
import { buildBankDump, reindexPatches } from '../korg/patchBank';

const MAGIC = [0x4b, 0x4f, 0x52, 0x47, 0x35]; // "KORG5"

export interface KorgContainerInfo {
  isKorg5: boolean;
  fileType?: number;
  declaredLength?: number;
  embeddedSysExOffset: number; // index of first 0xF0, or -1
}

export function inspectContainer(bytes: Uint8Array): KorgContainerInfo {
  const isKorg5 = MAGIC.every((b, i) => bytes[i] === b);
  const firstF0 = bytes.indexOf(0xf0);
  return {
    isKorg5,
    fileType: isKorg5 ? bytes[5] : undefined,
    declaredLength: isKorg5 ? bytes[15] | (bytes[16] << 8) : undefined,
    embeddedSysExOffset: firstF0,
  };
}

/**
 * Extract and parse any SysEx embedded in a container. Works for .EXL (SysEx
 * wrappers) and files with F0..F7 messages. A recognized binary PCG takes
 * priority because an opaque section or a parameter can also contain F0.
 */
export function parseContainer(bytes: Uint8Array, source = 'container'): SysExDump[] {
  if (hasPcgDirectory(bytes)) return parsePcg(bytes, source);
  const firstF0 = bytes.indexOf(0xf0);
  if (firstF0 < 0) return parsePcg(bytes, source);
  return parseSyx(bytes.subarray(firstF0), source);
}

interface PcgSection {
  offset: number;
  length: number;
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

function pcgSections(bytes: Uint8Array): PcgSection[] {
  const sections: PcgSection[] = [];
  let end = bytes.length;
  for (let offset = 0x10; offset + 7 < end; offset += 8) {
    const sectionOffset = readU32LE(bytes, offset);
    const length = readU32LE(bytes, offset + 4);
    if (sectionOffset < offset + 8 || length === 0 || sectionOffset + length > bytes.length) break;
    sections.push({ offset: sectionOffset, length });
    end = Math.min(end, sectionOffset);
  }
  return sections;
}

function combineSections(bytes: Uint8Array, sections: PcgSection[]): Uint8Array {
  const total = sections.reduce((sum, section) => sum + section.length, 0);
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const section of sections) {
    out.set(bytes.subarray(section.offset, section.offset + section.length), cursor);
    cursor += section.length;
  }
  return out;
}

function pcgDiagnostics(kind: 'program' | 'combination'): ParseDiagnostic[] {
  return [
    {
      level: 'info',
      code: 'pcg-section',
      message: `Parsed ${kind} data from KORG5 PCG sections.`,
      confidence: 'x3-crossref',
    },
  ];
}

function pcgChecksum(): ChecksumDiagnostic {
  return {
    status: 'absent',
    message: 'PCG sections are not SysEx frames and do not carry a SysEx checksum.',
    confidence: 'confirmed',
  };
}

function makeDump(
  func: number,
  kind: 'program' | 'combination',
  raw: Uint8Array,
  patches: Patch[],
  source: string,
): SysExDump {
  const list = reindexPatches(patches);
  return {
    func,
    kind,
    globalChannel: 0,
    raw,
    message: buildBankDump(kind === 'program' ? 'programs' : 'combinations', list),
    patches: list,
    source,
    diagnostics: pcgDiagnostics(kind),
    checksum: pcgChecksum(),
  };
}

// --- KORG5 .PCG writer ----------------------------------------------------
//
// Reproduces the on-disk layout observed in the real Korg N264/N364 factory
// preload disk (test/fixtures/pcg/PRELOAD.PCG). That file is, byte for byte:
//
//   0x00..0x0F  16-byte header: "KORG5" magic + 11 zero bytes.
//   0x10..0x57  section directory: 9 entries of (u32 LE offset, u32 LE size).
//   0x58..      section data, packed back-to-back in directory order:
//
//     idx  off     size   meaning
//      0     88    2000   NAME dir: 200 combination names (200 x 10 ASCII)
//      1   2088    2000   NAME dir: 200 program     names (200 x 10 ASCII)
//      2   4088      48   global section
//      3   4136    2640   drum section (bank A)
//      4   6776   13600   combi params bank A (100 x 136)
//      5  20376   16400   program params bank A (100 x 164)
//      6  36776    2640   drum section (bank B)
//      7  39416   13600   combi params bank B (100 x 136)
//      8  53016   16400   program params bank B (100 x 164)
//
// Global (2) and drums (3,6) are opaque. An edit must preserve them verbatim.

const PCG_HEADER_SIZE = 0x10;
const PCG_DIR_ENTRIES = 9;
const PCG_DIR_SIZE = PCG_DIR_ENTRIES * 8;
const PCG_DATA_START = PCG_HEADER_SIZE + PCG_DIR_SIZE; // 0x58 (88)

const PCG_NAME_DIR_SIZE = 2000; // 200 names x 10 bytes
const PCG_GLOBAL_SIZE = 48;
const PCG_DRUM_SIZE = 2640;
const PCG_PATCHES_PER_BANK = 100;
const PCG_BANKS = 2;
const PCG_PATCHES_TOTAL = PCG_PATCHES_PER_BANK * PCG_BANKS; // 200
const PCG_NAME_LENGTH = 10;
const PCG_COMBI_SECTION_SIZE = PCG_PATCHES_PER_BANK * COMBI_SIZE; // 13600
const PCG_PROG_SECTION_SIZE = PCG_PATCHES_PER_BANK * PROGRAM_SIZE; // 16400

const sectionSizes = [
  PCG_NAME_DIR_SIZE,
  PCG_NAME_DIR_SIZE,
  PCG_GLOBAL_SIZE,
  PCG_DRUM_SIZE,
  PCG_COMBI_SECTION_SIZE,
  PCG_PROG_SECTION_SIZE,
  PCG_DRUM_SIZE,
  PCG_COMBI_SECTION_SIZE,
  PCG_PROG_SECTION_SIZE,
];
const offsets = sectionSizes.map((_, i) =>
  sectionSizes.slice(0, i).reduce((sum, size) => sum + size, PCG_DATA_START),
);
export const PCG_FILE_SIZE = offsets[8] + sectionSizes[8];

function hasPcgDirectory(bytes: Uint8Array): boolean {
  return (
    bytes.length === PCG_FILE_SIZE &&
    MAGIC.every((byte, i) => bytes[i] === byte) &&
    sectionSizes.every(
      (size, i) =>
        readU32LE(bytes, PCG_HEADER_SIZE + i * 8) === offsets[i] &&
        readU32LE(bytes, PCG_HEADER_SIZE + i * 8 + 4) === size,
    )
  );
}

/** Refuse an unknown layout or ambiguous name directory before editing or saving. */
export function assertPcgLayout(bytes: Uint8Array): void {
  if (
    !(bytes instanceof Uint8Array) ||
    !hasPcgDirectory(bytes) ||
    bytes.subarray(MAGIC.length, PCG_HEADER_SIZE).some((byte) => byte !== 0)
  ) {
    throw new Error(
      'Unsupported or damaged .PCG layout. Expected a complete nine-section KORG5 file.',
    );
  }
  for (const [names, bankA, bankB, stride] of [
    [0, 4, 7, COMBI_SIZE],
    [1, 5, 8, PROGRAM_SIZE],
  ]) {
    for (let i = 0; i < PCG_PATCHES_TOTAL; i++) {
      const name = offsets[names] + PCG_NAME_LENGTH * i;
      const base =
        offsets[i < PCG_PATCHES_PER_BANK ? bankA : bankB] + (i % PCG_PATCHES_PER_BANK) * stride;
      for (let j = 0; j < PCG_NAME_LENGTH; j++) {
        if (bytes[name + j] !== bytes[base + j]) {
          throw new Error('PCG name directory does not match the stored patches.');
        }
      }
    }
  }
}

export interface PcgInput {
  programs: Patch[];
  combinations: Patch[];
}

function writeU32LE(out: Uint8Array, offset: number, value: number): void {
  out[offset] = value & 0xff;
  out[offset + 1] = (value >>> 8) & 0xff;
  out[offset + 2] = (value >>> 16) & 0xff;
  out[offset + 3] = (value >>> 24) & 0xff;
}

/** Write `stride`-byte patch blocks into `out` at `base`, padding/truncating. */
function writePatchBlocks(out: Uint8Array, base: number, patches: Patch[], stride: number): void {
  for (let i = 0; i < patches.length && i < PCG_PATCHES_PER_BANK; i++) {
    const raw = patches[i]?.raw;
    if (raw) out.set(raw.subarray(0, stride), base + i * stride);
  }
}

/**
 * Write the 10-byte name for each patch into a NAME directory region. Names are
 * sourced from offset 0 of each patch block (the confirmed name location) so
 * they always agree with the param section data.
 */
function writeNameDir(out: Uint8Array, base: number, patches: Patch[]): void {
  for (let i = 0; i < PCG_PATCHES_TOTAL; i++) {
    const raw = patches[i]?.raw;
    if (raw) out.set(raw.subarray(0, PCG_NAME_LENGTH), base + i * PCG_NAME_LENGTH);
  }
}

/** Fresh container only. Call patchPcgInPlace for edits to a file. */
export function buildPcg(input: PcgInput): Uint8Array {
  const out = new Uint8Array(PCG_FILE_SIZE);
  out.set(MAGIC, 0);
  for (let i = 0; i < PCG_DIR_ENTRIES; i++) {
    const dirOffset = PCG_HEADER_SIZE + i * 8;
    writeU32LE(out, dirOffset, offsets[i]);
    writeU32LE(out, dirOffset + 4, sectionSizes[i]);
  }
  writeBanks(out, input);
  return out;
}

function writeBanks(out: Uint8Array, { programs, combinations }: PcgInput): void {
  writeNameDir(out, offsets[0], combinations);
  writeNameDir(out, offsets[1], programs);
  writePatchBlocks(out, offsets[4], combinations, COMBI_SIZE);
  writePatchBlocks(out, offsets[5], programs, PROGRAM_SIZE);
  writePatchBlocks(out, offsets[7], combinations.slice(PCG_PATCHES_PER_BANK), COMBI_SIZE);
  writePatchBlocks(out, offsets[8], programs.slice(PCG_PATCHES_PER_BANK), PROGRAM_SIZE);
}

function requireCompleteBank(
  patches: Patch[],
  kind: 'program' | 'combination',
  size: number,
): void {
  if (!Array.isArray(patches) || patches.length !== PCG_PATCHES_TOTAL) {
    throw new Error('PCG export requires exactly 200 Programs and 200 Combis.');
  }
  for (let i = 0; i < PCG_PATCHES_TOTAL; i++) {
    const patch = patches[i];
    if (
      !patch ||
      patch.index !== i ||
      patch.kind !== kind ||
      !(patch.raw instanceof Uint8Array) ||
      patch.raw.length !== size
    ) {
      throw new Error('PCG export requires valid patch sizes, kinds and slot indices.');
    }
  }
}

/** Strict editor path. A null source means explicit creation of a new file. */
export function checkedPcg(input: PcgInput, original: Uint8Array | null): Uint8Array {
  requireCompleteBank(input.programs, 'program', PROGRAM_SIZE);
  requireCompleteBank(input.combinations, 'combination', COMBI_SIZE);
  let out: Uint8Array;
  if (original === null) {
    out = buildPcg(input);
  } else {
    assertPcgLayout(original);
    // Buffer.slice() may alias its input. Always use an independent byte array.
    out = new Uint8Array(original);
    writeBanks(out, input);
    for (const i of [2, 3, 6]) {
      const start = offsets[i];
      if (
        !original
          .subarray(start, start + sectionSizes[i])
          .every((byte, j) => out[start + j] === byte)
      ) {
        throw new Error('PCG Global or Drum bytes changed.');
      }
    }
  }
  assertPcgLayout(out);
  const decoded = parsePcg(out);
  for (const [i, bank] of [input.programs, input.combinations].entries()) {
    const blocks = decoded[i]?.patches;
    if (
      blocks?.length !== bank.length ||
      !bank.every(
        (patch, index) =>
          blocks[index].kind === patch.kind &&
          blocks[index].raw.length === patch.raw.length &&
          patch.raw.every((byte, j) => blocks[index].raw[j] === byte),
      )
    ) {
      throw new Error('PCG byte verification failed.');
    }
  }
  return out;
}

/** Keep the original API name. This function only writes to a copy. */
export function patchPcgInPlace(
  original: Uint8Array,
  programs: Patch[],
  combinations: Patch[],
): Uint8Array {
  if (!(original instanceof Uint8Array)) throw new Error('Missing original PCG.');
  return checkedPcg({ programs, combinations }, original);
}

export function parsePcg(bytes: Uint8Array, source = 'pcg'): SysExDump[] {
  if (!inspectContainer(bytes).isKorg5) return [];
  const sections = pcgSections(bytes);
  const programSections = sections.filter(
    (section) => section.length >= PROGRAM_SIZE && section.length % PROGRAM_SIZE === 0,
  );
  const combiSections = sections.filter(
    (section) => section.length >= COMBI_SIZE && section.length % COMBI_SIZE === 0,
  );
  const dumps: SysExDump[] = [];
  if (programSections.length) {
    const raw = combineSections(bytes, programSections);
    dumps.push(makeDump(Func.PROGRAM_PARAM_DUMP, 'program', raw, parsePrograms(raw), source));
  }
  if (combiSections.length) {
    const raw = combineSections(bytes, combiSections);
    dumps.push(makeDump(Func.COMBI_PARAM_DUMP, 'combination', raw, parseCombinations(raw), source));
  }
  return dumps;
}
