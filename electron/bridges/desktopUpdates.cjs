'use strict';

const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const semver = require('semver');

const FEED = 'https://orbitssh.com/api/desktop-updates';
const KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAXAbdU9WdYJ3fNuoCfbcADcZXxC6pi2PU6JKIIzSc4OY=
-----END PUBLIC KEY-----`;
const targets = {
  'darwin-arm64': 'mac-arm64.dmg', 'darwin-x64': 'mac-x64.dmg',
  'win32-x64': 'win-x64.exe', 'linux-x64': 'linux-amd64.deb', 'linux-arm64': 'linux-arm64.deb',
};

function validateRelease({ payload, signature }, channel, key = KEY) {
  if (typeof payload !== 'string' || Buffer.byteLength(payload) > 16384 ||
      typeof signature !== 'string' || !crypto.verify(null, Buffer.from(payload), key, Buffer.from(signature, 'base64'))) {
    throw new Error('Invalid OrbitSSH release signature');
  }
  const r = JSON.parse(payload);
  if (r.channel !== channel || !/^\d+\.\d+\.\d+(-beta\.\d+)?$/.test(r.version) ||
      semver.valid(r.version) !== r.version || channel !== (semver.prerelease(r.version) ? 'beta' : 'stable') ||
      !Array.isArray(r.assets) || r.assets.length !== 5 || typeof r.notes !== 'string' ||
      !Number.isFinite(Date.parse(r.publishedAt))) throw new Error('Invalid release manifest');
  for (const suffix of Object.values(targets)) {
    const name = 'OrbitSSH-' + r.version + '-' + suffix;
    const asset = r.assets.find(a => a.name === name);
    if (!asset || !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > 1073741824 ||
        !/^[a-f0-9]{64}$/.test(asset.sha256)) throw new Error('Invalid installer metadata');
  }
  return r;
}

function selectUpdate(feed, version, bucket, target, key) {
  if (feed?.schema !== 1 || !semver.valid(version)) throw new Error('Invalid update feed or app version');
  let selected = null;
  for (const channel of semver.prerelease(version) ? ['stable', 'beta'] : ['stable']) {
    const item = feed[channel];
    if (!item || item.paused !== false || !Number.isInteger(item.rollout) ||
        item.rollout > 100 || bucket >= item.rollout) continue;
    const r = validateRelease(item, channel, key);
    if (!semver.gt(r.version, selected?.version || version)) continue;
    const asset = r.assets.find(a => a.name.endsWith('-' + targets[target]));
    if (!asset) throw new Error('Unsupported installer format');
    selected = {
      version: r.version, releaseDate: r.publishedAt, releaseNotes: r.notes, required: item.required === true,
      asset, url: 'https://github.com/orbitssh/OrbitSSH/releases/download/v' + r.version + '/' + asset.name,
    };
  }
  return selected;
}

async function readFeed(fetch) {
  const response = await fetch(FEED, { redirect: 'error', cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(15000) });
  if (response.status !== 200) throw new Error('Update service HTTP ' + response.status);
  let bytes = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    if ((bytes += chunk.length) > 65536) throw new Error('Update feed too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}

async function verifyFile(file, asset) {
  const stat = await fsp.lstat(file);
  if (!stat.isFile() || stat.size !== asset.size) throw new Error('Unexpected installer size');
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  if (hash.digest('hex') !== asset.sha256) throw new Error('Installer SHA-256 verification failed');
}

// Electron net.fetch responses may have an empty URL even after a redirect.
// Check each redirect before following it, using Chromium's system proxy.
function installerRequest(net, url) {
  return new Promise((resolve, reject) => {
    const request = net.request({ url, credentials: 'omit', redirect: 'manual' });
    let redirects = 0;
    let stream;
    function fail(error) {
      clearTimeout(timer);
      if (stream) stream.destroy(error);
      else reject(error);
    }
    const timer = setTimeout(() => {
      fail(new Error('Installer download timed out'));
      request.abort();
    }, 1800000);
    timer.unref();
    request.on('error', fail);
    request.on('redirect', (_code, method, location) => {
      try {
        const next = new URL(location);
        if (++redirects > 4 || method !== 'GET' || next.username || next.password ||
            !['https://release-assets.githubusercontent.com', 'https://objects.githubusercontent.com'].includes(next.origin)) {
          throw new Error('Unexpected installer redirect');
        }
        request.followRedirect();
      } catch (e) {
        fail(e);
        request.abort();
      }
    });
    request.on('response', response => {
      if (response.statusCode !== 200) {
        fail(new Error('GitHub installer HTTP ' + response.statusCode));
        request.abort();
        return;
      }
      stream = response;
      response.once('end', () => clearTimeout(timer));
      response.once('close', () => clearTimeout(timer));
      response.once('error', () => clearTimeout(timer));
      resolve(response);
    });
    request.end();
  });
}

async function download(net, offer, file, progress) {
  const { asset, url } = offer;
  const tmp = file + '.' + crypto.randomUUID() + '.part';
  try {
    const handle = await fsp.open(tmp, 'wx', 0o600);
    try {
      let transferred = 0;
      let last = -1;
      const stream = await installerRequest(net, url);
      for await (const chunk of stream) {
        transferred += chunk.length;
        if (transferred > asset.size) throw new Error('Oversized installer');
        await handle.writeFile(chunk);
        const percent = Math.min(99, Math.floor(transferred * 100 / asset.size));
        if (percent > last) progress({ percent, transferred, total: asset.size });
        last = percent;
      }
    } finally { await handle.close(); }
    await verifyFile(tmp, asset);
    await fsp.rename(tmp, file);
  } finally { await fsp.rm(tmp, { force: true }); }
}

function createUpdater({ app, net, shell }, key = KEY, target = process.platform + '-' + process.arch) {
  const updater = new EventEmitter();
  const dir = path.join(app.getPath('userData'), 'desktop-updates');
  const fetch = net.fetch.bind(net);
  let offer, ready, pending;
  async function lookup() {
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    // Keep the rollout bucket local. No user/device identifiers are sent to the feed.
    const slot = path.join(dir, 'bucket');
    try { await fsp.writeFile(slot, String(crypto.randomInt(100)), { flag: 'wx', mode: 0o600 }); }
    catch (err) { if (err.code !== 'EEXIST') throw err; }
    const bucket = Number(await fsp.readFile(slot, 'utf8'));
    if (!Number.isInteger(bucket) || bucket < 0 || bucket > 99) throw new Error('Invalid rollout bucket');
    return selectUpdate(await readFeed(fetch), app.getVersion(), bucket, target, key);
  }
  async function confirm(current) {
    const fresh = await lookup();
    if (!current || fresh?.url !== current.url || fresh.asset.sha256 !== current.asset.sha256) {
      ready = offer = null;
      throw new Error('Release changed or paused. Check for updates again.');
    }
  }
  updater.checkForUpdates = async () => {
    if (pending) throw new Error('Download already running');
    ready = offer = null;
    offer = await lookup();
    if (!offer) {
      updater.emit('update-not-available');
      return null;
    }
    updater.emit('update-available', offer);
    if (updater.autoDownload) void updater.downloadUpdate().catch(err => updater.emit('error', err));
    return { updateInfo: offer };
  };
  updater.downloadUpdate = () => {
    if (pending) return pending;
    const current = offer;
    pending = (async () => {
      if (!current) throw new Error('Check for updates first');
      await confirm(current);
      const file = path.join(dir, current.asset.name);
      // Only clean files owned by this updater, including interrupted downloads.
      for (const name of await fsp.readdir(dir)) {
        if (name !== current.asset.name && /^OrbitSSH-[\w.-]+\.(dmg|deb|exe)(\.[a-f0-9-]+\.part)?$/.test(name)) {
          await fsp.rm(path.join(dir, name), { force: true }).catch(() => {});
        }
      }
      try { await verifyFile(file, current.asset); }
      catch {
        await fsp.rm(file, { force: true });
        await download(net, current, file, p => updater.emit('download-progress', p));
      }
      ready = file;
      updater.emit('update-downloaded');
    })().finally(() => { pending = null; });
    return pending;
  };
  updater.openInstaller = async () => {
    const current = offer;
    const file = ready;
    if (!file || !current || pending) throw new Error('No verified installer available');
    await confirm(current);
    await verifyFile(file, current.asset);
    const error = await shell.openPath(file);
    if (error) throw new Error(error);
  };
  return updater;
}

module.exports = { installerRequest, createUpdater, targets, validateRelease, selectUpdate, readFeed };
