// Exercise both tar call patterns after the build-only dependency overrides.
// No compiler, native addon, network, or Electron process is involved.
import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { finished } from 'node:stream/promises';

const local = createRequire(import.meta.url);
const builder = createRequire(local.resolve('app-builder-lib'));
const rebuild = createRequire(local.resolve('@electron/rebuild'));
const gyp = createRequire(rebuild.resolve('node-gyp'));
const target = local('electron/package.json').version;

// Match the worker's entry point without running its commands.
const cli = rebuild('node-gyp')();
cli.parseArgv(['node', 'node-gyp', 'rebuild', '--target=' + target, '--arch=' + process.arch]);
assert.equal(cli.todo[0].name, 'rebuild');
assert.equal(typeof cli.commands.rebuild, 'function');
assert.equal(cli.opts.target, target);

const parent = resolve(tmpdir());
const root = await mkdtemp(join(parent, 'korg-toolchain-'));
assert.equal(dirname(root), parent);
const archive = join(root, 'test.tgz');
const names = ['LICENSE', 'NOTICE'];
try {
  await builder('tar').create({ file: archive, gzip: true, prefix: 'demo', portable: true }, names);
  for (const mode of ['file', 'stream']) {
    const cwd = join(root, mode);
    await mkdir(cwd);
    const options = { cwd, strip: 1 };
    if (mode === 'file') {
      await builder('tar').extract({ ...options, file: archive });
    } else {
      const source = createReadStream(archive);
      try {
        const input = source.iterator({ destroyOnReturn: false });
        await gyp('tar').extract({ ...options, input });
        await finished(source.resume());
      } finally {
        source.destroy();
      }
    }
    for (const name of names) {
      assert.deepEqual(await readFile(join(cwd, name)), await readFile(name));
    }
  }
  console.log('Build tools OK: node-gyp arguments, archive file and stream round trips.');
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
