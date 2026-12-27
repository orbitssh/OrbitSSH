import assert from 'node:assert/strict';
import test from 'node:test';
import type { ServerBillingRecord } from '../../domain/serverBilling';
import { billForm, filterBills, validatedBill } from './billingFormModel';
const row = (id: string, dueDate: string, patch: Partial<ServerBillingRecord> = {}): ServerBillingRecord => ({
  id,
  hostId: id,
  label: 'Server ' + id,
  dueDate,
  amountMinor: 625,
  currency: 'USD',
  period: 'monthly',
  revision: 1,
  renewals: [],
  status: 'active',
  remindersEnabled: true,
  ...patch,
});
test('form round-trips editable decimals, custom periods and inherited timing without assigning a default date', () => {
  const r = row('one', '', { amountMinor: 1001, currency: 'KWD', period: 'custom', customDays: 60 });
  assert.equal(billForm(r).price, '1.001');
  assert.equal(billForm(row('two', '', { currency: 'JPY' })).price, '625');
  assert.deepEqual(validatedBill(billForm(r)), {
    amountMinor: 1001,
    currency: 'KWD',
    period: 'custom',
    dueDate: '',
    customDays: 60,
    remindersEnabled: true,
  });
  assert.equal(validatedBill({ ...billForm(), price: '0' })?.amountMinor, 0);
  assert.equal(validatedBill(billForm()), null);
  assert.equal(validatedBill({ ...billForm(r), customDays: '2e2' }), null);
  assert.equal(validatedBill({ ...billForm(r), price: '1.0001' }), null);
});
test('status/search filters, archive and due sorting do not treat undated records as overdue', () => {
  const rows = [
    row('x', ''),
    row('z', '2027-01-04'),
    row('b', '2026-12-31'),
    row('a', '2026-12-01'),
    row('c', '2026-12-01', { status: 'archived' }),
  ];
  const opts = { today: '2026-12-27', query: '', descending: false, labels: new Map([['x', 'Renamed VPS']]) };
  const ids = (filter: Parameters<typeof filterBills>[1]['filter'], extra = {}) =>
    filterBills(rows, { ...opts, filter, ...extra }).map((r) => r.id);
  assert.deepEqual(ids('all'), ['a', 'b', 'z', 'x']);
  assert.deepEqual(ids('all', { descending: true }), ['z', 'b', 'a', 'x']);
  assert.deepEqual(ids('due'), ['a', 'b']);
  assert.deepEqual(ids('undated'), ['x']);
  assert.deepEqual(ids('archiveList'), ['c']);
  assert.deepEqual(ids('all', { query: 'rename' }), ['x']);
});
