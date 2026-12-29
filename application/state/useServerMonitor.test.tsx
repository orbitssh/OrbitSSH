import assert from 'node:assert/strict';
import test from 'node:test';
import React,{act} from 'react';
import {create,type ReactTestRenderer} from 'react-test-renderer';
import {netcattyBridge} from '../../infrastructure/services/netcattyBridge';
import type {MonitorPanelDemand,MonitorSnapshot} from '../../domain/monitorRuntime';
import {AppLockChromeContext,AppSettingsRuntimeContext,AppVaultRuntimeContext,type AppSettingsRuntime,type AppVaultContextValue} from './appRuntimeBridge';
import {useServerMonitor,type ServerMonitorController} from './useServerMonitor';
const vault={hosts:['a','b','never-selected'].map(id=>({id,label:id,hostname:id+'.invalid',username:'u',port:22,os:'linux',protocol:'ssh',
 password:'fixture-only',authMethod:'password',tags:[]})),keys:[],identities:[],groupConfigs:[],proxyProfiles:[],knownHosts:[],isInitialized:true} as unknown as AppVaultContextValue;
const settings={terminalSettings:{verifyHostKeys:false,keepaliveInterval:30,keepaliveCountMax:10}} as unknown as AppSettingsRuntime;
const empty:MonitorSnapshot={running:[],hostCount:0,count:0,activeSessions:[],epoch:1,runtimeId:'w',historyMode:'replace',takenAt:200,hosts:{},startedAt:{fleet:100}};
type Props={visible:boolean;workspaceId:string|null;blocked:boolean};
function setup(t:import('node:test').TestContext){
 const descriptors=new Map<string,PropertyDescriptor|undefined>();
 const value=(k:string,v:unknown)=>{descriptors.set(k,Object.getOwnPropertyDescriptor(globalThis,k));Object.defineProperty(globalThis,k,{configurable:true,value:v});};
 const win=new EventTarget(),doc=Object.assign(new EventTarget(),{hidden:false}),records=new Map<string,string>();
 value('IS_REACT_ACT_ENVIRONMENT',true);value('window',win);value('document',doc);value('navigator',{onLine:true,locks:{request:async (_name:string,_options:unknown,task:()=>unknown)=>task()}});
 value('localStorage',{getItem:(k:string)=>records.get(k)??null,setItem:(k:string,v:string)=>{if(failWrite)throw new DOMException('full','QuotaExceededError');records.set(k,v);}});
 let controller:ServerMonitorController,root:ReactTestRenderer|undefined,locked=false,currentVault=vault, failWrite=false;
 let reply:(d:MonitorPanelDemand[])=>Promise<MonitorSnapshot>=async()=>empty;
 const sent:MonitorPanelDemand[][]=[];
 t.mock.method(netcattyBridge,'get',()=>({monitorUpdate:(d:MonitorPanelDemand[])=>{sent.push(d);return reply(d);},monitorSnapshot:async()=>empty}));
 const Probe=(props:Props)=>{controller=useServerMonitor(props);return null;};
 const wrap=(props:Props)=>React.createElement(AppSettingsRuntimeContext.Provider,{value:settings},React.createElement(AppVaultRuntimeContext.Provider,{value:currentVault},React.createElement(AppLockChromeContext.Provider,{value:{appLockEnabled:true,initialized:true,locked}},React.createElement(Probe,props))));
 const render=async(p:Props)=>{await act(async()=>{if(root)root.update(wrap(p));else root=create(wrap(p));});};
 t.after(async()=>{await act(async()=>root?.unmount());for(const [k,d] of descriptors){if(d)Object.defineProperty(globalThis,k,d);else Reflect.deleteProperty(globalThis,k);}});
 return {view:()=>controller,render,sent,doc,records,lock:(v:boolean)=>{locked=v;},setHosts:(hosts:typeof vault.hosts)=>{currentVault={...vault,hosts};},failWrite:(v:boolean)=>{failWrite=v;},setReply:(r:typeof reply)=>{reply=r;}};
}
const open={visible:true,workspaceId:'mine',blocked:false};
test('explicit opted-in hosts only; view does not redial; details, pause/background, lock, different workspace',async t=>{
 const h=setup(t);await h.render(open);assert.equal(h.sent.length,0);
 await act(async()=>{assert.equal(await h.view().setSelectedIds(['a','b','a','not-eligible']),'conflict');});
 await act(async()=>h.view().setSelectedIds(['a','b','a']));
 const last=h.sent.at(-1)!;assert.deepEqual(last[0].hosts.map(s=>s.id),['a','b']);assert.equal(last[0].interval,15);assert.ok(last[0].hosts[0].options?.verifyHostKeys);
 const count=h.sent.length;await act(async()=>h.view().setView('cards'));assert.equal(h.sent.length,count);
 await act(async()=>h.view().setDetailHostId('b'));assert.deepEqual(h.sent.at(-1)!.map(p=>[p.interval,p.hosts.map(s=>s.id)]),[[15,['a','b']],[5,['b']]]);
 await act(async()=>h.view().setPaused(true));assert.deepEqual(h.sent.at(-1),[]);await act(async()=>h.view().setPaused(false));
 await h.render({...open,visible:false});assert.deepEqual(h.sent.at(-1),[]);
 await h.render(open);await act(async()=>h.view().setBackground(true));await h.render({...open,visible:false});assert.ok(h.sent.at(-1)!.length);
 assert.ok(!JSON.stringify([...h.records]).includes('fixture-only'));assert.ok(!JSON.stringify([...h.records]).includes('background'));
 h.lock(true);await h.render(open);assert.deepEqual(h.sent.at(-1),[]);assert.equal(h.view().background,false);
 h.lock(false);await h.render({...open,workspaceId:'different'});assert.deepEqual(h.view().selectedIds,[]);
 await h.render(open);assert.equal(h.view().view,'cards');assert.deepEqual(h.view().selectedIds,['a','b']);
 await h.render({...open,blocked:true});assert.deepEqual(h.sent.at(-1),[]);assert.deepEqual(h.view().eligibleIds,[]);
});
test('late snapshot is discarded when a foreground page is hidden',async t=>{
 const h=setup(t);await h.render(open);let deliver!:(s:MonitorSnapshot)=>void;
 h.setReply(d=>d.length?new Promise(r=>{deliver=r;}):Promise.resolve(empty));
 await act(async()=>h.view().setSelectedIds(['a']));
 await act(async()=>{h.doc.hidden=true;h.doc.dispatchEvent(new Event('visibilitychange'));});assert.deepEqual(h.sent.at(-1),[]);
 await act(async()=>deliver({...empty,hosts:{a:{status:'live',at:Date.now(),historyId:'late',points:[]}}}));assert.deepEqual(Object.keys(h.view().states),[]);
});
test('different endpoint for same host ID requires new opt-in; stale view edits never restore another window’s selection',async t=>{
 const h=setup(t);await h.render(open);await act(async()=>h.view().setSelectedIds(['a','b']));
 const key=[...h.records.keys()].find(k=>k.endsWith(':selected'))!, sel=JSON.parse(h.records.get(key)!);
 assert.ok(!JSON.stringify(sel).includes('.invalid'));
 h.records.set(key,JSON.stringify({selectedIds:['a'],routes:{a:sel.routes.a}}));
 await act(async()=>h.view().setView('cards'));assert.deepEqual(h.view().selectedIds,['a']);
 h.setHosts(vault.hosts.map(host=>host.id==='a'?{...host,hostname:'replacement.invalid'}:host));
 await h.render(open);assert.deepEqual(h.view().selectedIds,[]);assert.ok(h.view().selectionNeedsReview);
 assert.ok(!h.sent.flat().some(panel=>panel.hosts.some(s=>s.options?.hostname==='replacement.invalid')));
 h.setHosts(vault.hosts);await h.render(open);assert.deepEqual(h.view().selectedIds,[]);
});

