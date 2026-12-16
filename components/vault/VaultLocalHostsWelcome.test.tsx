import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { I18nProvider } from '../../application/i18n/I18nProvider';
import { VaultLocalHostsWelcome } from './VaultLocalHostsWelcome';

test('first-run host card offers direct New Host and Import actions without an account requirement', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost' });
  const previous = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  install('window', dom.window);
  install('document', dom.window.document);
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.getElementById('root')!);
  let created = 0;
  let imported = 0;
  const render = (importBusy: boolean, disabled = false) => act(async () => root.render(
    <I18nProvider locale="en">
      <VaultLocalHostsWelcome
        onCreateHost={() => { created += 1; }}
        onImportHosts={() => { imported += 1; }}
        importBusy={importBusy}
        disabled={disabled}
      />
    </I18nProvider>,
  ));
  try {
    await render(false);
    assert.match(document.body.textContent ?? '', /don’t need an OrbitSSH account/);
    const [create, importButton] = Array.from(document.querySelectorAll('button'));
    assert.equal(create.textContent, 'New Host');
    assert.equal(importButton.textContent, 'Import');
    await act(async () => { create.click(); importButton.click(); });
    assert.deepEqual([created, imported], [1, 1]);
    await render(true);
    assert.equal(importButton.disabled, true);
    assert.equal(create.disabled, false);
    importButton.click();
    assert.equal(imported, 1);
    await render(false, true);
    assert.equal(create.disabled, true);
    assert.equal(importButton.disabled, true);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
