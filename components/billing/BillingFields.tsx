import React, { useState } from 'react';
import { Bell, Plus, X } from 'lucide-react';
import { useI18n } from '../../application/i18n/I18nProvider';
import {
  DEFAULT_BILLING_REMINDER_DAYS,
  billingToday,
  formatBillingAmount,
  summarizeServerBilling,
  type BillingPeriod,
} from '../../domain/serverBilling';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Switch } from '../ui/switch';
import { billingPeriods, validatedBill, type BillForm } from './billingFormModel';

const selectClass =
  'h-9 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring';
const currencies = Intl.supportedValuesOf('currency');
export function ReminderDaysInput({
  days,
  onChange,
}: {
  days: readonly number[];
  onChange: (days: number[]) => void;
}) {
  const { t } = useI18n();
  const [adding, setAdding] = useState(false),
    [value, setValue] = useState(''),
    [error, setError] = useState(false);
  const set = (nums: number[]) => onChange([...new Set(nums)].sort((a, b) => b - a));
  const add = () => {
    const n = Number(value);
    if (!/^\d{1,3}$/.test(value) || n < 1 || n > 365 || (!days.includes(n) && days.length >= 32)) {
      setError(true);
      return;
    }
    set([...days, n]);
    setValue('');
    setError(false);
    setAdding(false);
  };
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="mb-1 text-xs font-medium text-muted-foreground">{t('serverBilling.timing')}</legend>
      <div className="flex flex-wrap items-center gap-2">
        {days
          .filter((n) => n !== 0)
          .map((n) => (
            <button
              key={n}
              type="button"
              className="inline-flex min-h-8 items-center gap-2 rounded-md border border-primary/30 bg-primary/10 px-2 text-xs font-medium"
              aria-label={t('serverBilling.removeDay', { n })}
              onClick={() => set(days.filter((x) => x !== n))}
            >
              {t('serverBilling.days', { n })}
              <X size={12} />
            </button>
          ))}
        {adding ? (
          <span className="inline-flex gap-1">
            <Input
              type="number"
              autoFocus
              min={1}
              max={365}
              step={1}
              aria-label={t('serverBilling.daysBefore')}
              className="h-8 w-20"
              value={value}
              onChange={(e) => {
                setError(false);
                setValue(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  add();
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setAdding(false);
                  setError(false);
                }
              }}
            />
            <Button type="button" size="sm" variant="secondary" onClick={add}>
              {t('serverBilling.addDays')}
            </Button>
          </span>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 gap-1"
            onClick={() => setAdding(true)}
          >
            <Plus size={13} />
            {t('serverBilling.addDays')}
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {t('serverBilling.dayInvalid')}
        </p>
      )}
      <label className="inline-flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={days.includes(0)}
          disabled={!days.includes(0) && days.length >= 32}
          onChange={(e) => set(e.target.checked ? [...days, 0] : days.filter((n) => n !== 0))}
        />
        {t('serverBilling.dayOf')}
      </label>
    </fieldset>
  );
}
export function BillingFields({
  form,
  onChange,
  showReminders = true,
  defaultDays = DEFAULT_BILLING_REMINDER_DAYS,
  renewal = false,
}: {
  form: BillForm;
  onChange: (form: BillForm) => void;
  showReminders?: boolean;
  defaultDays?: readonly number[];
  renewal?: boolean;
}) {
  const { t, resolvedLocale } = useI18n();
  const update = <K extends keyof BillForm>(k: K, v: BillForm[K]) => onChange({ ...form, [k]: v });
  const draft = validatedBill(form);
  const preview =
    draft && draft.period !== 'once'
      ? summarizeServerBilling(
          [
            {
              ...draft,
              id: 'preview',
              hostId: null,
              label: 'preview',
              status: 'active',
              revision: 1,
              renewals: [],
            },
          ],
          billingToday(),
        )[0]
      : null;
  const field = 'flex min-w-0 flex-col gap-1.5 text-xs font-medium text-muted-foreground';
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-x-3 gap-y-2.5">
        <label className={field}>
          {t(renewal ? 'serverBilling.newDate' : 'serverBilling.date')}
          <Input
            type="date"
            aria-required={renewal}
            className="h-9 text-foreground"
            value={form.dueDate}
            onChange={(e) => update('dueDate', e.target.value)}
          />
        </label>
        <label className={field}>
          {t('serverBilling.period')}
          <select
            className={selectClass}
            value={form.period}
            onChange={(e) => update('period', e.target.value as BillingPeriod)}
          >
            {billingPeriods.map((p) => (
              <option key={p} value={p}>
                {t('serverBilling.' + p)}
              </option>
            ))}
          </select>
        </label>
        <label className={field}>
          {t('serverBilling.price')}
          <Input
            className="h-9 text-foreground"
            type="text"
            inputMode="decimal"
            placeholder="0.00"
            maxLength={32}
            value={form.price}
            onChange={(e) => update('price', e.target.value)}
          />
        </label>
        <label className={field}>
          {t('serverBilling.currency')}
          <select
            className={selectClass}
            value={form.currency}
            onChange={(e) => update('currency', e.target.value)}
          >
            {currencies.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        {form.period === 'custom' && (
          <label className={field}>
            {t('serverBilling.interval')}
            <Input
              className="h-9 text-foreground"
              type="number"
              min={1}
              max={3660}
              step={1}
              value={form.customDays}
              onChange={(e) => update('customDays', e.target.value)}
            />
          </label>
        )}
      </div>
      {draft && (
        <div className="flex flex-wrap justify-between gap-2 text-xs">
          <span className="text-muted-foreground">{t('serverBilling.pricePreview')}</span>
          <span className="font-medium tabular-nums">
            {preview
              ? [
                  t('serverBilling.month') +
                    ' ' +
                    formatBillingAmount(preview.monthlyMinor, draft.currency, resolvedLocale),
                  t('serverBilling.year') +
                    ' ' +
                    formatBillingAmount(preview.annualMinor, draft.currency, resolvedLocale),
                ].join(' · ')
              : t('serverBilling.noRecurring')}
          </span>
        </div>
      )}
      {showReminders && (
        <div className="space-y-2 border-t border-border/60 pt-3">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 text-sm font-medium">
              <Bell size={14} className="text-primary" />
              {t('serverBilling.reminders')}
            </span>
            <Switch
              aria-label={t('serverBilling.reminders')}
              checked={form.remindersEnabled}
              onCheckedChange={(v) => update('remindersEnabled', v)}
            />
          </div>
          {form.remindersEnabled && (
            <>
              <label className="inline-flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={form.reminderDays === undefined}
                  onChange={(e) => update('reminderDays', e.target.checked ? undefined : [...defaultDays])}
                />
                {t('serverBilling.defaults')}
              </label>
              {form.reminderDays === undefined ? (
                <p className="text-xs text-muted-foreground">
                  {t('serverBilling.inherit', {
                    days: defaultDays.length
                      ? defaultDays
                          .map((n) => (n === 0 ? t('serverBilling.dayOf') : t('serverBilling.days', { n })))
                          .join(' / ')
                      : t('serverBilling.noDays'),
                  })}
                </p>
              ) : (
                <ReminderDaysInput days={form.reminderDays} onChange={(v) => update('reminderDays', v)} />
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
