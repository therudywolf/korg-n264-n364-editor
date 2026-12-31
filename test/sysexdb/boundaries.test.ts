import { afterEach, describe, expect, it, vi } from 'vitest';
import * as banks from '../../src/shared/korg/patchBank';
import * as syx from '../../src/shared/library/syxFile';
import { inspectSyx } from '../../src/shared/sysexdb/inspect';
import { makeFixtures } from './fixtures';

const { cases, programRaw } = makeFixtures();
const files = Object.fromEntries(cases.map(([id, bytes]) => [id, bytes]));
const { program, pair, all, companionAlone: companion } = files;

function flip(input: Uint8Array, offset: number, bit = 1): Uint8Array {
  const copy = input.slice();
  copy[offset] ^= bit;
  return copy;
}

afterEach(() => vi.restoreAllMocks());

describe('Strict external-file boundaries', () => {
  it('pins the ambiguous one-byte loss that survives a lenient export check', () => {
    const short = syx.parseSyx(files.shortByOne)[0];
    expect(files.shortByOne.length).toBe(files.noHeader.length);
    expect(short.patches).toHaveLength(200);
    expect(short.raw.filter((value, i) => value !== programRaw[i])).toHaveLength(2185);
    expect(banks.verifyExportRoundTrip('programs', short.patches).ok).toBe(true);
    expect(inspectSyx(files.shortByOne).state).toBe('reject');
  });

  it.each([
    ['bad second header', flip(pair, program.length + 5), 'header'],
    ['bad second bucket', flip(pair, pair.length - 7, 64), 'packing'],
    ['third frame', syx.serializeSyx([pair, companion]), 'sequence'],
    [
      'extra byte in tail',
      syx.serializeSyx([all.slice(0, -1), Uint8Array.of(0, 0xf7)]),
      'frame-size',
    ],
    ['noncanonical All-Data bucket', flip(all, all.length - 4, 64), 'packing'],
    ['reversed companion', syx.serializeSyx([companion, all]), 'sequence'],
    [
      'short companion',
      syx.serializeSyx([all, companion.slice(0, -2), Uint8Array.of(0xf7)]),
      'frame-size',
    ],
    ['other companion channel', syx.serializeSyx([all, flip(companion, 2)]), 'channel-mismatch'],
    ['other companion function', syx.serializeSyx([all, flip(companion, 4)]), 'sequence'],
  ] as const)('rejects the whole file for %s', (_label, data, reason) => {
    expect(inspectSyx(data)).toEqual({ state: 'reject', reason });
  });

  it('isolates decoded blocks from a Buffer view and from one another', () => {
    const source = Buffer.concat([Buffer.of(1), program, Buffer.of(2)]);
    const result = inspectSyx(source.subarray(1, -1));
    if (result.state !== 'eligible') throw new Error(result.state);
    source.fill(0);
    expect(result.blocks[0].raw[0]).toBe(programRaw[0]);
    result.blocks[0].raw.fill(0);
    expect(result.blocks[1].raw[0]).toBe(programRaw[164]);
    expect(result.sections[0].names[0]).toBe('P000');
    expect(Object.keys(result.blocks[0]).sort()).toEqual(['index', 'kind', 'name', 'raw']);
  });

  it.each(['warning', 'wrong-index', 'short-block', 'exception'])(
    'fails closed for a second decoder result with %s',
    (fault) => {
      const first = syx.parseSyx(program);
      const second = syx.parseSyx(files.combi);
      const patch = second[0].patches[199];
      if (fault === 'warning') second[0].diagnostics[0].level = 'warning';
      if (fault === 'wrong-index') patch.index = 0;
      if (fault === 'short-block') patch.raw = patch.raw.slice(1);
      const decoder = vi
        .spyOn(syx, 'parseSyx')
        .mockReturnValueOnce(first)
        .mockImplementationOnce(() => {
          if (fault === 'exception') throw new Error('test decoder failure');
          return second;
        });
      expect(inspectSyx(pair)).toEqual({ state: 'reject', reason: 'decode' });
      expect(decoder).toHaveBeenCalledTimes(2);
    },
  );

  it('requires an exact re-encoding including the header', () => {
    vi.spyOn(banks, 'buildBankDump').mockReturnValueOnce(flip(program, 5));
    expect(inspectSyx(program)).toEqual({ state: 'reject', reason: 'round-trip' });
  });
});
