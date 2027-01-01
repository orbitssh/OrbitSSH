import type { OrbitLoginGuard } from '../../domain/orbitCloudBackup';
import { useEffect, useState, useRef } from 'react';
import {
  canUploadOrbitBackup,
  isOrbitCloudConnection,
  ORBIT_CLOUD_ACCOUNT_URL,
  type OrbitCloudAccount,
} from '../../domain/orbitCloudBackup';
import { isProviderReadyForSync, type ProviderConnection, type WebDAVConfig } from '../../domain/sync';
import { netcattyBridge } from '../../infrastructure/services/netcattyBridge';

import { localStorageAdapter } from '../../infrastructure/persistence/localStorageAdapter';
import { STORAGE_KEY_ORBIT_INVITE_HINT } from '../../infrastructure/config/storageKeys';

export async function openOrbitRewards() {
  const bridge = netcattyBridge.get();
  if (!bridge?.openExternal) throw new Error('ORBIT_ACCOUNT_OPEN_FAILED');
  await bridge.openExternal(ORBIT_CLOUD_ACCOUNT_URL + '?panel=rewards');
}

const ACCOUNT_REFRESH_MS = 30_000;

type AccountResult =
  | { status: 'ready'; account: OrbitCloudAccount }
  | { status: 'expired' | 'unavailable' };

let currentRequest: { token: string; expires: number; result: Promise<AccountResult> } | undefined;

function fetchAccount(token: string, refresh = false): Promise<AccountResult> {
  if (currentRequest?.token === token && currentRequest.expires > Date.now()
    && (!refresh || currentRequest.expires === Infinity)) {
    return currentRequest.result;
  }

  const bridge = netcattyBridge.get();
  const entry = {
    token,
    expires: Infinity,
    result: Promise.resolve()
      .then(async (): Promise<AccountResult> => {
        if (!bridge?.orbitCloudAccount) return { status: 'unavailable' };
        try {
          return { status: 'ready', account: await bridge.orbitCloudAccount(token) };
        } catch (error) {
          return {
            status: error instanceof Error && error.message.endsWith('SESSION_EXPIRED') ? 'expired' : 'unavailable',
          };
        }
      })
      .finally(() => { entry.expires = Date.now() + ACCOUNT_REFRESH_MS; }),
  };
  currentRequest = entry;
  return entry.result;
}

function orbitToken(config?: WebDAVConfig) {
  return isOrbitCloudConnection(config) ? config?.token : undefined;
}

export async function checkOrbitBackupUpload(config: WebDAVConfig): Promise<AccountResult> {
  const token = orbitToken(config);
  return token ? fetchAccount(token) : { status: 'expired' };
}

export async function openOrbitTeamSettings() {
  const bridge = netcattyBridge.get();
  if (!bridge?.openExternal) throw new Error('ORBIT_ACCOUNT_OPEN_FAILED');
  await bridge.openExternal(ORBIT_CLOUD_ACCOUNT_URL + '?panel=teams');
}

export async function openOrbitCloudAccountSecurity() {
  const bridge = netcattyBridge.get();
  if (!bridge?.openExternal) throw new Error('ORBIT_ACCOUNT_OPEN_FAILED');
  await bridge.openExternal(ORBIT_CLOUD_ACCOUNT_URL + '?panel=security');
}

export function openOrbitCloudAccount() {
  return netcattyBridge.get()?.openExternal?.(ORBIT_CLOUD_ACCOUNT_URL);
}

// Backup history and archive reads stay behind the application boundary, just
// like account reads. The bridge remains responsible for token authorization;
// missing bridge methods deliberately return undefined for the UI's fallback.
export function listOrbitBackupHistory(token: string) {
  return netcattyBridge.get()?.orbitBackupHistory?.(token);
}

export function readOrbitBackupVersion(token: string, revision: string) {
  return netcattyBridge.get()?.orbitBackupVersion?.(token, revision);
}

export function useOrbitCloudAccount(config?: WebDAVConfig) {
  const token = orbitToken(config);
  const [state, setState] = useState<{ token: string; result: AccountResult }>();
  useEffect(() => {
    if (!token) {
      setState(undefined);
      return;
    }
    let active = true;
    const refresh = async (force = false) => {
      const result = await fetchAccount(token, force);
      if (active) setState({ token, result });
    };
    const onFocus = () => { void refresh(true); };
    void refresh();
    const interval = window.setInterval(() => { void refresh(); }, ACCOUNT_REFRESH_MS);
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onFocus);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onFocus);
    };
  }, [token]);

  const result = state?.token === token ? state?.result : undefined;
  return {
    status: result?.status ?? 'loading',
    account: result?.status === 'ready' ? result.account : undefined,
    canUpload: result?.status === 'ready' && canUploadOrbitBackup(result.account),
  };
}

// Subscribe only after the host page mounts. A static import of useCloudSync
// creates the singleton before localStorage is available in other renderers.
export function useVaultCloudConnection(onBackup?: () => void) {
  const listener = useRef(onBackup);
  listener.current = onBackup;
  const [connection, setConnection] = useState<ProviderConnection>();
  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | undefined;
    if (typeof window === 'undefined' || !netcattyBridge.get()?.orbitTeam) return;
    void import('../../infrastructure/services/CloudSyncManager').then(({ getCloudSyncManager }) => {
      if (!active) return;
      const manager = getCloudSyncManager();
      const started = Date.now();
      let shown = localStorageAdapter.readString(STORAGE_KEY_ORBIT_INVITE_HINT) === '1';
      const update = () => {
        const { providers, syncHistory } = manager.getState();
        setConnection(providers.webdav);
        if (shown || !listener.current || !isOrbitCloudConnection(providers.webdav?.config as WebDAVConfig | undefined)) return;
        const last = syncHistory?.[0];
        if (!last?.success || last.provider !== 'webdav' || last.action !== 'upload' || last.timestamp < started) return;
        shown = true;
        localStorageAdapter.writeString(STORAGE_KEY_ORBIT_INVITE_HINT, '1');
        listener.current();
      };
      unsubscribe = manager.subscribeToStateChanges(update);
      update();
    }).catch(() => { if (active) setConnection(undefined); });
    return () => { active = false; unsubscribe?.(); };
  }, []);
  return connection;
}

// The OS stores credentials. Signing in never creates a backup password.
export async function connectOrbitAccount(config: WebDAVConfig, guard: OrbitLoginGuard) {
  const { getCloudSyncManager } = await import('../../infrastructure/services/CloudSyncManager');
  const manager = getCloudSyncManager();
  const providers = manager.getState().providers;
  // Only the explicit switching flow in settings may replace another provider.
  if (Object.values(providers).some(provider => isProviderReadyForSync(provider)
    && (provider.provider !== 'webdav' || !isOrbitCloudConnection(provider.config as WebDAVConfig)))) {
    throw new Error('ORBIT_PROVIDER_IN_USE');
  }
  await manager.connectConfigProvider('webdav', config, guard);
}

export async function disconnectOrbitAccount(expected: ProviderConnection) {
  const { getCloudSyncManager } = await import('../../infrastructure/services/CloudSyncManager');
  const manager = getCloudSyncManager();
  const active = manager.getState().providers.webdav;
  const token = orbitToken(active?.config as WebDAVConfig | undefined);
  if (!token || token !== orbitToken(expected.config as WebDAVConfig | undefined)) throw new Error('SESSION_EXPIRED');
  await manager.disconnectProvider('webdav');
}

export function takeFreshOrbitLogin() {
  return netcattyBridge.get()?.takeFreshLogin?.();
}
