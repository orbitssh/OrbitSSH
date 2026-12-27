import React, { useState } from 'react';
import { CalendarDays } from 'lucide-react';
import { useI18n } from '../../application/i18n/I18nProvider';
import { useServerBilling } from '../../application/state/useServerBilling';
import { useBillingReminderSettings } from '../../application/state/useServerBillingReminders';
import type { ServerBillingRecord } from '../../domain/serverBilling';
import { Switch } from '../ui/switch';
import { HostDetailsSection } from '../host-details/HostDetailsSection';
import { BillingFields } from './BillingFields';
import { billForm, validatedBill, type BillForm } from './billingFormModel';

type Edit = { hostId: string; baseline?: ServerBillingRecord; included: boolean; form: BillForm };
export function useHostBillingEditor(hostId: string, enabled: boolean) {
  const ledger = useServerBilling(enabled);
  const existing = enabled ? ledger.records.find((r) => r.hostId === hostId) : undefined;
  const [edit, setEdit] = useState<Edit | null>(null);
  const dirty = enabled && edit?.hostId === hostId ? edit : null;
  // Preserve the first edited revision; a concurrent renewal must not be silently overwritten.
  const current = dirty ?? {
    hostId,
    baseline: existing,
    included: existing?.status === 'active',
    form: billForm(existing),
  };
  const setIncluded = (included: boolean) => setEdit({ ...current, included });
  const setForm = (form: BillForm) => setEdit({ ...current, form });
  const prepare = () => {
    if (!dirty || !enabled) return { ok: true as const };
    if (!ledger.ready || ledger.error) return { ok: false as const, key: 'serverBilling.unavailable' };
    const { baseline, included, form } = dirty;
    if (!included)
      return {
        ok: true as const,
        commit:
          baseline?.status === 'active'
            ? async () => {
                await ledger.archive(baseline.id, baseline.revision);
              }
            : undefined,
      };
    const draft = validatedBill(form);
    if (!draft) return { ok: false as const, key: 'serverBilling.entryInvalid' };
    return {
      ok: true as const,
      commit: async (savedHostId: string, label: string) => {
        if (savedHostId !== dirty.hostId) throw Error('billing-host-changed');
        await ledger.saveHost(savedHostId, label, draft, baseline?.revision ?? null);
      },
    };
  };
  return { current, setIncluded, setForm, prepare, ready: ledger.ready, error: ledger.error };
}
export function HostBillingSection({ editor }: { editor: ReturnType<typeof useHostBillingEditor> }) {
  const { t } = useI18n();
  const { settings } = useBillingReminderSettings();
  const { current, ready, error } = editor;
  return (
    <HostDetailsSection
      icon={<CalendarDays />}
      title={t('serverBilling.title')}
      className={current.included ? 'border-primary/25 bg-primary/[0.035]' : undefined}
      action={
        <Switch
          aria-label={t('serverBilling.manage')}
          disabled={!ready || !!error}
          checked={current.included}
          onCheckedChange={editor.setIncluded}
        />
      }
    >
      <p className="text-xs text-muted-foreground">
        {t(
          error
            ? error === 'billing-no-secure-storage'
              ? 'serverBilling.keychain'
              : 'serverBilling.unavailable'
            : !ready
              ? 'serverBilling.loading'
              : current.baseline?.status === 'active' && !current.included
                ? 'serverBilling.disableHint'
                : 'serverBilling.optInHint',
        )}
      </p>
      {ready && !error && current.included && (
        <BillingFields form={current.form} onChange={editor.setForm} defaultDays={settings.days} />
      )}
    </HostDetailsSection>
  );
}
