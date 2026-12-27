import {test} from 'node:test';
import assert from 'node:assert/strict';
import { createServerBillingStore, mergeBillingBackup } from './serverBillingStore';
import { applyBillingChange, type ServerBillingDraft } from '../../domain/serverBilling';

const draft: ServerBillingDraft = {dueDate:'2026-12-31',currency:'EUR',amountMinor:1200,period:'monthly',remindersEnabled:true};
const change = {type:'host' as const,hostId:'h1',label:'private.example',draft,expectedRevision:null};
const fixture = () => {
  const state = {raw:null as string|null, n:0, enabled:true, secure:true, restoring:false, writeOK:true,
    beforeSeal:undefined as undefined | (()=>void), duringDecrypt:undefined as undefined | (()=>void), weak:false};
  const secrets = new Map<string,string>();
  let tail = Promise.resolve();
  const seal = (plain: string): string => {
    const blob = 'enc:v1:'+Buffer.from('v10'+String(++state.n).padStart(32,'0')).toString('base64');
    secrets.set(blob,plain); return blob;
  };
  const deps = {
    read:()=>state.raw, write:(v:string)=>{if (state.writeOK) state.raw=v; return state.writeOK;},
    access:async()=>state.enabled, protection:async()=>state.secure, restoring:async()=>state.restoring,
    id:()=>String(++state.n),today:()=> '2026-12-28',
    encrypt:async(v:string)=>{state.beforeSeal?.();return state.weak?v:seal(v);},
    decrypt:async(v:string)=>{state.duringDecrypt?.();return secrets.get(v)??v;},
    lock:<T>(work:()=>Promise<T>)=>{const out=tail.then(work);tail=out.then(()=>{},()=>{});return out;},
  };
  return {store:createServerBillingStore(deps),state,seal,deps};
};
test('persist ciphertext only; unavailable keychain, plaintext fallback & full quota do not touch previous value', async()=>{
  const f=fixture();await f.store.mutate(change);
  const raw=f.state.raw; assert.ok(raw && !raw.includes('private'));assert.equal(f.store.backupCiphertext(),raw);
  const next={...change,label:'new',expectedRevision:1};
  f.state.weak=true;await assert.rejects(f.store.mutate(next),/secure-storage/);
  f.state.weak=false;f.state.secure=false;await assert.rejects(f.store.mutate(next),/secure-storage/);
  f.state.secure=true;f.state.writeOK=false;await assert.rejects(f.store.mutate(next),/write-failed/);
  assert.equal(f.state.raw,raw);assert.equal((await f.store.read())[0].label,'private.example');
});
test('unreadable/unknown-version ciphertext is not overwritten, even when UI expects zero records',async()=>{
  const f=fixture();
  for(const raw of [f.seal('{"version":2,"records":[]}'),'not-ciphertext','enc:v1:djEwYmFk']) {
    f.state.raw=raw;await assert.rejects(f.store.read(),/unreadable/);
    await assert.rejects(f.store.mutate(change),/unreadable/);assert.equal(f.state.raw,raw);
  }
});
test('cover/locked workspaces cannot read/write; locking mid-decrypt or mid-encrypt fails closed',async()=>{
  const f=fixture();await f.store.mutate(change);const raw=f.state.raw;
  f.state.enabled=false;await assert.rejects(f.store.read(),/locked/);
  await assert.rejects(f.store.mutate({...change,expectedRevision:1}),/locked/);
  f.state.enabled=true;f.state.duringDecrypt=()=>{f.state.enabled=false;};
  await assert.rejects(f.store.read(),/locked/);
  f.state.enabled=true;f.state.duringDecrypt=undefined;
  f.state.beforeSeal=()=>{f.state.enabled=false;};
  await assert.rejects(f.store.mutate({...change,expectedRevision:1}),/locked/);assert.equal(f.state.raw,raw);
});
test('serialized unrelated edits merge; stale edits, interrupted store changes and vault restore fail closed',async()=>{
  const f=fixture();
  await Promise.all([f.store.mutate(change),f.store.mutate({...change,hostId:'h2'})]);
  assert.equal((await f.store.read()).length,2);
  const edits=await Promise.allSettled([f.store.mutate({...change,label:'one',expectedRevision:1}),f.store.mutate({...change,label:'two',expectedRevision:1})]);
  assert.deepEqual(edits.map(e=>e.status),['fulfilled','rejected']);
  f.state.restoring=true;await assert.rejects(f.store.mutate({...change,expectedRevision:2}),/busy/);
  f.state.restoring=false;
  const replacement=f.seal('{"version":1,"records":[]}');
  f.state.beforeSeal=()=>{f.state.raw=replacement;};
  await assert.rejects(f.store.mutate({...change,expectedRevision:2}),/conflict/);
  assert.equal(f.state.raw,replacement);
});
test('backup restores missing records, legacy absence preserves ledger, foreign key does not clear data',async()=>{
  const f=fixture();await f.store.mutate(change);
  const snapshot=f.store.backupCiphertext();assert.ok(snapshot);
  await f.store.mutate({...change,hostId:'h2'});
  await(await f.store.prepareRestore(undefined))();assert.equal((await f.store.read()).length,2);
  await(await f.store.prepareRestore(snapshot))();assert.equal((await f.store.read()).length,2);
  const other=fixture();await assert.rejects(other.store.prepareRestore(snapshot),/unreadable/);assert.equal(other.state.raw,null);
  f.state.raw=null;await(await f.store.prepareRestore(snapshot))();
  assert.equal((await f.store.read())[0].label,'private.example');
});
test('old restore cannot resurrect archived/removed host, lose newer payments, or overwrite divergent immutable history',async()=>{
  const f=fixture(); await f.store.mutate(change);
  const [original]=await f.store.read();
  await f.store.mutate({type:'renew',id:original.id,expectedRevision:1,input:{...draft,dueDate:'2027-01-31',paidDate:'2026-12-28'}});
  const withHistory=await f.store.read();
  await f.store.mutate({type:'detach',items:[{hostId:'h1',expectedRevision:2}],mode:'archive'});
  const archived=await f.store.read();assert.strictEqual(mergeBillingBackup(archived,withHistory),archived);
  const missing=[{...archived[0],renewals:[]}];
  const restored=mergeBillingBackup(missing,withHistory);
  assert.equal(restored[0].hostId,null);assert.equal(restored[0].status,'archived');
  assert.equal(restored[0].renewals.length,1);assert.equal(restored[0].revision,missing[0].revision+1);
  const divergent=[{...withHistory[0],renewals:[{...withHistory[0].renewals[0],amountMinor:1}]}];
  assert.throws(()=>mergeBillingBackup(archived,divergent),/restore-conflict/);
  const replacement=applyBillingChange([],change,{id:()=>'different',today:'2026-12-28'});
  assert.throws(()=>mergeBillingBackup(replacement,withHistory));
});
test('missing expected bill does not block removal of an untracked SSH node; existing unreadable bill blocks accidental detach',async()=>{
  const f=fixture();f.state.secure=false;
  await f.store.mutate({type:'detach',items:[{hostId:'missing',expectedRevision:null}],mode:'archive'});
  assert.equal(f.state.raw,null);f.state.raw='invalid';
  await assert.rejects(f.store.mutate({type:'detach',items:[{hostId:'h1',expectedRevision:null}],mode:'archive'}),/unreadable/);
});

