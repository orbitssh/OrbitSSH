const test = require('node:test');
const assert = require('node:assert/strict');
const { createOrbitEmergencyPersonal } = require('./orbitEmergencyPersonal.cjs');
const id = '118181cf-f2c6-4a5d-9512-d1946b6628ab';
const etag = '"' + id + '"';
const token = 'synthetic.desktop.jwt';
const sample = {version:1,kdf:'PBKDF2-HMAC-SHA256',iterations:600000,salt:Buffer.alloc(32).toString('base64'),iv:Buffer.alloc(12).toString('base64'),ciphertext:Buffer.alloc(20).toString('base64')};
test('does not confuse a disabled endpoint with an empty account', async () => {
  const disabled = createOrbitEmergencyPersonal(async()=>new Response(null,{status:404}));
  await assert.rejects(disabled(token,{kind:'status'}),/UNAVAILABLE/);
  const empty = createOrbitEmergencyPersonal(async()=>new Response(null,{status:404,headers:{'x-orbit-emergency':'personal-v1'}}));
  assert.deepEqual(await empty(token,{kind:'status'}),{etag:null});
});
test('publication is encrypted, conditional and never replays a conflict', async()=>{
  const calls=[];
  const send=createOrbitEmergencyPersonal(async(u,o)=>{calls.push([u,o]);return new Response(null,{status:calls.length===1?201:412,headers:{etag}});});
  assert.deepEqual(await send(token,{kind:'publish',etag:null,envelope:sample}),{etag});
  await assert.rejects(send(token,{kind:'publish',etag,envelope:sample}),/CONFLICT/);
  const [[url,opts],[,replace]]=calls;
  assert.equal(calls.length,2);
  assert.equal(new URL(url).pathname,'/api/sync/mobile/v1/personal-hosts');
  assert.equal(opts.headers['If-None-Match'],'*'); assert.equal(replace.headers['If-Match'],etag);
  assert.equal(opts.credentials,'omit'); assert.equal(opts.redirect,'error'); assert.deepEqual(JSON.parse(opts.body),sample);
});
test('rejects reader credentials and discards a response after lock',async()=>{
  let n=0;const abort=new AbortController();
  const send=createOrbitEmergencyPersonal(async()=>{n++;abort.abort();return new Response(null,{status:200,headers:{etag}});});
  await assert.rejects(send('oper1_'+'A'.repeat(43),{kind:'status'}),/DENIED/);
  await assert.rejects(send(token,{kind:'status'},abort.signal),/CANCELLED/);
  assert.equal(n,1);
});
