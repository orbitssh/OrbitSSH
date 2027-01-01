import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';

test('Orbit account supports both sidebar widths, login, account menu, expiry and settings', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    pretendToBeVisual: true,
    url: 'http://localhost',
  });
  const previous = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  for (const key of [
    'window',
    'document',
    'navigator',
    'localStorage',
    'HTMLElement',
    'HTMLButtonElement',
    'HTMLInputElement',
    'Element',
    'SVGElement',
    'Node',
    'NodeFilter',
    'MutationObserver',
    'StorageEvent',
    'CustomEvent',
    'Event',
    'KeyboardEvent',
    'MouseEvent',
    'DOMRect',
    'ResizeObserver',
  ]) {
    if (key === 'ResizeObserver') {
      install(key, class { observe() {} unobserve() {} disconnect() {} });
    } else {
      install(key, key === 'window' ? dom.window : dom.window[key as keyof typeof dom.window]);
    }
  }
  install('PointerEvent', dom.window.MouseEvent);
  install('getComputedStyle', dom.window.getComputedStyle.bind(dom.window));
  install('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0));
  install('cancelAnimationFrame', (id: number) => clearTimeout(id));
  install('IS_REACT_ACT_ENVIRONMENT', true);

  const { default: React, act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { I18nProvider } = await import('../../application/i18n/I18nProvider');
  const { TooltipProvider } = await import('../ui/tooltip');
  const { OrbitAccountButton } = await import('./OrbitAccountButton');
  const root = createRoot(document.getElementById('root')!);
  const connection = { provider: 'webdav', status: 'connected', account: { id: 'test', email: 'test@example.invalid' } } as const;
  const render = async (collapsed?: boolean, connected = false, expired = false) => {
    await act(async () => root.render(
      <I18nProvider locale="en">
        <TooltipProvider>
          <OrbitAccountButton key={String(collapsed) + connected + expired} sidebarCollapsed={collapsed}
            connection={connected ? connection : undefined} expired={expired} />
        </TooltipProvider>
      </I18nProvider>,
    ));
    const button = document.querySelector<HTMLButtonElement>('[data-orbit-account], [data-orbit-login]')!;
    assert.ok(button.querySelector('svg'));
    return button;
  };
  const assertTooltip = async (button: HTMLButtonElement, expected: boolean) => {
    await act(async () => button.focus());
    assert.equal(document.querySelector('[role="tooltip"]')?.textContent, expected ? button.getAttribute('aria-label') : undefined);
    await act(async () => button.blur());
  };
  try {
    for (const collapsed of [false, true]) {
      const login = await render(collapsed);
      assert.equal(login.getAttribute('aria-label'), 'Sign in to Orbit Cloud');
      assert.equal(login.textContent, collapsed ? '' : 'Sign in to Orbit Cloud');
      assert.equal(login.getAttribute('data-state'), collapsed ? 'closed' : null);
      await assertTooltip(login, collapsed);
      await act(async () => login.click());
      assert.ok(document.getElementById('orbit-cloud-email'));
      const account = await render(collapsed, true);
      assert.equal(account.getAttribute('aria-label'), connection.account.email);
      assert.equal(account.textContent, collapsed ? '' : connection.account.email);
      await assertTooltip(account, true);
      await act(async () => account.click());
      assert.ok(document.querySelector('[role="dialog"]')?.textContent?.includes('Sign out'));
      assert.ok(document.querySelector('[role="dialog"]')?.textContent?.includes('Invite friends'));
    }
    await assertTooltip(await render(false, true, true), false);
    const expired = await render(true, true, true);
    await assertTooltip(expired, true);
    await act(async () => expired.click());
    assert.equal((document.getElementById('orbit-cloud-email') as HTMLInputElement).value, connection.account.email);
    const settings = await render();
    assert.equal(settings.textContent, 'Sign in to Orbit Cloud');
    await assertTooltip(settings, false);
    await act(async () => settings.click());
    assert.ok(document.getElementById('orbit-cloud-email'));
    const dialog = document.querySelector('[role="dialog"]');
    assert.match(dialog?.textContent ?? '', /Orbit Cloud backups and team spaces/);
    assert.match(dialog?.textContent ?? '', /save personal hosts or connect over SSH and SFTP/);
  } finally {
    await act(async () => root.unmount());
    // Radix restores focus on the next task after unmount.
    await new Promise(resolve => setTimeout(resolve, 0));
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
