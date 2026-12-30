import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { createDomRenderer, dispatchDomEvent, installDomEnvironment } from '../test-support/renderReactDom.tsx';

test('Cloud sign-in form requests user verification without automatically opening a browser or retrying passwords, then continues MFA', async () => {
  const dom = installDomEnvironment();
  const extras = ['MutationObserver', 'NodeFilter', 'HTMLInputElement'] as const;
  const previous = extras.map(k => Object.getOwnPropertyDescriptor(globalThis, k));
  for (const k of extras) Object.defineProperty(globalThis, k, {configurable:true, value:dom.window[k]});
  const render = await createDomRenderer(dom.document);
  const { OrbitCloudLoginDialog } = await import('./OrbitCloudLoginDialog.tsx');
  const { I18nProvider } = await import('../../application/i18n/I18nProvider.tsx');
  const id = randomUUID(), expiresAt = Date.now() + 60_000;
  let ready = false;
  const calls: string[] = [];
  const email = randomUUID() + "@example.invalid", code = String(randomInt(100000,1000000));
  const opaque = () => randomBytes(32).toString('base64url');
  const token = opaque(), mfaChallenge = opaque(), password = opaque();
  const bridge = {
    orbitCloudLoginLease: (action: string, candidate: string) => token === candidate && ['check','commit'].includes(action),
    orbitCloudLogin: async (input: {captchaId?:string}) => {
      calls.push(input.captchaId ? 'retry' : 'login');
      if (!input.captchaId) return {type:'human',challengeId:id,expiresAt};
      assert.equal(input.captchaId,id);
      return {type:'challenge',challenge: mfaChallenge,methods:['totp']};
    },
    orbitCloudCaptcha: async (action: string, challengeId: string) => {
      assert.equal(challengeId,id);calls.push(action);
      return action==='poll' ? (ready?'ready':'pending') : 'opened';
    },
    orbitCloudVerify: async (input: {challenge:string,code:string}) => {
      assert.equal(input.challenge,mfaChallenge);assert.equal(input.code,code);calls.push('mfa');
      return {type:'connected',email,token,endpoint:'https://cloud.example.invalid/vault'};
    },
  };
  Object.defineProperty(dom.window,'netcatty',{configurable:true,value:bridge});
  const type = async (selector:string,value:string) => {
    const el = dom.document.querySelector<HTMLInputElement>(selector);assert.ok(el);
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,'value')!.set!;
    setter.call(el,value);await dispatchDomEvent(el,new dom.window.Event('input',{bubbles:true}));
  };
  const submit = async () => {
    const form=dom.document.querySelector('form');assert.ok(form);
    await dispatchDomEvent(form,new dom.window.Event('submit',{bubbles:true,cancelable:true}));
  };
  try {
    await render.render(<I18nProvider locale="en"><OrbitCloudLoginDialog initialEmail={email}
      onClose={()=>{calls.push('close');}} onConnect={async (config,guard)=>{ assert.equal(config.token,token);guard.assertActive();guard.commit();calls.push('connect'); }} /></I18nProvider>);
    await type('#orbit-cloud-password',password);await submit();
    assert.deepEqual(calls,['login']);
    assert.match(dom.document.querySelector('[role=status]')?.textContent ?? '',/Complete the security check/);
    const open=Array.from(dom.document.querySelectorAll('button')).find(x=>x.textContent==='Open verification page');assert.ok(open);
    await dispatchDomEvent(open,new dom.window.MouseEvent('click',{bubbles:true,cancelable:true}));
    await submit();
    assert.deepEqual(calls,['login','open','poll']); // no second password request
    assert.match(dom.document.querySelector('[role=alert]')?.textContent ?? '',/Finish the security check in your browser, then try again/);
    ready=true;await submit();
    assert.deepEqual(calls,['login','open','poll','poll','retry']);
    await type('#orbit-cloud-code',code);await submit();
    assert.deepEqual(calls,['login','open','poll','poll','retry','mfa','connect','close']);
  } finally {
    await render.unmount();
    await new Promise<void>(resolve=>setTimeout(resolve,0)); // deferred Radix focus cleanup
    extras.forEach((k,i)=>{const p=previous[i];if(p)Object.defineProperty(globalThis,k,p);else Reflect.deleteProperty(globalThis,k);});
    dom.cleanup();
  }
});
