import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { I18nProvider } from '../i18n/I18nProvider';
import { serverBillingMutations } from './useServerBilling';
import { applyBillingChange, billingToday, type ServerBillingRecord } from '../../domain/serverBilling';
import {
  STORAGE_KEY_SERVER_BILLING,
  STORAGE_KEY_BILLING_REMINDER_SETTINGS,
} from '../../infrastructure/config/storageKeys';
import { serverBillingStore } from '../../infrastructure/persistence/serverBillingStore';
import { LOCAL_STORAGE_ADAPTER_CHANGED_EVENT } from '../../infrastructure/persistence/localStorageAdapter';
import { toast } from '../../components/ui/toast';
import {
  createDomRenderer,
  dispatchDomEvent,
  flushEffects,
  installDomEnvironment,
} from '../../components/test-support/renderReactDom';
import type { Host } from '../../types';
type Dom = ReturnType<typeof installDomEnvironment>;
const base: ServerBillingRecord = {
  id: 'b1',
  hostId: 'h1',
  label: 'Alpha VPS',
  dueDate: billingToday(),
  amountMinor: 1000,
  currency: 'USD',
  period: 'monthly',
  remindersEnabled: true,
  status: 'active',
  revision: 1,
  renewals: [],
};
async function fixture() {
  const dom = installDomEnvironment();
  const globals = {
    DocumentFragment: dom.window.DocumentFragment,
    cancelAnimationFrame: () => {},
    requestAnimationFrame: (fn: FrameRequestCallback) => {
      queueMicrotask(() => fn(0));
      return 1;
    },
    localStorage: dom.window.localStorage,
    MutationObserver: dom.window.MutationObserver,
    NodeFilter: dom.window.NodeFilter,
    HTMLInputElement: dom.window.HTMLInputElement,
  };
  const originals = new Map(
    Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]),
  );
  for (const [k, value] of Object.entries(globals))
    Object.defineProperty(globalThis, k, { value, configurable: true });
  Object.defineProperty(dom.window, 'netcatty', {
    value: { canUseServerOperations: async () => true },
    configurable: true,
  });
  let records: ServerBillingRecord[] = [
    { ...base, renewals: [] },
    { ...base, id: 'b2', hostId: 'h2', label: 'Beta EPS', dueDate: '', currency: 'EUR', amountMinor: 1250 },
  ];
  let writes = 0;
  const originalRead = serverBillingStore.read,
    originalMutate = serverBillingStore.mutate,
    originalDetach = serverBillingMutations.detachHostsAfterRemoval;
  const flags = { failBillWrite: false, unreadable: false, detachCalls: 0 };
  const changed = () =>
    dom.window.dispatchEvent(
      new dom.window.CustomEvent(LOCAL_STORAGE_ADAPTER_CHANGED_EVENT, {
        detail: { key: STORAGE_KEY_SERVER_BILLING },
      }),
    );
  serverBillingStore.read = async () => {
    if (flags.unreadable) throw Error('billing-no-secure-storage');
    return records;
  };
  serverBillingStore.mutate = async (op) => {
    records = applyBillingChange(records, op, { id: () => 'event' + writes, today: billingToday() });
    writes++;
    changed();
  };
  // Test the view against a mock persistence boundary. Separate store tests exercise real locking and failure ordering.
  serverBillingMutations.detachHostsAfterRemoval = async (items, mode, remove) => {
    flags.detachCalls++;
    const next = applyBillingChange(
      records,
      { type: 'detach', items, mode },
      { id: () => 'unused', today: billingToday() },
    );
    await remove();
    if (flags.failBillWrite) return 'billing-failed';
    records = next;
    writes++;
    changed();
    return 'done';
  };
  const renderer = await createDomRenderer(dom.document);
  const cleanup = async () => {
    await renderer.unmount();
    await new Promise((r) => setTimeout(r, 40));
    serverBillingStore.read = originalRead;
    serverBillingStore.mutate = originalMutate;
    serverBillingMutations.detachHostsAfterRemoval = originalDetach;
    for (const [k, d] of originals) {
      if (d) Object.defineProperty(globalThis, k, d);
      else Reflect.deleteProperty(globalThis, k);
    }
    dom.cleanup();
  };
  const render = async (node: React.ReactNode) => {
    await renderer.render(<I18nProvider locale="en">{node}</I18nProvider>);
    await flushEffects();
  };
  return { dom, render, cleanup, flags, records: () => records, writes: () => writes };
}
const click = async (d: Dom, node: Element) => {
  await dispatchDomEvent(node, new d.window.MouseEvent('click', { bubbles: true }));
  await flushEffects();
};
function button(root: ParentNode, label: string) {
  const b = [...root.querySelectorAll('button')].find((el) => el.textContent?.trim() === label);
  assert.ok(b, 'missing button ' + label);
  return b;
}
function dialog(d: Dom) {
  const el = d.document.querySelector('[role="dialog"]');
  assert.ok(el, 'expected dialog');
  return el;
}
test('dashboard records an unpaid renewal, separates actuals and currencies, supports explicit paid entry, archives and restores', async () => {
  const f = await fixture();
  const d = f.dom;
  try {
    const { default: Page } = await import('../../components/billing/ServerBillingDashboard');
    const hosts = [
      { id: 'h1', label: 'Alpha VPS', hostname: 'alpha.example' },
      { id: 'h2', label: 'Beta EPS', hostname: 'beta.example' },
    ] as Host[];
    await f.render(<Page hosts={hosts} />);
    const first = () => {
      const tr = [...d.document.querySelectorAll('tbody tr')].find((x) => x.textContent?.includes('Alpha VPS'));
      assert.ok(tr);
      return tr;
    };
    assert.match(d.document.body.textContent!, /USD\s*10\.00/);
    assert.match(d.document.body.textContent!, /EUR\s*12\.50/);
    await click(d, button(first(), 'Record renewal'));
    assert.match(dialog(d).textContent!, /does not pay/);
    await click(d, button(dialog(d), 'Record renewal'));
    assert.equal(f.records()[0].renewals.length, 1);
    assert.equal(f.records()[0].renewals[0].paidDate, undefined);
    await click(d, button(d.document, 'Renewal history'));
    assert.match(d.document.body.textContent!, /Not recorded as paid/);
    await click(d, button(d.document, 'All2'));
    await click(d, button(first(), 'Record renewal'));
    const paid = [...dialog(d).querySelectorAll('label')]
      .find((el) => el.textContent?.includes('Also record as paid'))
      ?.querySelector('input');
    assert.ok(paid);
    await click(d, paid);
    await click(d, button(dialog(d), 'Record renewal'));
    assert.equal(f.records()[0].renewals[1].paidDate, billingToday());
    const more = first().querySelector('button[aria-label^="More actions"]');
    assert.ok(more);
    await click(d, more);
    await click(d, button(d.document, 'Archive bill'));
    await click(d, button(dialog(d), 'Archive bill'));
    assert.equal(f.records()[0].status, 'archived');
    assert.equal(f.records()[0].renewals.length, 2);
    await click(d, button(d.document, 'Archived1'));
    await click(d, button(first(), 'Restore bill'));
    await click(d, button(dialog(d), 'Restore bill'));
    assert.equal(f.records()[0].status, 'active');
    assert.equal(f.records()[0].renewals.length, 2);
  } finally {
    await f.cleanup();
  }
});
async function guardFixture(f: Awaited<ReturnType<typeof fixture>>, remove: () => void | Promise<void>) {
  const { useBillingHostDeletionGuard } = await import('../../components/billing/useBillingHostDeletionGuard');
  let outcome: boolean | undefined;
  function Guard({ enabled }: { enabled: boolean }) {
    const g = useBillingHostDeletionGuard(enabled);
    return (
      <>
        <button
          onClick={() => {
            void g.guardHostDeletion(['h1', 'unbilled'], remove).then((d) => {
              outcome = d;
            });
          }}
        >
          Delete fixture
        </button>
        {g.billingDeleteDialog}
      </>
    );
  }
  const render = (enabled: boolean) => f.render(<Guard enabled={enabled} />);
  await render(true);
  const start = () => click(f.dom, button(f.dom.document, 'Delete fixture'));
  const press = (name: string) => click(f.dom, button(dialog(f.dom), name));
  return { render, start, press, outcome: () => outcome };
}
test('deletion dialog cancels without side effects, then keeps the independent bill on explicit choice', async () => {
  const f = await fixture();
  let removed = 0;
  try {
    const g = await guardFixture(f, () => {
      removed++;
    });
    await g.start();
    await g.press('Cancel');
    assert.equal(g.outcome(), false);
    assert.equal(removed, 0);
    assert.equal(f.writes(), 0);
    await g.start();
    await g.render(false);
    assert.equal(g.outcome(), false);
    await g.render(true);
    await g.start();
    const keep = dialog(f.dom).querySelectorAll('input[type=radio]')[1];
    assert.ok(keep);
    await click(f.dom, keep);
    await g.press('Continue deleting hosts');
    assert.equal(g.outcome(), true);
    assert.equal(removed, 1);
    assert.equal(f.writes(), 1);
    assert.equal(f.records()[0].hostId, null);
    assert.equal(f.records()[0].status, 'active');
  } finally {
    await f.cleanup();
  }
});
test('host editor never commits a billing change after the host save is rejected', async () => {
  const f = await fixture();
  const d = f.dom;
  let confirmed = false,
    hostWrites = 0;
  const host: Host = {
    id: 'h1',
    label: 'Alpha VPS',
    hostname: 'alpha.example',
    port: 22,
    username: 'fixture',
    authMethod: 'auto',
    authPolicyVersion: 1,
    protocol: 'ssh',
    tags: [],
    os: 'linux',
  };
  try {
    const { default: Editor } = await import('../../components/HostDetailsPanel');
    const { TooltipProvider } = await import('../../components/ui/tooltip');
    await f.render(
      <TooltipProvider>
        <Editor
          initialData={host}
          availableKeys={[]}
          identities={[]}
          groups={[]}
          allHosts={[host]}
          terminalThemeId="default"
          terminalFontSize={14}
          layout="inline"
          billingEnabled
          onCancel={() => {}}
          onSave={async () => {
            hostWrites++;
            return confirmed;
          }}
        />
      </TooltipProvider>,
    );
    const toggle = d.document.querySelector('[role="switch"][aria-label="Track server billing"]');
    assert.ok(toggle);
    assert.equal(toggle.getAttribute('aria-checked'), 'true');
    await click(d, toggle);
    assert.match(d.document.body.textContent!, /Saving with billing off archives/);
    await click(d, button(d.document, 'Save'));
    assert.equal(hostWrites, 1);
    assert.equal(f.writes(), 0);
    assert.equal(f.records()[0].status, 'active');
    confirmed = true;
    await click(d, button(d.document, 'Save'));
    assert.equal(hostWrites, 2);
    assert.equal(f.records()[0].status, 'archived');
  } finally {
    await f.cleanup();
  }
});
test('settings cancel does not persist staged changes; saving an explicit default disable keeps channel choices', async () => {
  const f = await fixture();
  const d = f.dom;
  try {
    const { default: Page } = await import('../../components/billing/ServerBillingDashboard');
    await f.render(<Page hosts={[]} />);
    const open = async () => {
      await click(d, button(d.document, 'Reminder settings'));
      return dialog(d);
    };
    let dlg = await open();
    const toggle = () => dlg.querySelector('[role=switch][aria-label="Default reminder days"]')!;
    assert.equal(toggle().getAttribute('aria-checked'), 'true');
    await click(d, toggle());
    await click(d, button(dlg, 'Cancel'));
    assert.equal(d.window.localStorage.getItem(STORAGE_KEY_BILLING_REMINDER_SETTINGS), null);
    dlg = await open();
    assert.equal(toggle().getAttribute('aria-checked'), 'true');
    await click(d, toggle());
    await click(d, button(dlg, 'Save'));
    assert.deepEqual(JSON.parse(d.window.localStorage.getItem(STORAGE_KEY_BILLING_REMINDER_SETTINGS)!), {
      days: [],
      inApp: true,
      system: false,
    });
  } finally {
    await f.cleanup();
  }
});
test('a rejected host removal never archives a bill; if billing fails after removal report the host deletion as complete', async () => {
  const f = await fixture();
  let reject = true,
    removed = 0;
  const old = toast.error,
    messages: string[] = [];
  toast.error = (m) => {
    messages.push(m);
  };
  try {
    const g = await guardFixture(f, async () => {
      if (reject) throw Error('synthetic vault persistence failed');
      removed++;
    });
    const run = async () => {
      await g.start();
      await g.press('Continue deleting hosts');
    };
    await run();
    assert.equal(g.outcome(), false);
    assert.equal(removed, 0);
    assert.equal(f.writes(), 0);
    assert.equal(f.records()[0].hostId, 'h1');
    assert.equal(f.records()[0].status, 'active');
    reject = false;
    f.flags.failBillWrite = true;
    await run();
    assert.equal(g.outcome(), true);
    assert.equal(removed, 1);
    assert.equal(f.writes(), 0);
    assert.equal(f.records()[0].status, 'active');
    assert.match(messages.at(-1)!, /Hosts were deleted, but their bills were not updated/);
  } finally {
    await f.cleanup();
    toast.error = old;
  }
});
test('an unreadable bill is preserved and requires an explicit separate host-only confirmation', async () => {
  const f = await fixture();
  f.flags.unreadable = true;
  let removed = 0;
  try {
    const g = await guardFixture(f, () => {
      removed++;
    });
    await g.start();
    assert.match(dialog(f.dom).textContent!, /left unchanged/);
    await g.press('Cancel');
    assert.equal(removed, 0);
    await g.start();
    await g.press('Delete hosts only');
    assert.equal(removed, 1);
    assert.equal(f.flags.detachCalls, 0);
    assert.equal(f.writes(), 0);
  } finally {
    await f.cleanup();
  }
});
