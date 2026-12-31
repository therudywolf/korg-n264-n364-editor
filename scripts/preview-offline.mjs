// Avoid Electron's auto-installer. Only run an existing local binary and built files.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const marker = 'node_modules/electron/path.txt';
const flags = process.argv.slice(2);
const mock = flags.length === 1 && flags[0] === '--sysexdb-mock';
if (flags.length && !mock) throw new Error('Expected only --sysexdb-mock or no arguments');
const executable = existsSync(marker)
  ? join('node_modules/electron/dist', readFileSync(marker, 'utf8').trim())
  : null;
if (!executable || !existsSync(executable)) {
  console.error(
    'Local Electron runtime missing. Run npm run setup:electron while online, or open out/catalog/index.html.',
  );
  process.exitCode = 1;
} else if (
  [
    'main/index.js',
    'preload/index.js',
    'preload/catalog.js',
    'preload/document.js',
    'renderer/index.html',
    'catalog/index.html',
    ...(mock ? ['service/index.html', 'preload/service.js'] : []),
  ].some((file) => !existsSync(join('out', file)))
) {
  console.error('Run npm run build first.');
  process.exitCode = 1;
} else {
  const child = spawn(executable, ['.', '--no-midi', ...flags], { stdio: 'inherit' });
  child.once('exit', (code) => {
    process.exitCode = code ?? 1;
  });
}
