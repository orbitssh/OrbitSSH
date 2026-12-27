const assert = require('node:assert/strict');
const test = require('node:test');
const { canUseServerOperations } = require('./serverOperationsAccess.cjs');
test('server tools require a known unlocked primary workspace', () => {
  for (const state of [null, {}, {initialized:false,locked:false},{initialized:true},{initialized:true,locked:true}]) assert.equal(canUseServerOperations(null,state),false);
  assert.equal(canUseServerOperations(null,{initialized:true,locked:false}),true);
  for(const profile of [{},{retired:true},{cloudTicket:'test'}]) assert.equal(canUseServerOperations(profile,{initialized:true,locked:false}),false);
});
