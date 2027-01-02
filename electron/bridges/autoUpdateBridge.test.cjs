const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const updates = require('./desktopUpdates.cjs');
const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
const bytes = Buffer.from('sample installer');
const hash = crypto.createHash('sha256').update(bytes).digest('hex');
function release(version) {
  const channel = version.includes('-') ? 'beta' : 'stable';
  const payload = JSON.stringify({ version, channel, notes: 'Changes', publishedAt: '2027-01-01T00:00:00Z',
    assets: Object.values(updates.targets).map(s => ({ name: 'OrbitSSH-' + version + '-' + s, size: bytes.length, sha256: hash })) });
  return { payload, signature: crypto.sign(null, Buffer.from(payload), privateKey).toString('base64'), rollout: 100, paused: false };
}

test('stable skips beta, beta sees stable, SemVer handles numeric beta and same-version graduation', () => {
  const feed = { schema: 1, beta: release('1.1.0-beta.10'), stable: release('1.0.0') };
  const pick = (v, bucket = 0) => updates.selectUpdate(feed, v, bucket, 'win32-x64', publicKey)?.version;
  assert.equal(pick('1.0.0'), undefined);
  assert.equal(pick('1.1.0-beta.9'), '1.1.0-beta.10');
  assert.equal(pick('1.1.0-beta.11'), undefined);
  feed.beta.rollout = 12;
  assert.equal(pick('1.1.0-beta.9', 12), undefined);
  assert.equal(pick('1.1.0-beta.9', 11), '1.1.0-beta.10');
  feed.stable = release('1.1.0');
  assert.equal(pick('1.1.0-beta.10'), '1.1.0');
  feed.stable.paused = true;
  assert.equal(pick('1.1.0-beta.10'), undefined);
  feed.beta.payload += ' ';
  assert.throws(() => pick('1.0.0-beta.1'), /signature/);
});

for (const [target, suffix] of Object.entries(updates.targets)) {
  test(target + ' verifies before opening, detects changes and respects a pause', async t => {
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'orbit-test-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const feed = { schema: 1, beta: release('1.0.0-beta.2') };
    let data = Buffer.alloc(bytes.length);
    const opened = [];
    const updater = updates.createUpdater({
      app: { getVersion: () => '1.0.0-beta.1', getPath: () => dir },
      net: { async fetch(url) {
        assert.equal(url, 'https://orbitssh.com/api/desktop-updates');
        return Response.json(feed);
      }, request({ url }) {
        assert.equal(url, 'https://github.com/orbitssh/OrbitSSH/releases/download/v1.0.0-beta.2/OrbitSSH-1.0.0-beta.2-' + suffix);
        const request = new EventEmitter();
        request.end = () => request.emit('redirect', 302, 'GET', 'https://release-assets.githubusercontent.com/test');
        request.followRedirect = () => request.emit('response', Object.assign(require('node:stream').Readable.from([data]), { statusCode: 200 }));
        return request;
      } },
      shell: { openPath: file => { opened.push(file); return ''; } },
    }, publicKey, target);
    await updater.checkForUpdates();
    await assert.rejects(updater.downloadUpdate(), /SHA-256/);
    await assert.rejects(updater.openInstaller(), /verified/);
    data = bytes;
    await updater.downloadUpdate();
    feed.beta.paused = true;
    await assert.rejects(updater.openInstaller(), /paused/);
    feed.beta.paused = false;
    await updater.checkForUpdates();
    await updater.downloadUpdate();
    await updater.openInstaller();
    assert.equal(opened.length, 1);
    fs.writeFileSync(opened[0], Buffer.alloc(bytes.length));
    await assert.rejects(updater.openInstaller(), /SHA-256/);
    assert.equal(opened.length, 1);
  });
}
async function withLinuxPackageEnvironment({ packageType, appImage }, fn) {
  const packageDir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "auto-update-test-"));
  const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");
  const resourcesPathDescriptor = Object.getOwnPropertyDescriptor(process, "resourcesPath");
  const previousAppImage = process.env.APPIMAGE;

  try {
    if (packageType) {
      fs.writeFileSync(path.join(packageDir, "package-type"), `${packageType}\n`, "utf8");
    }
    Object.defineProperty(process, "platform", { value: "linux", configurable: true });
    Object.defineProperty(process, "resourcesPath", { value: packageDir, configurable: true });
    if (appImage) {
      process.env.APPIMAGE = path.join(packageDir, "Netcatty.AppImage");
    } else {
      delete process.env.APPIMAGE;
    }
    return await fn();
  } finally {
    if (platformDescriptor) {
      Object.defineProperty(process, "platform", platformDescriptor);
    } else {
      delete process.platform;
    }
    if (resourcesPathDescriptor) {
      Object.defineProperty(process, "resourcesPath", resourcesPathDescriptor);
    } else {
      delete process.resourcesPath;
    }
    if (previousAppImage === undefined) {
      delete process.env.APPIMAGE;
    } else {
      process.env.APPIMAGE = previousAppImage;
    }
    fs.rmSync(packageDir, { recursive: true, force: true });
  }
}

