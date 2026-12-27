import assert from 'node:assert/strict';
import test from 'node:test';
import type { Host } from '../../domain/models';
import { confirmHostPersistence } from './hostPersistenceReceipt';
const expected={id:'h',label:'private',hostname:'example.invalid',tags:[],os:'linux',createdAt:1} as Host;
test('fire-and-forget, failed, or superseded host writes cannot authorize a billing change',async()=>{
  for(const r of [undefined,null,false,'failed','superseded','pending']) assert.equal(await confirmHostPersistence(r,expected,async()=>{throw Error('unexpected read');}),false);
});
test('a row optimistically marked unchanged must already exist in persisted data',async()=>{
  assert.equal(await confirmHostPersistence('unchanged',expected,async()=>[]),false);
  assert.equal(await confirmHostPersistence('unchanged',expected,async()=>[{id:'other'} as Host]),false);
  assert.equal(await confirmHostPersistence('unchanged',expected,async()=>[{...expected,order:10}]),true);
  assert.equal(await confirmHostPersistence('unchanged',expected,async()=>[{...expected,label:'old'}]),false);
  assert.equal(await confirmHostPersistence('written',expected,async()=>[]),true);
});
