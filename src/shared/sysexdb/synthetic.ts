/** Local demonstration data. Only metadata exists until the host requests one item. */
import { ALL_DATA_PATCH_COUNT, GLOBAL_SECTION_SIZE, buildAllData } from '../korg/allData';
import { Func } from '../korg/constants';
import type { Patch } from '../korg/model';
import { COMBI_SIZE, PROGRAM_SIZE } from '../korg/paramMap';
import { buildBankDump } from '../korg/patchBank';
import { buildFrame } from '../korg/sysex';
import { encodeName } from '../korg/text';
import { serializeSyx } from '../library/syxFile';

export type Model = 'N264' | 'N364';
export type Kind = 'program' | 'combination' | 'pair' | 'all-data';
export type CatalogItem = {
  id: number;
  model: Model;
  title: string;
  kind: Kind;
  description: string;
  /** Zero-based channel, 0 to 15. */
  channel: number;
  variant: 'standard' | 'companion' | 'bad-header' | 'bad-digest';
  size: number;
  messageCount: number;
};

// Fixed wire sizes from the supported profiles in docs/SYSEXDB.md.
const sizes = { program: 37_493, combination: 31_093, pair: 68_586, 'all-data': 74_764 };

function item(
  model: Model,
  id: number,
  title: string,
  kind: Kind,
  description: string,
  channel: number,
  variant: CatalogItem['variant'] = 'standard',
): CatalogItem {
  const companion = variant === 'companion';
  return {
    id,
    model,
    title,
    kind,
    description,
    channel,
    variant,
    size: sizes[kind] + (companion ? 2_933 : 0),
    messageCount: kind === 'pair' || companion ? 2 : 1,
  };
}

export const catalogItems: readonly CatalogItem[] = [
  item(
    'N264',
    26401,
    'Polar Drift',
    'pair',
    'Два раздела по 200 патчей для сравнения банков A и B.',
    0,
  ),
  item('N264', 26402, 'Glass Valley', 'program', 'Вымышленные программы в ячейках A00–B99.', 2),
  item(
    'N264',
    26403,
    'Twin Orbits',
    'combination',
    'Отдельный набор комбинаций без связанных программ.',
    4,
  ),
  item(
    'N264',
    26404,
    'Deep Meridian',
    'all-data',
    'Полный синтетический дамп для просмотра обоих разделов.',
    6,
  ),
  item('N264', 26405, 'Signal Garden', 'program', 'Пример банка на последнем из 16 каналов.', 15),
  item(
    'N264',
    26406,
    'Lunar Atlas',
    'pair',
    'Парные списки программ и комбинаций для сравнения имён.',
    1,
  ),
  item(
    'N264',
    26407,
    'Broken Compass',
    'pair',
    'Тест отказа при повреждении заголовка второго банка.',
    3,
    'bad-header',
  ),
  item(
    'N264',
    26408,
    'Lost Echo',
    'program',
    'Тест отказа при несовпадении SHA-256 с карточкой.',
    0,
    'bad-digest',
  ),
  item(
    'N364',
    36401,
    'Violet Current',
    'program',
    'Двести тестовых имён для поиска по банкам A и B.',
    0,
  ),
  item(
    'N364',
    36402,
    'Silver Crossing',
    'pair',
    'Программы и комбинации собраны в одном файле.',
    5,
  ),
  item(
    'N364',
    36403,
    'Velvet Grid',
    'combination',
    'Комбинации без программ для проверки предупреждения о связях.',
    9,
  ),
  item(
    'N364',
    36404,
    'Solar Archive',
    'all-data',
    'Кадр All-Data с дополнительным сообщением 0x56.',
    0,
    'companion',
  ),
  item(
    'N364',
    36405,
    'Quiet Fault',
    'program',
    'Тест отказа при ошибке в заголовке программы.',
    7,
    'bad-header',
  ),
];

// Five letters, one space and four letters fit the ten-byte name field exactly.
const prefixes = [
  'Polar',
  'Frost',
  'Glass',
  'Lunar',
  'Solar',
  'Ivory',
  'Flint',
  'Amber',
  'Coral',
  'Misty',
  'Quiet',
  'Tidal',
  'Cloud',
  'Stone',
  'Ember',
  'Azure',
  'Cedar',
  'Night',
  'Smoke',
  'Drift',
  'Pearl',
  'Orbit',
  'Storm',
  'River',
  'Grove',
  'Spark',
  'Ocean',
  'Comet',
  'Delta',
  'Prism',
  'Maple',
  'Birch',
];
const suffixes = {
  program: ['Glow', 'Bell', 'Reed', 'Harp', 'Wave', 'Wind', 'Dust', 'Star', 'Dawn', 'Rain'],
  combination: ['Arch', 'Link', 'Flow', 'Grid', 'Veil', 'Tide', 'Ring', 'Gate', 'Isle', 'Path'],
};

function patches(id: number, kind: 'program' | 'combination'): Patch[] {
  const ends = suffixes[kind];
  const size = kind === 'program' ? PROGRAM_SIZE : COMBI_SIZE;
  const shift = ((id - 1) * 3) % prefixes.length;
  return Array.from({ length: ALL_DATA_PATCH_COUNT }, (_, index) => {
    const prefix = prefixes[(index + shift) % prefixes.length];
    const suffix = ends[(index + Math.floor(index / prefixes.length) + shift) % ends.length];
    const name = `${prefix} ${suffix}`;
    const raw = new Uint8Array(size);
    raw.set(encodeName(name, 10));
    return { kind, index, name, raw };
  });
}

/** Generates fresh in-memory bytes. Digest mismatch is injected by the host in metadata only. */
export function generateSyx(entry: CatalogItem): Uint8Array {
  const { id, kind, channel, variant } = entry;
  if (kind === 'all-data') {
    const all = buildAllData(
      {
        globalRaw: new Uint8Array(GLOBAL_SECTION_SIZE),
        combinations: patches(id, 'combination'),
        programs: patches(id, 'program'),
        trailingRaw: new Uint8Array(3_702),
      },
      channel,
    );
    if (variant !== 'companion') return all;
    const extra = buildFrame(Func.ALL_PATTERN_DUMP, new Uint8Array(2_927), channel);
    return serializeSyx([all, extra]);
  }
  const frames: Uint8Array[] = [];
  if (kind !== 'combination') {
    frames.push(buildBankDump('programs', patches(id, 'program'), channel));
  }
  if (kind !== 'program') {
    frames.push(buildBankDump('combinations', patches(id, 'combination'), channel));
  }
  if (variant === 'bad-header') frames[frames.length - 1][5] = 1;
  return serializeSyx(frames);
}
