import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { activeTabStore } from '../../application/state/activeTabStore';
import { createDomRenderer, dispatchDomEvent, installDomEnvironment } from '../test-support/renderReactDom';
import { RootTopTab } from './TopTabItems';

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
    assert.equal(sftp.getAttribute('aria-current'), 'page');
    assert.equal(hosts.hasAttribute('aria-current'), false);
  } finally {
    await renderer.unmount();
    activeTabStore.setActiveTabId(previous);
    dom.cleanup();
  }
});
