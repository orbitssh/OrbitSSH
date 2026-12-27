import {
  billingCurrencyDigits,
  billingDayDifference,
  normalizeBillingDraft,
  parseBillingAmount,
  type BillingPeriod,
  type ServerBillingDraft,
  type ServerBillingRecord,
} from '../../domain/serverBilling';

export type BillForm = {
  dueDate: string;
  price: string;
  currency: string;
  period: BillingPeriod;
  customDays: string;
  remindersEnabled: boolean;
  reminderDays?: number[];
};
export const billingPeriods: BillingPeriod[] = ['monthly', 'quarterly', 'yearly', 'once', 'custom'];
export function billForm(record?: ServerBillingRecord): BillForm {
  if (!record)
    return {
      dueDate: '',
      price: '',
      currency: 'USD',
      period: 'monthly',
      customDays: '30',
      remindersEnabled: true,
    };
  const digits = billingCurrencyDigits(record.currency) ?? 2;
  return {
    dueDate: record.dueDate,
    price: (record.amountMinor / 10 ** digits).toFixed(digits),
    currency: record.currency,
    period: record.period,
    customDays: String(record.customDays ?? 30),
    remindersEnabled: record.remindersEnabled,
    reminderDays: record.reminderDays?.slice(),
  };
}
export function validatedBill(form: BillForm): ServerBillingDraft | null {
  const amountMinor = parseBillingAmount(form.price, form.currency);
  if (amountMinor === null || (form.period === 'custom' && !/^\d{1,4}$/.test(form.customDays))) return null;
  try {
    return normalizeBillingDraft({
      dueDate: form.dueDate,
      amountMinor,
      currency: form.currency,
      period: form.period,
      ...(form.period === 'custom' ? { customDays: Number(form.customDays) } : {}),
      remindersEnabled: form.remindersEnabled,
      reminderDays: form.reminderDays,
    });
  } catch {
    return null;
  }
}
export type BillingFilter = 'all' | 'due' | 'undated' | 'archiveList';
export function dueDistance(record: ServerBillingRecord, today: string): number | null {
  return record.dueDate ? billingDayDifference(today, record.dueDate) : null;
}
export function filterBills(
  records: readonly ServerBillingRecord[],
  {
    filter,
    query,
    descending,
    today,
    labels,
  }: {
    filter: BillingFilter;
    query: string;
    descending: boolean;
    today: string;
    labels?: ReadonlyMap<string, string>;
  },
) {
  const search = query.trim().toLocaleLowerCase();
  return records
    .filter((r) => {
      if ((r.status === 'archived') !== (filter === 'archiveList')) return false;
      if (filter === 'undated' && r.dueDate) return false;
      if (filter === 'due') {
        const d = dueDistance(r, today);
        if (d === null || d > 7) return false;
      }
      return (
        !search ||
        [r.label, r.hostId ? labels?.get(r.hostId) : ''].some((v) => v?.toLocaleLowerCase().includes(search))
      );
    })
    .sort((a, b) => {
      if (!a.dueDate !== !b.dueDate) return a.dueDate ? -1 : 1;
      return (
        (descending ? -1 : 1) * a.dueDate.localeCompare(b.dueDate) ||
        a.label.localeCompare(b.label) ||
        a.id.localeCompare(b.id)
      );
    });
}
