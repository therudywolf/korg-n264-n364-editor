import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Channels, Events } from '../../src/shared/ipc';
import { buildModeChange, buildParamChange } from '../../src/shared/korg/sysex';
import { catalogItems, generateSyx } from '../../src/shared/sysexdb/synthetic';

const app = Object.assign(new EventEmitter(), {
  isPackaged: true,
  whenReady: () => Promise.resolve(),
  commandLine: {
    hasSwitch: vi.fn(() => false),
    appendSwitch: vi.fn(),
  },
});
const midi = vi.fn();
const partition = Object.assign(new EventEmitter(), {
  setPermissionCheckHandler: vi.fn(),
  setPermissionRequestHandler: vi.fn(),
  webRequest: { onBeforeRequest: vi.fn() },
  clearData: vi.fn().mockResolvedValue(undefined),
});
const fromPartition = vi.fn(() => partition);
const windows: WindowDouble[] = [];
let failLoad = false;

class WindowDouble extends EventEmitter {
  id = windows.length + 1;
  file = '';
  visible = false;
  destroyed = false;
  focus = vi.fn();
  setMenu = vi.fn();
  webContents = Object.assign(new EventEmitter(), {
    ipc: { handle: vi.fn(), once: vi.fn() },
    send: vi.fn(),
    getURL: () => pathToFileURL(this.file).href,
    isDestroyed: () => this.destroyed,
    mainFrame: {},
    setWindowOpenHandler: vi.fn(),
  });
  constructor(readonly options: Electron.BrowserWindowConstructorOptions) {
    super();
    windows.push(this);
  }
  async loadFile(path: string) {
    this.file = path;
    if (failLoad) throw new Error('Artifact missing');
  }
  show() {
    this.visible = true;
  }
  hide() {
    this.visible = false;
  }
  isMinimized() {
    return false;
  }
  isVisible() {
    return this.visible && !this.destroyed;
  }
  isDestroyed() {
    return this.destroyed;
  }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('closed');
  }
  invoke(channel: string, ...args: unknown[]) {
    const sender = this.webContents;
    const handler = sender.ipc.handle.mock.calls.find(([key]) => key === channel)![1];
    return handler({ sender, senderFrame: sender.mainFrame }, ...args);
  }
}

vi.mock('electron', () => ({
  app,
  BrowserWindow: WindowDouble,
  session: { fromPartition },
  dialog: {},
  shell: {},
}));
vi.mock('../../src/main/midi/MidiService', () => ({ MidiService: midi }));

async function startEditor(args = ['--no-midi']) {
  const argv = process.argv;
  try {
    process.argv = [argv[0], ...args];
    await import('../../src/main/index');
  } finally {
    process.argv = argv;
  }
  const owner = windows[0];
  const invoke = (name: string) => owner.invoke(name);
  return { owner, invoke, open: () => invoke(Channels.openOfflineCatalog) };
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  windows.length = 0;
  app.removeAllListeners();
  partition.removeAllListeners();
  failLoad = false;
});

