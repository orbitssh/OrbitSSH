const test = require('node:test');
const assert = require('node:assert/strict');
const {createOrbitAI: createOrbitAIService, registerOrbitAI} = require('./orbitCloudAI.cjs');
const { createAiPrivacyService } = require('../shared/aiPrivacyService.cjs');
// Existing ordinary tests intentionally exercise the supported disabled policy.
const createOrbitAI = (fetch, privacy = createAiPrivacyService()) => createOrbitAIService(fetch, privacy);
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

test('enabled policy redacts the paid cloud request and restores only known response aliases locally', async () => {
  const privacy = createAiPrivacyService();
  privacy.configure({ enabled: true });
  const prompt = 'host 192.0.2.8 password=fixture-password';
  const seen = [];
  const svc = createOrbitAI(async (_, options) => {
    if (options.method === 'GET') return Response.json(balance);
    const body = JSON.parse(options.body);
    const content = body.messages.at(-1).content;
    seen.push(content);
    assert.equal(body.purpose, 'explain');
    assert.doesNotMatch(content, /192\.0\.2\.8|fixture-password/);
    assert.match(content, /\[NC_/);
    return Response.json({ ...answer, content });
  }, privacy);
  const { session } = await svc.run(1, quota);
  for (const id of ['first', 'second']) {
    const result = await svc.run(1, { ...question, id, session, explain: true, text: prompt });
    assert.equal(result.content, prompt);
  }
  assert.notEqual(seen[0], seen[1], 'one-shot prompts do not share reverse maps');
});

test('privacy not loaded or invalid before a request means no unprotected POST', async () => {
  const privacy = createAiPrivacyService({ initialized: false });
  let posts = 0;
  const svc = createOrbitAI(async (_, options) => {
    if (options.method === 'GET') return Response.json(balance);
    posts++;
    return Response.json(answer);
  }, privacy);
  const { session } = await svc.run(1, quota);
  assert.deepEqual(await svc.run(1, { ...question, session }), { error: 'privacy' });
  try { privacy.configure({ enabled: 'bad' }); } catch { /* intentionally invalid policy */ }
  assert.deepEqual(await svc.run(1, { ...question, id: 'b', session }), { error: 'privacy' });
  assert.equal(posts, 0);
  privacy.configure({ enabled: false });
  assert.deepEqual(await svc.run(1, { ...question, id: 'c', session }), answer);
  assert.equal(posts, 1);
});

test('policy change during response prevents an old map from being restored or reopened', async () => {
  const privacy = createAiPrivacyService();
  privacy.configure({ enabled: true });
  const svc = createOrbitAI(async (_, options) => {
    if (options.method === 'GET') return Response.json(balance);
    const content = JSON.parse(options.body).messages.at(-1).content;
    assert.doesNotMatch(content, /192\.0\.2\.8/);
    privacy.configure({ enabled: false });
    privacy.configure({ enabled: true });
    return Response.json({ ...answer, content });
  }, privacy);
  const { session } = await svc.run(1, quota);
  assert.deepEqual(await svc.run(1, { ...question, session, text: 'host 192.0.2.8' }), { error: 'privacy' });
});

test('screenshot requires provider support and privacy off, sends only inline PNG and this turn', async () => {
  const privacy = createAiPrivacyService();
  let enabled = false;
  const posts = [];
  const svc = createOrbitAI(async (_, o) => {
    if (o.method === 'GET') return Response.json({...balance,screenshotAvailable:enabled});
    posts.push(JSON.parse(o.body));
    return Response.json(answer);
  }, privacy);
  const {session} = await svc.run(1, quota);
  const input = {...question,session,imagePng:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=',history:'private'};
  assert.equal((await svc.run(1,input)).error,'imageUnsupported');
  enabled=true;
  await svc.run(1, quota);
  assert.equal((await svc.run(1,{...input,imagePng:'https://example.invalid/'})).error,'imageUnsupported');
  privacy.configure({enabled:true});
  assert.equal((await svc.run(1,input)).error,'imagePrivacy');
  assert.equal(posts.length,0);
  privacy.configure({enabled:false});
  assert.deepEqual(await svc.run(1,{...input,id:'b'}),answer);
  assert.deepEqual(posts,[{purpose:'chat',messages:[{role:'user',content:'hello'}],imagePng:input.imagePng}]);
});

test('only the cloud model refusal code is remembered, never an invalid image or generic 422', async () => {
  for (const code of ['AI_IMAGE_UNSUPPORTED', 'AI_IMAGE_INVALID', undefined]) {
    const svc = createOrbitAI(async (_, o) => o.method === 'GET'
      ? Response.json({...balance, screenshotAvailable:true, screenshotProfile:'config-2'})
      : Response.json({code, error:'private upstream details'}, {status:422}));
    const q = await svc.run(1, quota);
    assert.equal(q.screenshotProfile,'config-2');
    const response = await svc.run(1, {...question, session:q.session, imagePng:'iVBORw0KGgoAAA'});
    assert.deepEqual(response, {error:code === 'AI_IMAGE_UNSUPPORTED' ? 'visionDenied' : 'imageUnsupported'});
  }
});
