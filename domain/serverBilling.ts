/** All amounts are integer minor units; due dates are calendar dates, never instants. */
export type BillingPeriod = 'monthly' | 'quarterly' | 'yearly' | 'custom' | 'once';
export type BillingTerms = {
  dueDate: string; amountMinor: number; currency: string; period: BillingPeriod; customDays?: number;
};
export type ServerBillingDraft = BillingTerms & { remindersEnabled: boolean; reminderDays?: number[] };
export type BillingRenewal = BillingTerms & {
  id: string; recordedDate: string; previousDueDate: string; paidDate?: string;
};
export type ServerBillingRecord = ServerBillingDraft & {
  id: string; hostId: string | null; label: string; status: 'active' | 'archived';
  revision: number; renewals: BillingRenewal[];
};
export type BillingDetachItem = {hostId: string; expectedRevision: number | null};
export type BillingRenewalInput = BillingTerms & { paidDate?: string };
export type BillingCurrencyTotals = {
  currency: string; monthlyMinor: number; annualMinor: number; upcomingMinor: number;
  overdueMinor: number; paidMinor: number;
};

export const DEFAULT_BILLING_REMINDER_DAYS = [30, 7, 1, 0] as const;
export const MAX_BILLING_MINOR = 1_000_000_000;
const DAY_MS = 86_400_000;
const MAX_RECORDS = 5000;
const MAX_HISTORY = 5000;
const MAX_CUSTOM_DAYS = 3660;

function requireValue(condition: unknown, code = 'billing-invalid'): asserts condition {
  if (!condition) throw new Error(code);
}
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const isText = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= max && !Array.from(v).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);