describe('Opt-in SysexDB service in the main editor', () => {
  it.each([
    ['default', []],
    ['explicit false', ['--sysexdb-mock=false']],
    ['forwarded value', ['--', '--sysexdb-mock']],
    ['duplicate', ['--sysexdb-mock', '--sysexdb-mock']],
    ['conflict', ['--sysexdb-mock', '--sysexdb-mock=0']],
    ['lookalike', ['--sysexdb-mock-other']],
  ] as const)('leaves the service unavailable for %s', async (_case, args) => {
    const { owner } = await startEditor(['--no-midi', ...args]);
    expect(midi).not.toHaveBeenCalled();
    expect(owner.options.webPreferences?.additionalArguments).toBeUndefined();
    expect(
      owner.webContents.ipc.handle.mock.calls.some(([key]) => key === Channels.openServiceMock),
    ).toBe(false);
    expect(fromPartition).not.toHaveBeenCalled();
    expect(windows).toHaveLength(1);
  });

  it('forces file mode, isolates the two catalogs and drops a pending login on close', async () => {
    const { owner, invoke, open } = await startEditor(['--sysexdb-mock']);
    expect(midi).not.toHaveBeenCalled();
    expect(app.commandLine.appendSwitch).toHaveBeenCalledWith('no-midi');
    expect(app.commandLine.appendSwitch).toHaveBeenCalledWith('disable-background-networking');
    expect(owner.options.webPreferences?.additionalArguments).toEqual(['--sysexdb-mock']);
    expect(await invoke(Channels.midiListPorts)).toMatchObject({ disabled: true });
    const modal = invoke(Channels.openServiceMock);
    const demo = windows[1];
    expect(demo.file.endsWith(join('service', 'index.html'))).toBe(true);
    expect(demo.options.webPreferences?.preload?.endsWith(join('preload', 'service.js'))).toBe(
      true,
    );
    expect(demo.options.webPreferences?.additionalArguments).toBeUndefined();
    expect(demo.webContents.ipc.handle.mock.calls.map(([id]) => id)).toEqual(['catalog:service']);
    expect(await open()).toBe('busy');
    await expect(invoke(Channels.midiListPorts)).rejects.toThrow('preview active');
    const request = (action: string) => demo.invoke('catalog:service', { action });
    expect((await request('startAuth')).auth.state).toBe('pending');
    demo.destroy();
    expect(await modal).toBe('closed');
    await expect(request('status')).rejects.toThrow('Invalid service request');
    const old = open();
    expect(await invoke(Channels.openServiceMock)).toBe('busy');
    expect(windows[2].webContents.ipc.handle.mock.calls.map(([id]) => id)).toEqual([
      'catalog:dispatch',
    ]);
    windows[2].destroy();
    await old;
    expect(fromPartition).toHaveBeenCalledWith('service-catalog-1', { cache: false });
    expect(fromPartition).toHaveBeenCalledWith('offline-catalog-1', { cache: false });
    const second = invoke(Channels.openServiceMock);
    expect(await windows[3].invoke('catalog:service', { action: 'status' })).toMatchObject({
      page: null,
      detail: null,
      preview: null,
      auth: { state: 'signed-out' },
    });
    windows[3].destroy();
    expect(await second).toBe('closed');
    expect(partition.clearData).toHaveBeenCalledTimes(3);
  });

  it('releases the editor after a mock renderer failure and permits a normal offline open', async () => {
    const { invoke, open } = await startEditor(['--no-midi', '--sysexdb-mock']);
    const attempted = invoke(Channels.openServiceMock);
    const child = windows[1];
    child.webContents.emit('render-process-gone');
    expect(await attempted).toBe('failed');
    expect(child.isDestroyed()).toBe(true);
    expect(partition.clearData).toHaveBeenCalledOnce();
    const next = open();
    expect(windows[2].file.endsWith(join('catalog', 'index.html'))).toBe(true);
    windows[2].destroy();
    expect(await next).toBe('closed');
    expect(midi).not.toHaveBeenCalled();
  });
});

