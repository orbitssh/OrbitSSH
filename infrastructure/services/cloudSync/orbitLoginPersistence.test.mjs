import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { randomBytes, randomUUID } from 'node:crypto';
import { connectConfigProviderImpl } from './authMethods.ts';
import { saveProviderConnectionImpl } from './stateAndSecurityMethods.ts';
const fresh = () => randomUUID();
const sealed = () => 'enc:v1:'+Buffer.concat([Buffer.from('v10'),randomBytes(32)]).toString('base64');
function deferred() { let resolve; const promise=new Promise(r=>{resolve=r;});return {resolve,promise}; }

for (const phase of ['initialize','encrypt','commit','changed-record','success']) {
  test('interactive login: '+phase+' is checked at the real adapter/storage boundary', async t => {
    const initialized=deferred(), encrypted=deferred(), go=deferred(), abort=new globalThis.AbortController();
    const previous={provider:'webdav',status:'connected',account:{id:fresh()},config:{
      endpoint:'https://orbitssh.com/api/sync/desktop/v1/vault',authType:'token',token:fresh()}};
    const storedPrevious={...previous,config:{...previous.config,token:sealed()}};
    let stored=storedPrevious, commits=0, events=0;
    const changed={...storedPrevious,resourceId:fresh()};
    const bridge={
      async cloudSyncWebdavInitialize(_config,requireLease) {
        assert.equal(requireLease,true);initialized.resolve();
        if(phase==='initialize')await go.promise;
        return {accountId:previous.account.id,resourceId:fresh()};
      },
      async credentialsEncrypt() {encrypted.resolve();if(phase==='encrypt'||phase==='changed-record')await go.promise;return sealed();},
      async orbitCloudLogout() {},
    };
    const old=Object.getOwnPropertyDescriptor(globalThis,'window');
    Object.defineProperty(globalThis,'window',{configurable:true,value:{netcatty:bridge}});
    t.after(()=>{if(old)Object.defineProperty(globalThis,'window',old);else delete globalThis.window;});
    const manager={
      state:{providers:{webdav:previous}},providerAuthAttemptSeq:{webdav:0},providerDecryptSeq:{webdav:0},adapters:new Map(),
      loadFromStorage:()=>stored,saveToStorage:(_key,v)=>{stored=v;return true;},removeFromStorage:()=>{stored=null;},
      saveProviderConnection:saveProviderConnectionImpl,isActiveAuthAttempt(_p,seq){return this.providerAuthAttemptSeq.webdav===seq;},
      emit(){events++;},
    };
    const guard={signal:abort.signal,assertActive(){if(abort.signal.aborted)throw new Error('ORBIT_LOGIN_UNAVAILABLE');},
      commit(){if(phase==='commit')throw new Error('ORBIT_LOGIN_UNAVAILABLE');commits++;}};
    const op=connectConfigProviderImpl.call(manager,'webdav',{...previous.config,token:fresh()},guard);
    if(phase==='success'){
      await op;assert.equal(commits,1);assert.equal(events,1);assert.notDeepEqual(stored,storedPrevious);
      assert.notEqual(stored.config.token,manager.state.providers.webdav.config.token);return;
    }
    const failed=assert.rejects(op,/ORBIT_LOGIN_UNAVAILABLE/);
    if(phase==='initialize'||phase==='encrypt'||phase==='changed-record'){
      await (phase==='initialize'?initialized:encrypted).promise;
      if(phase==='changed-record')stored=changed;else abort.abort();
      go.resolve();
    }
    await failed;
    assert.equal(commits,0);assert.equal(events,0);assert.equal(manager.adapters.size,0);
    assert.deepEqual(stored,phase==='changed-record'?changed:storedPrevious);
    assert.equal(manager.state.providers.webdav,previous);
  });
}
