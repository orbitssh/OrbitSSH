import assert from 'node:assert/strict';
import test from 'node:test';
import { billingToday } from '../../domain/serverBilling';
import { DEFAULT_REMINDER_SETTINGS as defaults, MUTED_REMINDER_SETTINGS as off,
  dueReminders, dispatchDueReminders, reminderChannel, validateReminderSettings } from '../../domain/billingReminders';
import { reserveBillingReminders, reminderDigest } from '../../infrastructure/persistence/billingReminderClaims';
import { decodeReminderSettings } from '../../infrastructure/persistence/billingReminderSettings';
import { installFakeIndexedDb } from './testSupport/fakeIndexedDb';

const row = { id: 'synthetic-only-a', status: 'active' as const, remindersEnabled: true, dueDate: '2026-03-10' };
const day = (d: string, settings = defaults) => dueReminders([row], d, settings).map(r => r.threshold);

test('thresholds catch up only the nearest window, including startup overdue', () => {
  assert.deepEqual(day('2026-02-01'), []);
  assert.deepEqual(day('2026-02-08'), [30]);
  assert.deepEqual(day('2026-03-04'), [7]);
  assert.deepEqual(day('2026-03-09'), [1]);
  assert.deepEqual(day('2026-03-10'), [0]);
  assert.deepEqual(day('2026-05-01'), [0]);
  assert.deepEqual(day('2026-03-11', {...defaults, days:[5]}), []);
});

test('archive, missing expiry, invalid date, disabled server or no channels never trigger', () => {
  const empty = dueReminders([{...row, status: 'archived'}, {...row, dueDate:''},
    {...row, remindersEnabled:false}, {...row, dueDate:'2026-02-29'}], '2026-03-09', defaults);
  assert.deepEqual(empty, []);
  assert.deepEqual(day('2026-03-09', off), []);
});

test('live default thresholds, explicit per-record overrides and active detached obligations', () => {
  const records = [{...row, hostId:null}, {...row, id:'override', reminderDays:[3]},
    {...row, id:'empty', reminderDays:[]}];
  assert.deepEqual(dueReminders(records, '2026-03-08', {...defaults, days:[5]})
    .map(r => [r.id,r.threshold]), [[row.id, 5], ['override',3]]);
});

test('DST and local midnight use calendar dates, not elapsed 24-hour intervals', () => {
  const original = process.env.TZ;
  try {
    process.env.TZ = 'America/New_York';
    const due = [{...row, dueDate:'2026-03-10'}];
    assert.deepEqual(dueReminders(due, billingToday(new Date('2026-03-09T03:59:59Z')), defaults).map(r=>r.threshold), [7]);
    assert.deepEqual(dueReminders(due, billingToday(new Date('2026-03-09T04:00:00Z')), defaults).map(r=>r.threshold), [1]);
    process.env.TZ = 'Pacific/Honolulu';
    assert.deepEqual(dueReminders(due, billingToday(new Date('2026-03-09T04:00:00Z')), defaults).map(r=>r.threshold), [7]);
  } finally {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  }
});

test('unreadable/corrupt settings fail closed; omitted and intentionally empty are distinct', () => {
  assert.deepEqual(decodeReminderSettings(null), defaults);
  assert.deepEqual(decodeReminderSettings('{broken'), off);
  assert.deepEqual(decodeReminderSettings('{"days":[7],"inApp":true}'), off);
  assert.equal(validateReminderSettings({...defaults, days:[-1]}), null);
  assert.equal(validateReminderSettings({...defaults, days:[366]}), null);
  assert.equal(validateReminderSettings({...defaults, days:[1.5]}), null);
  assert.deepEqual(validateReminderSettings({...defaults, days:[0,5,0]}), {...defaults,days:[5,0]});
  assert.deepEqual(validateReminderSettings({...defaults, days:[]}), {...defaults,days:[]});
});

test('two enabled channels select one visible presentation; hidden app-only defers', () => {
  assert.equal(reminderChannel(defaults, false), null);
  assert.equal(reminderChannel({...defaults,system:true}, true), 'inApp');
  assert.equal(reminderChannel({...defaults,system:true}, false), 'system');
  assert.equal(reminderChannel({ ...defaults,inApp:false,system:true }, true), 'system');
  assert.equal(reminderChannel(off, true), null);
});

test('durable opaque receipts dedupe subsequent windows/restarts and clock rollback; renewal is separate', async () => {
  const fake = installFakeIndexedDb();
  try {
    const key = await reminderDigest(row);
    assert.match(key, /^[0-9a-f]{64}$/);
    const claim = (threshold: number) => reserveBillingReminders([{key, threshold}], () => true);
    assert.equal((await claim(7)).count, 1);
    assert.equal((await claim(7)).count, 0);
    assert.equal((await claim(30)).count, 0);
    assert.equal((await claim(1)).count, 1);
    assert.equal((await claim(7)).count, 0);
    const next = await reminderDigest({...row, dueDate:'2026-04-10'});
    assert.notEqual(next, key);
    assert.equal((await reserveBillingReminders([{key:next,threshold:7}], () => true)).count, 1);
    const disk = JSON.stringify(fake.db.dumpStore('receipts'));
    assert.ok(!disk.includes(row.id) && !disk.includes(row.dueDate));
  } finally { fake.restore(); }
});

test('re-lock/workspace switch during claim prevents delivery and allows catch-up after unlock', async () => {
  const fake = installFakeIndexedDb();
  try {
    let active = true; let sent = 0;
    const claim = [{key:'synthetic',threshold:0}];
    await dispatchDueReminders({
      active: () => active, claims: async () => claim,
      reserve: async (...args) => { const result = await reserveBillingReminders(...args); active = false; return result; },
      deliver: () => { sent++; return true; },
    });
    assert.equal(sent, 0);
    assert.deepEqual(fake.db.dumpStore('receipts'), []);
    active = true;
    const ports = {active: () => active, claims: async () => claim, reserve: reserveBillingReminders,
      deliver: () => { sent++; return true; }};
    await dispatchDueReminders(ports);
    await dispatchDueReminders(ports);
    assert.equal(sent, 1);
  } finally { fake.restore(); }
});

test('undeliverable OS-only or failing store never falls back to other channels or consumes the alert', async () => {
  const fake = installFakeIndexedDb();
  try {
    const key = 'synthetic';
    const ports = { active: () => true, claims: async () => [{key,threshold:7}], reserve: reserveBillingReminders,
      deliver: () => false };
    await dispatchDueReminders(ports);
    assert.deepEqual(fake.db.dumpStore('receipts'), []);
    let sent = false;
    await assert.rejects(dispatchDueReminders({...ports, reserve: async () => {throw new Error('disk');},
      deliver: () => (sent = true)}), /disk/);
    assert.equal(sent, false);
  } finally { fake.restore(); }
});

test('release cannot erase a newer reservation by a different window', async () => {
  const fake = installFakeIndexedDb();
  try {
    const key = 'synthetic';
    const attempt = await reserveBillingReminders([{key,threshold:7}], () => true);
    const newer = await reserveBillingReminders([{key,threshold:1}], () => true);
    assert.equal(newer.count, 1);
    await attempt.release();
    assert.equal((await reserveBillingReminders([{key,threshold:1}], () => true)).count, 0);
  } finally { fake.restore(); }
});
