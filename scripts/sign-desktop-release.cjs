// Offline release step. Input: GitHub release API JSON and SHA256SUMS.txt.
// Keep the signing key outside the repository and the web server.
const fs = require('node:fs');
const crypto = require('node:crypto');
const { targets, validateRelease } = require('../electron/bridges/desktopUpdates.cjs');
const { version } = require('../package.json');
const [input, checksums, keyFile] = process.argv.slice(2);
const release = JSON.parse(fs.readFileSync(input, 'utf8'));
const sums = fs.readFileSync(checksums, 'utf8');
const channel = version.includes('-beta.') ? 'beta' : 'stable';
if (release.tag_name !== 'v' + version || release.draft || release.prerelease !== (channel === 'beta')) {
  throw new Error('Unexpected tag or release state');
}
const assets = Object.values(targets).map(suffix => {
  const name = 'OrbitSSH-' + version + '-' + suffix;
  const asset = release.assets.find(a => a.name === name);
  const sha256 = asset?.digest?.split(':')[1];
  if (!sha256 || asset.digest !== 'sha256:' + sha256 || asset.state !== 'uploaded' ||
      asset.browser_download_url !== 'https://github.com/orbitssh/OrbitSSH/releases/download/v' + version + '/' + name ||
      !sums.split(/\r?\n/).includes(sha256 + '  ' + name)) throw new Error('Check failed for ' + name);
  return { name, size: asset.size, sha256 };
});
const notes = fs.readFileSync('.github/release-notes/v' + version + '.md', 'utf8').trim();
const payload = JSON.stringify({ version, channel, notes, publishedAt: release.published_at, assets });
const signature = crypto.sign(null, Buffer.from(payload), fs.readFileSync(keyFile)).toString('base64');
validateRelease({ payload, signature }, channel);
console.log(JSON.stringify({ payload, signature }));
