import { useLayoutEffect, useMemo, useSyncExternalStore } from 'react';
import { billingToday, type ServerBillingRecord } from '../../domain/serverBilling';
import { dispatchDueReminders, dueReminders, reminderChannel, type ReminderClaim } from '../../domain/billingReminders';
import { isAppLockOverlayActive } from '../../infrastructure/appLockOverlayDom';
import { reminderDigest, reserveBillingReminders } from '../../infrastructure/persistence/billingReminderClaims';
import {
  decodeReminderSettings, readReminderSettingsSnapshot, saveReminderSettings, subscribeReminderSettings,
} from '../../infrastructure/persistence/billingReminderSettings';
import { serverBillingStore } from '../../infrastructure/persistence/serverBillingStore';
import { netcattyBridge } from '../../infrastructure/services/netcattyBridge';
import { notify } from '../notification';
import { useI18n } from '../i18n/I18nProvider';

export type { BillingReminderSettings } from '../../domain/billingReminders';

export function useBillingReminderSettings() {
  const raw = useSyncExternalStore(subscribeReminderSettings, readReminderSettingsSnapshot, () => null);
  const settings = useMemo(() => decodeReminderSettings(raw), [raw]);
  return { settings, saveSettings: saveReminderSettings };
}

type ReminderOptions = {
  records: readonly ServerBillingRecord[]; enabled: boolean; onOpenBilling?: () => void;
};

/** Mount only for the unlocked personal workspace. No daemon/remote provider:
 * either an eligible running renderer presents this alert or it catches up at next launch. */
export function useServerBillingReminders({records, enabled, onOpenBilling}: ReminderOptions) {
  const raw = useSyncExternalStore(subscribeReminderSettings, readReminderSettingsSnapshot, () => null);
  const { t } = useI18n();
  useLayoutEffect(() => {
    const settings = decodeReminderSettings(raw);
    if (!enabled || !records.length || (!settings.inApp && !settings.system)) return;
    const bridge = netcattyBridge.get();
    let disposed = false;
    let running = false;
    let rerun = false;
    let lastCalendarDay = '';
    let lastAttemptAt = 0;
    const digestCache = new Map<string, Promise<string>>();
    const visible = () => document.visibilityState === 'visible' && document.hasFocus();
    const active = () => !disposed && !isAppLockOverlayActive()
      && readReminderSettingsSnapshot() === raw && (settings.system || visible());
    const check = async () => {
      if (!active()) return;
      const today = billingToday();
      lastCalendarDay = today;
      lastAttemptAt = Date.now();
      const due = dueReminders(records, today, settings);
      if (!due.length) return;
      const stillCurrent = () => active() && billingToday() === today;
      await dispatchDueReminders({
        active: stillCurrent,
        claims: () => Promise.all(due.map(async reminder => {
          // Not persisted. The effect is discarded when the ledger changes or locks.
          let digest = digestCache.get(reminder.id);
          if (!digest) {
            digest = reminderDigest(reminder);
            digestCache.set(reminder.id, digest);
          }
          return {key: await digest, threshold: reminder.threshold} satisfies ReminderClaim;
        })),
        // 'active' already checked on both sides of the transaction. Keep the
        // per-record guard cheap for large fleets (no DOM/date/storage work).
        reserve: claims => reserveBillingReminders(claims, () => !disposed),
        deliver: async (_count, authorized) => {
          // Do not race main's lock/profile transition while reading IDB or after waking.
          // A cross-window edit/archive may already be committed before its storage
          // event reaches React. Only emit against the current local ledger.
          const latestDue = dueReminders(await serverBillingStore.read(), today, settings);
          const latest = new Map(latestDue.map(r => [r.id, r]));
          if (!due.every(r => latest.get(r.id)?.dueDate === r.dueDate && latest.get(r.id)?.threshold === r.threshold)
            || !stillCurrent() || await bridge?.canUseServerOperations?.() !== true || !await authorized() || !stillCurrent()) return false;
          const channel = reminderChannel(settings, visible());
          if (channel === 'inApp') {
            notify.info(t('billing.reminder.inApp'), {
              title: t('billing.reminder.title'), duration: 6500,
              ...(onOpenBilling ? {
                actionLabel: t('billing.reminder.open'),
                onClick: () => { if (active()) onOpenBilling(); },
              } : {}),
            });
            return true;
          }
          if (channel !== 'system' || !bridge?.showSystemNotification) return false;
          // If another window has focus, let it claim the in-app channel instead.
          const result = await bridge.showSystemNotification({
            title: 'OrbitSSH', body: t('billing.reminder.privateBody'),
            requireUnlocked: true, whenUnfocused: settings.inApp,
          });
          return result?.shown === true;
        },
      });
    };
    const trigger = () => {
      if (disposed) return;
      if (running) { rerun = true; return; }
      running = true;
      void check().catch(() => {
        // Never present an unclaimed notification. A later resume/focus/tick retries.
      }).finally(() => {
        running = false;
        if (rerun && !disposed) { rerun = false; trigger(); }
      });
    };
    // Calendar-time watchdog, not 24-hour addition: survives DST, timezone changes,
    // laptop suspend and clock corrections. Avoid a background OS scheduling permission.
    const timer = window.setInterval(() => {
      const now = Date.now();
      if (billingToday() !== lastCalendarDay || now < lastAttemptAt || now - lastAttemptAt >= 15 * 60_000) trigger();
    }, 60_000);
    window.addEventListener('focus', trigger);
    window.addEventListener('pageshow', trigger);
    document.addEventListener('visibilitychange', trigger);
    trigger();
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', trigger);
      window.removeEventListener('pageshow', trigger);
      document.removeEventListener('visibilitychange', trigger);
    };
  }, [records, enabled, raw, t, onOpenBilling]);
}
