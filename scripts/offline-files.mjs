import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

assert.equal(process.platform, 'win32', 'The portable build requires Windows');
assert.equal(process.arch, 'x64', 'The portable build requires x64 Node.js');

export const project = JSON.parse(await readFile('package.json', 'utf8'));
export const runtime = path.resolve('node_modules/electron/dist');
const version = await readFile(path.join(runtime, 'version'), 'utf8').catch((error) => {
  if (error.code === 'ENOENT') {
    throw new Error('Missing local Electron runtime. Run npm run setup:electron while online.');
  }
  throw error;
});
export const electronVersion = version.trim();
export const exeName = 'N364 Offline.exe';
export const product = 'N364 Offline';
export const release = path.resolve(
  'dist',
  `Korg-N264-N364-Editor-${project.version}-offline-win-x64`,
);
export const appDir = 'resources/app';
export const manifest = 'SHA256SUMS.txt';
export const noticePath = 'licenses/THIRD_PARTY_NOTICES.md';

// The source summary is at the repository root. In the portable folder the
// project texts are one level below the summary. Leave all other links alone.
export function portableNotices(markdown) {
  for (const name of ['LICENSE', 'NOTICE']) {
    const link = `[${name}](${name})`;
    assert.equal(markdown.split(link).length, 2, 'Expected one source link for ' + name);
    markdown = markdown.replace(link, `[${name}](project/${name})`);
  }
  return markdown;
}

// Pinned Windows x64 Electron distribution plus third-party licence texts.
// The application and its documentation are validated separately.
export function checkRuntimeInventory(hashes) {
  const rows = hashes
    .trimEnd()
    .split('\n')
    .filter((line) => {
      const name = line.slice(66);
      return name !== 'README.txt' && name !== noticePath && !name.startsWith(appDir + '/');
    });
  assert.equal(rows.length, 77);
  assert.equal(
    createHash('sha256')
      .update(rows.join('\n') + '\n')
      .digest('hex'),
    '67e682827f7f56e636808d85118465db3e0806f896d3967c881c3f06b4e6b3e7',
    'The pinned Electron runtime or licenses changed',
  );
}

const versions = JSON.parse(await readFile('package-lock.json', 'utf8')).packages;
assert.equal(
  electronVersion,
  versions['node_modules/electron'].version,
  'Use the locked local Electron runtime',
);

export async function distributionFiles() {
  // Do not copy the default app, additional binaries, npm packages or development profiles.
  const shipped = [
    'LICENSE',
    'LICENSES.chromium.html',
    'version',
    'resources.pak',
    'chrome_100_percent.pak',
    'chrome_200_percent.pak',
    'icudtl.dat',
    'snapshot_blob.bin',
    'v8_context_snapshot.bin',
    'vk_swiftshader_icd.json',
    'd3dcompiler_47.dll',
    'dxcompiler.dll',
    'electron_wer.dll',
    'ffmpeg.dll',
    'vk_swiftshader.dll',
    'vulkan-1.dll',
  ];
  const locales = (await readdir(path.join(runtime, 'locales'))).filter((name) =>
    /^[a-zA-Z0-9-]+\.pak$/.test(name),
  );
  for (const locale of ['en-US.pak', 'ru.pak']) assert(locales.includes(locale));
  const files = new Map([
    [exeName, path.join(runtime, 'electron.exe')],
    ['README.txt', 'docs/OFFLINE.txt'],
    ['licenses/project/LICENSE', 'LICENSE'],
    ['licenses/project/NOTICE', 'NOTICE'],
    [noticePath, 'THIRD_PARTY_NOTICES.md'],
  ]);
  for (const rel of [...shipped, ...locales.map((name) => 'locales/' + name)])
    files.set(rel, path.join(runtime, rel));
  for (const name of ['react', 'react-dom', 'scheduler']) {
    const mod = 'node_modules/' + name;
    assert.equal(
      JSON.parse(await readFile(mod + '/package.json', 'utf8')).version,
      versions[mod].version,
    );
    files.set('licenses/' + name + '/LICENSE', mod + '/LICENSE');
  }
  return files;
}

export async function sha256(file) {
  const hash = createHash('sha256');
  for await (const part of createReadStream(file)) hash.update(part);
  return hash.digest('hex');
}

