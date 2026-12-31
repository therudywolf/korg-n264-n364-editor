import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { registerIpc } from '../../src/main/ipc';
import type { RequestTransfer } from '../../src/main/sysexdb/transferBroker';
import { PROGRAM_SIZE } from '../../src/shared/korg/paramMap';
import { Channels as C, Events } from '../../src/shared/ipc';
import { buildPcg } from '../../src/shared/library/pcgFile';
import { parseCombinations } from '../../src/shared/korg/combiParser';
import { parsePrograms } from '../../src/shared/korg/programParser';
import { makeFixtures } from './fixtures';

const dialog = vi.hoisted(() => ({ showOpenDialog: vi.fn(), showSaveDialog: vi.fn() }));
const files = vi.hoisted(() => ({ readFile: vi.fn(), writeFile: vi.fn() }));
vi.mock('electron', () => ({ dialog }));
vi.mock('node:fs/promises', () => files);
vi.mock('../../src/main/midi/MidiService', () => ({}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const ordinaryChannels = Object.values(C).filter((name) => name !== C.openServiceMock);

function setup(noMidi = false, serviceEnabled = false) {
  vi.resetAllMocks();
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const webContents = Object.assign(new EventEmitter(), {
    ipc: { handle: (name: string, fn: (...args: unknown[]) => unknown) => handlers.set(name, fn) },
    isDestroyed: () => false,
    mainFrame: {},
    send: vi.fn(),
  });
  const win = Object.assign(new EventEmitter(), { webContents, isDestroyed: () => false });
  const catalog = {
    serviceEnabled,
    active: false,
    requestTransfer: undefined as RequestTransfer | undefined,
    presentEditor: vi.fn(() => vi.fn()),
    open: vi.fn<() => Promise<'closed' | 'failed'>>().mockResolvedValue('closed'),
  };
  const svc = {
    inputOpen: false,
    onMessage: vi.fn<(handler: (bytes: number[], time: number) => void) => void>(),
    listPorts: vi.fn(() => ({ available: true, inputs: [], outputs: [] })),
    openInput: vi.fn(() => true),
    openOutput: vi.fn(() => true),
    closeAll: vi.fn(),
    closeInput: vi.fn(),
    dispose: vi.fn(),
    send: vi.fn(() => true),
    drainMsFor: vi.fn(() => 300),
    sendAndDrain: vi.fn(async () => ({ ok: true, ack: 'none' })),
  };
  type Args = Parameters<typeof registerIpc>;
  registerIpc(
    win as unknown as Args[0],
    catalog as unknown as Args[1],
    noMidi ? null : (svc as unknown as Args[2]),
  );
  const event = { sender: webContents, senderFrame: webContents.mainFrame };
  const invoke = async (name: string, arg?: unknown, from: unknown = event) =>
    handlers.get(name)!(from, arg);
  return { invoke, event, win, handlers, catalog, svc, open: () => invoke(C.openOfflineCatalog) };
}

describe('Editor PCG copy export', () => {
  const { programRaw, combiRaw } = makeFixtures();
  const pcg = buildPcg({
    programs: parsePrograms(programRaw),
    combinations: parseCombinations(combiRaw),
  });
  const filePath = 'C:/private/Copy.PCG';
  const choice = { canceled: false, filePath };

  it('refuses malformed bytes and layout before asking for a destination', async () => {
    const { invoke } = setup(true);
    const bytes = Array.from(pcg);
    for (const invalid of [pcg, bytes.slice(1), [...bytes, 0], Array(bytes.length)]) {
      await expect(invoke(C.fileExportPcg, invalid)).rejects.toThrow(/Invalid PCG/);
    }
    for (const value of [-1, 256, 1.5, NaN, '0', null]) {
      await expect(invoke(C.fileExportPcg, [...bytes.slice(0, -1), value])).rejects.toThrow(
        'Invalid PCG byte.',
      );
    }
    bytes[0x10] ^= 1;
    await expect(invoke(C.fileExportPcg, bytes)).rejects.toThrow('Invalid PCG layout.');
    expect(dialog.showSaveDialog).not.toHaveBeenCalled();
    expect(files.writeFile).not.toHaveBeenCalled();
  });

  it('binds the PCG-only dialog to the editor and never writes after cancel or a wrong suffix', async () => {
    const { handlers, event, win } = setup(true);
    const save = () => handlers.get(C.fileExportPcg)!(event, Array.from(pcg), 'Copy.pcg');
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath });
    await expect(save()).resolves.toBeNull();
    expect(dialog.showSaveDialog).toHaveBeenCalledWith(
      win,
      expect.objectContaining({
        defaultPath: 'Copy.pcg',
        filters: [expect.objectContaining({ extensions: ['pcg'] })],
      }),
    );
    for (const path of ['Copy.exl', 'Copy.pcg.txt', 'Copy', 'Copy.txt:other.pcg']) {
      dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: path });
      await expect(save()).rejects.toThrow('Choose a new .pcg file.');
    }
    expect(files.writeFile).not.toHaveBeenCalled();
  });

  it('creates exclusively and holds the catalog lock through byte-for-byte readback', async () => {
    const { invoke, open } = setup(true);
    const readback = deferred<Buffer>();
    dialog.showSaveDialog.mockResolvedValueOnce(choice);
    files.readFile.mockReturnValueOnce(readback.promise);
    const bytes = Array.from(pcg);
    const result = invoke(C.fileExportPcg, bytes);
    bytes.fill(0);
    await vi.waitFor(() => expect(files.readFile).toHaveBeenCalledWith(filePath));
    expect(files.writeFile).toHaveBeenCalledWith(filePath, Buffer.from(pcg), { flag: 'wx' });
    expect(await open()).toBe('busy');
    readback.resolve(Buffer.from(pcg));
    await expect(result).resolves.toBe(filePath);
    expect(await open()).toBe('closed');
  });

  it('never retries over an existing file or exposes native error paths', async () => {
    const { invoke, open } = setup(true);
    const save = () => invoke(C.fileExportPcg, Array.from(pcg));
    const failure = new Error(filePath);
    dialog.showSaveDialog.mockRejectedValueOnce(failure).mockResolvedValue(choice);
    await expect(save()).rejects.toThrow(/^Could not open the PCG save dialog\.$/);
    files.writeFile.mockRejectedValueOnce(Object.assign(new Error(filePath), { code: 'EEXIST' }));
    await expect(save()).rejects.toThrow(/^PCG file already exists\. Choose a new name\.$/);
    expect(files.writeFile).toHaveBeenCalledOnce();
    files.writeFile.mockRejectedValueOnce(failure);
    await expect(save()).rejects.toThrow(/^Could not write the PCG copy\.$/);
    expect(files.readFile).not.toHaveBeenCalled();
    files.readFile.mockRejectedValueOnce(failure);
    await expect(save()).rejects.toThrow(/^Could not read back the PCG copy\.$/);
    expect(await open()).toBe('closed');
  });

  it('reports readback mismatches even for a single changed byte at the same size', async () => {
    const { invoke, open } = setup(true);
    const wrong = Buffer.from(pcg);
    wrong[wrong.length - 1] ^= 1;
    dialog.showSaveDialog.mockResolvedValue(choice);
    for (const result of [wrong, Buffer.from(pcg.subarray(1))]) {
      files.readFile.mockResolvedValueOnce(result);
      await expect(invoke(C.fileExportPcg, Array.from(pcg))).rejects.toThrow(
        'PCG copy verification failed.',
      );
    }
    expect(await open()).toBe('closed');
  });
});

