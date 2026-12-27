import {
  applyBillingChange, billingToday, decodeBillingLedger, type BillingChange, type ServerBillingRecord,
} from '../../domain/serverBilling';
import { isEncryptedCredentialPlaceholder } from '../../domain/credentials';
import { STORAGE_KEY_SERVER_BILLING } from '../config/storageKeys';
import { netcattyBridge } from '../services/netcattyBridge';
import { localStorageAdapter } from './localStorageAdapter';

const LOCK = 'orbitssh:server-billing-write:v1';
const MAX_PLAIN = 2_000_000;
const MAX_BLOB = 4_000_000;
const fail = (code: string): never => { throw new Error(code); };
const checkBlob = (value: string): string =>
  value.length <= MAX_BLOB && isEncryptedCredentialPlaceholder(value) ? value : fail('billing-unreadable');

type Dependencies = {
  read: () => string | null;
  write: (value: string) => boolean;
  access: () => Promise<boolean>;
  protection: () => Promise<boolean>;
  decrypt: (value: string) => Promise<string>;
  encrypt: (value: string) => Promise<string>;
  lock: <T>(task: () => Promise<T>) => Promise<T>;
  restoring: () => Promise<boolean>;
  id: () => string;
  today: () => string;
};

/**
 * Restore adds missing records/history. Never silently replace newer live terms,
 * reattach a previously detached bill, or unarchive an already archived server.
 * The same immutable event ID cannot describe two different payments.
 */
export function mergeBillingBackup(live: ServerBillingRecord[], backup: ServerBillingRecord[]): ServerBillingRecord[] {
  const byId = new Map(live.map(r => [r.id, r]));
  let changed = false;
  for (const r of backup) {
    const current = byId.get(r.id);
    if (!current) {
      byId.set(r.id, r); changed = true; continue;
    }
    const ids = new Map(current.renewals.map(event => [event.id, event]));
    let added = false;
    for (const event of r.renewals) {
      const cached = ids.get(event.id);
      if (!cached) { ids.set(event.id, event); added = true; }
      else if (JSON.stringify(cached) !== JSON.stringify(event)) fail('billing-restore-conflict');
    }
    if (added) {
      byId.set(r.id, { ...current, revision: current.revision + 1, renewals: [...ids.values()] });
      changed = true;
    }
  }
  return changed ? decodeBillingLedger({version: 1, records: [...byId.values()]}) : live;
}

