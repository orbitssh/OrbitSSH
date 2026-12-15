const test = require('node:test');
const assert = require('node:assert/strict');
const {createOrbitAI, registerOrbitAI} = require('./orbitCloudAI.cjs');
const quota = {kind:'quota', token:'fixture-token'};
const balance = {remaining:10, model:'fixture', builtinAvailable:true};
const question = {kind:'chat', id:'a', text:'hello'};
const answer = {content:'done', billed:3, remaining:7, model:'fixture'};

test('Orbit quota and explicit chat and explanation send only submitted text', async () => {
  const calls = [];
  const svc = createOrbitAI(async (url, options) => {
    calls.push({url,options});
    return Response.json(options.method === 'GET' ? balance : {...answer, token:'must-not-return'});
  });
  const q = await svc.run(1, quota);
  assert.equal(q.remaining,10);
  assert.equal(q.token,undefined);
  assert.equal(calls[0].url,'https://orbitssh.com/api/ai/quota');
  assert.deepEqual(await svc.run(1,{...question,session:q.session,history:'private'}),answer);
  assert.equal(calls[1].url,'https://orbitssh.com/api/ai/chat');
  assert.deepEqual(JSON.parse(calls[1].options.body),{purpose:'chat',messages:[{role:'user',content:'hello'}]});
  await svc.run(1,{...question,id:'b',session:q.session,explain:true,locale:'zh-CN'});
  assert.equal(JSON.parse(calls[2].options.body).purpose,'explain');
  for (const {options} of calls) {
    assert.equal(options.headers.Authorization, 'Bearer fixture-token');
    assert.equal(options.redirect,'error');
  }
});
test('empty or disabled cloud and stale account never issue a paid request', async () => {
  let calls = 0;
  const svc = createOrbitAI(async () => Response.json({...balance, remaining:0, builtinAvailable:++calls === 1}));
  const q = await svc.run(1,quota);
  assert.equal((await svc.run(1,{...question,session:q.session})).error,'empty');
  const other = await svc.run(1,{...quota,token:'other'});
  assert.equal((await svc.run(1,{...question,session:q.session})).error,'login');
  assert.equal((await svc.run(1,{...question,session:other.session})).error,'unavailable');
  svc.reset();
  assert.equal((await svc.run(1,{...question,session:other.session})).error,'login');
  assert.equal(calls,2);
});
test('failed POST never retries or forwards raw error details', async () => {
  for (const [status,error] of [[401,'login'],[402,'empty'],[429,'busy'],[503,'unavailable'],[502,'failed']]) {
    let posts=0;
    const svc=createOrbitAI(async (_,o) => {
      if (o.method === 'GET') return Response.json(balance);
      posts++;
      return Response.json({message:'private'}, {status});
    });
    const {session}=await svc.run(1,quota);
    assert.deepEqual(await svc.run(1,{...question,session}),{error});
    assert.equal(posts,1);
  }
});
test('cancel and concurrent clicks do not repeat a POST',async () => {
  let posts=0;
  const svc=createOrbitAI(async (_,o) => {
    if(o.method === 'GET') return Response.json(balance);
    posts++;
    return new Promise((_,reject)=>o.signal.addEventListener('abort',()=>reject(new Error('stop'))));
  });
  const {session}=await svc.run(1,quota);
  const first=svc.run(1,{...question,session});
  assert.equal((await svc.run(1,{...question,session})).error,'busy');
  await svc.run(1,{kind:'cancel',session,id:question.id});
  assert.equal((await first).error,'cancelled');
  assert.equal(posts,1);
});
test('untrusted windows and locked app cannot use AI', async () => {
  let handler;
  let locked=true;
  const frame={url:'app://netcatty/index.html'};
  registerOrbitAI({handle:(_,fn)=>{handler=fn;}},()=>assert.fail(),{isLocked:()=>locked,isTrustedWindow:()=>false});
  const event={sender:{mainFrame:frame},senderFrame:frame};
  assert.equal((await handler(event,quota)).error,'login');
  locked=false;
  assert.equal((await handler(event,quota)).error,'login');
});