/**
 * Minimal ipcMain stand-in that captures the handlers the bridge registers so a
 * test can invoke a single channel directly.
 */
function makeIpcMain() {
  const handlers = new Map();
  return {
    handle(channel, handler) {
      handlers.set(channel, handler);
    },
    on() {},
    invoke(channel, ...args) {
      const handler = handlers.get(channel);
      if (!handler) throw new Error(`No handler registered for ${channel}`);
      return handler({}, ...args);
    },
    has(channel) {
      return handlers.has(channel);
    },
  };
}

test('deb only, share progress, preserve unsaved editors in any window, report launcher errors', async t => {
  const bridge = require('./autoUpdateBridge.cjs');
  const fake = new EventEmitter();
  const notices = [];
  const wm = require('./windowManager.cjs');
  const dirty = require('./dirtyEditorGuard.cjs');
  t.mock.method(updates, 'createUpdater', () => fake);
  t.mock.method(wm, 'getDirtyEditorWindows', () => [1, 2].map(id => ({ webContents: { id } })));
  let modified = true;
  t.mock.method(dirty, 'queryDirtyEditors', async wc => modified && wc.id === 2);
  bridge.init({ electronModule: { app: { isPackaged: true, getVersion: () => '1.0.0-beta.1' },
    BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: { send: c => notices.push(c) } }] } } });
  const ipc = makeIpcMain();
  bridge.registerHandlers(ipc);
  for (const packageType of ['rpm', 'pacman', null]) {
    await withLinuxPackageEnvironment({ packageType }, async () => assert.equal(bridge.isAutoUpdateSupported(), false));
  }
  await withLinuxPackageEnvironment({ packageType: 'deb' }, async () => {
    fake.checkForUpdates = () => {
      const updateInfo = { version: '1.0.0', required: true };
      fake.emit('update-available', updateInfo);
      fake.emit('update-downloaded');
      return { updateInfo };
    };
    const invoke = name => ipc.invoke('netcatty:update:' + name);
    assert.equal((await invoke('check')).available, true);
    assert.equal((await invoke('getStatus')).status, 'ready');
    let opened = 0;
    fake.openInstaller = async () => { opened++; throw new Error('paused'); };
    await invoke('install');
    assert.equal(opened, 0);
    assert.ok(notices.includes('netcatty:update:needs-save'));
    modified = false;
    await invoke('install');
    assert.equal(opened, 1);
    assert.equal((await invoke('getStatus')).error, 'paused');
  });
});

test('never follows an unexpected redirect, including a spoofed host', async () => {
  const r = new EventEmitter();
  r.end = () => r.emit('redirect', 302, 'GET', 'https://release-assets.githubusercontent.com.example.org/file');
  r.abort = () => {};
  await assert.rejects(updates.installerRequest({ request: () => r }, 'https://github.com/'), /Unexpected installer redirect/);
});
