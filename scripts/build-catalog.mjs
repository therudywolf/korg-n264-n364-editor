// The standalone catalog and the editor's opt-in mock share a self-contained HTML format.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const settings = {
  bundle: true,
  write: false,
  minify: true,
  platform: 'browser',
  format: 'iife',
  charset: 'utf8',
  target: 'es2022',
  legalComments: 'none',
  metafile: true,
  define: { 'process.env.NODE_ENV': '"production"' },
};
const worker = await build({ ...settings, entryPoints: ['src/main/sysexdb/worker.ts'] });
const ui = await build({
  ...settings,
  entryPoints: ['src/renderer/sysexdb/App.tsx'],
  jsx: 'automatic',
  define: { ...settings.define, __CATALOG_WORKER__: JSON.stringify(worker.outputFiles[0].text) },
});
const service = await build({
  ...settings,
  entryPoints: ['src/renderer/sysexdb/Service.tsx'],
  jsx: 'automatic',
});
for (const bundle of [worker, ui, service]) {
  const unexpected = Object.keys(bundle.metafile.inputs).filter((name) =>
    /(^|\/)(midi|electron|preload|@julusian)(\/|$)|^src\/(renderer|main)\/(?!sysexdb\/)|patchGen\.ts$/.test(
      name,
    ),
  );
  if (unexpected.length) throw new Error('Forbidden dependencies: ' + unexpected.join(', '));
}
const read = (file) => readFile(file, 'utf8');
const digest = (text) => "'sha256-" + createHash('sha256').update(text).digest('base64') + "'";
const notices = await Promise.all(
  [
    'NOTICE',
    'LICENSE',
    'node_modules/react/LICENSE',
    'node_modules/react-dom/LICENSE',
    'node_modules/scheduler/LICENSE',
  ].map(read),
);
for (const [name, bundle, title] of [
  ['catalog', ui, 'Автономный каталог N-Series'],
  ['service', service, 'Тестовый каталог N-Series'],
]) {
  const scripts = bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  const styles = (await read('src/renderer/sysexdb/' + name + '.css')).replace(/\r\n/g, '\n');
  if (
    name === 'service' &&
    (Object.keys(bundle.metafile.inputs).some((path) => path.startsWith('src/main/')) ||
      /device_code|refresh_token|access_token|local-synthetic-client/.test(scripts))
  )
    throw new Error('Main-process code in the service UI');
  const workerPolicy = name === 'catalog' ? 'blob:' : "'none'";
  const html = `<!doctype html>
<html lang="ru"><head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${digest(scripts)}; style-src ${digest(styles)}; worker-src ${workerPolicy}; connect-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'">
<meta name="color-scheme" content="dark">
<title>SysexDB · ${title}</title>
<style>${styles}</style></head>
<body><div id="root"></div><noscript>Для локального каталога нужен JavaScript.</noscript>
<script>${scripts}</script>
<!--
${notices.join('\n').replaceAll('-->', '-- >')}
-->
</body></html>`;
  const dir = 'out/' + name;
  await mkdir(dir, { recursive: true });
  await writeFile(dir + '/index.html', html);
  console.log(dir + '/index.html · ' + Buffer.byteLength(html) + ' bytes · offline');
}
