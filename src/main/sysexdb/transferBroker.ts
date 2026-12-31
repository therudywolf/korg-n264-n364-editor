import type { BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import { Events } from '../../shared/ipc';
import type { TransferResult } from '../../shared/sysexdb/desktop';
import { validateSubmission, type TransferOffer } from '../../shared/sysexdb/transfer';
import type { DocumentSeed } from './catalog';

export type RequestTransfer = (
  source: BrowserWindow,
  seed: DocumentSeed,
  selection: unknown,
) => Promise<TransferResult>;

interface Pending {
  id: string;
  source: BrowserWindow;
  count: number;
  phase: 'proposed' | 'review' | 'commit';
  expires: number;
  finish: (result: TransferResult, withdraw?: boolean) => void;
  resume?: () => void;
}

/** One destination editor. Only it can approve a proposal. No destination data goes back. */
export class TransferBroker {
  private pending?: Pending;

  constructor(
    private readonly editor: BrowserWindow,
    private readonly busy: () => boolean,
    private readonly present: () => () => void,
  ) {}

  get locked(): boolean {
    return !!this.pending && this.pending.phase !== 'proposed';
  }

  readonly request: RequestTransfer = async (source, seed, selection) => {
    const owner = this.editor;
    if (owner.isDestroyed() || owner.webContents.isDestroyed() || source.isDestroyed()) {
      return 'unavailable';
    }
    if (this.pending || this.busy()) return 'busy';
    let offer: TransferOffer;
    try {
      const { fileId, title, model } = seed;
      offer = {
        id: randomUUID(),
        fileId,
        title,
        model,
        ...validateSubmission(selection, seed),
      };
    } catch {
      return 'unavailable';
    }

    return new Promise<TransferResult>((resolve) => {
      const contents = owner.webContents;
      const abort = () => transaction.finish('stale', true);
      const finish = (result: TransferResult, withdraw = false) => {
        if (this.pending !== transaction) return;
        this.pending = undefined;
        clearTimeout(timer);
        source.removeListener('closed', abort);
        sourceContents.removeListener('did-start-loading', abort);
        sourceContents.removeListener('render-process-gone', abort);
        owner.removeListener('closed', abort);
        contents.removeListener('did-start-loading', abort);
        contents.removeListener('render-process-gone', abort);
        try {
          if (withdraw && !contents.isDestroyed()) contents.send(Events.transfer, { id: offer.id });
        } catch {
          // A closing renderer may already have lost its IPC connection.
        }
        try {
          transaction.resume?.();
        } catch {
          // Window teardown must not leave the document waiting for a result.
        }
        resolve(result);
      };
      const lifetime = 5 * 60_000;
      const transaction: Pending = {
        id: offer.id,
        source,
        count: offer.patches.length + (offer.dependencies?.length ?? 0),
        phase: 'proposed',
        expires: Date.now() + lifetime,
        finish,
      };
      this.pending = transaction;
      const timer = setTimeout(abort, lifetime);
      const sourceContents = source.webContents;
      source.once('closed', abort);
      sourceContents.once('did-start-loading', abort);
      sourceContents.once('render-process-gone', abort);
      owner.once('closed', abort);
      contents.once('did-start-loading', abort);
      contents.once('render-process-gone', abort);
      try {
        contents.send(Events.transfer, offer);
      } catch {
        finish('unavailable');
      }
    });
  };

  /** Called only by the owner main frame, through registerIpc's sender check. */
  reply(id: unknown, answer: unknown): boolean {
    const pending = this.pending;
    if (!pending || pending.id !== id) return false;
    if (Date.now() >= pending.expires || pending.source.isDestroyed()) {
      pending.finish('stale', true);
      return false;
    }
    if (
      answer === 'busy' ||
      answer === 'stale' ||
      answer === 'cancelled' ||
      answer === 'unavailable'
    ) {
      pending.finish(answer);
      return true;
    }
    if (answer === 'review' && pending.phase === 'proposed') {
      if (this.busy()) {
        pending.finish('busy');
        return false;
      }
      pending.phase = 'review';
      try {
        pending.resume = this.present();
        return true;
      } catch {
        pending.finish('unavailable');
        return false;
      }
    }
    if (answer === 'commit' && pending.phase === 'review') {
      if (this.busy()) {
        pending.finish('busy');
        return false;
      }
      pending.phase = 'commit';
      return true;
    }
    if (
      pending.phase === 'commit' &&
      typeof answer === 'number' &&
      Number.isInteger(answer) &&
      answer > 0 &&
      answer <= pending.count
    ) {
      pending.finish(answer);
      return true;
    }
    return false;
  }
}
