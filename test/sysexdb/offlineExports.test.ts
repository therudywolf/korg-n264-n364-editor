import { describe, expect, it } from 'vitest';
import { buildExl } from '../../src/shared/library/exl';
import { buildPcg, inspectContainer, parseContainer } from '../../src/shared/library/pcgFile';
import { parseSyx } from '../../src/shared/library/syxFile';
import { catalogItems, generateSyx } from '../../src/shared/sysexdb/synthetic';

const synthetic = (title: string) =>
  generateSyx(catalogItems.find((item) => item.title === title)!);

describe('Offline library export formats', () => {
  it('stores the largest representable EXL size without wrapping the length', () => {
    const bytes = buildExl(new Uint8Array(65535));
    expect(inspectContainer(bytes).declaredLength).toBe(65535);
    expect(() => buildExl(new Uint8Array(65536))).toThrow(RangeError);
  });

  it.each(['Violet Current', 'Twin Orbits'])('preserves a full %s bank in EXL', (title) => {
    const bank = synthetic(title);
    const bytes = buildExl(bank);
    expect(inspectContainer(bytes).declaredLength).toBe(bank.length);
    expect(bytes.slice(18)).toEqual(bank);
    const [dump] = parseContainer(bytes);
    expect(dump.patches).toHaveLength(200);
    expect(dump.raw).toEqual(parseSyx(bank)[0].raw);
  });

  it('rejects a pair instead of declaring 3050 bytes for a 68586 byte payload', () => {
    const pair = synthetic('Polar Drift');
    expect(pair.length).toBe(68586);
    expect(() => buildExl(pair)).toThrow(/16-bit/);
  });

  it('retains the two edited sections in a new PCG', () => {
    const [program, combi] = parseSyx(synthetic('Polar Drift'));
    program.patches[0].raw[50] = 47;
    combi.patches[199].raw[25] = 5;
    const bytes = buildPcg({ programs: program.patches, combinations: combi.patches });
    expect(bytes.length).toBe(69416);
    const [p, c] = parseContainer(bytes);
    for (const [incoming, outgoing] of [
      [program, p],
      [combi, c],
    ]) {
      expect(outgoing.kind).toBe(incoming.kind);
      expect(outgoing.patches).toHaveLength(200);
      outgoing.patches.forEach((patch, i) => expect(patch.raw).toEqual(incoming.patches[i].raw));
    }
  });
});
