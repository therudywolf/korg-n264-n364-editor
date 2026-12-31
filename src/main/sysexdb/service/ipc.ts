import type { WebContents } from 'electron';
import type { ServiceCommand } from '../../../shared/sysexdb/service';
import { demoConfig } from './fixture';
import { ServiceSession, type OpenDocument } from './session';
import { id, record } from './transport';

function key(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
  );
}
function command(value: unknown): value is ServiceCommand {
  if (!record(value)) return false;
  const keys = Reflect.ownKeys(value);
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !('value' in descriptor)) return false;
  }
  const only = (...names: string[]) =>
    keys.length === names.length && names.every((k) => keys.includes(k));
  switch (value.action) {
    case 'list':
      return (
        only('action', 'model', 'page') &&
        (value.model === 'N264' || value.model === 'N364') &&
        id(value.page)
      );
    case 'details':
    case 'download':
      return only('action', 'entry') && key(value.entry);
    case 'import':
      return only('action', 'ticket') && key(value.ticket);
    case 'startAuth':
    case 'activate':
    case 'deny':
    case 'cancelAuth':
    case 'logout':
    case 'status':
    case 'discard':
      return only('action');
    default:
      return false;
  }
}

// Only the explicitly enabled mock window can bind this private channel.
export function bindCatalog(
  contents: WebContents,
  open: OpenDocument,
  host = new ServiceSession(demoConfig(undefined, 1200), open),
) {
  let disposed = false;
  contents.ipc.handle('catalog:service', async (event, request: unknown, ...extra: unknown[]) => {
    if (
      disposed ||
      event.sender !== contents ||
      event.senderFrame !== contents.mainFrame ||
      extra.length ||
      !command(request)
    )
      throw new Error('Invalid service request');
    const view = await host.dispatch(request);
    if (disposed) throw new Error('Catalog closed');
    return view;
  });
  return () => {
    disposed = true;
    host.dispose();
  };
}
