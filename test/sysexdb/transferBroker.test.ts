import type { BrowserWindow } from 'electron';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TransferBroker } from '../../src/main/sysexdb/transferBroker';
import type { DocumentSeed } from '../../src/main/sysexdb/catalog';
import { Events } from '../../src/shared/ipc';
import { COMBI_SIZE, PROGRAM_SIZE } from '../../src/shared/korg/paramMap';

function windowDouble() {
  const webContents = Object.assign(new EventEmitter(), {
    isDestroyed: vi.fn(() => false),
    send: vi.fn(),
  });
  return Object.assign(new EventEmitter(), { isDestroyed: vi.fn(() => false), webContents });
}

function setup() {
  const owner = windowDouble();
  const source = windowDouble();
  const busy = vi.fn(() => false);
  const resume = vi.fn();
  const present = vi.fn(() => resume);
  const broker = new TransferBroker(owner as unknown as BrowserWindow, busy, present);
  const seed: DocumentSeed = {
    fileId: 26401,
    title: 'Test',
    model: 'N264',
    channel: 0,
    programs: [{ kind: 'program', index: 0, name: 'Test', raw: new Uint8Array(PROGRAM_SIZE) }],
    combinations: [],
  };
  const selection = [{ kind: 'program', index: 0, raw: Array<number>(PROGRAM_SIZE).fill(77) }];
  const request = (payload: unknown = selection) =>
    broker.request(source as unknown as BrowserWindow, seed, payload);
  const send = owner.webContents.send;
  const id = () => send.mock.calls[0][1].id;
  return { owner, source, broker, busy, present, resume, request, send, id, selection, seed };
}

afterEach(() => vi.useRealTimers());

describe('Document transfer broker', () => {
  it('refuses invalid sources and selections before sending an offer', async () => {
    const { owner, request, send, broker, selection } = setup();
    expect(await request([])).toBe('unavailable');
    expect(await request([{ ...selection[0], index: 1 }])).toBe('unavailable');
    owner.isDestroyed.mockReturnValue(true);
    expect(await request()).toBe('unavailable');
    expect(send).not.toHaveBeenCalled();
    expect(broker.locked).toBe(false);
  });

  it('accepts a single in-order decision for the immutable offer and returns only a count', async () => {
    const { broker, request, send, selection, present, resume, id, source } = setup();
    const result = request();
    selection[0].raw[0] = 4;
    expect(send.mock.calls[0][0]).toBe(Events.transfer);
    expect(send.mock.calls[0][1].patches[0].raw[0]).toBe(77);
    expect(await request()).toBe('busy');
    expect(broker.reply('other', 'review')).toBe(false);
    expect(broker.reply(id(), 'commit')).toBe(false);
    expect(broker.locked).toBe(false);
    expect(broker.reply(id(), 'review')).toBe(true);
    expect(broker.reply(id(), 'review')).toBe(false);
    expect(present).toHaveBeenCalledOnce();
    expect(broker.locked).toBe(true);
    expect(broker.reply(id(), 1)).toBe(false);
    expect(broker.reply(id(), 'commit')).toBe(true);
    expect(broker.reply(id(), 'commit')).toBe(false);
    for (const answer of [0, -1, 0.1, 2, '1', null]) expect(broker.reply(id(), answer)).toBe(false);
    expect(broker.reply(id(), 1)).toBe(true);
    expect(broker.reply(id(), 1)).toBe(false);
    expect(await result).toBe(1);
    expect(resume).toHaveBeenCalledOnce();
    expect(broker.locked).toBe(false);
    expect(source.listenerCount('closed')).toBe(0);
  });

  it('checks the exact linked set and accepts a count including dependent Programs', async () => {
    const { broker, request, selection, seed, send, id } = setup();
    seed.combinations.push({
      kind: 'combination',
      index: 0,
      name: 'Mix',
      raw: new Uint8Array(COMBI_SIZE),
    });
    const patches = [{ kind: 'combination', index: 0, raw: Array<number>(COMBI_SIZE).fill(0) }];
    expect(await request(patches)).toBe('unavailable');
    expect(send).not.toHaveBeenCalled();
    const result = request({ patches, dependencies: selection });
    selection[0].raw.fill(0);
    expect(send.mock.calls[0][1].dependencies[0].raw[0]).toBe(77);
    expect(broker.reply(id(), 'review')).toBe(true);
    expect(broker.reply(id(), 'commit')).toBe(true);
    expect(broker.reply(id(), 3)).toBe(false);
    expect(broker.reply(id(), 2)).toBe(true);
    expect(await result).toBe(2);
  });

  it('checks activity on request, review and commit', async () => {
    const { busy, broker, request, id, send, resume } = setup();
    busy.mockReturnValueOnce(true);
    expect(await request()).toBe('busy');
    const first = request();
    busy.mockReturnValueOnce(true);
    expect(broker.reply(id(), 'review')).toBe(false);
    expect(await first).toBe('busy');
    send.mockClear();
    const second = request();
    expect(broker.reply(id(), 'review')).toBe(true);
    busy.mockReturnValueOnce(true);
    expect(broker.reply(id(), 'commit')).toBe(false);
    expect(await second).toBe('busy');
    expect(resume).toHaveBeenCalledOnce();
    expect(broker.locked).toBe(false);
  });

  it.each([
    'close source',
    'close editor',
    'reload source',
    'source renderer gone',
    'reload editor',
    'renderer gone',
    'timeout',
  ])('withdraws without changes on %s', async (reason) => {
    vi.useFakeTimers();
    const { owner, source, broker, request, id, send, resume } = setup();
    const result = request();
    expect(broker.reply(id(), 'review')).toBe(true);
    switch (reason) {
      case 'close source':
        source.emit('closed');
        break;
      case 'close editor':
        owner.emit('closed');
        break;
      case 'reload source':
        source.webContents.emit('did-start-loading');
        break;
      case 'source renderer gone':
        source.webContents.emit('render-process-gone');
        break;
      case 'reload editor':
        owner.webContents.emit('did-start-loading');
        break;
      case 'renderer gone':
        owner.webContents.emit('render-process-gone');
        break;
      case 'timeout':
        vi.advanceTimersByTime(300000);
        break;
    }
    expect(await result).toBe('stale');
    expect(broker.reply(id(), 'commit')).toBe(false);
    expect(send).toHaveBeenLastCalledWith(Events.transfer, { id: id() });
    expect(resume).toHaveBeenCalledOnce();
    expect(broker.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(owner.webContents.listenerCount('did-start-loading')).toBe(0);
    expect(source.webContents.listenerCount('did-start-loading')).toBe(0);
  });

  it('releases after failed delivery, failed presentation or cancellation', async () => {
    const { send, broker, request, id, present, resume } = setup();
    const fail = () => {
      throw new Error('window closing');
    };
    send.mockImplementationOnce(fail);
    expect(await request()).toBe('unavailable');
    send.mockClear();
    present.mockImplementationOnce(fail);
    const first = request();
    expect(broker.reply(id(), 'review')).toBe(false);
    expect(await first).toBe('unavailable');
    const prior = id();
    send.mockClear();
    const second = request();
    expect(broker.reply(prior, 'cancelled')).toBe(false);
    expect(broker.reply(id(), 'review')).toBe(true);
    resume.mockImplementationOnce(fail);
    expect(broker.reply(id(), 'cancelled')).toBe(true);
    expect(await second).toBe('cancelled');
    expect(broker.locked).toBe(false);
  });
});
