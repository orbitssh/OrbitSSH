import assert from 'node:assert/strict';
import test from 'node:test';
import en from './locales/en.ts';
import { selectEnglishCountForm } from './englishCountForms.ts';

test('English singular forms keep the same interpolation inputs as their plural counterparts', () => {
  const tokens = (value: string) => [...value.matchAll(/\{+(\w+)\}+/g)].map(m => m[1]).sort();
  const counts = { count: 1, n: 1, hours: 1, days: 1 };
  let variants = 0;
  for (const [key, plural] of Object.entries(en)) {
    const one = selectEnglishCountForm(key, plural, counts);
    if (one !== plural) {
      variants++;
      assert.deepEqual(tokens(one), tokens(plural), key);
    }
    assert.equal(selectEnglishCountForm(key, plural, { count: 2, n: 30, hours: 24, days: 30 }), plural);
  }
  assert.ok(variants >= 30);
  assert.equal(selectEnglishCountForm('serverBilling.days', en['serverBilling.days'], { n: 1 }), '{n} day');
  assert.equal(selectEnglishCountForm('serverBilling.days', en['serverBilling.days'], { n: 30 }), '{n} days');
  assert.equal(selectEnglishCountForm('sftp.itemsCount', en['sftp.itemsCount'], { count: 1 }), '{count} item');
  assert.equal(selectEnglishCountForm('unknown.message', '{name}', { count: 1 }), '{name}');
});