describe('Editor IPC isolation from the offline catalog', () => {
  it('does not expose service IPC to a session with a MIDI backend even if the flag is set', () => {
    const { handlers } = setup(false, true);
    expect(handlers.has(C.openServiceMock)).toBe(false);
  });

  it('respects the file dialog lock and rejects arguments to the opt-in catalog command', async () => {
    const { handlers, event, invoke, catalog } = setup(true, true);
    const open = handlers.get(C.openServiceMock)!;
    await expect(open(event, '/other')).rejects.toThrow('No catalog arguments');
    await expect(open({ ...event, senderFrame: {} })).rejects.toThrow('main frame');
    const dialogResult = deferred<{ canceled: boolean; filePaths: string[] }>();
    dialog.showOpenDialog.mockReturnValueOnce(dialogResult.promise);
    const loading = invoke(C.fileOpenSyx);
    expect(await open(event)).toBe('busy');
    expect(catalog.open).not.toHaveBeenCalled();
    dialogResult.resolve({ canceled: true, filePaths: [] });
    await loading;
    expect(await open(event)).toBe('closed');
    expect(catalog.open).toHaveBeenCalledWith('service');
  });

  it('locks the destination during transfer even with the catalog closed', async () => {
    const { catalog, svc, win, handlers, invoke, event } = setup();
    const raw = new Uint8Array(PROGRAM_SIZE);
    const source = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      webContents: new EventEmitter(),
    });
    const result = catalog.requestTransfer!(
      source as unknown as Parameters<RequestTransfer>[0],
      {
        fileId: 26401,
        title: 'Test',
        model: 'N264',
        channel: 0,
        programs: [{ kind: 'program', index: 0, name: '', raw }],
        combinations: [],
      },
      [{ kind: 'program', index: 0, raw: Array.from(raw) }],
    );
    const [channel, { id }] = win.webContents.send.mock.calls[0];
    expect(channel).toBe(Events.transfer);
    const reply = handlers.get(C.transferReply)!;
    await expect(reply({ ...event, senderFrame: {} }, id, 'review')).rejects.toThrow();
    expect(await reply(event, id, 'review')).toBe(true);
    for (const name of ordinaryChannels) {
      if (name !== C.transferReply)
        await expect(invoke(name, [])).rejects.toThrow('Library transfer');
    }
    svc.onMessage.mock.calls[0][0]([1], 0);
    expect(win.webContents.send).toHaveBeenCalledOnce();
    expect(svc.send).not.toHaveBeenCalled();
    expect(dialog.showOpenDialog).not.toHaveBeenCalled();
    expect(dialog.showSaveDialog).not.toHaveBeenCalled();
    expect(await reply(event, id, 'cancelled')).toBe(true);
    expect(await result).toBe('cancelled');
    expect(await invoke(C.openOfflineCatalog)).toBe('closed');
  });

  it('scopes every handler to the editor main frame and suspends normal calls while browsing', async () => {
    const { invoke, handlers, event, svc, catalog } = setup();
    expect([...handlers.keys()].sort()).toEqual([...ordinaryChannels].sort());
    for (const name of ordinaryChannels) {
      await expect(invoke(name, [], { ...event, sender: {} })).rejects.toThrow();
      await expect(invoke(name, [], { ...event, senderFrame: {} })).rejects.toThrow();
    }
    catalog.active = true;
    for (const name of ordinaryChannels) {
      if (name === C.transferReply) expect(await invoke(name, [])).toBe(false);
      else if (name !== C.openOfflineCatalog) await expect(invoke(name, [])).rejects.toThrow();
    }
    for (const fn of [
      svc.listPorts,
      svc.openInput,
      svc.openOutput,
      svc.send,
      svc.sendAndDrain,
      catalog.open,
      dialog.showOpenDialog,
      dialog.showSaveDialog,
    ])
      expect(fn).not.toHaveBeenCalled();
  });

  it('allows normal editor calls and routes incoming events exclusively to the inactive-catalog editor', async () => {
    const { svc, win, catalog, invoke, open } = setup();
    expect(await invoke(C.midiListPorts)).toMatchObject({ available: true });
    expect(await invoke(C.midiSend, [1])).toBe(true);
    expect(await invoke(C.midiParamChange, { bytes: [2] })).toBe(true);
    expect(svc.send.mock.calls).toEqual([[[1]], [[2]]]);
    svc.inputOpen = true;
    expect(await open()).toBe('busy');
    expect(catalog.open).not.toHaveBeenCalled();
    const receive = svc.onMessage.mock.calls[0][0];
    receive([1], 0);
    expect(win.webContents.send.mock.calls.map((args) => args[0])).toEqual([
      Events.midiMessage,
      Events.midiDump,
    ]);
    catalog.active = true;
    receive([2], 1);
    expect(win.webContents.send).toHaveBeenCalledTimes(2);
    win.emit('closed');
    expect(svc.dispose).toHaveBeenCalledOnce();
  });

  it('holds the catalog lock across every drain in a queue, including the last one', async () => {
    const { svc, invoke, open, catalog, win } = setup();
    const ok = { ok: true, ack: 'none' };
    const first = deferred<typeof ok>();
    const last = deferred<typeof ok>();
    svc.sendAndDrain.mockReturnValueOnce(first.promise).mockReturnValueOnce(last.promise);
    const queue = invoke(C.midiSendQueue, [{ bytes: [1] }, { bytes: [2] }]);
    expect(await open()).toBe('busy');
    first.resolve(ok);
    await vi.waitFor(() => expect(svc.sendAndDrain).toHaveBeenCalledTimes(2));
    expect(await open()).toBe('busy');
    expect(catalog.open).not.toHaveBeenCalled();
    last.resolve(ok);
    expect(await queue).toBe(true);
    expect(win.webContents.send).toHaveBeenCalledWith(
      Events.midiSendProgress,
      expect.objectContaining({ index: 1, total: 2, ok: true }),
    );
    expect(await open()).toBe('closed');
  });

  it('releases the lock after a rejected transfer or a stopped queue', async () => {
    const { svc, invoke, open } = setup();
    svc.sendAndDrain.mockRejectedValueOnce(new Error('drain failure'));
    await expect(invoke(C.midiSendAllData, [1])).rejects.toThrow('drain failure');
    svc.sendAndDrain.mockResolvedValueOnce({ ok: true, ack: 'nak' });
    expect(await invoke(C.midiSendQueue, [{ bytes: [1] }, { bytes: [2] }])).toBe(false);
    expect(svc.sendAndDrain).toHaveBeenCalledTimes(2);
    expect(await open()).toBe('closed');
  });

  it('covers both the file dialog and the underlying read, then unlocks even after an error', async () => {
    const { invoke, open, catalog } = setup(true);
    const pick = deferred<{ canceled: boolean; filePaths: string[] }>();
    const read = deferred<Uint8Array>();
    dialog.showOpenDialog.mockReturnValueOnce(pick.promise);
    files.readFile.mockReturnValueOnce(read.promise);
    const loading = invoke(C.fileOpenSyx);
    expect(await open()).toBe('busy');
    pick.resolve({ canceled: false, filePaths: ['sample.syx'] });
    await vi.waitFor(() => expect(files.readFile).toHaveBeenCalledOnce());
    expect(await open()).toBe('busy');
    expect(catalog.open).not.toHaveBeenCalled();
    read.resolve(Uint8Array.of(1));
    expect(await loading).toEqual({ name: 'sample.syx', bytes: [1] });
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: 'unused.syx' });
    files.writeFile.mockRejectedValueOnce(new Error('write failure'));
    await expect(invoke(C.fileSaveSyx, [1])).rejects.toThrow('write failure');
    expect(await open()).toBe('closed');
  });

  it('runs without a MIDI service and propagates the final window result', async () => {
    const { invoke, open, catalog, svc, win } = setup(true);
    expect(await invoke(C.midiListPorts)).toEqual({
      inputs: [],
      outputs: [],
      available: false,
      disabled: true,
    });
    for (const channel of [C.midiOpenInput, C.midiOpenOutput])
      expect(await invoke(channel, 0)).toBe(false);
    for (const channel of [C.midiSend, C.midiSendAllData])
      expect(await invoke(channel, [1])).toBe(false);
    expect(await invoke(C.midiSendQueue, [{ bytes: [1] }])).toBe(false);
    expect(await invoke(C.midiParamChange, { bytes: [1] })).toBe(false);
    expect(svc.onMessage).not.toHaveBeenCalled();
    catalog.open.mockResolvedValueOnce('failed');
    expect(await open()).toBe('failed');
    expect(await open()).toBe('closed');
    win.emit('closed');
  });

  it('leaves the selected output alone when the operator explicitly turns off input', async () => {
    const { invoke, open, svc } = setup();
    svc.inputOpen = true;
    expect(await open()).toBe('busy');
    expect(svc.closeInput).not.toHaveBeenCalled();
    await invoke(C.midiCloseInput);
    expect(svc.closeInput).toHaveBeenCalledOnce();
    expect(svc.closeAll).not.toHaveBeenCalled();
    expect(svc.openOutput).not.toHaveBeenCalled();
    expect(svc.send).not.toHaveBeenCalled();
  });
});
