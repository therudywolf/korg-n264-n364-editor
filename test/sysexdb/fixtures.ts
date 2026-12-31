// Generate the original 28 preflight cases independently of the editor's encoders.
type FixtureCase = [id: string, bytes: Uint8Array, expected: 'import' | 'inspect' | 'reject'];

function join(...parts: ArrayLike<number>[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function pack(raw: Uint8Array): Uint8Array {
  const wire = new Uint8Array(raw.length + Math.ceil(raw.length / 7));
  raw.forEach((value, i) => {
    const start = 8 * Math.floor(i / 7);
    wire[start] |= (value >> 7) << (i % 7);
    wire[start + 1 + (i % 7)] = value & 127;
  });
  return wire;
}

function bank(tag: 'P' | 'C', stride: number): Uint8Array {
  const raw = new Uint8Array(200 * stride);
  const encoder = new TextEncoder();
  for (let i = 0; i < 200; i++) {
    const label = tag + String(i).padStart(3, '0') + '      ';
    const start = i * stride;
    raw.set(encoder.encode(label), start);
    raw[start + 10] = i;
    raw[start + 11] = 255 - i;
  }
  return raw;
}

function change(bytes: Uint8Array, i: number, value: number): Uint8Array {
  const copy = bytes.slice();
  copy[i] = value;
  return copy;
}

function frame(fn: number, body: ArrayLike<number>): Uint8Array {
  return join([0xf0, 0x42, 0x30, 0x35, fn], body, [0xf7]);
}

export function makeFixtures() {
  const programRaw = bank('P', 164);
  const combiRaw = bank('C', 136);
  const program = frame(0x4c, join([0], pack(programRaw)));
  const combi = frame(0x4d, join([0], pack(combiRaw)));
  const global = new Uint8Array(1708).fill(0xa5);
  const trailing = new Uint8Array(3702).fill(0x5a);
  const allRaw = join(global, combiRaw, programRaw, trailing);
  const allFrame = (n: number) => frame(0x50, join([0, 0, 0], pack(allRaw.subarray(0, n))));
  const all = allFrame(65410);
  const companion = frame(0x56, new Uint8Array(2927));

  // Both variants decode to 200 patches in the lenient parser at the same wire length.
  const noHeader = frame(0x4c, pack(programRaw));
  const shortByOne = join(program.subarray(0, -2), [0xf7]);
  const cases: readonly FixtureCase[] = [
    ['program', program, 'import'],
    ['combi', combi, 'import'],
    ['pair', join(program, combi), 'import'],
    ['reversed', join(combi, program), 'import'],
    ['channel15', change(program, 2, 0x3f), 'import'],
    ['all', all, 'inspect'],
    ['all+companion', join(all, companion), 'inspect'],
    ['shortTail', allFrame(65409), 'reject'],
    ['noTail', allFrame(61708), 'reject'],
    ['wrongHeader50', change(all, 7, 1), 'reject'],
    ['wrongHeader4C', change(program, 5, 1), 'reject'],
    ['noHeader', noHeader, 'reject'],
    ['shortByOne', shortByOne, 'reject'],
    ['empty', new Uint8Array(), 'reject'],
    ['missingEnd', program.slice(0, -1), 'reject'],
    ['partialSecond', join(program, combi.subarray(0, -1)), 'reject'],
    ['strayByte', join([1], program), 'reject'],
    ['nested', join([0xf0], program), 'reject'],
    ['status', change(program, 24, 0x80), 'reject'],
    ['foreignSecond', join(program, change(combi, 1, 0x43)), 'reject'],
    ['wrongModel', change(program, 3, 0x34), 'reject'],
    ['wrongChannel', change(program, 2, 0x20), 'reject'],
    ['differentChannels', join(program, change(combi, 2, 0x31)), 'reject'],
    ['duplicate', join(combi, combi), 'reject'],
    ['extraFunction', join(combi, frame(0x41, [0, 0, 0, 0])), 'reject'],
    ['companionAlone', companion, 'reject'],
    ['mixedAll', join(all, program), 'reject'],
    // Bit 6 is unused in the final group of five bytes.
    ['noncanonicalBucket', change(program, program.length - 7, 64), 'reject'],
  ];
  return { cases, programRaw, combiRaw, allRaw, global, trailing };
}
