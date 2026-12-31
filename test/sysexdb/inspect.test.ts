import { describe, expect, it } from 'vitest';
import { inspectSyx } from '../../src/shared/sysexdb/inspect';
import { makeFixtures } from './fixtures';

const { cases, programRaw, combiRaw } = makeFixtures();

// Each failure must reject the entire input, including a valid leading bank.
const rejections: Record<string, string> = {
  shortTail: 'frame-size',
  noTail: 'frame-size',
  wrongHeader50: 'header',
  wrongHeader4C: 'header',
  noHeader: 'frame-size',
  shortByOne: 'frame-size',
  empty: 'size',
  missingEnd: 'framing',
  partialSecond: 'framing',
  strayByte: 'framing',
  nested: 'status-byte',
  status: 'status-byte',
  foreignSecond: 'wrong-device',
  wrongModel: 'wrong-device',
  wrongChannel: 'wrong-device',
  differentChannels: 'channel-mismatch',
  duplicate: 'sequence',
  extraFunction: 'sequence',
  companionAlone: 'sequence',
  mixedAll: 'size',
  noncanonicalBucket: 'packing',
};

describe('SysexDB strict profile (28 preflight cases)', () => {
  it.each(cases)('%s', (id, bytes, expected) => {
    const snapshot = bytes.slice();
    const result = inspectSyx(bytes);
    expect(Buffer.from(bytes).equals(snapshot)).toBe(true);

    if (expected === 'reject') {
      expect(result).toEqual({ state: 'reject', reason: rejections[id] });
      return;
    }

    expect(result.state).toBe(expected === 'import' ? 'eligible' : 'inspect');
    if (result.state === 'reject') throw new Error(result.reason);
    expect(result.channel).toBe(id === 'channel15' ? 15 : 0);
    expect(result.warnings).toContain('shared-model-id');
    expect(result.warnings).toContain('checksum-unverified');
    const kinds = result.sections.map((section) => section.kind);
    if (expected === 'inspect') {
      expect(kinds).toEqual(['combination', 'program']);
      expect(result).toHaveProperty('companion', id === 'all+companion');
      expect(result.warnings.includes('opaque-companion')).toBe(id === 'all+companion');
      expect(result).not.toHaveProperty('blocks');
      expect(JSON.stringify(result)).not.toMatch(/"(raw|globalRaw|trailingRaw|message)":/);
    } else {
      const expectedKinds =
        id === 'reversed'
          ? ['combination', 'program']
          : id === 'pair'
            ? ['program', 'combination']
            : [id === 'combi' ? 'combination' : 'program'];
      expect(kinds).toEqual(expectedKinds);
      expect(result.warnings.includes('programs-not-included')).toBe(id === 'combi');
    }
    for (const section of result.sections) {
      const prefix = section.kind === 'program' ? 'P' : 'C';
      expect(section.count).toBe(200);
      expect(section.names).toEqual(
        Array.from({ length: 200 }, (_, i) => prefix + String(i).padStart(3, '0')),
      );
    }
    if (result.state === 'eligible') {
      expect(result.blocks).toHaveLength(kinds.length * 200);
      for (const [i, block] of result.blocks.entries()) {
        const index = i % 200;
        const kind = kinds[Math.floor(i / 200)];
        const raw = kind === 'program' ? programRaw : combiRaw;
        const stride = raw.length / 200;
        expect(block.kind).toBe(kind);
        expect(block.index).toBe(index);
        expect(block.name).toBe(result.sections[Math.floor(i / 200)].names[index]);
        const reference = raw.subarray(index * stride, (index + 1) * stride);
        expect(Buffer.from(block.raw).equals(reference)).toBe(true);
      }
    }
  });
});