export function isBillingDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const instant = new Date(value + 'T00:00:00Z');
  return Number.isFinite(instant.getTime()) && instant.toISOString().slice(0, 10) === value;
}
export function billingToday(date = new Date()): string {
  return [String(date.getFullYear()).padStart(4, '0'), String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')].join('-');
}
export function billingDayDifference(today: string, due: string): number {
  requireValue(isBillingDate(today) && isBillingDate(due));
  return (Date.parse(due + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / DAY_MS;
}
export function nextBillingDate(date: string, period: BillingPeriod, customDays?: number): string | null {
  if (!isBillingDate(date) || period === 'once') return null;
  const [y, m, d] = date.split('-').map(Number);
  let value: Date;
  if (period === 'custom') {
    if (!isInt(customDays, 1, MAX_CUSTOM_DAYS)) return null;
    value = new Date(Date.UTC(y, m - 1, d + customDays));
  } else {
    const months = { monthly: 1, quarterly: 3, yearly: 12 }[period];
    if (!months) return null;
    const lastDay = new Date(Date.UTC(y, m + months, 0)).getUTCDate();
    value = new Date(Date.UTC(y, m - 1 + months, Math.min(d, lastDay)));
  }
  const result = value.toISOString().slice(0, 10);
  return isBillingDate(result) ? result : null;
}

const currencies = new Set(Intl.supportedValuesOf('currency'));
const minorDigits = new Map<string, number>();
export function billingCurrencyDigits(currency: string): number | null {
  if (!currencies.has(currency)) return null;
  if (!minorDigits.has(currency)) minorDigits.set(currency,
    new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2);
  return minorDigits.get(currency)!;
}
export const billingMinorDigits = billingCurrencyDigits;
/** Parse an ungrouped decimal input exactly, never floating-point price * 100. */
export function parseBillingAmount(display: string, currency: string): number | null {
  const digits = billingCurrencyDigits(currency);
  if (digits === null || typeof display !== 'string') return null;
  const raw = display.trim();
  if (raw.length > 32 || !/^\d+(\.\d+)?$/.test(raw)) return null;
  const [whole, fraction = ''] = raw.split('.');
  if (fraction.length > digits) return null;
  const value = Number(whole + fraction.padEnd(digits, '0'));
  return isInt(value, 0, MAX_BILLING_MINOR) ? value : null;
}
export function formatBillingAmount(minor: number, currency: string, locale?: string): string {
  const digits = billingCurrencyDigits(currency);
  requireValue(digits !== null && Number.isSafeInteger(minor));
  return new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay: 'code' })
    .format(minor / 10 ** digits);
}

function terms(value: unknown): BillingTerms {
  requireValue(isObject(value) && (value.dueDate === '' || isBillingDate(value.dueDate)) && isInt(value.amountMinor, 0, MAX_BILLING_MINOR)
    && typeof value.currency === 'string' && billingCurrencyDigits(value.currency) !== null);
  const period = value.period;
  requireValue(period === 'monthly' || period === 'quarterly' || period === 'yearly' || period === 'custom' || period === 'once');
  if (period === 'custom') requireValue(isInt(value.customDays, 1, MAX_CUSTOM_DAYS));
  return { dueDate: value.dueDate, currency: value.currency, amountMinor: value.amountMinor, period,
    ...(period === 'custom' ? { customDays: value.customDays as number } : {}) };
}
export function normalizeBillingDraft(value: unknown): ServerBillingDraft {
  const t = terms(value);
  requireValue(isObject(value) && typeof value.remindersEnabled === 'boolean');
  if (value.reminderDays === undefined) return { ...t, remindersEnabled: value.remindersEnabled };
  requireValue(Array.isArray(value.reminderDays) && value.reminderDays.length <= 32
    && value.reminderDays.every(v => isInt(v, 0, 365)));
  return { ...t, remindersEnabled: value.remindersEnabled, reminderDays: [...new Set<number>(value.reminderDays)].sort((a,b) => b-a) };
}
function renewal(value: unknown): BillingRenewal {
  const t = terms(value);
  requireValue(isObject(value) && isText(value.id, 256) && isBillingDate(value.recordedDate)
    && (value.previousDueDate === '' || isBillingDate(value.previousDueDate)) && isBillingDate(t.dueDate) && t.dueDate > value.previousDueDate
    && (value.paidDate === undefined || (isBillingDate(value.paidDate) && value.paidDate <= value.recordedDate)));
  return { ...t, id: value.id, recordedDate: value.recordedDate, previousDueDate: value.previousDueDate,
    ...(typeof value.paidDate === 'string' ? {paidDate: value.paidDate} : {}) };
}
function record(value: unknown): ServerBillingRecord {
  const draft = normalizeBillingDraft(value);
  requireValue(isObject(value) && isText(value.id, 256) && (value.hostId === null || isText(value.hostId, 256))
    && isText(value.label, 1024) && (value.status === 'active' || value.status === 'archived')
    && isInt(value.revision, 1, Number.MAX_SAFE_INTEGER) && Array.isArray(value.renewals) && value.renewals.length <= MAX_HISTORY);
  const renewals = value.renewals.map(renewal);
  requireValue(new Set(renewals.map(e => e.id)).size === renewals.length);
  return { ...draft, id: value.id, hostId: value.hostId as string | null, label: value.label, status: value.status, revision: value.revision, renewals };
}
/** All-or-nothing. Unreadable, newer, or ambiguous data is never silently reset. */
export function decodeBillingLedger(raw: unknown): ServerBillingRecord[] {
  requireValue(isObject(raw) && raw.version === 1 && Array.isArray(raw.records) && raw.records.length <= MAX_RECORDS, 'billing-unreadable');
  const rows = raw.records.map(record);
  const hostIds = rows.flatMap(r => r.hostId === null ? [] : [r.hostId]);
  requireValue(new Set(rows.map(r => r.id)).size === rows.length && new Set(hostIds).size === hostIds.length, 'billing-unreadable');
  return rows;
}
export type BillingChange =
  | { type: 'host'; hostId: string; label: string; draft: ServerBillingDraft; expectedRevision: number | null }
  | { type: 'update'; id: string; label: string; draft: ServerBillingDraft; expectedRevision: number }
  | { type: 'archive' | 'restore'; id: string; expectedRevision: number }
  | { type: 'renew'; id: string; expectedRevision: number; input: BillingRenewalInput }
  | { type: 'detach'; items: readonly BillingDetachItem[]; mode: 'archive' | 'keep' };

export function applyBillingChange(records: ServerBillingRecord[], change: BillingChange,
  deps: { id: () => string; today: string }): ServerBillingRecord[] {
  const verify = (row: ServerBillingRecord | undefined, rev: number | null) =>
    requireValue((row?.revision ?? null) === rev, 'billing-conflict');
  const bump = (row: ServerBillingRecord, values: Partial<ServerBillingRecord>): ServerBillingRecord =>
    record({ ...row, ...values, revision: row.revision + 1 });
  const applyTerms = (row: ServerBillingRecord, draft: ServerBillingDraft, label: string) =>
    bump(row, { customDays: undefined, reminderDays: undefined, ...normalizeBillingDraft(draft), label, status:'active' });
  if (change.type === 'detach') {
    requireValue(change.mode === 'archive' || change.mode === 'keep');
    const byHost = new Map(records.map(r => [r.hostId, r]));
    const ids = new Set<string>();
    for (const item of change.items) {
      requireValue(isText(item.hostId, 256) && !ids.has(item.hostId));
      verify(byHost.get(item.hostId), item.expectedRevision);
      ids.add(item.hostId);
    }
    if (![...ids].some(id => byHost.has(id))) return records;
    return records.map(r => r.hostId !== null && ids.has(r.hostId)
      ? bump(r, { hostId: null, status: change.mode === 'archive' ? 'archived' : r.status }) : r);
  }
  if (change.type === 'host') {
    requireValue(isText(change.hostId, 256) && isText(change.label, 1024));
    const existing = records.find(r => r.hostId === change.hostId);
    verify(existing, change.expectedRevision);
    if (existing) return records.map(r => r === existing ? applyTerms(r, change.draft, change.label) : r);
    requireValue(records.length < MAX_RECORDS, 'billing-limit');
    const id = deps.id();
    requireValue(!records.some(r => r.id === id), 'billing-conflict');
    return [...records, record({ ...normalizeBillingDraft(change.draft), id, hostId: change.hostId, label: change.label,
      revision: 1, status: 'active', renewals: [] })];
  }
  const row = records.find(r => r.id === change.id);
  verify(row, change.expectedRevision);
  requireValue(row, 'billing-conflict');
  let next: ServerBillingRecord;
  if (change.type === 'archive' || change.type === 'restore') {
    const status = change.type === 'archive' ? 'archived' : 'active';
    if (status === row.status) return records;
    next = bump(row, { status });
  } else if (change.type === 'update') {
    next = applyTerms(row, change.draft, change.label);
  } else if (change.type === 'renew') {
    requireValue(row.status === 'active');
    const entry = renewal({ ...change.input, id: deps.id(), recordedDate: deps.today, previousDueDate: row.dueDate });
    next = bump(row, { ...terms(change.input), customDays: entry.customDays, renewals: [...row.renewals, entry] });
  } else { throw new Error('billing-invalid'); }
  return records.map(r => r === row ? next : r);
}

/** Forecast per currency. Custom-day contracts use a transparent 365-day budget year;
 * calendar contracts use exact 12/4/1 renewals per year. Round once after summing. */
export function summarizeServerBilling(records: readonly ServerBillingRecord[], today: string, horizonDays = 30): BillingCurrencyTotals[] {
  requireValue(isBillingDate(today) && isInt(horizonDays, 0, 3660));
  type Acc = { denominators: Map<number, bigint>; upcomingMinor: number; overdueMinor: number; paidMinor: number };
  const totals = new Map<string, Acc>();
  const get = (c: string) => {
    if (!totals.has(c)) totals.set(c, {denominators: new Map(), upcomingMinor: 0, overdueMinor: 0, paidMinor: 0});
    return totals.get(c)!;
  };
  for (const r of records) {
    for (const event of r.renewals) if (event.paidDate) get(event.currency).paidMinor += event.amountMinor;
    if (r.status !== 'active') continue;
    const g = get(r.currency);
    if (r.dueDate) {
      const days = billingDayDifference(today, r.dueDate);
      if (days < 0) g.overdueMinor += r.amountMinor;
      else if (days <= horizonDays) g.upcomingMinor += r.amountMinor;
    }
    if (r.period === 'once') continue;
    const denom = r.period === 'custom' ? r.customDays! : 1;
    const multiplier = { monthly: 12, quarterly: 4, yearly: 1, custom: 365 }[r.period];
    g.denominators.set(denom, (g.denominators.get(denom) ?? 0n) + BigInt(r.amountMinor) * BigInt(multiplier));
  }
  const gcd = (a: bigint, b: bigint): bigint => b === 0n ? a : gcd(b, a % b);
  const rounded = (n: bigint, d: bigint) => {
    const amount = Number((2n*n + d) / (2n*d)); requireValue(Number.isSafeInteger(amount)); return amount;
  };
  return [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([currency, g]) => {
    let n = 0n, d = 1n;
    for (const [divisor, numerator] of g.denominators) {
      const b = BigInt(divisor), gcf = gcd(d,b);
      n = n*(b/gcf) + numerator*(d/gcf); d *= b/gcf;
    }
    return {currency, monthlyMinor: rounded(n, d*12n), annualMinor: rounded(n,d),
      upcomingMinor: g.upcomingMinor, overdueMinor: g.overdueMinor, paidMinor: g.paidMinor};
  });
}
