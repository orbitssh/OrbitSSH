import { billingDayDifference, DEFAULT_BILLING_REMINDER_DAYS, isBillingDate, type ServerBillingRecord } from './serverBilling';

export type BillingReminderSettings = Readonly<{days: readonly number[]; inApp: boolean; system: boolean}>;
export const DEFAULT_REMINDER_SETTINGS: BillingReminderSettings = {
  days: DEFAULT_BILLING_REMINDER_DAYS, inApp: true, system: false,
};
export const MUTED_REMINDER_SETTINGS: BillingReminderSettings = { days: [], inApp: false, system: false };

export function validateReminderSettings(value: unknown): BillingReminderSettings | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (typeof v.inApp !== 'boolean' || typeof v.system !== 'boolean' || !Array.isArray(v.days)
    || v.days.length > 32 || !v.days.every(d => Number.isInteger(d) && d >= 0 && d <= 365)) return null;
  return { days: [...new Set<number>(v.days)].sort((a,b) => b-a), inApp: v.inApp, system: v.system };
}

type ReminderRecord = Pick<ServerBillingRecord, 'id' | 'status' | 'dueDate' | 'reminderDays' | 'remindersEnabled'>;
export type DueReminder = { id: string; dueDate: string; threshold: number };
export type ReminderClaim = { key: string; threshold: number };

/** At startup / after sleep, catch up only the most urgent elapsed threshold.
 * After expiry only clients who opted into expiry-day reminders get a catch-up.
 * Never count elapsed milliseconds: local calendar days include 23/25-hour days. */
export function dueReminders(
  records: readonly ReminderRecord[], today: string, settings: BillingReminderSettings,
): DueReminder[] {
  if ((!settings.inApp && !settings.system) || !isBillingDate(today)) return [];
  return records.flatMap(r => {
    if (r.status !== 'active' || !r.remindersEnabled || !r.id || !isBillingDate(r.dueDate)) return [];
    const daysLeft = billingDayDifference(today, r.dueDate);
    const thresholds = r.reminderDays ?? settings.days;
    if (daysLeft < 0 && !thresholds.includes(0)) return [];
    let threshold = Infinity;
    for (const d of thresholds) {
      if (Number.isInteger(d) && d >= 0 && d <= 365 && daysLeft <= d) threshold = Math.min(d, threshold);
    }
    return Number.isFinite(threshold) ? [{id: r.id, dueDate: r.dueDate, threshold}] : [];
  });
}

/** Prefer a foreground in-app reminder; don't show the same event twice when
 * both channels are enabled. Hidden/app-only windows leave the event pending. */
export function reminderChannel(settings: BillingReminderSettings, focused: boolean): 'inApp' | 'system' | null {
  return settings.inApp && focused ? 'inApp' : settings.system ? 'system' : null;
}

export type ReminderReservation = { count: number; stillHeld: () => Promise<boolean>; confirm: () => Promise<void>; release: () => Promise<void> };
type ReminderDispatchPorts = {
  active: () => boolean;
  claims: () => Promise<readonly ReminderClaim[]>;
  reserve: (claims: readonly ReminderClaim[], active: () => boolean) => Promise<ReminderReservation>;
  deliver: (count: number, authorized: () => Promise<boolean>) => boolean | Promise<boolean>;
};

/** Reserve durably before presenting. Before delivery revalidate the lease;
 * confirm only after presentation. Ambiguous crashes may occasionally duplicate
 * rather than permanently dropping a reminder. Never undo another owner's claim. */
export async function dispatchDueReminders(ports: ReminderDispatchPorts): Promise<void> {
  if (!ports.active()) return;
  const claims = await ports.claims();
  if (!claims.length || !ports.active()) return;
  const held = await ports.reserve(claims, ports.active);
  if (!held.count) return;
  let delivered = false;
  try {
    const authorized = async () => ports.active() && await held.stillHeld() && ports.active();
    if (await authorized()) delivered = await ports.deliver(held.count, authorized);
    if (delivered) await held.confirm();
  } finally {
    if (!delivered) await held.release();
  }
}