test('host transaction failure/lock before callback does not archive or detach the still-existing host', async()=>{
  const f=fixture();await f.store.mutate(change);const original=f.state.raw;
  const detach={type:'detach' as const,items:[{hostId:'h1',expectedRevision:1}],mode:'archive' as const};
  let called=0;
  await assert.rejects(f.store.detachAfterRemoval(detach,async()=>{called++;throw new Error('vault-superseded');}),/vault-superseded/);
  assert.equal(called,1);assert.equal(f.state.raw,original);
  await assert.rejects(f.store.detachAfterRemoval({...detach,items:[{hostId:'h1',expectedRevision:null}]},()=>{called++;}),/conflict/);
  assert.equal(called,1);
  f.state.beforeSeal=()=>{f.state.enabled=false;};
  await assert.rejects(f.store.detachAfterRemoval(detach,()=>{called++;}),/locked/);
  assert.equal(called,1);assert.equal(f.state.raw,original);
});
test('successful deletion archives only after host commit; post-delete failure keeps finances for manual repair', async()=>{
  const f=fixture();await f.store.mutate(change);const original=f.state.raw;
  const detach={type:'detach' as const,items:[{hostId:'h1',expectedRevision:1}],mode:'archive' as const};
  assert.equal(await f.store.detachAfterRemoval(detach,async()=>{
    assert.equal((await f.store.read())[0].hostId,'h1');
    f.state.writeOK=false;
  }),'billing-failed');
  assert.equal(f.state.raw,original);
  f.state.writeOK=true;
  assert.equal(await f.store.detachAfterRemoval(detach,async()=>{assert.equal(f.state.raw,original);}), 'done');
  assert.equal((await f.store.read())[0].status,'archived');
});
test('concurrent bill changes cannot cross a preflighted deletion holding the same ledger lock', async()=>{
  const f=fixture();await f.store.mutate(change);
  let entered!:()=>void, release!:()=>void;
  const start=new Promise<void>(r=>{entered=r;}); const gate=new Promise<void>(r=>{release=r;});
  const first=f.store.detachAfterRemoval({type:'detach',items:[{hostId:'h1',expectedRevision:1}],mode:'keep'},
    async()=>{entered();await gate;});
  await start;
  let finished=false;
  const second=f.store.mutate({...change,expectedRevision:1}).finally(()=>{finished=true;});
  await Promise.resolve();assert.equal(finished,false);
  const rejects=assert.rejects(second,/conflict/); release();
  assert.equal(await first,'done');await rejects;
  const [record]=await f.store.read();assert.equal(record.hostId,null);assert.equal(record.status,'active');
});
