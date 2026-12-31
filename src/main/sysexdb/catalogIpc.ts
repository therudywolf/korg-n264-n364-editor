import type { WebContents } from 'electron';
import { SyntheticCatalog, type Request, type Reply, type DocumentSeed } from './catalog';

function record(value: unknown, keys: string[]): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => keys.includes(key))
  );
}

function integer(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isRequest(input: unknown): input is Request {
  if (!record(input, ['serial', 'command']) || !integer(input.serial)) return false;
  const command = input.command;
  if (!record(command, ['action', 'id', 'ticket', 'query'])) return false;
  switch (command.action) {
    case 'edit':
    case 'import':
      return (
        record(command, ['action', 'ticket']) &&
        typeof command.ticket === 'string' &&
        /^[0-9a-f-]{36}$/i.test(command.ticket)
      );
    case 'remove':
      return record(command, ['action', 'id']) && integer(command.id);
    case 'browse': {
      const q = command.query;
      return (
        record(command, ['action', 'query']) &&
        record(q, ['source', 'model', 'kind', 'search', 'page', 'selected']) &&
        (q.source === 'catalog' || q.source === 'library') &&
        (q.model === 'N264' || q.model === 'N364') &&
        typeof q.kind === 'string' &&
        ['all', 'program', 'combination', 'pair', 'all-data'].includes(q.kind) &&
        typeof q.search === 'string' &&
        q.search.length <= 512 &&
        integer(q.page) &&
        (q.selected === undefined || integer(q.selected))
      );
    }
    default:
      return false;
  }
}

/** Desktop replaces the standalone worker with a private host for this window. */
export function bindCatalog(
  contents: WebContents,
  open: (seed: DocumentSeed) => Promise<void>,
): () => void {
  const host = new SyntheticCatalog(open);
  contents.ipc.handle('catalog:dispatch', async (event, request: unknown): Promise<Reply> => {
    if (
      event.sender !== contents ||
      event.senderFrame !== contents.mainFrame ||
      !isRequest(request)
    ) {
      throw new Error('Invalid offline catalog request');
    }
    const { serial, command } = request;
    try {
      return { serial, view: await host.dispatch(command) };
    } catch {
      return { serial, view: null };
    }
  });
  return () => host.dispose();
}
