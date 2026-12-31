/** Main-process IPC handlers. The renderer can only reach the channels below. */

import { dialog, type BrowserWindow, type IpcMain } from 'electron';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, extname, win32 } from 'node:path';
import { Channels, Events } from '../shared/ipc';
import type {
  MidiPorts,
  OpenedFile,
  ParamChange,
  ReceivedDump,
  SendQueueItem,
} from '../shared/ipc';
import { isKorgN364 } from '../shared/korg/sysex';
import { assertPcgLayout, PCG_FILE_SIZE } from '../shared/library/pcgFile';
import type { MidiService } from './midi/MidiService';
import type { CatalogWindow } from './sysexdb/catalogWindow';
import { TransferBroker } from './sysexdb/transferBroker';

async function openKorgFiles(multiSelections: boolean): Promise<OpenedFile[]> {
  const res = await dialog.showOpenDialog({
    filters: [
      { name: 'SysEx / Korg', extensions: ['syx', 'exl', 'pcg'] },
      { name: 'All files', extensions: ['*'] },
    ],
    properties: multiSelections ? ['openFile', 'multiSelections'] : ['openFile'],
  });
  if (res.canceled || res.filePaths.length === 0) return [];
  return Promise.all(
    res.filePaths.map(async (path) => {
      const buf = await readFile(path);
      return { name: basename(path), bytes: Array.from(buf) };
    }),
  );
}

