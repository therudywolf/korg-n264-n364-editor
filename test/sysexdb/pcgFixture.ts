import type { Patch } from '../../src/shared/korg/model';

// Independent on-disk fixture. Do not generate the expected layout with the PCG writer.
const sections = [
  [88, 2000],
  [2088, 2000],
  [4088, 48],
  [4136, 2640],
  [6776, 13600],
  [20376, 16400],
  [36776, 2640],
  [39416, 13600],
  [53016, 16400],
] as const;
const encoder = new TextEncoder();

export function pcgFixture() {
  const bytes = new Uint8Array(69416);
  bytes.set(encoder.encode('KORG5'));
  const directory = new DataView(bytes.buffer);
  sections.forEach(([offset, size], i) => {
    directory.setUint32(16 + i * 8, offset, true);
    directory.setUint32(20 + i * 8, size, true);
    if (i === 2 || i === 3 || i === 6) {
      for (let n = 0; n < size; n++) bytes[offset + n] = 1 + ((n + i * 17) % 230);
    }
  });
  function bank(kind: 'program' | 'combination'): Patch[] {
    const program = kind === 'program';
    const stride = program ? 164 : 136;
    return Array.from({ length: 200 }, (_, index) => {
      const start = sections[(program ? 5 : 4) + (index < 100 ? 0 : 3)][0];
      const raw = new Uint8Array(stride);
      const name = (program ? 'P' : 'C') + String(index).padStart(3, '0');
      raw.set(encoder.encode(name.padEnd(10)));
      raw[10] = index;
      raw[stride - 1] = 200 - index;
      bytes.set(raw, start + (index % 100) * stride);
      bytes.set(raw.subarray(0, 10), (program ? 2088 : 88) + index * 10);
      return { kind, index, name, raw };
    });
  }
  return { bytes, programs: bank('program'), combinations: bank('combination') };
}
