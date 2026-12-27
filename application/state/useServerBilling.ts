import { useEffect, useState } from 'react';
import {
  type BillingDetachItem, type BillingRenewalInput, type ServerBillingDraft, type ServerBillingRecord,
} from '../../domain/serverBilling';
import { STORAGE_KEY_SERVER_BILLING } from '../../infrastructure/config/storageKeys';
import { LOCAL_STORAGE_ADAPTER_CHANGED_EVENT } from '../../infrastructure/persistence/localStorageAdapter';
import { serverBillingStore } from '../../infrastructure/persistence/serverBillingStore';
import { netcattyBridge } from '../../infrastructure/services/netcattyBridge';

export const serverBillingMutations = {
  saveHost: (hostId: string, label: string, draft: ServerBillingDraft, expectedRevision: number | null) =>
    serverBillingStore.mutate({type: 'host', hostId, label, draft, expectedRevision}),
  update: (id: string, label: string, draft: ServerBillingDraft, expectedRevision: number) =>
    serverBillingStore.mutate({type: 'update', id, label, draft, expectedRevision}),
  archive: (id: string, expectedRevision: number) =>
    serverBillingStore.mutate({type: 'archive', id, expectedRevision}),
  restore: (id: string, expectedRevision: number) =>
    serverBillingStore.mutate({type: 'restore', id, expectedRevision}),
  renew: (id: string, expectedRevision: number, input: BillingRenewalInput) =>
    serverBillingStore.mutate({type: 'renew', id, expectedRevision, input}),
  detachHost: (hostId: string, mode: 'archive' | 'keep', expectedRevision: number) =>
    serverBillingStore.mutate({type: 'detach', items: [{hostId, expectedRevision}], mode}),
  detachHosts: (items: readonly BillingDetachItem[], mode: 'archive' | 'keep') =>
    serverBillingStore.mutate({type: 'detach', items, mode}),
  detachHostsAfterRemoval: (
    items: readonly BillingDetachItem[], mode: 'archive' | 'keep', remove: () => void | Promise<void>,
  ) => serverBillingStore.detachAfterRemoval({type:'detach',items,mode}, remove),
};

interface BillingState { records: ServerBillingRecord[]; ready: boolean; error: string | null }
const INITIAL: BillingState = {records: [], ready: false, error: null};

/** No global plaintext cache: locking/unmounting drops renderer references.
 * Reminders are consumers of the same real-workspace/unlocked data, not a second ledger. */
export function useServerBilling(enabled = true) {
  const [state, setState] = useState<BillingState>(INITIAL);
  useEffect(() => {
    if (!enabled) { setState(INITIAL); return; }
    let epoch = 0;
    function refresh() {
      const token = ++epoch;
      void serverBillingStore.read().then(records => {
        if (token === epoch) setState({ records, ready: true, error: null });
      }).catch((err: unknown) => {
        const code = err instanceof Error && /^billing-[a-z-]+$/.test(err.message) ? err.message : 'billing-unreadable';
        if (token === epoch) setState({records: [], ready: false, error: code});
      });
    }
    function storage(event: StorageEvent) {
      if (event.key === null || event.key === STORAGE_KEY_SERVER_BILLING) refresh();
    }
    function local(event: Event) {
      if ((event as CustomEvent<{key: string}>).detail?.key === STORAGE_KEY_SERVER_BILLING) refresh();
    }
    const unsub = netcattyBridge.get()?.onAppLockRuntimeStateChanged?.(next => {
      if (!next?.initialized || next.locked) { ++epoch; setState(INITIAL); }
      else refresh();
    });
    window.addEventListener('storage', storage);
    window.addEventListener(LOCAL_STORAGE_ADAPTER_CHANGED_EVENT, local);
    refresh();
    return () => {
      ++epoch; unsub?.(); window.removeEventListener('storage', storage);
      window.removeEventListener(LOCAL_STORAGE_ADAPTER_CHANGED_EVENT, local);
    };
  }, [enabled]);
  return { ...(enabled ? state : INITIAL), ...serverBillingMutations };
}