export function registerIpc(
  win: BrowserWindow,
  catalog: CatalogWindow,
  svc: MidiService | null,
): void {
  const editor = win.webContents;
  let pending = 0;
  const transfers = new TransferBroker(
    win,
    () => !!pending || !!svc?.inputOpen,
    () => catalog.presentEditor(),
  );
  catalog.requestTransfer = transfers.request;
  win.once('closed', () => svc?.dispose());

  // Handlers belong to this editor alone. Include the whole async operation
  // (dialogs, ACKs and drain waits) in the exclusion window, even on failure.
  function handle(channel: string, operation: Parameters<IpcMain['handle']>[1]): void {
    editor.ipc.handle(channel, async (event, ...args) => {
      if (event.sender !== editor || event.senderFrame !== editor.mainFrame) {
        throw new Error('Editor main frame required');
      }
      if (channel === Channels.transferReply) return operation(event, ...args);
      if (transfers.locked) throw new Error('Library transfer in progress');
      if (channel === Channels.openOfflineCatalog) return operation(event);
      if (channel === Channels.openServiceMock) {
        if (args.length) throw new Error('No catalog arguments allowed');
        return operation(event);
      }
      if (catalog.active) throw new Error('Offline preview active');
      pending++;
      try {
        return await operation(event, ...args);
      } finally {
        pending--;
      }
    });
  }

  svc?.onMessage((bytes, deltaTime) => {
    if (catalog.active || transfers.locked || editor.isDestroyed()) return;
    // A Korg N364 frame's function code lives at byte index 4; -1 otherwise.
    const func = isKorgN364(Uint8Array.from(bytes)) ? bytes[4] : -1;
    const dump: ReceivedDump = { bytes, func, source: 'device' };
    editor.send(Events.midiMessage, { bytes, deltaTime });
    editor.send(Events.midiDump, dump);
  });

  handle(Channels.transferReply, (_event, id: unknown, answer: unknown) =>
    transfers.reply(id, answer),
  );
  handle(Channels.openOfflineCatalog, () => (pending || svc?.inputOpen ? 'busy' : catalog.open()));
  // The main process owns the flag. Forging a preload property cannot enable this channel.
  if (catalog.serviceEnabled && svc === null) {
    handle(Channels.openServiceMock, () => (pending ? 'busy' : catalog.open('service')));
  }
  handle(
    Channels.midiListPorts,
    (): MidiPorts =>
      svc?.listPorts() ?? { inputs: [], outputs: [], available: false, disabled: true },
  );
  handle(Channels.midiOpenInput, (_e, index: number) => svc?.openInput(index) ?? false);
  handle(Channels.midiCloseInput, () => svc?.closeInput());
  handle(Channels.midiOpenOutput, (_e, index: number) => svc?.openOutput(index) ?? false);
  handle(Channels.midiClose, () => svc?.closeAll());
  handle(Channels.midiSend, (_e, bytes: number[]) => svc?.send(bytes) ?? false);
  handle(Channels.midiSendQueue, async (event, items: SendQueueItem[]) => {
    if (!svc) return false;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const isLast = i === items.length - 1;
      // Floor the inter-message wait at the caller's delay (default 120 ms), but
      // for large messages stretch it to the wire-drain time so a slow DIN-MIDI
      // port finishes clocking the bytes out before we send the next one. Small
      // messages drain in well under 120 ms, so this preserves existing behavior.
      const minDelayMs = item.delayMs ?? 120;
      // Resolve early on a 0x23 ACK when an input is open (and report a 0x24 NAK
      // as a failure). Only worth awaiting for the bulk dumps that actually elicit
      // a load acknowledgement; tiny messages just drain.
      const awaitAck = svc.inputOpen && svc.drainMsFor(item.bytes.length) > minDelayMs;

      const result = await svc.sendAndDrain(item.bytes, {
        awaitAck,
        // Don't drain after the final message — nothing follows it. We still wait
        // for an ACK on the last item so we can surface a NAK as a failure.
        minDelayMs: isLast ? 0 : minDelayMs,
      });

      const nak = result.ack === 'nak';
      const ok = result.ok && !nak;
      event.sender.send(Events.midiSendProgress, {
        index: i,
        total: items.length,
        label: item.label,
        ok,
      });
      if (!ok) return false;
    }
    return true;
  });

  handle(Channels.fileOpenSyx, async () => (await openKorgFiles(false))[0] ?? null);
  handle(Channels.fileOpenSyxMany, async () => openKorgFiles(true));

  handle(Channels.fileSaveSyx, async (_e, bytes: number[], suggestedName?: string) => {
    const res = await dialog.showSaveDialog({
      defaultPath: suggestedName ?? 'dump.syx',
      filters: [{ name: 'SysEx', extensions: ['syx'] }],
    });
    if (res.canceled || !res.filePath) return null;
    await writeFile(res.filePath, Buffer.from(bytes));
    return res.filePath;
  });

  // Send a full All-Data (0x50) dump to the synth (host -> synth). A ~75 KB dump
  // takes ~24 s to clock out at 31250 baud and `sendMessage` returns immediately,
  // so we keep the output settled for the wire-drain time and, when an input is
  // open, resolve early on a 0x23 ACK (reporting a 0x24 NAK as failure).
  handle(Channels.midiSendAllData, async (_e, bytes: number[]) => {
    if (!svc) return false;
    const result = await svc.sendAndDrain(bytes, { awaitAck: svc.inputOpen });
    return result.ok && result.ack !== 'nak';
  });

  // Send a realtime single-parameter change (host -> synth).
  handle(Channels.midiParamChange, (_e, change: ParamChange) => svc?.send(change.bytes) ?? false);

  // PCG is a new copy only. Check the exact snapshot before opening the dialog.
  handle(Channels.fileExportPcg, async (_e, bytes: number[], suggestedName?: string) => {
    if (!Array.isArray(bytes) || bytes.length !== PCG_FILE_SIZE) {
      throw new Error('Invalid PCG file size.');
    }
    const snapshot = Buffer.alloc(PCG_FILE_SIZE);
    for (let i = 0; i < bytes.length; i++) {
      const byte = Object.getOwnPropertyDescriptor(bytes, i)?.value;
      if (!Number.isInteger(byte) || byte < 0 || byte > 255) {
        throw new Error('Invalid PCG byte.');
      }
      snapshot[i] = byte;
    }
    try {
      assertPcgLayout(snapshot);
    } catch {
      throw new Error('Invalid PCG layout.');
    }

    const name = typeof suggestedName === 'string' ? win32.basename(suggestedName) : '';
    let choice;
    try {
      choice = await dialog.showSaveDialog(win, {
        title: 'Save a new PCG copy',
        defaultPath:
          extname(name).toLowerCase() === '.pcg' && !name.includes(':') ? name : 'library.pcg',
        filters: [{ name: 'Korg PCG', extensions: ['pcg'] }],
      });
    } catch {
      throw new Error('Could not open the PCG save dialog.');
    }
    const { filePath } = choice;
    if (choice.canceled || !filePath || win.isDestroyed()) return null;
    if (extname(filePath).toLowerCase() !== '.pcg' || win32.basename(filePath).includes(':')) {
      throw new Error('Choose a new .pcg file.');
    }
    try {
      // Exclusive creation also protects files that appear after the native prompt.
      await writeFile(filePath, snapshot, { flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') {
        throw new Error('PCG file already exists. Choose a new name.');
      }
      throw new Error('Could not write the PCG copy.');
    }
    let verified;
    try {
      verified = snapshot.equals(await readFile(filePath));
    } catch {
      throw new Error('Could not read back the PCG copy.');
    }
    if (!verified) throw new Error('PCG copy verification failed.');
    return filePath;
  });

  // Generic text save (CSV/TXT) to a user-chosen path.
  handle(Channels.fileSaveText, async (_e, text: string, suggestedName: string) => {
    const res = await dialog.showSaveDialog({
      defaultPath: suggestedName,
      filters: [{ name: 'Text', extensions: ['csv', 'txt'] }],
    });
    if (res.canceled || !res.filePath) return null;
    await writeFile(res.filePath, text, 'utf8');
    return res.filePath;
  });

  // Generic byte save (e.g. .EXL) to a user-chosen path.
  handle(
    Channels.fileSaveBytes,
    async (_e, bytes: number[], suggestedName: string, extensions: string[]) => {
      const res = await dialog.showSaveDialog({
        defaultPath: suggestedName,
        filters: [{ name: 'File', extensions }],
      });
      if (res.canceled || !res.filePath) return null;
      await writeFile(res.filePath, Buffer.from(bytes));
      return res.filePath;
    },
  );
}
