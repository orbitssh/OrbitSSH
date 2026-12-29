import test from 'node:test';
import assert from 'node:assert/strict';
import { orbitTurnError, sendOrbitTurn } from './orbitChatTurn';
import type { OrbitAIRequest, OrbitAIResponse } from '../../domain/orbitAI';

const quota = {session:'mock-session', model:'mimo-v2.6-flash', available:true, remaining:100000, screenshotAvailable:true};
const image = {mediaType:'image/png', base64Data:'fixture', filePath:'/private/desktop.png'};

test('cloud chat does not need a third-party provider and sends only the current question and prepared image', async () => {
  const sent: OrbitAIRequest[] = [];
  const answer = {content:'translated', billed:120, remaining:99880, model:quota.model};
  const result = await sendOrbitTurn(quota, 'translate', [image], new AbortController().signal,
    async input => { sent.push(input); return answer; }, async ()=>'prepared');
  assert.deepEqual(result,answer);
  assert.equal(sent.length,1);
  assert.equal(sent[0].kind,'chat');
  if(sent[0].kind==='chat') {
    assert.equal(sent[0].text,'translate');
    assert.equal(sent[0].imagePng,'prepared');
    assert.ok(!JSON.stringify(sent[0]).includes('private'));
  }
});

test('older servers, extra attachments, zero credit and skills fail before sending', () => {
  assert.equal(orbitTurnError({...quota,screenshotAvailable:undefined},'x',[image],[]),'visionDenied');
  assert.equal(orbitTurnError(quota,'x',[image,image],[]),'imageUnsupported');
  assert.equal(orbitTurnError(quota,'x',[{...image,mediaType:'text/plain'}],[]),'unsupportedContext');
  assert.equal(orbitTurnError({...quota,remaining:0},'x',[],[]),'empty');
  assert.equal(orbitTurnError(quota,'x',[],['skill']),'unsupportedContext');
  assert.equal(orbitTurnError(quota,'x',[],[]),undefined);
});

test('stop cancels only the current paid message, never posts after cancellation during encoding', async () => {
  const c = new AbortController();
  const calls: OrbitAIRequest[] = [];
  let resolve!: (value:OrbitAIResponse)=>void;
  const pending = new Promise<OrbitAIResponse>(r=>{resolve=r;});
  const request = async (input:OrbitAIRequest) => {
    calls.push(input);
    if (input.kind==='cancel') resolve({error:'cancelled'});
    return pending;
  };
  const sent=sendOrbitTurn(quota,'question',[],c.signal,request);
  c.abort();
  assert.deepEqual(await sent,{error:'cancelled'});
  assert.equal(calls[0].kind,'chat');
  if(calls[0].kind==='chat') assert.deepEqual(calls[1],{kind:'cancel',session:quota.session,id:calls[0].id});
  const other=new AbortController();
  await sendOrbitTurn(quota,'x',[image],other.signal,request,async()=>{other.abort();return 'image';});
  assert.equal(calls.length,2);
});

test('a rejected screenshot blocks repeated uploads but permits text and a changed cloud config', async () => {
  const q = { ...quota, screenshotProfile: 'custom' };
  let calls = 0;
  const send = () => sendOrbitTurn(q, 'read', [image], new AbortController().signal,
    async () => { calls++; return { error:'visionDenied' }; }, async () => 'png');
  assert.deepEqual(await send(), {error:'visionDenied'});
  assert.deepEqual(await send(), {error:'visionDenied'});
  assert.equal(calls, 1);
  assert.equal(orbitTurnError(q, 'read', [], []), undefined);
  assert.equal(orbitTurnError({...q,screenshotProfile:'new'}, 'read', [image], []), undefined);
});
