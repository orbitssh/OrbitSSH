const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { verify } = require('./verify-mac-updates.cjs');

test('macOS manifest matches archives by version, platform, size and digest', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-update-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const version = '1.2.3';
  const files = ['arm64', 'x64'].map(arch => {
    const url = 'OrbitSSH-' + version + '-mac-' + arch + '.zip';
    fs.writeFileSync(path.join(dir, url), arch);
    return { url, size: arch.length, sha512: createHash('sha512').update(arch).digest('base64') };
  });
  const save = rows => fs.writeFileSync(path.join(dir, 'latest-mac.yml'), JSON.stringify({ version, files: rows }));
  save(files);
  await verify(dir, version);
  await assert.rejects(verify(dir, '1.2.4'), /version/);
  save(files.slice(1));
  await assert.rejects(verify(dir, version), /Missing/);
  save([...files, { url: '../unexpected' }]);
  await assert.rejects(verify(dir, version), /Unexpected/);
  save(files);
  fs.writeFileSync(path.join(dir, files[1].url), 'bad');
  await assert.rejects(verify(dir, version), /digest/);
});
