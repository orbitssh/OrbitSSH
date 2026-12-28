const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { createHumanLoginController } = require('./orbitCloudHumanLogin.cjs');
const { createOrbitTeams } = require('./orbitTeams.cjs');
const fresh = () => randomUUID();
function frame() { const sender = new EventEmitter(); sender.mainFrame = {}; return {sender, senderFrame:sender.mainFrame}; }

test('late cleanup targets only the issued token and top-level owner; other MFA, lease and committed sessions survive', async () => {
  const a = frame(), b = frame(), revoked = [];
  const ctl = createHumanLoginController({ allowed:e=>e.senderFrame===e.sender.mainFrame, auth:{
    login: async ({password}) => password
      ? {type:'connected', token:fresh()}
      : {type:'challenge', challenge:fresh(), methods:['totp']},
    verify: async () => ({type:'connected',token:fresh()}),
    logout: async token => {revoked.push(token);},
  }});
  const first = (await ctl.login(a,{password:fresh()})).token;
  const {challenge} = await ctl.login(b,{});
  const subframe = {...a,senderFrame:{}};
  assert.equal(ctl.mayLogout(subframe,first),false);
  assert.equal(ctl.lease(b,'abandon',first),false);
  assert.equal(ctl.mayLogout(b,first),false);
  const firstSignal = ctl.signalFor(a,first);
  assert.equal(ctl.lease(a,'abandon',first),true);
  assert.equal(firstSignal.aborted,true);
  assert.deepEqual(revoked,[first]);
  const second = (await ctl.verify(b,{challenge,method:'totp'})).token;
  const third = (await ctl.login(a,{password:fresh()})).token;
  assert.equal(ctl.lease(a,'abandon',first),false);
  assert.equal(ctl.lease(a,'check',third),true);
  assert.equal(ctl.lease(b,'commit',second),true);
  ctl.clear();
  assert.deepEqual(revoked,[first,third]);
  assert.equal(ctl.lease(a,'commit',third),false);
  assert.equal(ctl.lease(b,'abandon',second),false);
});

test('navigation revokes only its pending session and closes its exact initialization signal', async () => {
  const a = frame(), b = frame(), revoked = [];
  const ctl = createHumanLoginController({allowed:()=>true, auth:{
    login:async()=>({type:'connected',token:fresh()}), logout:async t=>{revoked.push(t);},
  }});
  const ta = (await ctl.login(a,{})).token, tb = (await ctl.login(b,{})).token;
  const sa = ctl.signalFor(a,ta), sb = ctl.signalFor(b,tb);
  a.sender.emit('did-navigate');
  assert.equal(sa.aborted,true);assert.equal(sb.aborted,false);
  assert.throws(()=>ctl.signalFor(b,ta));
  assert.equal(ctl.lease(b,'commit',tb),true);
  assert.deepEqual(revoked,[ta]);
});

test('team cleanup and stale panel unmount do not cancel another token or window', async () => {
  const a=1,b=2,old=fresh(),current=fresh(),other=fresh(), observed=new Map();
  const teams=createOrbitTeams({fetch:async(_url,options)=>{
    const credential = options.headers.Authorization.slice('Bearer '.length);
    observed.set(credential,options.signal);
    return new Promise((_resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new Error('cancelled')),{once:true}));
  }});
  const requests = [teams.run(a,current,{kind:'list'}),teams.run(b,other,{kind:'list'})];
  const completed=Promise.allSettled(requests);
  teams.lockToken(a,old);
  await teams.run(a,old,{kind:'lock'});
  assert.equal(observed.get(current).aborted,false);assert.equal(observed.get(other).aborted,false);
  teams.revokeToken(current);
  assert.equal(observed.get(current).aborted,true);assert.equal(observed.get(other).aborted,false);
  teams.lockAll();await completed;
});
