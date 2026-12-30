import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import React from 'react';
import type { OrbitLoginGuard } from '../../domain/orbitCloudBackup';
import { createDomRenderer, dispatchDomEvent, installDomEnvironment, runWithAct } from '../test-support/renderReactDom.tsx';

test('pending team invite offers verify-email and opens only the existing account-security destination', async () => {
  const dom=installDomEnvironment();
  const render=await createDomRenderer(dom.document);
  const {OrbitTeamsPanel}=await import('./OrbitTeamsPanel');
  const {I18nProvider}=await import('../../application/i18n/I18nProvider');
  const opened:string[]=[], teamId=randomUUID(), token=randomUUID();
  Object.defineProperty(dom.window,'netcatty',{configurable:true,value:{
    orbitTeam: async (t:string,c:{kind:string})=>{
      assert.equal(t,token);
      if(c.kind==='list')return {teams:[],unlocked:true,invites:[{teamId,name:'Demo',role:'viewer'}]};
      if(c.kind==='accept')throw new Error('TEAM_EMAIL_VERIFICATION_REQUIRED');
      return null;
    },
    openExternal:async (url:string)=>{opened.push(url);},
  }});
  const button=(name:string)=>Array.from(dom.document.querySelectorAll('button')).find(b=>b.textContent?.trim()===name);
  const click=async(name:string)=>{const b=button(name);assert.ok(b,name);await dispatchDomEvent(b,new dom.window.MouseEvent('click',{bubbles:true}));};
  try {
    await render.render(<I18nProvider locale="en"><OrbitTeamsPanel token={token} canCreate={false}/></I18nProvider>);
    await runWithAct(()=>new Promise<void>(r=>setTimeout(r,15)));
    await click('Accept');
    assert.match(dom.document.querySelector('[role=alert]')?.textContent??'',/verify your sign-in email/i);
    assert.equal(opened.length,0);
    await click('Verify email address');
    assert.deepEqual(opened,['https://orbitssh.com/account.html?panel=security']);
  } finally {await render.unmount();dom.cleanup();}
});

for (const source of ['lock','unmount']) test('pending desktop sign-in cancels on '+source+' before provider persistence',async()=>{
  const dom=installDomEnvironment();
  const extras=['MutationObserver','NodeFilter','HTMLInputElement'] as const;
  const old=extras.map(k=>Object.getOwnPropertyDescriptor(globalThis,k));
  extras.forEach(k=>Object.defineProperty(globalThis,k,{configurable:true,value:dom.window[k]}));
  const render=await createDomRenderer(dom.document);
  const {OrbitCloudLoginDialog}=await import('./OrbitCloudLoginDialog');
  const {I18nProvider}=await import('../../application/i18n/I18nProvider');
  const token=randomUUID(); let listener:((s:{locked:boolean})=>void)|undefined;
  let issued=true, closed=0, writes=0, finish!:()=>void, started!:()=>void, guard:OrbitLoginGuard|undefined;
  const pending=new Promise<void>(r=>{finish=r;}), ready=new Promise<void>(r=>{started=r;});
  Object.defineProperty(dom.window,'netcatty',{configurable:true,value:{
    orbitCloudLogin:async()=>({type:'connected',token,email:randomUUID()+'@example.invalid',endpoint:'https://orbitssh.com/api/sync/desktop/v1/vault'}),
    orbitCloudVerify:async()=>{throw new Error('unexpected');},
    orbitCloudLoginLease:(action:string,t:string)=>{
      if(t!==token||!issued)return false;
      if(action==='abandon'||action==='commit')issued=false;
      return true;
    },
    onAppLockRuntimeStateChanged:(cb:typeof listener)=>{listener=cb;return ()=>{listener=undefined;};},
  }});
  let mounted=true;
  try {
    await render.render(<I18nProvider locale="en"><OrbitCloudLoginDialog onClose={()=>{closed++;}}
      onConnect={async (_cfg,g)=>{guard=g;started();await pending;g.assertActive();writes++;g.commit();}}/></I18nProvider>);
    const form=dom.document.querySelector('form');assert.ok(form);
    await dispatchDomEvent(form,new dom.window.Event('submit',{bubbles:true,cancelable:true}));await ready;
    if(source==='lock'){await runWithAct(()=>listener?.({locked:true}));}
    else {await render.unmount();mounted=false;}
    assert.equal(issued,false);assert.equal(guard?.signal.aborted,true);
    await runWithAct(async()=>{finish();await pending;});
    assert.equal(writes,0);assert.equal(closed,0);
  } finally {
    if(mounted)await render.unmount();
    // Radix restores focus on the next task; retain this DOM realm until then.
    await new Promise<void>(resolve=>setTimeout(resolve,0));
    extras.forEach((k,i)=>{if(old[i])Object.defineProperty(globalThis,k,old[i]!);else Reflect.deleteProperty(globalThis,k);});
    dom.cleanup();
  }
});
