import assert from 'node:assert/strict';
import test from 'node:test';
import type { Host } from './models';
import { serverMonitorSshHost } from './serverMonitorConnection';
test('explicit SSH actions use the SSH endpoint of mixed-protocol hosts, without changing their default',()=>{
  for(const protocol of ['rdp','vnc','telnet'] as const){
    const original={id:'single',protocol,port:3389,hostname:'fixture.invalid',protocols:[{protocol:'ssh',enabled:true,port:2222}],rdpConfig:{enabled:true,defaultConnect:true},vncConfig:{enabled:true,defaultConnect:true},moshEnabled:true,etEnabled:true,proxyProfileId:'p',hostChain:{hostIds:['bastion']}} as Host;
    const h=serverMonitorSshHost(original);
    assert.equal(h.protocol,'ssh');assert.equal(h.port,2222);assert.equal(h.rdpConfig?.defaultConnect,undefined);assert.equal(h.vncConfig?.defaultConnect,undefined);
    assert.equal(h.etEnabled,false);assert.equal(h.moshEnabled,false);assert.equal(h.proxyProfileId,'p');assert.deepEqual(h.hostChain,original.hostChain);
    assert.equal(original.port,3389);assert.equal(original.rdpConfig?.defaultConnect,true);assert.equal(serverMonitorSshHost({...original,protocols:[]}).port,22);
  }
});