test('a stale modal cannot restore deselected hosts or authorize a newly edited route', async t=>{
 const h=setup(t);await h.render(open);
 await act(async()=>h.view().setSelectedIds(['a']));
 const before=h.view().selectionSnapshot;
 const key=[...h.records.keys()].find(k=>k.endsWith(':selected'))!;
 h.records.set(key,JSON.stringify({selectedIds:[],routes:{},revision:'other-window'}));
 await act(async()=>assert.equal(await h.view().setSelectedIds(['a','b'],before),'conflict'));
 assert.deepEqual(h.view().selectedIds,[]);
 assert.equal(JSON.parse(h.records.get(key)!).revision,'other-window');
 const oldRoute=h.view().selectionSnapshot;
 h.setHosts(vault.hosts.map(host=>host.id==='a'?{...host,hostname:'new-route.invalid'}:host));await h.render(open);
 await act(async()=>assert.equal(await h.view().setSelectedIds(['a'],oldRoute),'conflict'));
 assert.deepEqual(h.view().selectedIds,[]);
 assert.ok(!h.sent.flat().some(panel=>panel.hosts.some(s=>s.options?.hostname==='new-route.invalid')));
 h.failWrite(true);
 await act(async()=>assert.equal(await h.view().setSelectedIds(['a']),'storage-error'));
 assert.deepEqual(h.view().selectedIds,[]);
 h.failWrite(false);
 await act(async()=>assert.equal(await h.view().setSelectedIds(['a']),'saved'));
 assert.deepEqual(h.view().selectedIds,['a']);
});

test('route revocation remains inactive in this renderer if pruning cannot persist',async t=>{
 const h=setup(t);await h.render(open);await act(async()=>h.view().setSelectedIds(['a']));
 h.failWrite(true);
 h.setHosts(vault.hosts.map(host=>host.id==='a'?{...host,hostname:'replacement.invalid'}:host));await h.render(open);
 assert.equal(h.view().selectionNeedsReview,true);assert.deepEqual(h.view().selectedIds,[]);
 h.setHosts(vault.hosts);await h.render(open);
 assert.deepEqual(h.view().selectedIds,[]);
 h.failWrite(false);
 await act(async()=>h.view().setSelectedIds(['a']));
 assert.deepEqual(h.view().selectedIds,['a']);assert.equal(h.view().selectionNeedsReview,false);
});

test('an old binding is revoked with a persisted, user-visible review marker',async t=>{
 const h=setup(t);
 const key='orbitssh:fleet:device:v1:mine:selected';
 h.records.set(key,JSON.stringify({selectedIds:['a'],routes:{a:'0'.repeat(64)}}));
 await h.render(open);
 assert.deepEqual(h.view().selectedIds,[]);
 assert.equal(h.view().selectionNeedsReview,true);
 assert.equal(JSON.parse(h.records.get(key)!).reviewNeeded,true);
 assert.equal(h.sent.filter(d=>d.length).length,0);
 await act(async()=>h.view().setSelectedIds(['a']));
 assert.equal(h.view().selectionNeedsReview,false);
 assert.deepEqual(h.view().selectedIds,['a']);
});