export function createServerBillingStore(deps: Dependencies) {
  const assertAccess = async () => { if (!await deps.access()) fail('billing-locked'); };
  const protect = async () => { if (!await deps.protection()) fail('billing-no-secure-storage'); };
  async function open(raw: string): Promise<ServerBillingRecord[]> {
    checkBlob(raw);
    await protect();
    const plain = await deps.decrypt(raw);
    if (!plain || plain === raw || plain.length > MAX_PLAIN) fail('billing-unreadable');
    try { return decodeBillingLedger(JSON.parse(plain)); }
    catch { return fail('billing-unreadable'); }
  }
  async function guardedRead(): Promise<ServerBillingRecord[]> {
    await assertAccess();
    const raw = deps.read();
    if (raw === null) return [];
    const result = await open(raw);
    await assertAccess();
    return result;
  }
  async function seal(records: ServerBillingRecord[]): Promise<string> {
    await protect();
    const plain = JSON.stringify({ version: 1, records });
    if (plain.length > MAX_PLAIN) fail('billing-limit');
    const sealed = await deps.encrypt(plain);
    if (!isEncryptedCredentialPlaceholder(sealed) || sealed.length > MAX_BLOB) fail('billing-no-secure-storage');
    return sealed;
  }
  async function assertCanCommit(raw: string | null, duringRestore: boolean) {
    if (!duringRestore && await deps.restoring()) fail('billing-busy');
    // Last asynchronous boundary before the synchronous ciphertext compare-and-write.
    await assertAccess();
    // Historic clients with no billing lock cannot clobber a changed ciphertext.
    if (deps.read() !== raw) fail('billing-conflict');
  }
  async function commit(raw: string | null, records: ServerBillingRecord[], duringRestore: boolean) {
    const sealed = await seal(records);
    await assertCanCommit(raw, duringRestore);
    if (!deps.write(sealed)) fail('billing-write-failed');
  }
  async function mutate(change: BillingChange): Promise<void> {
    // Compare inside the lock even for a vault that previously had no bills.
    return deps.lock(async () => {
      const raw = deps.read();
      if (change.type === 'detach' && raw === null && change.items.every(i => i.expectedRevision === null)) return;
      await assertAccess();
      if (await deps.restoring()) fail('billing-busy');
      const live = raw === null ? [] : await open(raw);
      const next = applyBillingChange(live, change, {id: deps.id, today: deps.today()});
      if (next !== live) await commit(raw, next, false);
    });
  }
  /** Validate and seal while holding the billing lock, then commit only after
   * the host-side transaction acknowledges success. Host deletion may still
   * succeed just before a disk/quota/lock failure, so preserve active/history
   * records for explicit repair, never falsely mark a retained host archived. */
  async function detachAfterRemoval(
    change: Extract<BillingChange, {type:'detach'}>,
    remove: () => void | Promise<void>,
  ): Promise<'done'|'billing-failed'> {
    return deps.lock(async () => {
      await assertAccess();
      if (await deps.restoring()) fail('billing-busy');
      const raw = deps.read();
      const live = raw === null ? [] : await open(raw);
      const next = applyBillingChange(live, change, {id: deps.id, today:deps.today()});
      // The old ledger remains untouched while the vault operation executes.
      const sealed = next === live ? null : await seal(next);
      await assertCanCommit(raw, false);
      await remove(); // must throw on unsuccessful or superseded vault commit
      if (sealed !== null) {
        try {
          await assertCanCommit(raw, false);
          if (!deps.write(sealed)) fail('billing-write-failed');
        } catch {
          // Host deletion is already durable. Never re-run it or erase billing
          // history; the UI exposes the detached/unlinked row for manual repair.
          return 'billing-failed';
        }
      }
      return 'done';
    });
  }
  return {
    read: guardedRead, mutate, detachAfterRemoval,
    // Protective backups are device-bound; never pass this into portable/convergent sync.
    backupCiphertext(): string | undefined {
      const raw = deps.read();
      return raw === null ? undefined : checkBlob(raw);
    },
    async prepareRestore(blob: unknown): Promise<() => Promise<void>> {
      if (blob === undefined) return async () => {};
      if (typeof blob !== 'string') fail('billing-unreadable');
      await assertAccess();
      const incoming = await open(blob as string);
      // Catch malformed/conflicting backup before any other vault importer mutates data.
      mergeBillingBackup(await guardedRead(), incoming);
      return () => deps.lock(async () => {
        await assertAccess();
        const raw = deps.read();
        const live = raw === null ? [] : await open(raw);
        const next = mergeBillingBackup(live, incoming);
        if (next !== live) await commit(raw, next, true);
      });
    },
  };
}

export const serverBillingStore = createServerBillingStore({
  read: () => localStorageAdapter.readString(STORAGE_KEY_SERVER_BILLING),
  write: value => localStorageAdapter.writeString(STORAGE_KEY_SERVER_BILLING, value),
  access: async () => (await netcattyBridge.get()?.canUseServerOperations?.()) === true,
  protection: async () => (await netcattyBridge.get()?.credentialsSecureBackendAvailable?.()) === true,
  encrypt: value => netcattyBridge.get()?.credentialsEncrypt?.(value) ?? Promise.reject(new Error('billing-no-secure-storage')),
  decrypt: value => netcattyBridge.get()?.credentialsDecrypt?.(value) ?? Promise.reject(new Error('billing-no-secure-storage')),
  lock: async task => {
    if (!globalThis.navigator?.locks?.request) return fail('billing-lock-unavailable');
    return navigator.locks.request(LOCK, {mode:'exclusive'}, task);
  },
  // Lazy import keeps the infrastructure boundary usable during startup and in local backup assembly.
  restoring: async () => (await import('../../application/localVaultBackups')).isVaultRestoreInProgress(),
  id: () => crypto.randomUUID(),
  today: billingToday,
});
