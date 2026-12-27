import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import React, { useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { createServerOperationsRoutes } from './ServerOperationsRoutes';
import { normalizeVaultNavConfig } from '../../domain/vaultNavConfig';

test('actual vault route opens only on demand; leaving signals stop and lock destroys the visit', async () => {
  const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const prev = env.IS_REACT_ACT_ENVIRONMENT; env.IS_REACT_ACT_ENVIRONMENT = true;
  const visits: string[] = []; let adds = 0;
  const Routes = createServerOperationsRoutes(
    ({ onAddHost }) => <button onClick={onAddHost}>add</button>,
    ({ selected }) => {
      useEffect(() => { visits.push('mounted'); return () => {visits.push('released');}; }, []);
      useEffect(() => { visits.push(selected ? 'visible' : 'hidden'); }, [selected]);
      return null;
    });
  const render = (section: string, enabled = true) => <Routes section={section} enabled={enabled} hosts={[]} onEdit={() => {}} onAdd={() => {adds++;}} onConnect={() => { throw Error('unexpected connection'); }} />;
  let tree: ReactTestRenderer | undefined;
  try {
    await act(async()=>{tree=create(render('hosts'));});
    await act(async()=>{tree!.update(render('server-billing'));});
    tree!.root.findByType('button').props.onClick(); assert.equal(adds,1);assert.deepEqual(visits,[]);
    await act(async()=>{tree!.update(render('server-monitor'));});
    await act(async()=>{tree!.update(render('hosts'));});
    assert.deepEqual(visits,['mounted','visible','hidden']);
    await act(async()=>{tree!.update(render('server-monitor',false));});
    await act(async()=>{tree!.update(render('hosts'));});
    assert.deepEqual(visits,['mounted','visible','hidden','released']);
  }finally{await act(async()=>{tree?.unmount();});env.IS_REACT_ACT_ENVIRONMENT=prev;}
});
test('migrate old navigation preferences below hosts without disturbing existing relative order',()=>{
  const order=normalizeVaultNavConfig({order:['logs','hosts','keys'],hidden:['logs']}).order;
  assert.deepEqual(order.slice(0,5),['logs','hosts','server-billing','server-monitor','keys']);assert.deepEqual(normalizeVaultNavConfig({order}).order,order);
});
test('production vault uses only gated routes, never the legacy monitor',()=>{
  const source=readFileSync(new URL('./VaultViewLayout.tsx',import.meta.url),'utf8');assert.match(source,/<ServerOperationsRoutes enabled=\{serverOperationsEnabled\}/);assert.doesNotMatch(source,/<MonitorRuntimeHost\b/);
});
