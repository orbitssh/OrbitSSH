import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getReleaseUrl } from '../config/releaseUrls';
import { checkForUpdates } from './updateService';

test('looks up OrbitSSH releases and keeps release links on the configured repository', async (context) => {
  const fetchMock = context.mock.method(globalThis, 'fetch', async (
    _url: RequestInfo | URL,
    _options?: RequestInit,
  ) => Response.json({
    tag_name: '0.0.4',
    name: 'OrbitSSH 0.0.4',
    html_url: 'https://github.com/binaricat/Netcatty/releases/tag/0.0.4',
    assets: [{
      name: 'OrbitSSH-0.0.4-mac-arm64.dmg',
      browser_download_url: 'https://github.com/binaricat/Netcatty/releases/download/0.0.4/wrong.dmg',
      size: 123,
    }],
  }));

  const result = await checkForUpdates('0.0.3');

  assert.equal(fetchMock.mock.callCount(), 1);
  const [url, options] = fetchMock.mock.calls[0].arguments;
  assert.equal(url, 'https://api.github.com/repos/orbitssh/OrbitSSH/releases/latest');
  assert.equal(options?.redirect, 'error');
  assert.equal(result.hasUpdate, true);
  assert.equal(result.latestRelease?.htmlUrl, 'https://github.com/orbitssh/OrbitSSH/releases/tag/0.0.4');
  assert.equal(result.latestRelease?.assets[0].browserDownloadUrl,
    'https://github.com/orbitssh/OrbitSSH/releases/download/0.0.4/OrbitSSH-0.0.4-mac-arm64.dmg');
  assert.equal(getReleaseUrl(), 'https://github.com/orbitssh/OrbitSSH/releases');
  assert.equal(getReleaseUrl('v0.0.4'), 'https://github.com/orbitssh/OrbitSSH/releases/tag/v0.0.4');
});

test('an empty GitHub Releases feed does not report an available update', async (context) => {
  const fetchMock = context.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));

  const result = await checkForUpdates('0.0.3');

  assert.equal(fetchMock.mock.callCount(), 1);
  assert.equal(result.hasUpdate, false);
  assert.equal(result.latestRelease, null);
});
