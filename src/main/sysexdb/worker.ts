import { SyntheticCatalog, type Reply, type Request } from './catalog';

const host = new SyntheticCatalog();
self.onmessage = async ({ data }: MessageEvent<Request>) => {
  const { serial, command } = data;
  try {
    const view = await host.dispatch(command);
    self.postMessage({ serial, view } satisfies Reply);
  } catch {
    // Surface a generic failure. Never relay exception details or binary data.
    self.postMessage({ serial, view: null } satisfies Reply);
  }
};
