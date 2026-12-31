import type { Patch } from '../../shared/korg/model';
import { validateFile, type PublicSelection } from './validateFile';

type Validation = Awaited<ReturnType<typeof validateFile>>;
type Candidate = Extract<Validation, { state: 'eligible' }>;
export type Preview =
  | { state: 'reject'; reason: 'superseded' }
  | Exclude<Validation, Candidate>
  | (Pick<Candidate, 'state' | 'channel' | 'sections' | 'warnings'> & { ticket: string });

export interface OfflineLibrary {
  fileId: number;
  model: PublicSelection['model'];
  programs: Patch[];
  combinations: Patch[];
}

const LIFETIME_MS = 5 * 60 * 1000;

// Workers return a numeric handle. Node timers should not keep the host alive.
function unrefTimer(timer: number | { unref?: () => void }): void {
  if (typeof timer !== 'number') timer.unref?.();
}

/** One instance per host-side preview session. Never send the instance over IPC. */
export class OfflinePreview {
  #generation = 0;
  #pending?: {
    ticket: string;
    expiresAt: number;
    timer: ReturnType<typeof setTimeout>;
    fileId: number;
    model: PublicSelection['model'];
    blocks: Candidate['blocks'];
  };

  /** Call on selection change, cancellation, logout and window disposal. */
  discard(): void {
    this.#generation++;
    if (this.#pending) clearTimeout(this.#pending.timer);
    this.#pending = undefined;
  }

  async preview(selection: PublicSelection, detail: unknown, bytes: Uint8Array): Promise<Preview> {
    this.discard();
    const generation = this.#generation;
    const { fileId, deviceId, model } = selection;
    const result = await validateFile({ fileId, deviceId, model }, detail, bytes);
    if (generation !== this.#generation) return { state: 'reject', reason: 'superseded' };
    if (result.state !== 'eligible') return result;

    const ticket = globalThis.crypto.randomUUID();
    const timer = setTimeout(() => {
      if (generation === this.#generation) this.discard();
    }, LIFETIME_MS);
    unrefTimer(timer);
    this.#pending = {
      ticket,
      expiresAt: Date.now() + LIFETIME_MS,
      timer,
      fileId,
      model,
      blocks: result.blocks,
    };
    const { state, channel, sections, warnings } = result;
    return { state, channel, sections, warnings, ticket };
  }

  /** Explicit second action. No existing library, Global, dump or output port is involved. */
  importOffline(ticket: string): OfflineLibrary | null {
    const pending = this.#pending;
    if (!pending || pending.ticket !== ticket) return null;
    this.discard();
    if (Date.now() >= pending.expiresAt) return null;
    const { fileId, model } = pending;
    const library: OfflineLibrary = { fileId, model, programs: [], combinations: [] };
    for (const block of pending.blocks) {
      const bank = block.kind === 'program' ? library.programs : library.combinations;
      bank.push({ ...block, originalRaw: block.raw.slice(), source: `sysexdb:${fileId}` });
    }
    return library;
  }
}
