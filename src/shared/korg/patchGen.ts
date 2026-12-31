/** Blank patches use independently allocated, zero-filled parameter blocks. */
import type { Patch } from './model';
import {
  PROGRAM_PARAMS,
  COMBI_PARAMS,
  PROGRAM_SIZE,
  COMBI_SIZE,
  PROGRAM_NAME_LENGTH,
  COMBI_NAME_LENGTH,
  type ParamDef,
} from './paramMap';
import { writeParam } from './paramValue';
import { encodeName } from './text';

export function initProgram(name = 'New Prog', index = -1): Patch {
  const raw = new Uint8Array(PROGRAM_SIZE);
  raw.set(encodeName(name, PROGRAM_NAME_LENGTH), 0);
  return { kind: 'program', index, name, raw, originalRaw: raw.slice(), dirty: true };
}

export function initCombi(name = 'New Combi', index = -1): Patch {
  const raw = new Uint8Array(COMBI_SIZE);
  raw.set(encodeName(name, COMBI_NAME_LENGTH), 0);
  return { kind: 'combination', index, name, raw, originalRaw: raw.slice(), dirty: true };
}

function randomValue(def: ParamDef, rng: () => number): number | boolean {
  if (def.type === 'bit') return rng() < 0.5;
  const min = def.min ?? 0;
  const max = def.type === 'enum' ? (def.options?.length ?? 1) - 1 : (def.max ?? 99);
  return Math.round(min + rng() * Math.max(0, max - min));
}

/**
 * Randomise the editable numeric/enum/bit params of a patch (skips `todo`,
 * read-only, and name fields, and the effect-param unions). `rng` is injectable
 * for deterministic tests.
 */
export function randomizePatch(patch: Patch, rng: () => number = Math.random): Patch {
  const defs = patch.kind === 'combination' ? COMBI_PARAMS : PROGRAM_PARAMS;
  let raw: Uint8Array = patch.raw.slice();
  for (const def of defs) {
    if (def.type === 'name' || def.confidence === 'todo' || def.readOnly || def.size > 1) continue;
    raw = writeParam(raw, def, randomValue(def, rng));
  }
  return { ...patch, raw, dirty: true };
}
