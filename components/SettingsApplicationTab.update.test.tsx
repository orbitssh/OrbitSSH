import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';

test('the About tab checks only OrbitSSH releases and distinguishes empty, failed and available results', async (context) => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true, url: 'http://localhost' });
  const previous = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent']) {
    install(key, key === 'window' ? dom.window : dom.window[key as keyof typeof dom.window]);
  }
  install('requestAnimationFrame', dom.window.requestAnimationFrame.bind(dom.window));
  install('cancelAnimationFrame', dom.window.cancelAnimationFrame.bind(dom.window));
  install('getComputedStyle', dom.window.getComputedStyle.bind(dom.window));
  install('localStorage', dom.window.localStorage);
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const { default: React, act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { I18nProvider } = await import('../application/i18n/I18nProvider');
  const { useUpdateCheck } = await import('../application/state/useUpdateCheck');
  const { default: SettingsApplicationTab } = await import('./SettingsApplicationTab');
  const { Tabs } = await import('./ui/tabs');
  const { toast } = await import('./ui/toast');
  const { STORAGE_KEY_UPDATE_LATEST_RELEASE, STORAGE_KEY_UPDATE_LAST_CHECK } = await import('../infrastructure/config/storageKeys');
  const root = createRoot(document.getElementById('root')!);
  const opened: string[] = [];
  Object.assign(dom.window, { netcatty: {
    async getAppInfo() { return { name: 'OrbitSSH', version: '0.0.9', platform: 'darwin' }; },
    async openExternal(url: string) { opened.push(url); },
    async checkForUpdate() { return { supported: false, available: false }; },
  } });
  const base = 'https://api.github.com/repos/orbitssh/OrbitSSH/releases';
  let response: 'empty' | 'failed' | 'newer' = 'empty';
  const urls: string[] = [];
  context.mock.method(globalThis, 'fetch', async (url: string) => {
    urls.push(url);
    assert.ok(url === base + '/latest' || url === base + '?per_page=100');
    if (response === 'empty') return url.endsWith('/latest') ? new Response(null, { status: 404 }) : Response.json([]);
    if (response === 'failed') return new Response(null, { status: 403 });
    return Response.json({ tag_name: 'v0.0.10', html_url: 'https://github.com/binaricat/Netcatty/releases/tag/v0.0.10', assets: [] });
  });
  const info = context.mock.method(toast, 'info', () => {});
  const error = context.mock.method(toast, 'error', () => {});
  const success = context.mock.method(toast, 'success', () => {});
  function Page() {
    const updates = useUpdateCheck({ checkOnStartup: false, autoUpdateEnabled: true });
    return <I18nProvider locale="en"><Tabs value="application"><SettingsApplicationTab {...updates} /></Tabs></I18nProvider>;
  }
  const button = (name: RegExp) => {
    const item = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((b) => name.test(b.textContent ?? ''));
    assert.ok(item, 'button matching ' + name);
    return item;
  };
  const check = () => act(async () => button(/check for updates/i).click());
  try {
    dom.window.localStorage.setItem(STORAGE_KEY_UPDATE_LAST_CHECK, String(Date.now()));
    dom.window.localStorage.setItem(STORAGE_KEY_UPDATE_LATEST_RELEASE, JSON.stringify({ tagName: 'v0.0.8', version: '0.0.8' }));
    await act(async () => root.render(<Page />));
    assert.equal(button(/check for updates/i).disabled, false);
    assert.deepEqual(urls, []);

    await check();
    assert.deepEqual(urls, [base + '/latest', base + '?per_page=100']);
    assert.match(String(info.mock.calls[0]?.arguments[0]), /no stable orbitssh release/i);
    assert.equal(dom.window.localStorage.getItem(STORAGE_KEY_UPDATE_LATEST_RELEASE), null);
    assert.equal(success.mock.callCount(), 0);
    assert.equal(error.mock.callCount(), 0);

    response = 'failed';
    await check();
    assert.match(String(error.mock.calls[0]?.arguments[0]), /failed to check/i);
    assert.equal(success.mock.callCount(), 0);

    response = 'newer';
    await check();
    assert.match(String(info.mock.calls[1]?.arguments[0]), /0\.0\.10/);
    await act(async () => button(/what's new/i).click());
    assert.deepEqual(opened, ['https://github.com/orbitssh/OrbitSSH/releases']);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
