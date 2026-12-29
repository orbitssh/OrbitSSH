import type { DueReminder, ReminderClaim, ReminderReservation } from '../../domain/billingReminders';

const STORE = 'receipts';
export const REMINDER_LEASE_MS = 2 * 60_000;
type Pending = { threshold: number; owner: string; startedAt: number; expiresAt: number };
type Receipt = { key: string; sentThreshold: number | null; pending?: Pending };
const isThreshold = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 365;

function decodeReceipt(key: string, raw: unknown): Receipt | null {
  if (raw === undefined) return { key, sentThreshold: null };
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Record<string, unknown>;
  if (v.key !== key) return null;
  // Older releases treated a reservation as sent. Preserve their dedupe:
  // it is impossible to distinguish their completed alerts from abandoned ones.
  if (!Object.hasOwn(v, 'sentThreshold')) {
    return isThreshold(v.threshold) && typeof v.owner === 'string'
      ? { key, sentThreshold: v.threshold } : null;
  }
  let sentThreshold: number | null = null;
  if (v.sentThreshold !== null) {
    const value = v.sentThreshold;
    if (!isThreshold(value)) return null;
    sentThreshold = value;
  }
  if (v.pending === undefined) return { key, sentThreshold };
  const p = v.pending as Partial<Pending> | null;
  if (!p || !isThreshold(p.threshold) || typeof p.owner !== 'string'
    || !Number.isFinite(p.startedAt) || !Number.isFinite(p.expiresAt)
    || p.expiresAt! - p.startedAt! !== REMINDER_LEASE_MS) return null;
  return { key, sentThreshold, pending: p as Pending };
}

const leaseActive = (pending: Pending, now: number) =>
  now >= pending.startedAt && now < pending.expiresAt;


/** Browser-profile-local, opaque per due cycle. No server id/name/date/price is stored. */
export async function reminderDigest(r: Pick<DueReminder, 'id' | 'dueDate'>): Promise<string> {
  const raw = new TextEncoder().encode(JSON.stringify(['orbitssh.reminder.v1', r.id, r.dueDate]));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', raw)),
    byte => byte.toString(16).padStart(2, '0')).join('');
}

function openClaims(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('orbitssh-billing-reminder-claims-v1', 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'key' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Serialize pending claims in a readwrite transaction across renderers.
 * Confirm only after presenting the notification. An abandoned pending claim
 * expires so restart can catch it up, while confirmed thresholds remain
 * monotonic (and keep deduping on clock rollback).
 */
export async function reserveBillingReminders(
  claims: readonly ReminderClaim[], active: () => boolean,
): Promise<ReminderReservation> {
  const db = await openClaims();
  const owner = crypto.randomUUID();
  const held = new Set<string>();
  // Keep the most urgent valid threshold per record.
  const distinct = new Map<string, number>();
  for (const claim of claims) {
    if (isThreshold(claim.threshold)) distinct.set(claim.key, Math.min(distinct.get(claim.key) ?? Infinity, claim.threshold));
  }
  try {
    await writeTransaction(db, store => {
      for (const [key, threshold] of distinct) {
        const read = store.get(key);
        read.onsuccess = () => {
          if (!active()) return;
          const prev = decodeReceipt(key, read.result);
          // Corruption must not replay a confirmed notification.
          if (!prev || (prev.sentThreshold !== null && prev.sentThreshold <= threshold)) return;
          const startedAt = Date.now();
          // Never displace a live reservation, even for a more urgent day.
          if (prev.pending && leaseActive(prev.pending, startedAt)) return;
          held.add(key);
          store.put({ key, sentThreshold: prev.sentThreshold,
            pending: { owner, threshold, startedAt, expiresAt: startedAt + REMINDER_LEASE_MS } } satisfies Receipt);
        };
      }
    });
  } finally { db.close(); }

  const finish = async (confirm: boolean) => {
    if (!held.size) return;
    const connection = await openClaims();
    try {
      await writeTransaction(connection, store => {
        for (const key of held) {
          const read = store.get(key);
          read.onsuccess = () => {
            const receipt = decodeReceipt(key, read.result);
            if (!receipt || receipt.pending?.owner !== owner) return;
            const sentThreshold = confirm
              ? Math.min(receipt.sentThreshold ?? Infinity, receipt.pending.threshold)
              : receipt.sentThreshold;
            if (sentThreshold === null) store.delete(key);
            else store.put({ key, sentThreshold } satisfies Receipt);
          };
        }
      });
    } finally { connection.close(); }
  };
  const stillHeld = async () => {
    if (!held.size) return false;
    const connection = await openClaims();
    let count = 0;
    try {
      await writeTransaction(connection, store => {
        for (const key of held) {
          const read = store.get(key);
          read.onsuccess = () => {
            const receipt = decodeReceipt(key, read.result);
            if (receipt?.pending?.owner === owner && leaseActive(receipt.pending, Date.now())) count++;
          };
        }
      });
    } finally { connection.close(); }
    return count === held.size;
  };
  return { count: held.size, stillHeld, confirm: () => finish(true), release: () => finish(false) };
}

function writeTransaction(db: IDBDatabase, queue: (store: IDBObjectStore) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('billing-reminder-claim-aborted'));
    try { queue(tx.objectStore(STORE)); }
    catch (error) { tx.abort(); reject(error); }
  });
}
