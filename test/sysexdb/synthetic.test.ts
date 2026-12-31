import { describe, expect, it } from 'vitest';
import { inspectSyx } from '../../src/shared/sysexdb/inspect';
import { catalogItems, generateSyx } from '../../src/shared/sysexdb/synthetic';

describe('Synthetic offline catalog', () => {
  it('lists unique metadata only and covers both models and every profile', () => {
    expect(new Set(catalogItems.map((row) => row.id)).size).toBe(catalogItems.length);
    for (const model of ['N264', 'N364']) {
      const entries = catalogItems.filter((row) => row.model === model);
      expect(new Set(entries.map((row) => row.kind))).toEqual(
        new Set(['program', 'combination', 'pair', 'all-data']),
      );
    }
    for (const item of catalogItems) {
      expect(Object.values(item).every((v) => typeof v === 'string' || typeof v === 'number')).toBe(
        true,
      );
    }
  });

  it.each(catalogItems)('$model / $title matches its declared envelope', (item) => {
    const bytes = generateSyx(item);
    expect(bytes.byteLength).toBe(item.size);
    expect(bytes.filter((b) => b === 0xf0)).toHaveLength(item.messageCount);
    expect(bytes.filter((b) => b === 0xf7)).toHaveLength(item.messageCount);
    const result = inspectSyx(bytes);
    if (item.variant === 'bad-header') {
      expect(result).toEqual({ state: 'reject', reason: 'header' });
      return;
    }
    // The bad-digest case has a valid body. The host supplies a mismatched digest.
    if (result.state === 'reject') throw new Error(result.reason);
    expect(result.channel).toBe(item.channel);
    expect(result.state).toBe(item.kind === 'all-data' ? 'inspect' : 'eligible');
    expect(result.sections).toHaveLength(item.kind === 'pair' || item.kind === 'all-data' ? 2 : 1);
    if (result.state === 'inspect') expect(result.companion).toBe(item.variant === 'companion');
    for (const { names } of result.sections) {
      expect(new Set(names).size).toBe(200);
      expect(names.every((name) => /^[ -~]{10}$/.test(name))).toBe(true);
    }
    if (result.state === 'eligible') {
      expect(result.blocks.every((block) => block.raw.subarray(10).every((b) => b === 0))).toBe(
        true,
      );
    }
  });

  it('generates reproducible independent buffers and damages only the intended header', () => {
    const pair = catalogItems.find((item) => item.variant === 'bad-header' && item.kind === 'pair');
    if (!pair) throw new Error('Missing second-frame rejection example');
    const broken = generateSyx(pair);
    const valid = generateSyx({ ...pair, variant: 'standard' });
    expect(broken[5]).toBe(0);
    expect(broken[37_493 + 5]).toBe(1);
    broken[37_493 + 5] = 0;
    expect(Buffer.from(broken).equals(valid)).toBe(true);
    expect(generateSyx(pair)[37_493 + 5]).toBe(1);
  });
});
