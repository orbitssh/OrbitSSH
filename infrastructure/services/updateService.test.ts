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

test('distinguishes a verified empty OrbitSSH Releases feed from being up to date', async (context) => {
  const urls: string[] = [];
  context.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    urls.push(url);
    assert.equal(options.redirect, 'error');
    return urls.length === 1 ? new Response(null, { status: 404 }) : Response.json([]);
  });

  assert.deepEqual(await checkForUpdates('0.0.9'), {
    hasUpdate: false,
    currentVersion: '0.0.9',
    latestRelease: null,
    noRelease: true,
  });
  assert.deepEqual(urls, [
    'https://api.github.com/repos/orbitssh/OrbitSSH/releases/latest',
    'https://api.github.com/repos/orbitssh/OrbitSSH/releases?per_page=100',
  ]);
});

test('does not disguise denied or inaccessible release checks as an empty feed', async (context) => {
  const fetchMock = context.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 403 }));
  const denied = await checkForUpdates('0.0.9');
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.equal(denied.error, 'GitHub API returned 403');
  assert.equal(denied.noRelease, undefined);

  fetchMock.mock.mockImplementation(async () => new Response(null, { status: 404 }));
  const inaccessible = await checkForUpdates('0.0.9');
  assert.equal(fetchMock.mock.callCount(), 3);
  assert.equal(inaccessible.error, 'GitHub API returned 404');
  assert.equal(inaccessible.noRelease, undefined);
});

test('reports genuinely current versions without a no-release or error flag', async (context) => {
  context.mock.method(globalThis, 'fetch', async () => Response.json({ tag_name: 'v0.0.9', assets: [] }));
  const current = await checkForUpdates('0.0.9');
  assert.equal(current.hasUpdate, false);
  assert.equal(current.latestRelease?.version, '0.0.9');
  assert.equal(current.error, undefined);
  assert.equal(current.noRelease, undefined);
});

test('recognizes pre-release-only feeds without ignoring contradictory or paginated results', async (context) => {
  const latestAndList = (releases: unknown, options?: ResponseInit) => async (url: string) =>
    url.endsWith('/latest') ? new Response(null, { status: 404 }) : Response.json(releases, options);
  const mock = context.mock.method(globalThis, 'fetch', latestAndList([{ prerelease: true }]));
  assert.equal((await checkForUpdates('0.0.9')).noRelease, true);
  mock.mock.mockImplementation(latestAndList([{ prerelease: false, draft: false }]));
  assert.ok((await checkForUpdates('0.0.9')).error);
  mock.mock.mockImplementation(latestAndList([{ prerelease: true }], { headers: { link: '<https://api.github.com/next>; rel="next"' } }));
  assert.ok((await checkForUpdates('0.0.9')).error);
});
