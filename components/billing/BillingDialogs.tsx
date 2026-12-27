import React, { useRef, useState } from 'react';
import { Bell, Info } from 'lucide-react';
import { useI18n } from '../../application/i18n/I18nProvider';
import { useServerBilling } from '../../application/state/useServerBilling';
import { useBillingReminderSettings } from '../../application/state/useServerBillingReminders';
import {
  DEFAULT_BILLING_REMINDER_DAYS,
  billingToday,
  isBillingDate,
  nextBillingDate,
  type ServerBillingRecord,
} from '../../domain/serverBilling';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Switch } from '../ui/switch';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import { BillingFields, ReminderDaysInput } from './BillingFields';
import { billForm, validatedBill } from './billingFormModel';

export function ReminderSettingsDialog({ close }: { close: () => void }) {
  const { t } = useI18n();
  const { settings, saveSettings } = useBillingReminderSettings();
  const [value, setValue] = useState(() => ({ ...settings, days: [...settings.days] }));
  const [error, setError] = useState(false);
  const previousDays = useRef<readonly number[]>(DEFAULT_BILLING_REMINDER_DAYS);
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto bg-card">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Bell size={19} className="text-primary" />
            {t('serverBilling.settingsTitle')}
          </DialogTitle>
          <DialogDescription>{t('serverBilling.settingsHint')}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold">{t('serverBilling.globalDays')}</span>
            <Switch
              aria-label={t('serverBilling.globalDays')}
              checked={value.days.length > 0}
              onCheckedChange={(v) => {
                if (!v) previousDays.current = value.days;
                setValue({ ...value, days: v ? [...previousDays.current] : [] });
              }}
            />
          </div>
          {value.days.length > 0 && (
            <ReminderDaysInput days={value.days} onChange={(days) => setValue({ ...value, days })} />
          )}
        </div>
        <fieldset className="space-y-2 border-t border-border pt-3">
          <legend className="text-sm font-semibold">{t('serverBilling.channels')}</legend>
          {(['inApp', 'system'] as const).map((c) => (
            <div
              key={c}
              className="flex items-center justify-between rounded-md border border-border bg-background p-3 text-sm"
            >
              {t('serverBilling.' + c)}
              <Switch
                aria-label={t('serverBilling.' + c)}
                checked={value[c]}
                onCheckedChange={(v) => setValue({ ...value, [c]: v })}
              />
            </div>
          ))}
        </fieldset>
        <p className="text-xs text-muted-foreground">{t('serverBilling.systemHint')}</p>
        <p className="flex gap-2 rounded-lg border border-border bg-muted/40 p-3 text-xs leading-5 text-muted-foreground">
          <Info size={16} className="shrink-0" />
          {t('serverBilling.quitHint')}
        </p>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {t('serverBilling.billingFailed')}
          </p>
        )}
        <DialogFooter className="flex-wrap gap-2">
          <Button
            variant="ghost"
            size="sm"
            className="mr-auto"
            onClick={() => setValue({ days: [...DEFAULT_BILLING_REMINDER_DAYS], inApp: true, system: false })}
          >
            {t('serverBilling.reset')}
          </Button>
          <Button variant="outline" size="sm" onClick={close}>
            {t('common.cancel')}
          </Button>
          <Button
            size="sm"
            onClick={() => {
              if (saveSettings(value)) close();
              else setError(true);
            }}
          >
            {t('common.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
export type BillAction = 'edit' | 'renew' | 'archive' | 'restore';
export function BillingRecordDialog({
  record,
  name,
  action,
  close,
  ledger,
}: {
  record: ServerBillingRecord;
  name: string;
  action: BillAction;
  close: () => void;
  ledger: ReturnType<typeof useServerBilling>;
}) {
  const { t } = useI18n();
  const { settings } = useBillingReminderSettings();
  const renewing = action === 'renew',
    editing = action === 'edit';
  const [form, setForm] = useState(() => ({
    ...billForm(record),
    dueDate: renewing
      ? (nextBillingDate(record.dueDate, record.period, record.customDays) ?? '')
      : record.dueDate,
  }));
  const [paid, setPaid] = useState(false),
    [paidDate, setPaidDate] = useState(billingToday);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const pending = useRef(false);
  const save = async () => {
    if (pending.current) return;
    setError('');
    const draft = validatedBill(form);
    if ((renewing || editing) && !draft) {
      setError('serverBilling.entryInvalid');
      return;
    }
    if (renewing && (!isBillingDate(form.dueDate) || form.dueDate <= record.dueDate)) {
      setError('serverBilling.freshDate');
      return;
    }
    if (renewing && paid && (!isBillingDate(paidDate) || paidDate > billingToday())) {
      setError('serverBilling.paidInvalid');
      return;
    }
    pending.current = true;
    setBusy(true);
    try {
      if (action === 'archive') await ledger.archive(record.id, record.revision);
      else if (action === 'restore') await ledger.restore(record.id, record.revision);
      else if (editing && draft) await ledger.update(record.id, name, draft, record.revision);
      else if (renewing && draft)
        await ledger.renew(record.id, record.revision, {
          dueDate: draft.dueDate,
          amountMinor: draft.amountMinor,
          currency: draft.currency,
          period: draft.period,
          customDays: draft.customDays,
          ...(paid ? { paidDate } : {}),
        });
      close();
    } catch (e) {
      setError(
        e instanceof Error && e.message === 'billing-no-secure-storage'
          ? 'serverBilling.keychain'
          : 'serverBilling.billingFailed',
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) close();
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto bg-card">
        <DialogHeader>
          <DialogTitle>
            {t('serverBilling.' + action)} · {name}
          </DialogTitle>
          <DialogDescription>
            {t(
              action === 'archive'
                ? 'serverBilling.archiveHint'
                : action === 'restore'
                  ? 'serverBilling.restoreHint'
                  : renewing
                    ? 'serverBilling.renewHint'
                    : 'serverBilling.currencyHint',
            )}
          </DialogDescription>
        </DialogHeader>
        {(renewing || editing) && (
          <BillingFields
            form={form}
            onChange={setForm}
            showReminders={!renewing}
            defaultDays={settings.days}
            renewal={renewing}
          />
        )}
        {renewing && (
          <div className="space-y-2 border-t border-border pt-3">
            <label className="inline-flex items-center gap-2 text-sm">
              <input type="checkbox" checked={paid} onChange={(e) => setPaid(e.target.checked)} />
              {t('serverBilling.paid')}
            </label>
            {paid && (
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                {t('serverBilling.paidDate')}
                <Input
                  type="date"
                  max={billingToday()}
                  value={paidDate}
                  onChange={(e) => setPaidDate(e.target.value)}
                />
              </label>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {t(error)}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" size="sm" disabled={busy} onClick={close}>
            {t('common.cancel')}
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void save()}>
            {t(editing ? 'common.save' : 'serverBilling.' + action)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
