/**
 * Typed contract shared between the main process (handlers), the preload bridge,
 * and the renderer. Keeping the channel list explicit gives us an IPC allow-list
 * (security: the renderer can only reach these channels).
 */

import type { TransferMessage, TransferReply } from './sysexdb/desktop';

export interface MidiPort {
  index: number;
  name: string;
}

export interface MidiPorts {
  inputs: MidiPort[];
  outputs: MidiPort[];
  /** False when the native MIDI backend is unavailable (e.g. not installed). */
  available: boolean;
  /** The editor was explicitly started in file-only mode. */
  disabled?: boolean;
}

export type CatalogResult = 'busy' | 'closed' | 'failed';

export interface IncomingMidi {
  /** Bytes of one complete message. */
  bytes: number[];
  /** ms since the previous message (from the backend). */
  deltaTime: number;
}

export interface OpenedFile {
  name: string;
  bytes: number[];
}

export interface SendQueueItem {
  bytes: number[];
  label?: string;
  delayMs?: number;
}

export interface SendQueueProgress {
  index: number;
  total: number;
  label?: string;
  ok: boolean;
}

/** A complete SysEx dump (F0..F7) assembled from the synth, pushed to the renderer. */
export interface ReceivedDump {
  /** Bytes of the complete SysEx message, including F0/F7. */
  bytes: number[];
  /** SysEx function code, or -1 if it could not be determined. */
  func: number;
  source?: string;
}

/** A realtime single-parameter change request (host -> synth). */
export interface ParamChange {
  /** Pre-built SysEx message bytes (F0..F7), or raw payload for the main process. */
  bytes: number[];
  label?: string;
}

/** Invoke channels (renderer -> main, request/response). */
export const Channels = {
  transferReply: 'transfer:reply',
  openOfflineCatalog: 'catalog:openOffline',
  openServiceMock: 'catalog:openServiceMock',
  midiListPorts: 'midi:listPorts',
  midiOpenInput: 'midi:openInput',
  midiCloseInput: 'midi:closeInput',
  midiOpenOutput: 'midi:openOutput',
  midiClose: 'midi:close',
  midiSend: 'midi:send',
  midiSendQueue: 'midi:sendQueue',
  /** Send a full All-Data (0x50) dump to the synth (host -> synth). */
  midiSendAllData: 'midi:sendAllData',
  /** Send a realtime single-parameter change (host -> synth). */
  midiParamChange: 'midi:paramChange',
  fileOpenSyx: 'file:openSyx',
  fileOpenSyxMany: 'file:openSyxMany',
  fileSaveSyx: 'file:saveSyx',
  /** Create a new, verified .PCG copy. */
  fileExportPcg: 'file:exportPcg',
  /** Generic text save (CSV/TXT) to a user-chosen path. */
  fileSaveText: 'file:saveText',
  /** Generic byte save (e.g. .EXL) to a user-chosen path. */
  fileSaveBytes: 'file:saveBytes',
} as const;

/** Event channels (main -> renderer, push). */
export const Events = {
  transfer: 'transfer:offer',
  midiMessage: 'midi:message',
  midiSendProgress: 'midi:sendProgress',
  /** A complete SysEx dump assembled from the synth (main -> renderer). */
  midiDump: 'midi:dump',
} as const;

/** Shape exposed on `window.api` by the preload bridge. */
export interface RendererApi {
  onTransfer(cb: (message: TransferMessage) => void): () => void;
  replyToTransfer(id: string, answer: TransferReply): Promise<boolean>;
  /** Opens a fixed local document. Never accepts or returns patch data or paths. */
  openOfflineCatalog(): Promise<CatalogResult>;
  /** Present only for an explicitly enabled, file-only test session. */
  openServiceMock?(): Promise<CatalogResult>;
  listPorts(): Promise<MidiPorts>;
  openInput(index: number): Promise<boolean>;
  closeInput(): Promise<void>;
  openOutput(index: number): Promise<boolean>;
  closePorts(): Promise<void>;
  send(bytes: number[]): Promise<boolean>;
  sendQueue(items: SendQueueItem[]): Promise<boolean>;
  /** Open a file dialog and return the raw bytes, or null if cancelled. */
  openSyxFile(): Promise<OpenedFile | null>;
  /** Open one or more SysEx/Korg files. */
  openSyxFiles(): Promise<OpenedFile[]>;
  /** Save bytes to a user-chosen .syx path. Returns the path or null. */
  saveSyxFile(bytes: number[], suggestedName?: string): Promise<string | null>;
  onMidiMessage(cb: (msg: IncomingMidi) => void): () => void;
  onSendProgress(cb: (msg: SendQueueProgress) => void): () => void;
  // --- Additive (optional until the preload/main layers wire them) ---
  /** Send a full All-Data (0x50) dump to the synth. */
  sendAllData?(bytes: number[]): Promise<boolean>;
  /** Send a realtime single-parameter change to the synth. */
  paramChange?(change: ParamChange): Promise<boolean>;
  /** Create a new .PCG copy. Resolve to its path after readback, or null on cancellation. */
  exportPcgFile?(bytes: number[], suggestedName?: string): Promise<string | null>;
  /** Save arbitrary text (CSV/TXT) to a user-chosen path. Returns the path or null. */
  saveTextFile?(text: string, suggestedName: string): Promise<string | null>;
  /** Save arbitrary bytes (e.g. .EXL) to a user-chosen path using the given extensions. Returns the path or null. */
  saveBytesFile?(bytes: number[], suggestedName: string, extensions: string[]): Promise<string | null>;
  /** Subscribe to assembled SysEx dumps pushed from the synth. */
  onDump?(cb: (msg: ReceivedDump) => void): () => void;
}
