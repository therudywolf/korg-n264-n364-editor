import type { DocumentSeed, Request, Reply } from '../../main/sysexdb/catalog';
import type { TransferOffer, TransferSubmission } from './transfer';

/** A positive count is an acknowledged change in the destination renderer. */
export type TransferResult = number | 'busy' | 'stale' | 'cancelled' | 'unavailable';
export type TransferReply = 'review' | 'commit' | TransferResult;
export type TransferMessage = TransferOffer | { id: string };

export interface CatalogHost {
  dispatch(request: Request): Promise<Reply>;
}

export interface DocumentEdits {
  programs: number[][];
  combinations: number[][];
}

export interface BankDocumentApi {
  load(): Promise<DocumentSeed>;
  ready(): void;
  review(selection: TransferSubmission): Promise<TransferResult>;
  save(edits: DocumentEdits): Promise<'saved' | 'cancelled' | 'failed'>;
}