export async function contents(folder) {
  const files = [];
  for (const rel of await readdir(folder, { recursive: true })) {
    const info = await lstat(path.join(folder, rel));
    assert(!info.isSymbolicLink(), 'Unexpected link in release');
    if (!info.isDirectory()) {
      assert(info.isFile());
      files.push(rel.replaceAll('\\', '/'));
    }
  }
  return files.sort();
}

export async function checkApp(folder) {
  const expected = [
    'main/index.js',
    'preload/catalog.js',
    'preload/document.js',
    'preload/index.js',
    'preload/service.js',
    'service/index.html',
    'catalog/index.html',
    'renderer/index.html',
  ];
  const read = (rel) => readFile(path.join(folder, rel), 'utf8');
  const html = await read('renderer/index.html');
  for (const ext of ['js', 'css']) {
    const assets = [...html.matchAll(/"\.\/(assets\/index-[A-Za-z0-9_-]+\.(js|css))"/g)].filter(
      (m) => m[2] === ext,
    );
    assert.equal(assets.length, 1, 'Expected a single ' + ext + ' asset');
    expected.push('renderer/' + assets[0][1]);
  }
  assert.deepEqual(await contents(folder), expected.sort());
  const main = await read('main/index.js');
  assert.match(main, /disable-background-networking/);
  assert.match(main, /const service = null;/, 'The release must unconditionally select file mode');
  assert.doesNotMatch(main, /@julusian|new MidiService|\.openExternal\(/);
  assert.match(await read('catalog/index.html'), /connect-src 'none'/);
  assert.match(main, /--sysexdb-mock/);
  assert.match(main, /catalog:openServiceMock/);
  const service = await read('service/index.html');
  assert.match(service, /worker-src 'none'; connect-src 'none'/);
  assert.doesNotMatch(
    service + (await read('preload/service.js')),
    /access_token|refresh_token|device_code|local-synthetic-client/,
  );
  return expected;
}

export async function sums(folder, names) {
  const lines = [];
  for (const name of names) lines.push((await sha256(path.join(folder, name))) + '  ' + name);
  return lines.join('\n') + '\n';
}

export async function verifyRelease(folder = release) {
  assert((await lstat(folder)).isDirectory());
  const files = await distributionFiles();
  const pin = await sha256(path.join(folder, manifest));
  const assets = await checkApp(path.join(folder, appDir, 'out'));
  const names = [
    ...files.keys(),
    appDir + '/package.json',
    ...assets.map((rel) => appDir + '/out/' + rel),
  ].sort();
  assert.deepEqual(await contents(folder), [...names, manifest].sort());
  const hashes = await sums(folder, names);
  checkRuntimeInventory(hashes);
  assert.equal(
    hashes,
    await readFile(path.join(folder, manifest), 'utf8'),
    'Package content changed',
  );
  const app = JSON.parse(await readFile(path.join(folder, appDir, 'package.json'), 'utf8'));
  assert.equal(app.offline, true);
  assert.equal(app.license, project.license);
  assert.equal(app.private, true);
  assert.equal(app.name, project.name + '-offline');
  assert.equal(app.main, 'out/main/index.js');
  assert.equal(app.version, project.version);
  assert.equal(app.productName, product);
  for (const [rel, source] of files) {
    if (rel === noticePath) {
      const notice = path.join(folder, rel);
      const markdown = await readFile(notice, 'utf8');
      assert.equal(markdown, portableNotices(await readFile(source, 'utf8')));
      for (const name of ['LICENSE', 'NOTICE']) {
        const target = 'project/' + name;
        assert(markdown.includes(`[${name}](${target})`));
        assert.equal(await sha256(path.resolve(path.dirname(notice), target)), await sha256(name));
      }
      continue;
    }
    assert(
      hashes.includes((await sha256(source)) + '  ' + rel + '\n'),
      'Local distribution mismatch: ' + rel,
    );
  }
  console.log('SHA256SUMS.txt SHA-256 ' + pin);
  console.log(
    'Verified ' +
      names.length +
      ' files · Electron ' +
      electronVersion +
      ' · license texts · no native MIDI',
  );
}