describe('Offline child through the real main entry and editor IPC', () => {
  it('starts in file mode and limits the fixed modal to its own catalog channel', async () => {
    const { owner, invoke, open } = await startEditor();
    expect(midi).not.toHaveBeenCalled();
    expect(await invoke(Channels.midiListPorts)).toMatchObject({
      available: false,
      disabled: true,
    });
    const result = open();
    const duplicate = open();
    expect(await duplicate).toBe('busy');
    const child = windows[1];
    expect(child.options.parent).toBe(owner);
    expect(child.options.modal).toBe(true);
    expect(child.options.webPreferences).toMatchObject({
      sandbox: true,
      contextIsolation: true,
      webSecurity: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      webviewTag: false,
      devTools: false,
    });
    expect(child.options.webPreferences?.preload?.endsWith(join('preload', 'catalog.js'))).toBe(
      true,
    );
    expect(child.options.webPreferences?.session).toBe(partition);
    expect(child.webContents.ipc.handle.mock.calls.map(([channel]) => channel)).toEqual([
      'catalog:dispatch',
    ]);
    expect(owner.file.endsWith(join('renderer', 'index.html'))).toBe(true);
    expect(child.file.endsWith(join('catalog', 'index.html'))).toBe(true);
    expect(child.isVisible()).toBe(true);
    expect(await open()).toBe('busy');
    expect(child.focus).toHaveBeenCalledOnce();
    expect(windows).toHaveLength(2);
    await expect(invoke(Channels.midiListPorts)).rejects.toThrow();
    child.destroy();
    expect(await result).toBe('closed');
    expect(partition.clearData).toHaveBeenCalledOnce();
    expect(owner.listenerCount('closed')).toBe(1);
    expect(await invoke(Channels.midiListPorts)).toMatchObject({ available: false });
  });

  it('denies permissions, downloads, popups, navigation, external connections and sibling files', async () => {
    const { open } = await startEditor();
    const result = open();
    const child = windows[1];
    expect(fromPartition).toHaveBeenCalledWith(expect.stringMatching(/^offline-catalog-/), {
      cache: false,
    });
    expect(partition.setPermissionCheckHandler.mock.calls[0][0](null, 'midiSysex')).toBe(false);
    const respond = vi.fn();
    partition.setPermissionRequestHandler.mock.calls[0][0](null, 'midi', respond);
    expect(respond).toHaveBeenCalledWith(false);
    expect(child.webContents.setWindowOpenHandler.mock.calls[0][0]({})).toEqual({ action: 'deny' });
    const event = { preventDefault: vi.fn() };
    partition.emit('will-download', event);
    child.webContents.emit('will-frame-navigate', event);
    child.webContents.emit('will-attach-webview', event);
    expect(event.preventDefault).toHaveBeenCalledTimes(3);
    const filter = partition.webRequest.onBeforeRequest.mock.calls[0][0];
    const page = pathToFileURL(child.file).href;
    for (const [url, resourceType, cancel] of [
      [page, 'mainFrame', false],
      ['blob:null/fixture', 'other', true],
      ['blob:null/fixture', 'mainFrame', true],
      [page, 'subFrame', true],
      [page + '?url=test', 'mainFrame', true],
      ['file:///different.html', 'mainFrame', true],
      ['https://example.invalid', 'xhr', true],
      ['wss://example.invalid', 'webSocket', true],
    ]) {
      filter({ url, resourceType }, respond);
      expect(respond).toHaveBeenLastCalledWith({ cancel });
    }
    child.destroy();
    await result;
  });

  it('accepts only scoped catalog requests and never trusts a supplied bank or path', async () => {
    const { open, owner } = await startEditor();
    const result = open();
    const child = windows[1];
    const contents = child.webContents;
    const dispatch = contents.ipc.handle.mock.calls[0][1];
    const event = { sender: contents, senderFrame: contents.mainFrame };
    const query = { source: 'catalog', model: 'N264', kind: 'all', search: '', page: 1 };
    const request = { serial: 1, command: { action: 'browse', query } };
    await expect(dispatch({ ...event, sender: owner.webContents }, request)).rejects.toThrow();
    await expect(dispatch({ ...event, senderFrame: {} }, request)).rejects.toThrow();
    const { view } = await dispatch(event, request);
    expect(view.editTicket).toBeTruthy();
    for (const command of [
      { action: 'edit', ticket: view.editTicket, path: 'example.syx' },
      { action: 'edit', ticket: view.editTicket, bytes: [1] },
      { action: 'edit', id: 26401 },
      { action: 'browse', query: { ...query, model: 'other' } },
      { action: 'browse', query: { ...query, page: 0 } },
      { action: 'browse', query: { ...query, search: [] } },
      { action: 'send', bytes: [1] },
    ])
      await expect(dispatch(event, { serial: 2, command })).rejects.toThrow();
    expect(windows).toHaveLength(2);
    child.destroy();
    await result;
    expect((await dispatch(event, request)).view).toBeNull();
  });

  it('keeps the editor locked until private session cleanup finishes', async () => {
    const { open, invoke } = await startEditor();
    let finish!: () => void;
    partition.clearData.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const result = open();
    windows[1].destroy();
    await vi.waitFor(() => expect(partition.clearData).toHaveBeenCalledOnce());
    expect(await open()).toBe('busy');
    await expect(invoke(Channels.midiListPorts)).rejects.toThrow();
    expect(windows).toHaveLength(2);
    finish();
    expect(await result).toBe('closed');
    expect(await invoke(Channels.midiListPorts)).toMatchObject({ disabled: true });
  });

  it('recovers after a missing HTML file or renderer crash and never orphans the child', async () => {
    const { open, owner } = await startEditor();
    failLoad = true;
    expect(await open()).toBe('failed');
    expect(windows[1].isDestroyed()).toBe(true);
    failLoad = false;
    const second = open();
    windows[2].webContents.emit('render-process-gone');
    expect(await second).toBe('failed');
    expect(windows[2].isDestroyed()).toBe(true);
    const third = open();
    owner.destroy();
    expect(await third).toBe('closed');
    expect(windows[3].isDestroyed()).toBe(true);
    expect(midi).not.toHaveBeenCalled();
  });
});

