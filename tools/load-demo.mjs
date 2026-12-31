// The two visual checks use the same local, seeded generator. No capture file is required.
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

export async function makeDemoFrame() {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./demo-dump.ts', import.meta.url))],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'error',
  });
  const source = Buffer.from(bundle.outputFiles[0].contents).toString('base64');
  const { buildDemoDump } = await import('data:text/javascript;base64,' + source);
  return buildDemoDump();
}
