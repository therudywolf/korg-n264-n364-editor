// Make notices readable outside app.asar. Never execute the optional MIDI addon here.
import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const read = (file) => readFile(file, 'utf8');
const { packages } = JSON.parse(await read('package-lock.json'));
const project = JSON.parse(await read('package.json'));
const bundled = new Set(['node_modules/react', 'node_modules/react-dom', 'node_modules/scheduler']);
const midi = 'node_modules/@julusian/midi';
const licenses = [];
const included = new Set();
assert.equal(project.license, 'PolyForm-Noncommercial-1.0.0');
assert.equal(packages[''].license, project.license);
assert.match(await read('NOTICE'), /^Required Notice: Copyright /m);
assert.match(await read('LICENSE'), /^# PolyForm Noncommercial License 1\.0\.0/m);

for (const [dir, entry] of Object.entries(packages)) {
  // React and scheduler are bundled by Vite despite being development dependencies.
  if (!dir || (entry.dev && !bundled.has(dir))) continue;
  assert.match(dir, /^node_modules\/(?:[\w@.-]+\/)*[\w.-]+$/);
  assert(!dir.split('/').includes('..'));
  let files;
  try {
    files = await readdir(dir);
  } catch (error) {
    if (error.code === 'ENOENT' && entry.optional && !bundled.has(dir)) continue;
    throw error;
  }
  const pkg = JSON.parse(await read(join(dir, 'package.json')));
  assert.equal(pkg.version, entry.version, 'Install the locked version of ' + dir);
  const notices = files
    .filter((file) => /^(?:licen[cs]e|notice|copying)(?:[-.]|$)/i.test(file))
    .sort();
  assert(
    notices.some((file) => /^(?:licen[cs]e|copying)/i.test(file)),
    'Missing license in ' + dir,
  );
  for (const file of notices) {
    const body = await read(join(dir, file));
    assert(body.trim().length > 0);
    licenses.push(pkg.name + ' ' + pkg.version + ' / ' + file + '\n\n' + body.trim());
  }
  included.add(dir);
  if (dir === midi) {
    const header = await read(join(dir, 'vendor/rtmidi/RtMidi.h'));
    const match = header.match(
      /Copyright \(c\) [^\r\n]*Gary P\. Scavone[\s\S]*?OTHER DEALINGS IN THE SOFTWARE\./,
    );
    assert(match && match[0].includes('Permission is hereby granted'), 'Review the RtMidi notice');
    licenses.push('RtMidi / bundled with ' + pkg.name + '\n\n' + match[0]);
  }
}
for (const name of bundled) assert(included.has(name));
const dest = 'out/licenses';
await mkdir(dest, { recursive: true });
for (const file of ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md']) {
  await copyFile(file, join(dest, file));
}
await writeFile(
  join(dest, 'DEPENDENCIES.txt'),
  licenses.join('\n\n' + '-'.repeat(72) + '\n\n') + '\n',
);
console.log('Desktop notices · project files and ' + licenses.length + ' component notices');