// Keep the real IPC handlers, windows, host, validation and transfer broker together.
// The only output is a spy. No native service, device or Electron process is loaded.
async function connectedDouble() {
  const { registerIpc } = await import('../../src/main/ipc');
  const { CatalogWindow } = await import('../../src/main/sysexdb/catalogWindow');
  const owner = new WindowDouble({});
  const win = owner as unknown as Electron.BrowserWindow;
  const catalog = new CatalogWindow(win);
  const service = {
    inputOpen: false,
    openOutput: vi.fn().mockReturnValue(true),
    onMessage: vi.fn(),
    send: vi.fn().mockReturnValue(true),
    sendAndDrain: vi.fn().mockResolvedValue({ ok: true }),
    dispose: vi.fn(),
  };
  registerIpc(win, catalog, service as unknown as Parameters<typeof registerIpc>[2]);
  expect(await owner.invoke(Channels.midiOpenOutput, 0)).toBe(true);
  expect(service.openOutput).toHaveBeenCalledWith(0);
  const open = () => owner.invoke(Channels.openOfflineCatalog);
  return { owner, service, open, catalog };
}

describe('Offline guards with a simulated open output', () => {
  it('E1 preserves an in-flight manual queue and refuses preview until receive is off', async () => {
    const { owner, service, open } = await connectedDouble();
    const first = Array.from(buildModeChange(2));
    const last = Array.from(buildParamChange(25, 47));
    let release!: () => void;
    service.sendAndDrain.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ ok: true });
        }),
    );
    const queue = owner.invoke(Channels.midiSendQueue, [
      { bytes: first, delayMs: 160 },
      { bytes: last },
    ]);
    expect(await open()).toBe('busy');
    expect(windows).toHaveLength(1);
    expect(service.sendAndDrain.mock.calls).toEqual([
      [first, { awaitAck: false, minDelayMs: 160 }],
    ]);
    release();
    expect(await queue).toBe(true);
    service.inputOpen = true;
    expect(await open()).toBe('busy');
    expect(service.inputOpen).toBe(true);
    expect(windows).toHaveLength(1);
    service.inputOpen = false;
    const result = open();
    windows[1].destroy();
    expect(await result).toBe('closed');
    expect(service.sendAndDrain.mock.calls).toEqual([
      [first, { awaitAck: false, minDelayMs: 160 }],
      [last, { awaitAck: false, minDelayMs: 0 }],
    ]);
    expect(service.send).not.toHaveBeenCalled();
    expect(service.dispose).not.toHaveBeenCalled();
  });

  it('E2 withdraws a crashed document and blocks every output through catalog crash and cleanup', async () => {
    const { owner, service, open, catalog } = await connectedDouble();
    const mode = Array.from(buildModeChange(2));
    const param = Array.from(buildParamChange(25, 47));
    const all = Array.from(generateSyx(catalogItems.find((item) => item.id === 26404)!));
    const commands = [
      [Channels.midiSend, mode],
      [Channels.midiSendQueue, [{ bytes: mode }]],
      [Channels.midiSendAllData, all],
      [Channels.midiParamChange, { bytes: param }],
    ] as const;
    const assertBlocked = async (reason: string) => {
      for (const [channel, data] of commands) {
        await expect(owner.invoke(channel, data)).rejects.toThrow(reason);
      }
      const sent = owner.webContents.send.mock.calls.length;
      service.onMessage.mock.calls[0][0](param, 0);
      expect(owner.webContents.send).toHaveBeenCalledTimes(sent);
      expect(service.send).not.toHaveBeenCalled();
      expect(service.sendAndDrain).not.toHaveBeenCalled();
    };

    vi.useFakeTimers();
    try {
      const result = open();
      const child = windows[1];
      await assertBlocked('Offline preview active');
      const query = { source: 'catalog', model: 'N264', kind: 'all', search: '', page: 1 };
      const dispatch = (serial: number, command: unknown) =>
        child.invoke('catalog:dispatch', { serial, command });
      const preview = await dispatch(1, { action: 'browse', query });
      const saved = await dispatch(2, {
        action: 'import',
        ticket: preview.view.selected.result.ticket,
      });
      expect(saved.view.notice).toBe('imported');
      // The first document dies just before its 15 s ready deadline.
      // The timeout must be removed and a retry must get its own ticket.
      const pending = dispatch(3, { action: 'edit', ticket: saved.view.editTicket });
      const unready = windows[2];
      await vi.advanceTimersByTimeAsync(14_999);
      expect(unready.isDestroyed()).toBe(false);
      expect(unready.isVisible()).toBe(false);
      await assertBlocked('Offline preview active');
      unready.webContents.emit('render-process-gone');
      const retry = await pending;
      expect(retry.view.notice).toBe('open-failed');
      expect(retry.view.editTicket).not.toBe(saved.view.editTicket);
      expect(unready.isDestroyed()).toBe(true);
      expect(vi.getTimerCount()).toBe(0);

      const opening = dispatch(4, { action: 'edit', ticket: retry.view.editTicket });
      const doc = windows[3];
      const sender = doc.webContents;
      expect(sender.ipc.handle.mock.calls.map(([name]) => name).sort()).toEqual([
        'document:load',
        'document:review',
        'document:save',
      ]);
      const seed = await doc.invoke('document:load');
      sender.ipc.once.mock.calls.find(([key]) => key === 'document:ready')![1]({
        sender,
        senderFrame: sender.mainFrame,
      });
      expect((await opening).view.notice).toBe('opened');
      await vi.advanceTimersByTimeAsync(1);
      expect(doc.isVisible()).toBe(true);
      const raw = Array.from<number>(seed.programs[0].raw);
      raw[0] = 90;
      const review = doc.invoke('document:review', [{ kind: 'program', index: 0, raw }]);
      const [event, offer] = owner.webContents.send.mock.calls[0];
      expect(event).toBe(Events.transfer);
      expect(offer.patches[0].raw).toEqual(raw);
      expect(await owner.invoke(Channels.transferReply, offer.id, 'review')).toBe(true);
      expect(child.isVisible()).toBe(false);
      expect(vi.getTimerCount()).toBe(1);
      await assertBlocked('Library transfer in progress');
      sender.emit('render-process-gone');
      expect(await review).toBe('stale');
      expect(vi.getTimerCount()).toBe(0);
      expect(doc.isDestroyed()).toBe(true);
      expect(child.isVisible()).toBe(true);
      expect(owner.webContents.send).toHaveBeenLastCalledWith(Events.transfer, { id: offer.id });
      expect(await owner.invoke(Channels.transferReply, offer.id, 'commit')).toBe(false);
      await assertBlocked('Offline preview active');

      let finish!: () => void;
      partition.clearData.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      );
      child.webContents.emit('render-process-gone');
      await vi.advanceTimersByTimeAsync(0);
      expect(child.isDestroyed()).toBe(true);
      expect(catalog.active).toBe(true);
      await assertBlocked('Offline preview active');
      finish();
      expect(await result).toBe('failed');
      expect(catalog.active).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      await vi.runAllTimersAsync();
      expect(service.send).not.toHaveBeenCalled();
      expect(service.sendAndDrain).not.toHaveBeenCalled();
      expect(midi).not.toHaveBeenCalled();

      // Positive controls after recovery: a dead bridge must not pass the silence checks.
      for (const [channel, data] of commands) expect(await owner.invoke(channel, data)).toBe(true);
      expect(service.send.mock.calls).toEqual([[mode], [param]]);
      expect(service.sendAndDrain.mock.calls).toEqual([
        [mode, { awaitAck: false, minDelayMs: 0 }],
        [all, { awaitAck: false }],
      ]);
      service.onMessage.mock.calls[0][0](param, 0);
      expect(owner.webContents.send).toHaveBeenLastCalledWith(Events.midiDump, {
        bytes: param,
        func: 0x41,
        source: 'device',
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
