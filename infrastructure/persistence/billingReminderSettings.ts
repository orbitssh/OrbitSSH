import {
  DEFAULT_REMINDER_SETTINGS, MUTED_REMINDER_SETTINGS, validateReminderSettings, type BillingReminderSettings,
} from '../../domain/billingReminders';
import { STORAGE_KEY_BILLING_REMINDER_SETTINGS as KEY } from '../config/storageKeys';
import { localStorageAdapter, LOCAL_STORAGE_ADAPTER_CHANGED_EVENT } from './localStorageAdapter';

export function readReminderSettingsSnapshot(): string | null {
  try { return localStorageAdapter.readString(KEY); } catch { return ''; }
}
export function decodeReminderSettings(raw: string | null): BillingReminderSettings {
  if (raw === null) return DEFAULT_REMINDER_SETTINGS;
  try { return validateReminderSettings(JSON.parse(raw)) ?? MUTED_REMINDER_SETTINGS; }
  catch { return MUTED_REMINDER_SETTINGS; }
}
export function saveReminderSettings(settings: BillingReminderSettings): boolean {
  const parsed = validateReminderSettings(settings);
  if (!parsed) return false;
  try { return localStorageAdapter.write(KEY, parsed); } catch { return false; }
}
export function subscribeReminderSettings(changed: () => void): () => void {
  const crossWindow = (e: StorageEvent) => { if (e.key === null || e.key === KEY) changed(); };
  const sameWindow = (e: Event) => { if ((e as CustomEvent<{key: string}>).detail?.key === KEY) changed(); };
  window.addEventListener('storage', crossWindow);
  window.addEventListener(LOCAL_STORAGE_ADAPTER_CHANGED_EVENT, sameWindow);
  return () => {
    window.removeEventListener('storage', crossWindow);
    window.removeEventListener(LOCAL_STORAGE_ADAPTER_CHANGED_EVENT, sameWindow);
  };
}
