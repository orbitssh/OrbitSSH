import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { activeTabStore } from '../../application/state/activeTabStore';
import { createDomRenderer, dispatchDomEvent, installDomEnvironment, runWithAct } from '../test-support/renderReactDom';
import { RootTopTab, WindowControls, scrollTopTabIntoComfortView } from './TopTabItems';
import { I18nProvider } from '../../application/i18n/I18nProvider';
import { renderToStaticMarkup } from 'react-dom/server';

test('compact root tabs remain named, natively focusable and selectable', async () => {
  const dom = installDomEnvironment();
  const renderer = await createDomRenderer(dom.document);
  const previous = activeTabStore.getActiveTabId();
  try {
    activeTabStore.setActiveTabId('vault');
    await renderer.render(<>
      <RootTopTab tabId="vault" label="Hosts" icon={null} compact />
      <RootTopTab tabId="sftp" label="SFTP" icon={null} compact />
    </>);
    const hosts = dom.document.querySelector<HTMLButtonElement>('button[aria-label="Hosts"]');
    const sftp = dom.document.querySelector<HTMLButtonElement>('button[aria-label="SFTP"]');
    assert.ok(hosts && sftp);
    assert.equal(sftp.tabIndex, 0);
    assert.equal(hosts.getAttribute('aria-current'), 'page');
    sftp.focus();
    assert.equal(dom.document.activeElement, sftp);
    await dispatchDomEvent(sftp, new dom.window.MouseEvent('click', { bubbles: true }));
    assert.equal(activeTabStore.getActiveTabId(), 'sftp');
    await runWithAct(() => new Promise(resolve => dom.window.setTimeout(resolve, 0)));
    assert.equal(sftp.getAttribute('aria-current'), 'page');
    assert.equal(hosts.hasAttribute('aria-current'), false);
  } finally {
    await renderer.unmount();
    await runWithAct(async () => {
      activeTabStore.setActiveTabId(previous);
      await new Promise(resolve => dom.window.setTimeout(resolve, 0));
    });
    dom.cleanup();
  }
});

test('frameless window controls have readable labels', () => {
  const markup = renderToStaticMarkup(<I18nProvider locale="en"><WindowControls /></I18nProvider>);
  for (const label of ['Minimize window', 'Maximize window', 'Close window']) {
    assert.ok(markup.includes('aria-label="' + label + '"'));
  }
});

test('overflowing terminal tabs respect reduced motion without changing scroll position math', () => {
  let options: ScrollToOptions | undefined;
  const container = {
    scrollWidth: 1000, clientWidth: 400, scrollLeft: 0,
    getBoundingClientRect: () => ({ left: 0, right: 400, width: 400 }),
    ownerDocument: { defaultView: { matchMedia: () => ({ matches: true }) } },
    scrollTo: (next: ScrollToOptions) => { options = next; },
  } as unknown as HTMLDivElement;
  const tab = { getBoundingClientRect: () => ({ left: 430, right: 470, width: 40 }) } as unknown as HTMLElement;
  scrollTopTabIntoComfortView(container, tab);
  assert.deepEqual(options, { left: 250, behavior: 'instant' });
});
