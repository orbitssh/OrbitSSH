import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBillingChange as apply, billingDayDifference, billingToday, decodeBillingLedger, formatBillingAmount,
  isBillingDate, nextBillingDate, normalizeBillingDraft, parseBillingAmount, summarizeServerBilling,
  type ServerBillingDraft, type ServerBillingRecord,
} from './serverBilling';

let n = 0;
const env = {id: () => 'id-' + (++n), today: '2026-12-28'};
const draft: ServerBillingDraft = {dueDate: '2026-12-31', currency: 'USD', amountMinor: 1499, period:'monthly', remindersEnabled: true};
const add = (hostId='h1', patch: Partial<ServerBillingDraft> = {}, rows: ServerBillingRecord[] = []) =>
  apply(rows, {type:'host', hostId, label:hostId, draft:{...draft,...patch}, expectedRevision:null}, env);
const renew = (rows: ServerBillingRecord[], incoming: Partial<ServerBillingDraft> & {paidDate?:string} = {}) =>
  apply(rows, {type:'renew', id:rows[0].id, expectedRevision:rows[0].revision,
    input:{...draft, dueDate:'2027-01-31', ...incoming}}, env);

test('date-only arithmetic: real dates, leap days, month-end, DST boundaries and local calendar', () => {
  for (const s of ['2027-02-29','2027-04-31','2026-1-2','2026-12-28T00:00Z','',null]) assert.equal(isBillingDate(s),false);
  assert.equal(isBillingDate('2028-02-29'),true);
  assert.equal(nextBillingDate('2027-01-31','monthly'),'2027-02-28');
  assert.equal(nextBillingDate('2028-02-29','yearly'),'2029-02-28');
  assert.equal(nextBillingDate('2026-11-30','quarterly'),'2027-02-28');
  assert.equal(nextBillingDate('2026-12-31','custom',1),'2027-01-01');
  assert.equal(nextBillingDate('9999-12-31','monthly'),null);
  assert.equal(nextBillingDate('2026-12-31','once'),null);
  assert.equal(billingDayDifference('2026-03-07','2026-03-09'),2);
  assert.equal(billingToday(new Date(2026,11,28,23,59)), '2026-12-28');
});
test('decimal prices have minor currency precision; free is not unknown and malformed prices rejected', () => {
  for (const [s,c,want] of [['0','USD',0],['','USD',null],['0.29','USD',29],['4','JPY',4],['4.0','JPY',null],
    ['1.234','KWD',1234],['1.2354','KWD',null],['1e5','USD',null],['-0.01','USD',null],
    ['2.00','ZZZ',null],['1,00','EUR',null],['0x12','USD',null],['999999999999999999','USD',null]] as const) {
    assert.equal(parseBillingAmount(s,c),want);
  }
  assert.match(formatBillingAmount(1234,'KWD','en'), /1\.234/);
});
test('optional expiry and live reminder inheritance work; invalid terms are refused', () => {
  assert.equal(normalizeBillingDraft({...draft,reminderDays:undefined}).reminderDays,undefined);
  assert.deepEqual(normalizeBillingDraft({...draft,reminderDays:[1,7,1,0]}).reminderDays,[7,1,0]);
  assert.deepEqual(normalizeBillingDraft({...draft,reminderDays:[]}).reminderDays,[]);
  for (const patch of [{amountMinor:1.2},{amountMinor:-1},{amountMinor:Infinity},{dueDate:'2026-02-30'},
    {currency:'ZZZ'},{period:'weekly'},{period:'custom'},{period:'custom',customDays:-1},{reminderDays:[-1]},
    {reminderDays:['30']},{remindersEnabled:0}]) assert.throws(() => normalizeBillingDraft({...draft,...patch}));
  const rows=add('free',{amountMinor:0,dueDate:''}); assert.equal(rows[0].dueDate,'');
  assert.equal(rows[0].renewals.length,0); assert.equal(renew(rows)[0].renewals[0].previousDueDate,'');
});
test('currency summaries distinguish forecasts, upcoming, overdue and actually recorded amounts', () => {
  let rows=add('monthly');
  rows=add('quarter',{amountMinor:300,currency:'EUR',dueDate:'2026-12-27',period:'quarterly'},rows);
  rows=add('once',{amountMinor:901,period:'once',dueDate:'2026-12-28'},rows);
  rows=add('undated',{amountMinor:120,period:'yearly',dueDate:''},rows);
  assert.deepEqual(summarizeServerBilling(rows,env.today,7),[
    {currency:'EUR',monthlyMinor:100,annualMinor:1200,upcomingMinor:0,overdueMinor:300,paidMinor:0},
    {currency:'USD',monthlyMinor:1509,annualMinor:18108,upcomingMinor:2400,overdueMinor:0,paidMinor:0},
  ]);
});
test('round once at currency level, no minimum artificial monthly unit or summing rounded monthly totals', () => {
  let rows: ServerBillingRecord[]=[];
  for (let i=0;i<6;i++) rows=add('s'+i,{amountMinor:1,period:'yearly'},rows);
  assert.equal(summarizeServerBilling(rows,env.today)[0].monthlyMinor,1);
  assert.equal(summarizeServerBilling(rows,env.today)[0].annualMinor,6);
  const custom=add('c',{amountMinor:10,period:'custom',customDays:7});
  assert.equal(summarizeServerBilling(custom,env.today)[0].annualMinor,521);
});
test('recording renewal vs paid are distinct; currency history survives edits, archiving, detach and restore', () => {
  let rows=renew(add());
  assert.equal(rows[0].renewals[0].paidDate,undefined);
  assert.equal(summarizeServerBilling(rows,env.today)[0].paidMinor,0);
  rows=renew(rows,{currency:'EUR',amountMinor:401,dueDate:'2027-02-28',paidDate:env.today});
  rows=apply(rows,{type:'detach',items:[{hostId:'h1',expectedRevision:3}], mode:'archive'},env);
  assert.equal(rows[0].hostId,null);assert.equal(rows[0].status,'archived');assert.equal(rows[0].renewals.length,2);
  assert.deepEqual(summarizeServerBilling(rows,env.today),[
    {currency:'EUR',monthlyMinor:0,annualMinor:0,upcomingMinor:0,overdueMinor:0,paidMinor:401}]);
  rows=apply(rows,{type:'restore',id:rows[0].id,expectedRevision:4},env);
  assert.equal(rows[0].status,'active');assert.equal(rows[0].hostId,null);
  assert.equal(summarizeServerBilling(rows,env.today)[0].monthlyMinor,401);
  assert.throws(()=>renew(rows,{dueDate:'2027-01-01'}));
  assert.throws(()=>renew(rows,{dueDate:'2027-03-31', paidDate:'2027-01-01'}));
});
test('stale record or group revision cannot overwrite or partly detach; explicit keep preserves live charges', () => {
  const rows=add('h2',{},add());
  assert.throws(()=>apply(rows,{type:'detach',mode:'archive',items:[{hostId:'h1',expectedRevision:1},{hostId:'h2',expectedRevision:null}]},env), /conflict/);
  assert.equal(rows[0].revision,1); assert.equal(rows[0].hostId,'h1');
  const kept=apply(rows,{type:'detach',mode:'keep',items:[{hostId:'h1',expectedRevision:1},{hostId:'missing',expectedRevision:null}]},env);
  assert.equal(kept[0].status,'active');assert.equal(kept[0].hostId,null);
  assert.throws(()=>apply(kept,{type:'update',id:kept[0].id,label:'changed',draft,expectedRevision:1},env),/conflict/);
  assert.throws(()=>add('h2',{},kept),/conflict/);
});
test('corrupt envelope or duplicate IDs/hosts rejected; archive/reactivate creates no history entries', () => {
  const rows=add();
  assert.throws(()=>decodeBillingLedger({version:2,records:[]}));
  assert.throws(()=>decodeBillingLedger({version:1,records:[rows[0],{...rows[0],id:'other'}]}));
  const archived=apply(rows,{type:'archive',id:rows[0].id,expectedRevision:1},env);
  const enabled=apply(archived,{type:'host',hostId:'h1',label:'new name',draft,expectedRevision:2},env);
  assert.equal(enabled.length,1);assert.equal(enabled[0].id,rows[0].id);assert.deepEqual(enabled[0].renewals,[]);
});
