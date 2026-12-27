import type { DueReminder, ReminderClaim, ReminderReservation } from '../../domain/billingReminders';

const STORE = 'receipts';
type Receipt = { key: string; threshold: number; owner: string };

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

/** One readwrite transaction serializes all matching windows, including on reload.
 * Each (record, due-date) stores the smallest notified threshold, so rolling
 * clocks back never replays an earlier, less urgent notification. */
export async function reserveBillingReminders(
  claims: readonly ReminderClaim[], active: () => boolean,
): Promise<ReminderReservation> {
  const db = await openClaims();
  const owner = crypto.randomUUID();
  const prior = new Map<string, Receipt | undefined>();
  try {
    await writeTransaction(db, store => {
      for (const claim of claims) {
        const read = store.get(claim.key);
        read.onsuccess = () => {
          if (!active()) return;
          const prev = read.result as Receipt | undefined;
          // If an existing receipt is corrupt, fail closed for that cycle.
          if (prev !== undefined && (!prev || !Number.isInteger(prev.threshold)
            || prev.threshold < 0 || prev.threshold > 365 || prev.threshold <= claim.threshold || typeof prev.owner !== 'string')) return;
          prior.set(claim.key, prev);
          store.put({ key: claim.key, threshold: claim.threshold, owner } satisfies Receipt);
        };
      }
    });
  } finally { db.close(); }
  return {
    count: prior.size,
    release: async () => {
      if (!prior.size) return;
      const connection = await openClaims();
      try {
        await writeTransaction(connection, store => {
          for (const [key, value] of prior) {
            const read = store.get(key);
            read.onsuccess = () => {
              if (read.result?.owner !== owner) return;
              if (value === undefined) store.delete(key);
              else store.put(value);
            };
          }
        });
      } finally { connection.close(); }
    },
  };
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
