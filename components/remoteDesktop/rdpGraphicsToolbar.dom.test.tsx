import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import React from 'react';
import { I18nProvider } from '../../application/i18n/I18nProvider';
import { createDomRenderer, dispatchDomEvent, installDomEnvironment, runWithAct } from '../test-support/renderReactDom';
import type { RdpCanvasViewProps } from './RdpCanvasView';
import type { Host } from '../../types';
import type { RemoteDesktopToolbarProps } from './RemoteDesktopToolbar';

test('RDP graphics preference can be selected in the normal and compact toolbars but never appears for VNC', async (t) => {
  const env = installDomEnvironment();
  const win = env.window;
  const target = globalThis as unknown as Record<string, unknown>;
  const previous = new Map<string, PropertyDescriptor | undefined>();
  let width = 1200;
  class Observer {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  for (const [key, value] of Object.entries({
    ResizeObserver: Observer, Element: win.Element, SVGElement: win.SVGElement, HTMLInputElement: win.HTMLInputElement,
    NodeFilter: win.NodeFilter, requestAnimationFrame: (cb: FrameRequestCallback) => win.setTimeout(() => cb(0), 0),
    cancelAnimationFrame: (id: number) => win.clearTimeout(id),
  })) {
    previous.set(key, Object.getOwnPropertyDescriptor(target, key));
    Object.defineProperty(target, key, { configurable: true, value });
  }
  Object.assign(win, { ResizeObserver: Observer });
  win.HTMLElement.prototype.getBoundingClientRect = () => new win.DOMRect(0, 0, width, 32);
  const renderer = await createDomRenderer(env.document);
  try {
    const [{ RemoteDesktopToolbar }, { TooltipProvider }] = await Promise.all([import('./RemoteDesktopToolbar'), import('../ui/tooltip')]);
    const selections: string[] = [];
    const noop = () => {};
    const base: RemoteDesktopToolbarProps = {
      protocol: 'rdp', hostLabel: 'test', status: 'connected', isFullscreen: false,
      keyboardGrabActive: false, onToggleKeyboardGrab: noop, onSendSpecialKey: noop, onTypeClipboard: noop,
      displayMode: 'dynamic', onChangeDisplayMode: noop, clipboardSyncEnabled: false, onToggleClipboardSync: noop,
      viewOnly: false, onToggleViewOnly: noop, quality: 'auto', onChangeQuality: noop,
      onScreenshotCopy: noop, onScreenshotSave: noop, onToggleFullscreen: noop, onReconnect: noop, onDisconnect: noop,
      onChangeGraphicsPreference: (v) => selections.push(v),
    };
    for (const [protocol, paneWidth] of [['rdp', 1200], ['rdp', 400], ['vnc', 1200]] as const) {
      width = paneWidth;
      await renderer.render(<I18nProvider locale="en"><TooltipProvider><RemoteDesktopToolbar key={protocol + width} {...base} protocol={protocol} /></TooltipProvider></I18nProvider>);
      const options = Array.from(env.document.querySelectorAll('button')).find(button => paneWidth > 500
        ? button.getAttribute('aria-label') === 'Quality & Input Options'
        : button.dataset.testid === 'remote-desktop-overflow-btn');
      assert.ok(options);
      await dispatchDomEvent(options, new win.MouseEvent('click', { bubbles: true }));
      const select = env.document.querySelector<HTMLSelectElement>('select[aria-label="RDP graphics"]');
      if (protocol === 'vnc') { assert.equal(select, null); continue; }
      assert.ok(select);
      assert.equal(select.value, 'clarity');
      assert.match(select.parentElement!.textContent!, /reconnects this session/i);
      select.value = 'accelerated';
      await dispatchDomEvent(select, new win.Event('change', { bubbles: true }));
    }
    assert.deepEqual(selections, ['accelerated', 'accelerated']);

    await t.test('real pane switches mode on a fresh bridge session, bounds retries and resets acceleration on manual reconnect', async () => {
      const starts: Array<{ sessionId: string; hostname: string; port: number; securityMode: string }> = [];
      const stops: string[] = [];
      const mounts: RdpCanvasViewProps[] = [];
      const fakeBridge = {
        start: async (opts: typeof starts[number]) => {
          starts.push(opts);
          return { sessionId: opts.sessionId, protocol: 'rdp', wsUrl: 'ws://127.0.0.1/rd?token=' + starts.length, port: opts.port };
        },
        stop: async (id: string) => { stops.push(id); return { success: true }; },
        setKeyboardGrab: async () => ({ success: true, active: false }),
        onStatus: () => () => {}, onCertVerify: () => () => {},
      };
      Object.defineProperty(win, 'netcatty', { configurable: true, value: { remoteDesktop: fakeBridge } });
      target.OrbitGraphicsTestCanvas = React.forwardRef(function TestCanvas(props: RdpCanvasViewProps, _ref) {
        const latest = React.useRef(props);
        latest.current = props;
        React.useEffect(() => {
          mounts.push(latest.current);
          latest.current.onConnected({ width: 3024, height: 1964, encrypted: true });
        }, [props.wsUrl]);
        return null;
      });
      const hooks = registerHooks({
        resolve(name, ctx, next) {
          if (name === './RdpCanvasView' && ctx.parentURL?.endsWith('/RemoteDesktopPane.tsx')) {
            return { url: 'data:text/javascript,export const RdpCanvasView=globalThis.OrbitGraphicsTestCanvas', shortCircuit: true };
          }
          return next(name, ctx);
        },
      });
      const host: Host = { id: 'rdp-fixture', hostname: 'rdp.example.invalid', port: 3389, label: 'RDP test',
        username: 'tester', password: 'fixture-only', os: 'windows', protocol: 'rdp', tags: [],
        rdpConfig: { securityMode: 'nla', clipboardSync: false } };
      const awaitMounts = async (n: number) => {
        for (let i = 0; mounts.length < n && i < 30; i++) await runWithAct(() => new Promise<void>(resolve => win.setTimeout(resolve, 5)));
        assert.equal(mounts.length, n);
      };
      try {
        const { RemoteDesktopPane } = await import('./RemoteDesktopPane');
        await renderer.render(<I18nProvider locale="en"><TooltipProvider><RemoteDesktopPane host={host} protocol="rdp" sessionId="fake" keys={[]} identities={[]} isVisible isFocused /></TooltipProvider></I18nProvider>);
        await awaitMounts(1);
        assert.equal(mounts[0].avcMode, 'standard');
        const options = Array.from(env.document.querySelectorAll('button')).find(button => button.getAttribute('aria-label') === 'Quality & Input Options')!;
        await dispatchDomEvent(options, new win.MouseEvent('click', { bubbles: true }));
        const select = env.document.querySelector<HTMLSelectElement>('select[aria-label="RDP graphics"]')!;
        select.value = 'accelerated';
        await dispatchDomEvent(select, new win.Event('change', { bubbles: true }));
        await awaitMounts(2);
        assert.equal(mounts[1].avcMode, 'auto');
        await runWithAct(() => { mounts[1].onAvcFallback!(); mounts[1].onAvcFallback!(); });
        await awaitMounts(3);
        assert.equal(mounts[2].avcMode, '420');
        await runWithAct(() => { mounts[1].onAvcFallback!(); mounts[2].onAvcFallback!(); });
        await awaitMounts(4);
        assert.equal(mounts[3].avcMode, 'off');
        assert.equal(mounts[3].onAvcFallback, undefined);
        const reconnect = env.document.querySelector('button[aria-label="Reconnect"]')!;
        await dispatchDomEvent(reconnect, new win.MouseEvent('click', { bubbles: true }));
        await awaitMounts(5);
        assert.equal(mounts[4].avcMode, 'auto');
        assert.equal(new Set(starts.map(x => x.sessionId)).size, 5);
        assert.deepEqual(stops, starts.slice(0, 4).map(x => x.sessionId));
        for (const mount of mounts) {
          assert.equal(mount.hostname, host.hostname);
          assert.equal(mount.rdpConfig.securityMode, 'nla');
          assert.equal(mount.autoFallbackStage, 'none');
        }
      } finally {
        hooks.deregister();
        delete target.OrbitGraphicsTestCanvas;
      }
    });

  } finally {
    await renderer.unmount();
    // Radix restores focus on a zero-delay timer. Keep the same DOM Event realm alive.
    await new Promise<void>(resolve => win.setTimeout(resolve, 0));
    for (const [key, desc] of previous) {
      if (desc) Object.defineProperty(target, key, desc);
      else Reflect.deleteProperty(target, key);
    }
    env.cleanup();
  }
});
