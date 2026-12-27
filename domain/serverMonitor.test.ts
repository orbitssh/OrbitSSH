import assert from 'node:assert/strict';
import test from 'node:test';
import type { Host } from './models';
import type { MonitorHostState } from './monitorRuntime';
import {fleetTotals,isFreshMonitorHost,isEligibleServerMonitorHost,monitoredRoute,monitorPreference,monitorSshOptions} from './serverMonitor';
const state=(over:Partial<MonitorHostState>={})=>({at:50000,historyId:'s',status:'live',points:[],stats:{networkReady:true,netRxSpeed:10,netTxSpeed:20},...over} as MonitorHostState);
test('only fresh distinct selected counter pairs sum; no samples are unknown, real zero stays zero',()=>{
 const s=state();assert.deepEqual(fleetTotals(['a','a','alias','stale','cold','down'],{a:s,alias:s,stale:state({at:1,historyId:'x'}),
 cold:state({stats:{...s.stats,networkReady:false},historyId:'y'}),down:state({status:'disconnected',historyId:'off'}),other:state({historyId:'z'})},55000),
 {rx:10,tx:20,reporting:1,selected:5});
 assert.deepEqual(fleetTotals(['zero'],{zero:state({stats:{...s.stats,netRxSpeed:0,netTxSpeed:0}})},55000),{rx:0,tx:0,reporting:1,selected:1});
 assert.deepEqual(fleetTotals(['missing'],{},55000),{rx:null,tx:null,reporting:0,selected:1});assert.equal(isFreshMonitorHost(state({statsAt:99000}),99000),false);
});
test('privacy-preserving endpoint binding; supported saved SSH only; no second-factor material over IPC',()=>{
 const h={id:'a',hostname:'host.invalid',os:'linux',username:'u',protocol:'ssh'} as Host;
 assert.ok(isEligibleServerMonitorHost(h));for(const edits of [{ephemeral:true},{protocol:'rdp'},{deviceType:'network'},{osOverride:'windows'}] as Partial<Host>[])assert.ok(!isEligibleServerMonitorHost({...h,...edits}));
 const digest=monitoredRoute(h,[]);assert.match(digest,/^[0-9a-f]{64}$/);assert.notEqual(monitoredRoute({...h,hostname:'other.invalid'},[]),digest);
 assert.equal(monitoredRoute({...h,password:'new'},[]),digest);
 assert.deepEqual(monitorPreference({password:'unused'}),{selectedIds:[],view:'list',interval:15});
 const opts=monitorSshOptions({hostname:'x',username:'u',verifyHostKeys:false,agentForwarding:true,totp:{uri:'seed-fixture'},
 jumpHosts:[{hostname:'h',port:22,username:'u',totp:{uri:'seed-fixture'}}]});
 assert.ok(opts.verifyHostKeys && opts.requiresMfa && opts.jumpHosts?.[0].requiresMfa);assert.equal(opts.agentForwarding,false);assert.ok(!JSON.stringify(opts).includes('seed-fixture'));
});
