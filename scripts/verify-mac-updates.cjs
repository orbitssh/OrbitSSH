const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { load } = require('js-yaml');

async function verify(dir, version) {
  const metadata = load(fs.readFileSync(path.join(dir, 'latest-mac.yml'), 'utf8'));
  if (metadata?.version !== version || !Array.isArray(metadata.files)) {
    throw new Error('Invalid OrbitSSH macOS update version or file list');
  }
  const required = new Set(['arm64', 'x64'].map(arch => 'OrbitSSH-' + version + '-mac-' + arch + '.zip'));
  const seen = new Set();
  for (const entry of metadata.files) {
    const name = entry.url;
    if (!['x64', 'arm64'].some(arch => ['zip', 'dmg'].some(ext =>
      name === 'OrbitSSH-' + version + '-mac-' + arch + '.' + ext)) || seen.has(name)) {
      throw new Error('Unexpected or duplicate macOS update entry');
    }
    seen.add(name);
    const file = path.join(dir, name);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || !stat.size || stat.size !== entry.size) throw new Error('Incorrect file size for ' + name);
    const hash = createHash('sha512');
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    if (hash.digest('base64') !== entry.sha512) throw new Error('Incorrect digest for ' + name);
    required.delete(name);
  }
  if (required.size) throw new Error('Missing update archive: ' + [...required].join(', '));
}
if (require.main === module) {
  verify('release', require('../package.json').version).catch(err => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
module.exports = { verify };
