import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { Host } from '../../domain/models';
import { useWorkSurfaceHostEditor } from './useWorkSurfaceHostEditor';

test('a work-surface editor cannot report success or close before durable persistence; failed writes leave the draft open',async()=>{
  const env=globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT?:boolean};const old=env.IS_REACT_ACT_ENVIRONMENT;env.IS_REACT_ACT_ENVIRONMENT=true;
  const host={id:'sample',label:'vm',hostname:'test.invalid',username:'user',port:22,protocol:'ssh',tags:[],os:'linux',createdAt:1} as Host;
  const existing=[host];let resolve!:(r:unknown)=>void;let failures=0,successes=0;
  let api!:ReturnType<typeof useWorkSurfaceHostEditor>;let tree:ReactTestRenderer|undefined;
  const onUpdateHosts=(patch:(rows:Host[])=>Host[])=>{patch(existing);return new Promise(done=>{resolve=done;});};
  function Probe(){api=useWorkSurfaceHostEditor({hosts:existing,onUpdateHosts,readPersistedHosts:async()=>existing,onFailure:()=>{failures++;},onSaved:()=>{successes++;}});return null;}
  try {
    await act(async()=>{tree=create(<Probe/>);});await act(async()=>{api.openEdit(host);});
    let saving!:Promise<boolean>;await act(async()=>{saving=api.save({...host,label:'first draft'});});
    assert.equal(successes,0);assert.ok(api.target);
    await act(async()=>{resolve('failed');assert.equal(await saving,false);});assert.equal(failures,1);assert.ok(api.target);
    await act(async()=>{saving=api.save({...host,label:'next draft'});});await act(async()=>{resolve('written');assert.equal(await saving,true);});
    assert.equal(api.target,null);assert.equal(successes,1);
  } finally {await act(async()=>{tree?.unmount();});env.IS_REACT_ACT_ENVIRONMENT=old;}
});
