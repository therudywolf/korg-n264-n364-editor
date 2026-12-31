// Local, unpacked Windows build. No installer, native rebuild, signing or downloads.
import assert from 'node:assert/strict';
import { constants, existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'electron-vite';
import {
  appDir,
  checkApp,
  checkRuntimeInventory,
  contents,
  distributionFiles,
  manifest,
  noticePath,
  portableNotices,
  product,
  project,
  release,
  verifyRelease,
  sums,
} from './offline-files.mjs';

const parent = path.dirname(release);
if (existsSync(release)) throw new Error('Refusing to replace an existing release: ' + release);
const files = await distributionFiles();
await mkdir(parent, { recursive: true });
assert(!(await lstat(parent)).isSymbolicLink());
const stage = await mkdtemp(path.join(parent, '.offline-stage-'));
const app = path.join(stage, appDir);
const out = path.join(app, 'out');
let publishedLocally = false;
try {
  await import('./build-catalog.mjs');
  await build({
    mode: 'offline',
    define: { __N364_OFFLINE_PACKAGE__: 'true' },
    build: { outDir: out, emptyOutDir: false },
  });
  for (const name of ['catalog', 'service']) {
    await mkdir(path.join(out, name), { recursive: true });
    await copyFile(
      path.join('out', name, 'index.html'),
      path.join(out, name, 'index.html'),
      constants.COPYFILE_EXCL,
    );
  }
  await checkApp(out);
  const pkg = {
    name: project.name + '-offline',
    productName: product,
    version: project.version,
    offline: true,
    author: project.author,
    license: project.license,
    main: 'out/main/index.js',
    private: true,
  };
  await writeFile(path.join(app, 'package.json'), JSON.stringify(pkg, null, 2) + '\n', {
    flag: 'wx',
  });
  for (const [rel, source] of files) {
    assert((await lstat(source)).isFile(), 'Missing local package file: ' + source);
    const dest = path.join(stage, rel);
    await mkdir(path.dirname(dest), { recursive: true });
    if (rel === noticePath) {
      await writeFile(dest, portableNotices(await readFile(source, 'utf8')), { flag: 'wx' });
    } else {
      await copyFile(source, dest, constants.COPYFILE_EXCL);
    }
  }
  const hashes = await sums(stage, await contents(stage));
  checkRuntimeInventory(hashes);
  await writeFile(path.join(stage, manifest), hashes, { flag: 'wx' });
  await verifyRelease(stage);
  assert(!existsSync(release), 'Destination appeared during packaging');
  await rename(stage, release);
  publishedLocally = true;
  console.log('Offline folder ready: ' + release);
} finally {
  if (
    !publishedLocally &&
    path.dirname(stage) === parent &&
    path.basename(stage).startsWith('.offline-stage-')
  ) {
    await rm(stage, { recursive: true, force: true, maxRetries: 3 });
  }
}
