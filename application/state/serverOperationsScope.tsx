import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { netcattyBridge } from '../../infrastructure/services/netcattyBridge';
import { isAppLockOverlayActive } from '../../infrastructure/appLockOverlayDom';
import { useAppLockChrome } from './appRuntimeBridge';
import { useBillingHostDeletionGuard } from '../../components/billing/useBillingHostDeletionGuard';

type Guard = (ids: readonly string[], remove: () => void | Promise<void>) => Promise<boolean>;
const ServerOperationsScope = createContext<{ enabled: boolean; guardHostDeletion: Guard }>({
  enabled: false, guardHostDeletion: async () => false,
});
export const useServerOperationsScope = () => useContext(ServerOperationsScope);

/** Cover workspace uses a separate userData root. The native capability exposes no profile identity. */
export function ServerOperationsProvider({ children }: { children: React.ReactNode }) {
  const { initialized, locked } = useAppLockChrome();
  const [allowed, setAllowed] = useState<boolean | null>(null);
  useEffect(() => {
    let current = true;
    setAllowed(null);
    if (initialized && !locked) {
      const check = netcattyBridge.get()?.canUseServerOperations;
      if (check) void check().then(value => { if (current) setAllowed(value === true); }).catch(() => {});
    }
    return () => { current = false; };
  }, [initialized, locked]);
  const enabled = initialized && !locked && allowed === true;
  const { guardHostDeletion: withBilling, billingDeleteDialog } = useBillingHostDeletionGuard(enabled);
  const guardHostDeletion = useCallback<Guard>(async (ids, remove) => {
    if (!initialized || locked || allowed === null) return false;
    if (!enabled || !ids.length) {
      // Cover-profile host removal and empty group deletion have no personal bills.
      const bridge = netcattyBridge.get();
      if (!enabled && await bridge?.canUseServerOperations?.() !== false) return false;
      const state = await bridge?.getAppLockRuntimeState?.();
      if (state?.initialized !== true || state.locked !== false || isAppLockOverlayActive()) return false;
      await remove(); return true;
    }
    return withBilling(ids, remove);
  }, [allowed, enabled, initialized, locked, withBilling]);
  const context = useMemo(() => ({ enabled, guardHostDeletion }), [enabled, guardHostDeletion]);
  return <ServerOperationsScope.Provider value={context}>{children}{enabled && billingDeleteDialog}</ServerOperationsScope.Provider>;
}
