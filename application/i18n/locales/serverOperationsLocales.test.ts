import assert from 'node:assert/strict';
import test from 'node:test';
import en from './en';
import es from './es';
import ru from './ru';
import ar from './ar';
import cn from './zh-CN';
import tw from './zh-TW';
import { serverOperationsMessages } from './en/serverOperations';
test('all server operations copy has matching placeholders in six locales',()=>{
  for(const [key,english] of Object.entries(serverOperationsMessages)){
    for(const messages of [en,cn,tw,es,ru,ar]){
      assert.ok(messages[key],key);assert.deepEqual(messages[key].match(/\{\w+\}/g)?.sort()??[],english.match(/\{\w+\}/g)?.sort()??[],key);
    }
  }
  assert.equal(cn['vault.nav.serverMonitor'],'服务器监控');assert.equal(cn['serverBilling.title'],'服务器账单');
});
