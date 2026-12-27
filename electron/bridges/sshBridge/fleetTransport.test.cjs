const test=require('node:test'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {dialFleetTransport,canBorrow,findActiveTerminal,noteAcceptedKeys}=require('./fleetTransport.cjs');
const {describeHostKey}=require('../hostKeyVerifier.cjs');
const pool=require('../sshConnectionPool.cjs');
const raw=Buffer.from('synthetic test key'),pin=describeHostKey(raw);
const options={hostId:'h',hostname:'target.invalid',port:22,username:'demo',password:'fixture',authMethod:'password',
  verifyHostKeys:true,knownHosts:[{hostname:'target.invalid',port:22,...pin}]};
function fixture(script){
 const clients=[];class Client extends EventEmitter{
   constructor(){super();clients.push(this);}
   connect(o){this.options=o;queueMicrotask(()=>script(this,o));}
   destroy(){this.closed=true;this.emit('close');}end(){this.destroy();}
   forwardOut(_h,_p,target,port,cb){this.forward={target,port};cb(null,{destroy(){}});}
 }
 return {deps:{Client,createProxySocket:()=>{throw Error('Unexpected real network');},buildAlgorithms:()=>({})},clients};
}
function ready(c,o){
 let ok;o.hostVerifier(raw,v=>{ok=v;});
 if(!ok){c.emit('error',new Error('Host verification failed'));return;}
 o.authHandler(null,false,m=>assert.equal(m,'none'));
 o.authHandler(['password'],false,m=>assert.deepEqual(m,{username:'demo',type:'password',password:'fixture'}));
 c.emit('ready');
}
test.afterEach(()=>pool.resetSshTransportRegistryForTests());
test('pinned target and bastion; no shell or OTP prompts; release monitor-only connection',async()=>{
 const path={...options,jumpHosts:[{...options,hostname:'hop.invalid'}],knownHosts:[...options.knownHosts,{...pin,hostname:'hop.invalid',port:22}]};
 const f=fixture(ready),{transport}=await dialFleetTransport({},path,f.deps);
 assert.equal(f.clients.length,2);assert.equal(f.clients[0].forward.target,'target.invalid');
 assert.ok(f.clients[1].options.sock);assert.equal(f.clients[1].options.host,undefined);
 assert.equal(f.clients[1].options.tryKeyboard,false);assert.equal(canBorrow(transport,path),true);
 assert.equal(canBorrow(transport,{...path,knownHosts:path.knownHosts.slice(0,1)}),false);
 const holder={};pool.borrowTransport(transport,{kind:pool.LEASE_KINDS.monitor,holder});pool.returnTransport(holder);assert.ok(f.clients[1].closed);
});
test('live connection must prove every physical key and complete route despite a newly saved first pin',()=>{
 const initial={...options,knownHosts:[]},conn=new EventEmitter();conn.end=()=>{};
 const t=pool.createTransport({conn,endpoint:pool.buildConnectionReuseEndpoint(initial)});const holder={};
 pool.borrowTransport(t,{kind:pool.LEASE_KINDS.shell,holder});const sessions=new Map([['s',{connRef:t}]]);
 assert.equal(canBorrow(t,options),false);
 noteAcceptedKeys(conn,options.knownHosts,initial);assert.equal(findActiveTerminal(sessions,options),t);
 for(const changed of [{password:'changed'},{hostId:'different'},{username:'different'},{port:2222},{knownHosts:[]},{knownHosts:[{...options.knownHosts[0],fingerprint:'rotated'}]}])
  assert.equal(findActiveTerminal(sessions,{...options,...changed}),null);
 pool.returnTransport(holder);
});
test('missing or changed pin fails closed even when global verification disabled',async()=>{
 for(const knownHosts of [[],[{...options.knownHosts[0],fingerprint:'wrong'}]]){
  const f=fixture(ready);await assert.rejects(dialFleetTransport({},{...options,knownHosts,verifyHostKeys:false},f.deps),{code:'FLEET_LOGIN'});
  assert.ok(f.clients.every(c=>c.closed));
 }
});
test('MFA, agent, certificate, command proxy and referenced keys require interactive terminal',async()=>{
 for(const extra of [{requiresMfa:true},{totp:{uri:'fixture'}},{useSshAgent:true},{certificate:'fixture'},{proxy:{type:'command'}},{identityFilePaths:['not-read']}]){
  const f=fixture(()=>assert.fail('dial not permitted'));await assert.rejects(dialFleetTransport({},{...options,...extra},f.deps),{code:'FLEET_LOGIN'});assert.equal(f.clients.length,0);
 }
});
test('no repeated password, second factor or retry after ambiguous post-auth network error',async()=>{
 let n=0;const f=fixture((c,o)=>{o.authHandler(['password'],false,m=>{if(m)n++;});
   o.authHandler(['password','keyboard-interactive'],false,m=>assert.equal(m,false));o.authHandler(['keyboard-interactive'],true,m=>assert.equal(m,false));
   c.emit('error',Object.assign(new Error('timeout'),{code:'ETIMEDOUT'}));});
 await assert.rejects(dialFleetTransport({},options,f.deps),{code:'FLEET_LOGIN'});assert.equal(n,1);
});
test('stop during authentication closes only pending connection; late ready cannot resurrect it',async()=>{
 const ctrl=new AbortController(),f=fixture(()=>ctrl.abort());
 await assert.rejects(dialFleetTransport({},{...options,_passphraseSignal:ctrl.signal},f.deps));
 assert.ok(f.clients[0].closed);f.clients[0].emit('ready');
 assert.equal(pool.findTransportByEndpoint(pool.buildConnectionReuseEndpoint(options)),null);
});
