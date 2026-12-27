import { netcattyBridge } from '../../infrastructure/services/netcattyBridge';
/** Recheck the main process gate immediately before a durable host deletion. */
export const confirmBillingWorkspaceAccess = async () =>
  (await netcattyBridge.get()?.canUseServerOperations?.()) === true;
