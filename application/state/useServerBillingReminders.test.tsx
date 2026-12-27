import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { createDomRenderer, installDomEnvironment, runWithAct } from '../../components/test-support/renderReactDom';
import { billingToday, type ServerBillingRecord } from '../../domain/serverBilling';
import { saveReminderSettings } from '../../infrastructure/persistence/billingReminderSettings';
import { serverBillingStore } from '../../infrastructure/persistence/serverBillingStore';
import { I18nProvider } from '../i18n/I18nProvider';
import { notify } from '../notification';
import { installFakeIndexedDb } from './testSupport/fakeIndexedDb';
import { installTestLocalStorage } from './testSupport/localStorage';
import { useServerBillingReminders } from './useServerBillingReminders';

test('running hook handles hidden catch-up, stale cross-window archives, lock, grouped private OS output and dedupe', async t => {
  const dom = installDomEnvironment();
  const renderer = await createDomRenderer(dom.document);
  const restore = installTestLocalStorage();
  const fake = installFakeIndexedDb();
  let focused = false;
  let allowed = true;
  let reads = 0;
  const native: Array<{title:string;body:string;requireUnlocked?:boolean}> = [];
  const toasts: string[] = [];
  Object.defineProperty(dom.document, 'visibilityState', { configurable:true, get:()=> focused ? 'visible' : 'hidden' });
  Object.defineProperty(dom.document, 'hasFocus', { configurable:true, value:()=>focused });
  const bridge = {
    canUseServerOperations: async () => allowed,
    showSystemNotification: async (v: typeof native[number]) => { native.push(v); return {shown:true}; },
  };
  dom.window.netcatty = bridge as NetcattyBridge;
  t.mock.method(notify, 'info', (message: string) => {toasts.push(message);});
  const row: ServerBillingRecord = {id:'synthetic-1', label:'private synthetic hostname', hostId:null,
    dueDate:billingToday(), currency:'USD', amountMinor:2333, period:'monthly', remindersEnabled:true,
    status:'active', revision:1, renewals:[]};
  let latest: ServerBillingRecord[] = [];
  t.mock.method(serverBillingStore, 'read', async () => {reads++;return latest;});
  const Shell = ({records, enabled}:{records:ServerBillingRecord[];enabled:boolean}) => {
    useServerBillingReminders({records,enabled});
    return null;
  };
  const render = async (records:ServerBillingRecord[],enabled=true) => {
    await renderer.render(<I18nProvider locale="en"><Shell records={records} enabled={enabled}/></I18nProvider>);
  };
  const flush = () => runWithAct(async () => {await new Promise(resolve=>setTimeout(resolve,10));});
  const until = async (condition: () => boolean) => {
    for (let i=0;i<70 && !condition();i++) await flush();
    assert.ok(condition(), 'expected reminder state not reached');
  };
  try {
    latest = [row];
    await render(latest); await flush();
    assert.equal(reads,0); assert.equal(toasts.length,0);
    focused = true;
    const snapshot = latest;
    latest = [{...row,status:'archived'}]; // Other renderer changed storage; view hasn't refreshed yet.
    dom.window.dispatchEvent(new dom.window.Event('focus'));
    await until(()=>reads>=1); await flush();
    assert.equal(toasts.length,0);
    latest = snapshot; allowed = false;
    dom.window.dispatchEvent(new dom.window.Event('focus'));
    await until(()=>reads>=2); await flush();
    assert.equal(toasts.length,0);
    allowed = true;
    dom.window.dispatchEvent(new dom.window.Event('focus'));
    await until(()=>toasts.length===1); await flush();
    dom.window.dispatchEvent(new dom.window.Event('focus')); await flush();
    assert.equal(toasts.length,1); assert.equal(native.length,0);
    await render(latest,false);
    assert.equal(saveReminderSettings({inApp:false,system:true,days:[0]}),true);
    focused=false;
    latest=[{...row,id:'synthetic-2'},{...row,id:'synthetic-3'}];
    await render(latest);
    await until(()=>native.length===1);
    assert.equal(native[0].title, 'OrbitSSH');
    assert.equal(native[0].body, 'You have a reminder in OrbitSSH.');
    assert.equal(native[0].requireUnlocked, true);
    assert.ok(!JSON.stringify(native).includes(row.label) && !JSON.stringify(native).includes(row.dueDate));
    dom.window.dispatchEvent(new dom.window.Event('pageshow')); await flush();
    assert.equal(native.length,1); assert.equal(toasts.length,1);
  } finally { await renderer.unmount(); fake.restore(); restore(); dom.cleanup(); }
});
