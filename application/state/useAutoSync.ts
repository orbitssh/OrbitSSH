import { readMonitorPanels } from './monitorPanelsStorage';
import { STORAGE_KEY_MONITOR_PANELS } from '../../infrastructure/config/storageKeys';
/**
 * useAutoSync - Auto-sync Hook for Cloud Sync
 * 
 * Provides automatic sync capabilities:
 * - Sync when data changes (hosts, keys, snippets, port forwarding rules)
 * - Check remote version on app startup
 * - Debounced sync to avoid too frequent API calls
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useCloudSync } from './useCloudSync';
import { useI18n } from '../i18n/I18nProvider';
import { getCloudSyncManager } from '../../infrastructure/services/CloudSyncManager';
import { netcattyBridge } from '../../infrastructure/services/netcattyBridge';
import {
  findSyncPayloadEncryptedCredentialPaths,
  healPoisonedSecretsForMerge,
  stripSyncPayloadEncryptedCredentials,
} from '../../domain/credentials';
import { isProviderReadyForSync, SYNC_STORAGE_KEYS, type CloudProvider, type SyncPayload, type WebDAVConfig } from '../../domain/sync';
import { isOrbitCloudConnection, canUploadOrbitBackup } from '../../domain/orbitCloudBackup';
import { createOrbitReconciler, watchOrbit } from './orbitLiveSync';
import { checkOrbitBackupUpload, useOrbitCloudAccount } from './useOrbitCloudAccount';
import { mergeSyncPayloads } from '../../domain/syncMerge';
import { cloudSyncPayloadsEqual, materializeSyncPayloadFromConvergentState } from '../../domain/convergentSync';
import {
  isPreserveDeletionsStrategy,
  resolveCloudSyncConflictAction,
  type CloudSyncConflictAction,
} from '../../domain/syncStrategy';
import {
  SYNCABLE_SETTING_STORAGE_KEYS,
  collectCloudSyncableSettings,
  collectAiSessionsForSync,
  getEffectivePortForwardingRulesForSync,
  hasCloudSyncEntityData,
  hasMeaningfulCloudSyncData,
  sanitizeHostsForSync,
  sanitizePortForwardingRulesForSync,
  shouldPromptCloudVaultRecovery,
  type AiSessionSyncBaseline,
} from '../syncPayload';
import { subscribeLocalAiSessionChanges } from './aiSessionIdbStorage';
import { commitPluginSidecarsAfterSuccessfulSync } from '../pluginSyncSidecarBridge';
import { isVaultRestoreInProgress, readInterruptedVaultApply, withRestoreBarrier, VaultRestoreBusyError, type RestoreBarrierScope } from '../localVaultBackups';
import {
  STORAGE_KEY_AI_SESSIONS,
  STORAGE_KEY_CLOUD_SYNC_AI_SESSIONS,
} from '../../infrastructure/config/storageKeys';
import {
  LOCAL_STORAGE_ADAPTER_CHANGED_EVENT,
  localStorageAdapter,
} from '../../infrastructure/persistence/localStorageAdapter';
import { getConvergentSyncLocalConfig } from '../../infrastructure/services/convergentSyncConfig';
import { notify } from '../notification';
import {
  getRuntimeRemoteCheckIntervalMs,
  shouldRunRuntimeRemoteCheck,
} from './autoSyncRemoteSchedule';
import { resolveAutoSyncHashDecision } from './autoSyncHashDecision';
import { getNotesSnapshot, subscribeNotes } from './notesStore';
import { collectHostBrowserBookmarks } from '../hostBrowserBookmarks';

/** Prefer dedicated SYNC_PREFERENCES; fall back to legacy SYNC_CONFIG fields. */
function isPersistedAutoSyncEnabled(fallback: boolean): boolean {
  const preferences = localStorageAdapter.read<{ autoSync?: boolean }>(
    SYNC_STORAGE_KEYS.SYNC_PREFERENCES,
  );
  if (preferences && typeof preferences === 'object' && preferences.autoSync !== undefined) {
    return Boolean(preferences.autoSync);
  }
  const stored = localStorageAdapter.read<{ autoSync?: boolean }>(SYNC_STORAGE_KEYS.SYNC_CONFIG);
  if (!stored || typeof stored !== 'object') return fallback;
  return stored.autoSync === undefined ? fallback : Boolean(stored.autoSync);
}

interface AutoSyncConfig {
  enabled?: boolean;
  // Data to sync
  hosts: SyncPayload['hosts'];
  keys: SyncPayload['keys'];
  identities?: SyncPayload['identities'];
  proxyProfiles?: SyncPayload['proxyProfiles'];
  snippets: SyncPayload['snippets'];
  customGroups: SyncPayload['customGroups'];
  snippetPackages?: SyncPayload['snippetPackages'];
  notes?: SyncPayload['notes'];
  noteGroups?: SyncPayload['noteGroups'];
  portForwardingRules?: SyncPayload['portForwardingRules'];
  groupConfigs?: SyncPayload['groupConfigs'];
  /** Opaque token that changes whenever a synced setting changes. */
  settingsVersion?: number;
  startupReady?: boolean;

  // Callbacks
  onApplyPayload: (payload: SyncPayload, aiSessionBaseline?: AiSessionSyncBaseline, restoreScope?: RestoreBarrierScope) => void | Promise<void>;
  onApplyConvergentPayload: (
    payload: SyncPayload,
    commitReplica: () => Promise<void>,
    aiSessionBaseline?: AiSessionSyncBaseline,
    restoreScope?: RestoreBarrierScope,
  ) => Promise<void>;
}

// Get manager singleton for direct state access
const manager = getCloudSyncManager();
const AUTO_SYNC_PROVIDER_ORDER: CloudProvider[] = ['github', 'google', 'onedrive', 'webdav', 's3'];

/** Prefer OrbitSSH Cloud, then the existing built-ins and plugin providers. */
function pickConnectedAutoSyncProvider(
  providers: Record<string, { status?: string; tokens?: unknown; config?: unknown }>,
): CloudProvider | undefined {
  if (isOrbitCloudConnection(providers.webdav?.config as WebDAVConfig | undefined)
    && isProviderReadyForSync(providers.webdav as never)) return 'webdav';
  for (const id of AUTO_SYNC_PROVIDER_ORDER) {
    const conn = providers[id];
    if (conn && isProviderReadyForSync(conn as never)) return id;
  }
  for (const [id, conn] of Object.entries(providers)) {
    if (AUTO_SYNC_PROVIDER_ORDER.includes(id as CloudProvider)) continue;
    if (conn && isProviderReadyForSync(conn as never)) return id as CloudProvider;
  }
  return undefined;
}

async function isOrbitSyncAllowed(config: WebDAVConfig | undefined): Promise<boolean> {
  if (!config || !isOrbitCloudConnection(config)) return true;
  const result = await checkOrbitBackupUpload(config);
  return result.status === 'ready' && canUploadOrbitBackup(result.account);
}
const SYNCABLE_SETTING_STORAGE_KEY_SET = new Set<string>(SYNCABLE_SETTING_STORAGE_KEYS);

const getSyncPayloadDataHash = (payload: SyncPayload): string => {
  // Three-way merge materializes optional empty collections. Match these to
  // the local view without changing the actual payload or deletion semantics.
  return JSON.stringify({
    monitorPanels: payload.monitorPanels ?? [],
    hosts: sanitizeHostsForSync(payload.hosts),
    keys: payload.keys,
    identities: payload.identities ?? [],
    proxyProfiles: payload.proxyProfiles ?? [],
    snippets: payload.snippets,
    customGroups: payload.customGroups,
    snippetPackages: payload.snippetPackages ?? [],
    notes: payload.notes ?? [],
    noteGroups: payload.noteGroups ?? [],
    portForwardingRules: sanitizePortForwardingRulesForSync(payload.portForwardingRules) ?? [],
    browserBookmarks: payload.browserBookmarks ?? [],
    groupConfigs: payload.groupConfigs ?? [],
    settings: payload.settings,
    pluginSidecars: payload.pluginSidecars,
    aiSessions: payload.aiSessions,
  });
};

type SyncTrigger = 'auto' | 'manual';

interface SyncNowOptions {
  trigger?: SyncTrigger;
  notifyOnFailure?: boolean;
  conflictActionOverride?: CloudSyncConflictAction;
  allowEmptyConvergentSync?: boolean;
}

interface RemoteVersionCheckOptions {
  force?: boolean;
  notifyOnFailure?: boolean;
}

export const useAutoSync = (config: AutoSyncConfig) => {
  const enabled = config.enabled !== false;
  // Subscribe so note edits still trigger getSyncSnapshot rebuilds even when
  // App omits notes props (notes live in notesStore, not App render).
  const notesSnapshot = useSyncExternalStore(subscribeNotes, getNotesSnapshot, getNotesSnapshot);
  const { t } = useI18n();
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  const sync = useCloudSync();
  const convergentSyncPaused = sync.convergentSyncConfig.initialized
    && !sync.convergentSyncConfig.enabled;
  const orbitConfig = sync.providers.webdav?.config as WebDAVConfig | undefined;
  const orbitToken = enabled && isOrbitCloudConnection(orbitConfig)
    && isProviderReadyForSync(sync.providers.webdav) ? orbitConfig?.token : undefined;
  const account = useOrbitCloudAccount(orbitToken && sync.isUnlocked ? orbitConfig : undefined);
  const orbitActive = !!orbitToken && account.canUpload && sync.isUnlocked && sync.autoSyncEnabled
    && !convergentSyncPaused && config.startupReady !== false;
  const orbitOnly = !!orbitToken && !Object.entries(sync.providers)
    .some(([key, provider]) => key !== 'webdav' && isProviderReadyForSync(provider));
  const [orbitTick, setOrbitTick] = useState(0);
  const retryUpload = useRef({ failures: 0, after: 0 });
  const dismissedRecovery = useRef(false);
  const wakeOrbit = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    if (!orbitOnly || !account.canUpload || sync.autoSyncEnabled || convergentSyncPaused) return;
    // A deliberate opt-out (including a legacy preference) always wins.
    if (isPersistedAutoSyncEnabled(true)) getCloudSyncManager().setAutoSync(true);
  }, [orbitOnly, orbitToken, account.canUpload, sync.autoSyncEnabled, convergentSyncPaused]);

  const { onApplyPayload, onApplyConvergentPayload } = config;
  const syncTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const lastSyncedDataRef = useRef<string>('');
  const hasCheckedRemoteRef = useRef(false);
  const inspectFailureToastShownRef = useRef(false);
  /** True once checkRemoteVersion has completed (success or failure). Until
   *  this is set, the debounced auto-sync effect will not fire, preventing
   *  an empty local vault from racing ahead and overwriting a non-empty
   *  cloud vault before the startup pull has run. See #679. */
  const remoteCheckDoneRef = useRef(false);
  const isInitializedRef = useRef(false);
  const isSyncRunningRef = useRef(false);
  const skipNextSyncHashRef = useRef<string | null>(null);

  // State for the empty-vault-vs-cloud confirmation dialog (Fix D).
  // When checkRemoteVersion detects that the local vault is empty but
  // the cloud has data, it pauses and exposes this state so the root
  // component can render a confirmation dialog.
  const [emptyVaultConflict, setEmptyVaultConflict] = useState<{
    remotePayload: SyncPayload;
    hostCount: number;
    keyCount: number;
    proxyProfileCount: number;
    snippetCount: number;
    noteCount: number;
  } | null>(null);
  const emptyVaultResolveRef = useRef<((action: 'restore' | 'keep-empty') => void) | null>(null);

  // Listen for SFTP bookmark changes to trigger auto-sync
  const [bookmarksVersion, setBookmarksVersion] = useState(0);
  const [hostBrowserBookmarksVersion, setHostBrowserBookmarksVersion] = useState(0);
  useEffect(() => {
    const unsubscribe = netcattyBridge.get()?.onHostBrowserBookmarksChanged?.(() => {
      setHostBrowserBookmarksVersion((version) => version + 1);
    });
    return () => { unsubscribe?.(); };
  }, []);
  useEffect(() => {
    const handler = () => setBookmarksVersion((v) => v + 1);
    window.addEventListener('sftp-bookmarks-changed', handler);
    return () => window.removeEventListener('sftp-bookmarks-changed', handler);
  }, []);

  // Plugin settings live in the main-process DB; contribution change events
  // are the renderer signal that sidecar-backed values may have changed.
  const [pluginSidecarsVersion, setPluginSidecarsVersion] = useState(0);
  useEffect(() => {
    const bridge = netcattyBridge.get() as {
      onPluginContributionsChanged?: (callback: () => void) => () => void;
    } | null | undefined;
    const unsubscribe = bridge?.onPluginContributionsChanged?.(() => {
      setPluginSidecarsVersion((v) => v + 1);
    });
    return () => {
      unsubscribe?.();
    };
  }, []);

  const [syncableSettingsStorageVersion, setSyncableSettingsStorageVersion] = useState(0);
  useEffect(() => {
    const bumpIfSyncableSetting = (key: string | null | undefined) => {
      if (!key) return;
      const chatChanged = key === STORAGE_KEY_AI_SESSIONS
        && localStorageAdapter.read<{ enabled?: boolean }>(STORAGE_KEY_CLOUD_SYNC_AI_SESSIONS)?.enabled === true;
      if (!SYNCABLE_SETTING_STORAGE_KEY_SET.has(key)
        && key !== STORAGE_KEY_CLOUD_SYNC_AI_SESSIONS && key !== STORAGE_KEY_MONITOR_PANELS && !chatChanged) return;
      setSyncableSettingsStorageVersion((v) => v + 1);
    };

    const handleStorage = (event: StorageEvent) => {
      bumpIfSyncableSetting(event.key);
    };
    const handleLocalStorageAdapterChanged = (event: Event) => {
      const key = (event as CustomEvent<{ key?: string }>).detail?.key;
      bumpIfSyncableSetting(key);
    };

    window.addEventListener('storage', handleStorage);
    window.addEventListener(LOCAL_STORAGE_ADAPTER_CHANGED_EVENT, handleLocalStorageAdapterChanged);
    const unsubscribeAiSessions = subscribeLocalAiSessionChanges(() => bumpIfSyncableSetting(STORAGE_KEY_AI_SESSIONS));
    return () => {
      unsubscribeAiSessions();
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener(LOCAL_STORAGE_ADAPTER_CHANGED_EVENT, handleLocalStorageAdapterChanged);
    };
  }, []);

  const getSyncSnapshot = useCallback(() => {
    return {
      monitorPanels: readMonitorPanels(),
      hosts: sanitizeHostsForSync(config.hosts),
      keys: config.keys,
      identities: config.identities,
      proxyProfiles: config.proxyProfiles,
      snippets: config.snippets,
      customGroups: config.customGroups,
      snippetPackages: config.snippetPackages,
      // Prefer explicit overrides (tests); otherwise read the live notes store so
      // App does not have to re-render on every note edit to keep sync current.
      notes: config.notes ?? (notesSnapshot.notes as SyncPayload['notes']),
      noteGroups: config.noteGroups ?? (notesSnapshot.noteGroups as SyncPayload['noteGroups']),
      portForwardingRules: getEffectivePortForwardingRulesForSync(config.portForwardingRules),
      groupConfigs: config.groupConfigs,
    };
  }, [
    config.hosts,
    config.keys,
    config.identities,
    config.proxyProfiles,
    config.snippets,
    config.customGroups,
    config.snippetPackages,
    config.notes,
    config.noteGroups,
    config.portForwardingRules,
    config.groupConfigs,
    notesSnapshot.notes,
    notesSnapshot.noteGroups,
  ]);

  // Build sync payload (includes plugin sidecars when host is available)
  const buildPayload = useCallback(async (): Promise<SyncPayload> => {
    const { withPluginSyncSidecars } = await import('../syncPayload');
    const { collectPluginSyncSidecarsFromHost } = await import('../pluginSyncSidecarBridge');
    const aiSessions = collectAiSessionsForSync();
    const browserBookmarks = await collectHostBrowserBookmarks();
    const base: SyncPayload = {
      ...getSyncSnapshot(),
      ...(aiSessions !== undefined ? { aiSessions } : {}),
      ...(browserBookmarks !== undefined ? { browserBookmarks } : {}),
      settings: await collectCloudSyncableSettings(),
      syncedAt: Date.now(),
    };
    const sidecars = await collectPluginSyncSidecarsFromHost();
    return withPluginSyncSidecars(base, sidecars);
  }, [getSyncSnapshot]);
  
  // Create a hash of current data for comparison (includes settings + sidecars)
  const getDataHash = useCallback(async () => {
    const payload = await buildPayload();
    return getSyncPayloadDataHash(payload);
  }, [buildPayload]);
  
  // Sync now handler - get fresh state directly from manager
  const syncNow = useCallback(async (options?: SyncNowOptions): Promise<boolean> => {
    if (!enabled || (isSyncRunningRef.current && options?.trigger !== 'manual')) return false;
    // Read through the shared external store at the operation boundary too.
    // This closes the small window between a Settings toggle and React
    // committing the subscription update in this hook instance.
    const currentConvergentConfig = getConvergentSyncLocalConfig();
    if (currentConvergentConfig.initialized && !currentConvergentConfig.enabled) {
      return false;
    }
    const trigger: SyncTrigger = options?.trigger ?? 'auto';

    // Defense for #2976: auto pushes must honor the persisted preference even
    // when this window's React/manager snapshot is briefly stale after another
    // window disables auto-sync.
    if (trigger === 'auto' && !isPersistedAutoSyncEnabled(manager.getState().autoSyncEnabled)) {
      return false;
    }

    isSyncRunningRef.current = true;
    try {
      // Get fresh state directly from CloudSyncManager singleton
      let state = manager.getState();

      const hasProvider = Object.values(state.providers).some((provider) => isProviderReadyForSync(provider));
      const syncing = state.syncState === 'SYNCING';

      if (!hasProvider) {
        throw new Error(t('sync.autoSync.noProvider'));
      }
      if (syncing) {
        if (trigger === 'auto') {
          console.info('[AutoSync] Skipping overlapping auto-sync because another sync is already running.');
          return false;
        }
        throw new Error(t('sync.autoSync.alreadySyncing'));
      }
      if (options?.conflictActionOverride !== 'download-remote'
        && !(await isOrbitSyncAllowed(state.providers.webdav?.config as WebDAVConfig | undefined))) {
        if (trigger === 'manual') throw new Error(t('cloudSync.orbit.backupUnavailable'));
        return false;
      }

      // Cross-window guard: another window may be in the middle of
      // applying a local vault restore. If we push right now we'd upload
      // the pre-restore snapshot (the main window's React state hasn't
      // observed the localStorage writes yet), clobbering the just-
      // restored cloud copy. Skip silently on auto triggers and fail
      // loudly on manual ones so the user understands why their click
      // did nothing.
      //
      // Pairs with `withRestoreBarrier` in application/localVaultBackups.ts
      // (the writer) and with the matching early-return in the
      // debounced-sync effect below (the other reader, which prevents
      // scheduling a push while the barrier is held).
      if (await isVaultRestoreInProgress()) {
        if (trigger === 'auto') {
          console.info('[AutoSync] Skipping: a vault restore is in progress in another window.');
          return false;
        }
        throw new Error(t('sync.autoSync.restoreInProgress'));
      }

      // Serialize sync with cross-window restores, including the entire
      // remote-write interval. A nested protected apply reuses this scope.
      return await withRestoreBarrier(async (restoreScope) => {
        // Refuse to auto-push when a previous apply crashed mid-way and
        // left the vault in a partial state. `applyProtectedSyncPayload`
        // sets a sentinel before its non-atomic localStorage writes and
        // clears it on successful completion; the sentinel's presence
        // here means the renderer crashed between a first write and the
        // clean-up, so the in-memory payload is a mix of pre-apply and
        // post-apply entries. Pushing that would silently overwrite an
        // intact cloud copy with corrupted data.
        //
        // Manual triggers surface a user-visible error that points the
        // user at the Restore UI; auto triggers return quietly (the
        // next startup toast below flags the state).
        const interruptedApply = readInterruptedVaultApply();
        if (interruptedApply) {
          if (trigger === 'auto') {
            console.warn(
              '[AutoSync] Skipping: previous apply was interrupted — refusing to push partial state.',
              interruptedApply,
            );
            return false;
          }
          throw new Error(t('sync.autoSync.interruptedApplyMessage'));
        }

        // If another window unlocked, reuse the in-memory session password from main process.
        if (state.securityState !== 'UNLOCKED') {
          const bridge = netcattyBridge.get();
          const sessionPassword = await bridge?.cloudSyncGetSessionPassword?.();
          if (sessionPassword) {
            const ok = await sync.unlock(sessionPassword);
            if (!ok) {
              void bridge?.cloudSyncClearSessionPassword?.();
            }
          }
        }

        // Re-check after unlock attempt
        state = manager.getState();
        if (state.securityState !== 'UNLOCKED') {
          throw new Error(t('sync.autoSync.vaultLocked'));
        }

        const payload = await buildPayload();
        const dataHash = getSyncPayloadDataHash(payload);
        const encryptedCredentialPaths = findSyncPayloadEncryptedCredentialPaths(payload);
        if (
          encryptedCredentialPaths.length > 0
          && options?.conflictActionOverride !== 'download-remote'
        ) {
          console.warn('[AutoSync] Blocked: encrypted credential placeholders found at:', encryptedCredentialPaths.join(', '));
          throw new Error(t('sync.credentialsUnavailable'));
        }

        // Refuse to push an empty vault to cloud. This is almost always
        // a sign that the local state was lost (update, import failure,
        // storage corruption) rather than a deliberate "delete everything".
        // Both auto and manual triggers are blocked; the user can still
        // use Force Push from the SyncBlocked banner if they genuinely
        // want to wipe the cloud.
        //
        // This pairs with the inspect-failure "fail open" behavior in
        // checkRemoteVersion below: if inspect transiently errors we still
        // let auto-sync run, trusting this guard to refuse if local is
        // truly empty rather than letting an empty state clobber remote.
        if (
          !hasMeaningfulCloudSyncData(payload)
          && options?.conflictActionOverride !== 'download-remote'
          && options?.allowEmptyConvergentSync !== true
        ) {
          if (trigger === 'auto') {
            console.warn('[AutoSync] Blocked: refusing to auto-sync an empty vault to cloud');
            return false;
          }
          throw new Error(t('sync.autoSync.emptyVaultManual'));
        }

        // The exclusive operation scope is still held after async payload
        // collection and until remote writes, local apply and commit finish.
        if (readInterruptedVaultApply()) {
          if (trigger === 'auto') return false;
          throw new Error(t('sync.autoSync.interruptedApplyMessage'));
        }

        if (trigger === 'auto' && orbitToken && (!isPersistedAutoSyncEnabled(manager.getState().autoSyncEnabled)
          || (manager.getState().providers.webdav?.config as WebDAVConfig | undefined)?.token !== orbitToken)) return false;
        const results = await sync.syncNow(
          payload,
          {
            ...(options?.conflictActionOverride
              ? { conflictActionOverride: options.conflictActionOverride }
              : {}),
            applyConvergentPayload: (result, commitReplica) =>
              onApplyConvergentPayload(result, commitReplica, payload.aiSessions ?? [], restoreScope),
          },
        );

        // Apply merged payloads first (before checking for failures) so local
        // state gets updated even when some providers failed
        const resultList = Array.from(results.values());
        const allProvidersSynced = resultList.length > 0
          && resultList.every((result) => result.success);

        for (const result of resultList) {
          if (result.mergedPayload && !result.mergedPayloadApplied) {
            const portableMerged = stripSyncPayloadEncryptedCredentials(result.mergedPayload);
            await Promise.resolve(onApplyPayload(portableMerged, payload.aiSessions ?? [], restoreScope));
            if (result.remoteFile) {
              await sync.commitRemoteInspection(result.provider, result.remoteFile, portableMerged, {
                recordDownload: true,
              });
            }
            skipNextSyncHashRef.current = allProvidersSynced ? getSyncPayloadDataHash(portableMerged) : null;
            if (!allProvidersSynced) {
              console.warn('[AutoSync] Remote payload applied locally, but not every provider synced; leaving next auto-sync enabled for retry.');
            }
            break; // All providers share the same merged payload
          }
        }

        for (const result of resultList) {
          if (!result.success) {
            if (result.conflictDetected) {
              throw new Error(t('sync.autoSync.conflictDetected'));
            }
            throw new Error(result.error || t('sync.autoSync.syncFailed'));
          }
        }

        // Commit sidecar last-known after a successful sync (also done inside
        // useCloudSync.syncNow; keep here as defense for this path's merge logic).
        commitPluginSidecarsAfterSuccessfulSync(payload, resultList);

        retryUpload.current = { failures: 0, after: 0 };
        dismissedRecovery.current = false;
        lastSyncedDataRef.current = dataHash;
        manager.setPendingLocalSync(false);

        // Successful sync implies a successful per-provider
        // `checkProviderConflict` (which inspects remote) — equivalent
        // to a successful startup reconciliation from the auto-sync
        // gate's point of view. Opening the gate here is the escape
        // hatch when a network outage exhausted the startup retry
        // timer: a user-triggered manual sync (or any first successful
        // auto sync that somehow ran anyway) resumes auto-sync for the
        // rest of the session. Without this, a degraded-startup session
        // would require the user to manually sync after every edit.
        hasCheckedRemoteRef.current = true;
        remoteCheckDoneRef.current = true;
        return true;
      });
    } catch (error) {
      if (error instanceof VaultRestoreBusyError) {
        if (trigger === 'auto') return false;
        throw new Error(t('sync.autoSync.restoreInProgress'));
      }
      if (trigger === 'manual') {
        throw error;
      }
      if (orbitToken && (manager.getState().providers.webdav?.config as WebDAVConfig | undefined)?.token === orbitToken) {
        const failures = retryUpload.current.failures + 1;
        retryUpload.current = { failures, after: Date.now() + Math.min(60000, 1500 * 2 ** Math.min(failures, 6)) };
        setOrbitTick(n => n + 1);
      }
      console.error('[AutoSync] Sync failed:', error);
      if (options?.notifyOnFailure !== false && (!orbitToken || retryUpload.current.failures <= 1)) {
        notify.error(
          error instanceof Error ? error.message : t('common.unknownError'),
          t('sync.autoSync.failedTitle'),
        );
      }
      return false;
    } finally {
      isSyncRunningRef.current = false;
    }
  }, [enabled, orbitToken, sync, buildPayload, onApplyConvergentPayload, onApplyPayload, t]);

  const syncNowRef = useRef(syncNow);
  useEffect(() => {
    syncNowRef.current = syncNow;
  }, [syncNow]);

  // One-shot toast per mount when a previous apply was interrupted, so the
  // user understands why auto-sync is silently paused and where to go to
  // recover. `applyProtectedSyncPayload` clears the sentinel on a clean
  // apply, so this only fires once per genuine crash and naturally stops
  // after the user completes a recovery.
  const interruptedApplyNotifiedRef = useRef(false);
  useEffect(() => {
    if (!enabled) return;
    if (interruptedApplyNotifiedRef.current) return;
    if (!sync.isUnlocked) return;
    const interrupted = readInterruptedVaultApply();
    if (!interrupted) return;
    interruptedApplyNotifiedRef.current = true;
    notify.error(
      t('sync.autoSync.interruptedApplyMessage'),
      t('sync.autoSync.interruptedApplyTitle'),
    );
  }, [enabled, sync.isUnlocked, t]);

  // Stabilize the fields `checkRemoteVersion` reads from `config`.
  // AutoSyncConfig is a fresh object literal on every App render, so a
  // naive `config` dep would rebuild `checkRemoteVersion`'s identity on
  // every unrelated state change — re-firing the retry effect with
  // `attempt=0` and spawning overlapping in-flight inspections. The
  // refs below let `checkRemoteVersion` read the latest callback and
  // readiness flag without pulling the object identity into deps.
  const onApplyPayloadRef = useRef(config.onApplyPayload);
  useEffect(() => {
    onApplyPayloadRef.current = config.onApplyPayload;
  }, [config.onApplyPayload]);
  const startupReadyRef = useRef(config.startupReady);
  useEffect(() => {
    startupReadyRef.current = config.startupReady;
  }, [config.startupReady]);
  // `buildPayload` closes over live React state so its identity flips
  // on every vault edit; route it through a ref so `checkRemoteVersion`
  // can read the latest builder without churning its memo identity.
  const buildPayloadRef = useRef(buildPayload);
  useEffect(() => {
    buildPayloadRef.current = buildPayload;
  }, [buildPayload]);
  const getDataHashRef = useRef(getDataHash);
  useEffect(() => {
    getDataHashRef.current = getDataHash;
  }, [getDataHash]);

  const refreshPendingLocalSync = useCallback(async (isCurrent: () => boolean = () => true) => {
    if (
      !enabled
      || convergentSyncPaused
      || !sync.hasAnyConnectedProvider
      || !sync.isUnlocked
    ) {
      manager.setPendingLocalSync(false);
      return;
    }
    if (!remoteCheckDoneRef.current) {
      return;
    }
    try {
      const currentHash = await getDataHashRef.current();
      if (!isCurrent()) return;
      const hashDecision = resolveAutoSyncHashDecision({
        currentHash,
        lastSyncedHash: lastSyncedDataRef.current,
        appliedSkipHash: skipNextSyncHashRef.current,
      });
      manager.setPendingLocalSync(hashDecision === 'sync');
    } catch (error) {
      // Sidecar collect can throw on host DB/runtime errors; leave the
      // pending indicator unchanged rather than surfacing an unhandled rejection.
      console.warn('[AutoSync] Failed to refresh pending local sync:', error);
    }
  }, [convergentSyncPaused, enabled, sync.hasAnyConnectedProvider, sync.isUnlocked]);

  const refreshPendingLocalSyncRef = useRef(refreshPendingLocalSync);
  useEffect(() => {
    refreshPendingLocalSyncRef.current = refreshPendingLocalSync;
  }, [refreshPendingLocalSync]);

  // Serialize `checkRemoteVersion` invocations. Overlapping runs would
  // race on `commitRemoteInspection` + `onApplyPayload`: two merges
  // could both write-then-clear the apply-in-progress sentinel around
  // interleaved applies, and both could push post-merge snapshots to
  // remote. Keep this guard around inspection as well as the protected
  // apply, so overlapping inspections cannot produce stale snapshots.
  const checkRemoteInFlightRef = useRef(false);
  const lastRuntimeRemoteCheckAtRef = useRef<number | null>(null);

  // Check remote version and pull if newer (on startup)
  const checkRemoteVersion = useCallback(async (options?: RemoteVersionCheckOptions) => {
    if (!enabled) {
      return;
    }
    const currentConvergentConfig = getConvergentSyncLocalConfig();
    if (currentConvergentConfig.initialized && !currentConvergentConfig.enabled) {
      return;
    }
    if (checkRemoteInFlightRef.current) {
      return;
    }
    const force = options?.force === true;
    const notifyOnFailure = options?.notifyOnFailure !== false;
    const state = manager.getState();
    const hasProvider = Object.values(state.providers).some((provider) => isProviderReadyForSync(provider));
    const unlocked = state.securityState === 'UNLOCKED';

    if (!hasProvider || !unlocked || (!force && hasCheckedRemoteRef.current) || startupReadyRef.current === false) {
      return;
    }

    // Find connected provider BEFORE acquiring the in-flight lock so the
    // "nothing to check" early return doesn't leak the lock and wedge
    // the retry timer. Any path that takes the lock MUST reach the
    // finally-release below.
    const connectedProvider = pickConnectedAutoSyncProvider(state.providers) ?? null;

    if (!connectedProvider) {
      // Nothing to check — mark as done so the auto-sync gate opens.
      remoteCheckDoneRef.current = true;
      return;
    }

    const orbit = connectedProvider === 'webdav' && isOrbitCloudConnection(state.providers.webdav.config as WebDAVConfig);
    if (orbit && !isPersistedAutoSyncEnabled(state.autoSyncEnabled)) return;
    const sourceToken = orbit ? (state.providers.webdav.config as WebDAVConfig).token : undefined;
    const stillCurrent = () => !orbit || ((manager.getState().providers.webdav?.config as WebDAVConfig | undefined)?.token === sourceToken
      && manager.getState().securityState === 'UNLOCKED' && isPersistedAutoSyncEnabled(manager.getState().autoSyncEnabled));
    checkRemoteInFlightRef.current = true;

    // Track whether the startup path completed in a state where the anchor/base
    // are consistent with the local vault. Only then should we latch
    // hasCheckedRemoteRef so that transient failures are retryable.
    const hadInitialBaseline = isInitializedRef.current;
    let startupConsistent = false;
    let markCurrentDataSynced = true;
    let inspectedRemoteChange = false;
    const requestEmptyVaultRecovery = async (remotePayload: SyncPayload) => {
      const userAction = await new Promise<'restore' | 'keep-empty'>((resolve) => {
        emptyVaultResolveRef.current = resolve;
        setEmptyVaultConflict({
          remotePayload,
          hostCount: remotePayload.hosts?.length ?? 0,
          keyCount: remotePayload.keys?.length ?? 0,
          proxyProfileCount: remotePayload.proxyProfiles?.length ?? 0,
          snippetCount: remotePayload.snippets?.length ?? 0,
          noteCount: remotePayload.notes?.length ?? 0,
        });
      });
      setEmptyVaultConflict(null);
      emptyVaultResolveRef.current = null;
      return userAction;
    };
    try {
      // Runtime/startup checks are also automatic sync entry points. An
      // interrupted apply must be left for explicit recovery, not merged
      // into a newer remote. Never mark the startup baseline complete here.
      if (readInterruptedVaultApply() || await isVaultRestoreInProgress()) return;
      if (connectedProvider === 'webdav'
        && !(await isOrbitSyncAllowed(state.providers.webdav?.config as WebDAVConfig | undefined))) {
        return;
      }
      if (currentConvergentConfig.initialized && currentConvergentConfig.enabled) {
        // A v2 remote check must join the provider replicas through the CRDT
        // runtime. Inspecting the materialized v1 snapshot here would discard
        // retained candidates and could turn the deterministic winner into a
        // local write that silently resolves a real field conflict.
        const localPayload = await buildPayloadRef.current();
        let recoveryPayload: SyncPayload | null = null;
        if (!hasCloudSyncEntityData(localPayload)) {
          recoveryPayload = await manager.previewConvergentRecovery();
          if (recoveryPayload && shouldPromptCloudVaultRecovery(localPayload, recoveryPayload)) {
            const userAction = await requestEmptyVaultRecovery(recoveryPayload);
            if (userAction === 'restore') {
              // Explicit recovery must not honor the auto-sync preference gate:
              // the user already confirmed Restore in the dialog.
              const restored = await syncNowRef.current({
                trigger: 'manual',
                notifyOnFailure,
                conflictActionOverride: 'download-remote',
              });
              if (restored) {
                notify.success(
                  tRef.current('sync.autoSync.restoredMessage'),
                  tRef.current('sync.autoSync.restoredTitle'),
                );
              }
            } else {
              notify.info(
                tRef.current('sync.autoSync.keptLocalMessage'),
                tRef.current('sync.autoSync.keptLocalTitle'),
              );
            }
            return;
          }
        }
        let allowEmptyConvergentSync = false;
        if (!hasMeaningfulCloudSyncData(localPayload)) {
          const replica = await manager.loadConvergentReplica();
          const replicaPayload = replica
            ? materializeSyncPayloadFromConvergentState(replica.state, { syncedAt: Date.now() })
            : null;
          allowEmptyConvergentSync = (
            (!recoveryPayload || !hasMeaningfulCloudSyncData(recoveryPayload))
            && (!replicaPayload || !hasMeaningfulCloudSyncData(replicaPayload))
          );
        }
        if (!stillCurrent()) return;
        return await syncNowRef.current({ notifyOnFailure, allowEmptyConvergentSync });
      }

      await withRestoreBarrier(async (restoreScope) => {
        // Recheck under the operation lock. This also excludes a restore
        // that started while account/network readiness was being awaited.
        if (readInterruptedVaultApply()) return;
        // Load base BEFORE observing the remote payload (commitRemoteInspection overwrites the base).
        const base = await manager.loadSyncBase(connectedProvider);
        const inspection = await manager.inspectProviderRemote(connectedProvider);

        if (!stillCurrent()) return;
        if (!inspection.payload || !inspection.remoteChanged || !inspection.remoteFile) {
          // A saved local edit can survive a restart without ever reaching the cloud.
          // Compare to the last *agreed* snapshot, not the first React render.
          if (orbit && !remoteCheckDoneRef.current && !inspection.remoteChanged
            && !(inspection.remoteMissing && base)) {
            const local = await buildPayloadRef.current();
            if (hasMeaningfulCloudSyncData(local) && (!base || !cloudSyncPayloadsEqual(base, local))) {
              markCurrentDataSynced = false;
            }
          }
          // Remote unchanged (or empty) — no local mutation needed; anchor/base
          // are already in sync with remote from a previous run.
          startupConsistent = true;
          return;
        }
        inspectedRemoteChange = true;

        const remoteFile = inspection.remoteFile;
        const remoteRaw = inspection.payload;
        // Strip device-bound enc:v1 for download/apply paths so poisoned cloud
        // snapshots restore usable host shells. Smart-merge heals from local/base
        // separately below so good secrets are not treated as remote deletions.
        const remotePayload = stripSyncPayloadEncryptedCredentials(remoteRaw);
        const localPayload = await buildPayloadRef.current();

        // If local vault is empty but cloud has data, this almost certainly
        // means the user's data was lost (update, storage corruption, etc.).
        // Pause and ask the user what to do instead of silently merging.
        if (shouldPromptCloudVaultRecovery(localPayload, remotePayload)) {
          if (orbit && dismissedRecovery.current) return;
          const userAction = await requestEmptyVaultRecovery(remotePayload);
          if (!stillCurrent()) return;
          dismissedRecovery.current = orbit && userAction === 'keep-empty';

          if (userAction === 'restore') {
            // Apply remote FIRST; only commit anchor/base after the UI-side
            // state has accepted the remote payload, otherwise a failure
            // between commit and apply would leave the anchor pointing at
            // remote while local is still empty — the exact overwrite window
            // we're trying to close.
            await Promise.resolve(onApplyPayloadRef.current(remotePayload, localPayload.aiSessions ?? [], restoreScope));
            await manager.commitRemoteInspection(connectedProvider, remoteFile, remotePayload, {
              recordDownload: true,
            });
            skipNextSyncHashRef.current = getSyncPayloadDataHash(remotePayload);
            startupConsistent = true;
            notify.success(tRef.current('sync.autoSync.restoredMessage'), tRef.current('sync.autoSync.restoredTitle'));
          } else {
            // User chose to keep the empty vault. Deliberately do NOT advance
            // the anchor or base — the next sync must still treat remote as
            // "unseen" so the empty-vault-push guard (`hasMeaningfulSyncData`)
            // keeps protecting the cloud copy. startupConsistent stays false
            // so hasCheckedRemoteRef is not latched and the next startup will
            // re-prompt if the user still has not added anything.
            notify.info(tRef.current('sync.autoSync.keptLocalMessage'), tRef.current('sync.autoSync.keptLocalTitle'));
          }
          return;
        }

        const conflictAction = resolveCloudSyncConflictAction(state.syncStrategy, {
          hasConflict: inspection.remoteChanged || isPreserveDeletionsStrategy(state.syncStrategy),
          hasRemoteFile: Boolean(inspection.remoteFile),
        });

        if (!stillCurrent()) return;
        if (conflictAction === 'download-remote') {
          // Apply remote FIRST; only commit anchor/base after the UI-side
          // state has accepted the remote payload, matching the empty-vault
          // restore ordering above.
          await Promise.resolve(onApplyPayloadRef.current(remotePayload, localPayload.aiSessions ?? [], restoreScope));
          await manager.commitRemoteInspection(connectedProvider, remoteFile, remotePayload, {
            recordDownload: true,
          });
          startupConsistent = true;
          markCurrentDataSynced = false;
          if (orbit && Object.values(state.providers).filter(isProviderReadyForSync).length === 1) {
            skipNextSyncHashRef.current = getSyncPayloadDataHash(remotePayload);
            return;
          }
          const roundTripResults = await manager.syncAllProviders(remotePayload, {
            conflictActionOverride: 'upload-local',
          });
          const roundTripResultList = Array.from(roundTripResults.values());
          commitPluginSidecarsAfterSuccessfulSync(remotePayload, roundTripResultList);
          const wasShrinkBlocked = roundTripResultList.some((result) => result.shrinkBlocked === true);
          const roundTripFullySynced = roundTripResultList.length > 0
            && roundTripResultList.every((result) => result.success);
          skipNextSyncHashRef.current = (roundTripFullySynced || wasShrinkBlocked)
            ? getSyncPayloadDataHash(remotePayload)
            : null;
          markCurrentDataSynced = roundTripFullySynced || wasShrinkBlocked;
          if (wasShrinkBlocked) {
            console.warn('[AutoSync] Cloud-wins round-trip was shrink-blocked; cloud data applied locally, leaving sync blocked for user review.');
          } else if (!roundTripFullySynced) {
            console.warn('[AutoSync] Cloud-wins round-trip did not update every provider; leaving next auto-sync enabled for retry.');
          }
          if (!orbit) notify.success(tRef.current('sync.autoSync.syncedMessage'), tRef.current('sync.autoSync.syncedTitle'));
          return;
        }

        if (conflictAction === 'upload-local') {
          const encryptedCredentialPaths = findSyncPayloadEncryptedCredentialPaths(localPayload);
          if (encryptedCredentialPaths.length > 0) {
            console.warn(
              '[AutoSync] Startup local-wins blocked: encrypted credential placeholders found at:',
              encryptedCredentialPaths.join(', '),
            );
            throw new Error(tRef.current('sync.credentialsUnavailable'));
          }
          const pushResults = await manager.syncAllProviders(localPayload);
          const results = Array.from(pushResults.values());
          commitPluginSidecarsAfterSuccessfulSync(localPayload, results);
          const allProvidersSynced = results.length > 0
            && results.every((result) => result.success);
          const wasShrinkBlocked = results.some((result) => result.shrinkBlocked === true);

          if (allProvidersSynced) {
            startupConsistent = true;
            return;
          }

          if (wasShrinkBlocked) {
            return;
          }

          throw new Error('Startup local-wins sync failed for one or more providers');
        }

        // Prefer usable secrets from the opposite side / base over enc:v1
        // placeholders before merge. Otherwise smart-merge can pick a "changed"
        // local entity whose only secret change is ciphertext, then strip +
        // upload and wipe usable cloud passwords. Same for remote-side poison.
        const localHealed = healPoisonedSecretsForMerge(localPayload, remoteRaw, base);
        const remoteHealed = healPoisonedSecretsForMerge(remoteRaw, localPayload, base);
        const mergeResult = mergeSyncPayloads(base, localHealed, remoteHealed, {
          preserveDeletions: isPreserveDeletionsStrategy(state.syncStrategy),
        });

        // Apply merged payload to local state BEFORE committing. If the apply
        // throws, the next startup will re-run the merge with fresh data.
        const portableMerge = stripSyncPayloadEncryptedCredentials(mergeResult.payload);
        await Promise.resolve(onApplyPayloadRef.current(portableMerge, localPayload.aiSessions ?? [], restoreScope));
        // Base is the last-agreed remote snapshot; store the portable remote
        // view so future diffs never treat device-bound enc:v1 as cloud truth.
        await manager.commitRemoteInspection(connectedProvider, remoteFile, remotePayload, orbit ? { recordDownload: true } : {});
        startupConsistent = true;
        markCurrentDataSynced = false;
        if (orbit && cloudSyncPayloadsEqual(portableMerge, remotePayload)
          && Object.values(state.providers).filter(isProviderReadyForSync).length === 1) {
          skipNextSyncHashRef.current = getSyncPayloadDataHash(portableMerge);
          return;
        }
        if (!orbit) notify.success(tRef.current('sync.autoSync.syncedMessage'), tRef.current('sync.autoSync.syncedTitle'));

        // If the three-way merge introduced any local-only additions that the
        // remote does not yet have, we MUST round-trip those to the cloud.
        // Previously this branch stopped after applying merge locally, so the
        // merged-in additions lived only on the device that ran the merge
        // until the user's next edit.
        //
        // We push the merged payload *directly* through the manager rather
        // than going through the React-state-driven `syncNow`. syncNow
        // rebuilds the payload from hooks state, which may not yet reflect
        // the onApplyPayload we awaited above (React commit phase is async
        // relative to the awaited promise resolution). Passing mergeResult
        // in explicitly removes the race entirely and avoids a setTimeout(0)
        // that only approximated the correct ordering.
        if (mergeResult.payload) {
          try {
            const roundTripResults = await manager.syncAllProviders(portableMerge);
            const roundTripResultList = Array.from(roundTripResults.values());
            commitPluginSidecarsAfterSuccessfulSync(portableMerge, roundTripResultList);
            const wasShrinkBlocked = roundTripResultList.some((r) => r.shrinkBlocked === true);
            const roundTripFullySynced = roundTripResultList.length > 0
              && roundTripResultList.every((result) => result.success);
            if (wasShrinkBlocked) {
              // The merged payload is already applied locally and is the source of truth
              // for THIS device. The blocking only prevents pushing it to cloud, which
              // is acceptable here — the next user-edit-triggered sync will re-check
              // (and the user can also force-push from the Settings banner if they
              // navigate there). Reset syncState so we don't leave the manager wedged
              // in BLOCKED with no banner visible.
              console.warn('[AutoSync] Post-merge round-trip was shrink-blocked; merged data applied locally, reset syncState to IDLE for next attempt.');
              manager.clearShrinkBlockedState();
            } else if (!roundTripFullySynced) {
              console.warn('[AutoSync] Post-merge round-trip did not update every provider; leaving next auto-sync enabled for retry.');
            }
            // Suppress the debounced follow-up tick that otherwise fires
            // once React commits the applied state, since we've just
            // already pushed that exact payload upstream. If some provider
            // failed, allow the follow-up tick to retry the applied payload.
            skipNextSyncHashRef.current = (roundTripFullySynced || wasShrinkBlocked)
              ? getSyncPayloadDataHash(mergeResult.payload)
              : null;
            markCurrentDataSynced = roundTripFullySynced || wasShrinkBlocked;
          } catch (error) {
            // Non-fatal: the next user edit will drive another sync cycle.
            console.warn('[AutoSync] Post-merge round-trip push failed:', error);
          }
        }
      });
    } catch (error) {
      if (error instanceof VaultRestoreBusyError) return;
      console.error('[AutoSync] Failed to check remote version:', error);
      if (notifyOnFailure && !inspectFailureToastShownRef.current) {
        // Surface a degraded-sync hint once per session. Retries and
        // incidental re-triggers (e.g. effect restarts) must not spam toasts.
        inspectFailureToastShownRef.current = true;
        notify.error(
          tRef.current('sync.autoSync.inspectFailedMessage'),
          tRef.current('sync.autoSync.inspectFailedTitle'),
        );
      }
      // Leave hasCheckedRemoteRef=false so the next startup (or the next
      // provider/unlock transition) can retry.
    } finally {
      if (startupConsistent && stillCurrent()) {
        if (!isInitializedRef.current) {
          isInitializedRef.current = true;
        }
        if (markCurrentDataSynced && (!hadInitialBaseline || inspectedRemoteChange)) {
          try {
            lastSyncedDataRef.current = await getDataHashRef.current();
          } catch (error) {
            console.warn('[AutoSync] Failed to capture post-inspect baseline hash:', error);
          }
        } else if (!markCurrentDataSynced) {
          lastSyncedDataRef.current = '';
        }
        hasCheckedRemoteRef.current = true;
        // Only open the auto-sync gate when the inspect actually
        // validated the remote state. Leaving the gate closed on
        // inspect failure is intentional: an edit made during a
        // degraded startup must not race ahead and push a partially-
        // hydrated vault over an intact remote. The retry effect
        // below re-fires checkRemoteVersion on the next provider/
        // unlock/startupReady transition, and a manual sync from
        // Settings remains available as an escape hatch.
        if (orbit && !remoteCheckDoneRef.current) setOrbitTick(n => n + 1);
        remoteCheckDoneRef.current = true;
        await refreshPendingLocalSyncRef.current();
      }
      checkRemoteInFlightRef.current = false;
    }
    return startupConsistent;
    // Intentionally minimal deps: `buildPayload`, `config.onApplyPayload`,
    // and `config.startupReady` are read through refs above so their
    // identity flips (every vault edit produces a fresh `buildPayload`
    // and a fresh AutoSyncConfig literal) cannot re-memoize this
    // callback and restart the retry-timer's exponential backoff.
    // `t` is read through tRef so locale updates don't rebuild this
    // callback and re-fire the startup retry effect on unrelated renders.
  }, [enabled]);

  const checkRemoteVersionRef = useRef(checkRemoteVersion);
  useEffect(() => {
    checkRemoteVersionRef.current = checkRemoteVersion;
  }, [checkRemoteVersion]);
  
  // Debounced auto-sync when data changes
  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;

    // Establish the initial baseline immediately. If this were delayed by
    // the debounce below, an edit made right after startup could become the
    // baseline and never be pushed. A paused replica still captures this
    // one-time baseline so edits made while paused remain pending on resume.
    const establishInitialBaseline = () => {
      isInitializedRef.current = true;
      void (async () => {
        try {
          const currentHash = await getDataHash();
          if (cancelled) return;
          lastSyncedDataRef.current = currentHash;
        } catch (error) {
          console.warn('[AutoSync] Failed to establish sync baseline hash:', error);
        }
      })();
    };

    if (convergentSyncPaused) {
      if (!isInitializedRef.current) {
        establishInitialBaseline();
      }
      return () => {
        cancelled = true;
      };
    }
    // Skip if not ready
    if (!sync.hasAnyConnectedProvider || !sync.autoSyncEnabled || !sync.isUnlocked || (orbitToken && !orbitActive)) {
      // Drop any pending debounce when auto-sync (or readiness) turns off so a
      // timer scheduled while enabled cannot fire after the toggle (#2976).
      if (syncTimeoutRef.current) {
        clearTimeout(syncTimeoutRef.current);
        syncTimeoutRef.current = null;
      }
      return;
    }

    // Don't auto-sync until the startup remote check has completed.
    // Without this gate, an empty local vault can push to the cloud
    // before checkRemoteVersion even runs, overwriting a non-empty
    // remote vault — the exact bug described in #679.
    if (!remoteCheckDoneRef.current) {
      return;
    }

    if (syncTimeoutRef.current) {
      clearTimeout(syncTimeoutRef.current);
    }

    if (!isInitializedRef.current) {
      establishInitialBaseline();
      return () => {
        cancelled = true;
      };
    }

    // Debounce first, then build the expensive full-data hash. This keeps
    // rapid edit bursts from serializing the whole vault on every keystroke.
    syncTimeoutRef.current = setTimeout(() => {
      syncTimeoutRef.current = null;
      void (async () => {
        let currentHash: string;
        try {
          currentHash = await getDataHash();
        } catch (error) {
          console.warn('[AutoSync] Failed to hash local vault before auto-sync:', error);
          return;
        }
        if (cancelled) return;

        // After a remote apply or merge, skip only that exact applied data.
        // If the user edits before this timer fires, the hash differs and the
        // edit still syncs normally.
        const skipHash = skipNextSyncHashRef.current;

        const hashDecision = resolveAutoSyncHashDecision({
          currentHash,
          lastSyncedHash: lastSyncedDataRef.current,
          appliedSkipHash: skipHash,
        });
        if (hashDecision === 'skip-applied') {
          if (skipNextSyncHashRef.current === skipHash) {
            skipNextSyncHashRef.current = null;
          }
          lastSyncedDataRef.current = currentHash;
          return;
        }
        if (hashDecision === 'unchanged') {
          return;
        }

        // Re-check at fire time: auto-sync may have been disabled in another
        // window during the debounce window (#2976).
        if (!isPersistedAutoSyncEnabled(manager.getState().autoSyncEnabled)) {
          return;
        }

        // Wait for the current sync to finish, then this effect will re-run
        // because sync.isSyncing changed.
        if (sync.isSyncing || isSyncRunningRef.current) {
          return;
        }

        // Hold off on scheduling a new push while another window is applying
        // a restore — the restore is about to land via localStorage and the
        // debounce-fired syncNow would otherwise race it. The next data-
        // change tick after the restore barrier clears will re-enter here.
        if (await isVaultRestoreInProgress()) {
          return;
        }

        // Don't even schedule a push while the apply-in-progress sentinel
        // is held. The syncNow path re-checks and refuses too, but dropping
        // the debounced schedule here avoids spinning a 3-second timer for
        // every keystroke while the user is in the Restore UI working
        // through recovery.
        if (readInterruptedVaultApply()) {
          return;
        }

        if (orbitActive && ['BLOCKED', 'CONFLICT'].includes(manager.getState().syncState)) return;
        if (orbitActive && checkRemoteInFlightRef.current) { wakeOrbit.current?.(); return; }
        const didSync = await syncNow();
        if (didSync && skipHash !== null && skipNextSyncHashRef.current === skipHash) {
          skipNextSyncHashRef.current = null;
        }
      })();
    }, orbitActive ? Math.max(650, retryUpload.current.after - Date.now()) : 3000);
    
    return () => {
      cancelled = true;
      if (syncTimeoutRef.current) {
        clearTimeout(syncTimeoutRef.current);
      }
    };
  }, [
    sync.hasAnyConnectedProvider,
    sync.autoSyncEnabled,
    sync.isUnlocked,
    sync.isSyncing,
    getDataHash,
    orbitTick,
    orbitToken, orbitActive,
    syncNow,
    config.settingsVersion,
    enabled,
    bookmarksVersion,
    hostBrowserBookmarksVersion,
    pluginSidecarsVersion,
    convergentSyncPaused,
    syncableSettingsStorageVersion,
  ]);

  // Reflect unsynced local edits in the top-bar cloud indicator.
  useEffect(() => {
    if (!enabled || convergentSyncPaused || !sync.hasAnyConnectedProvider || !sync.isUnlocked) {
      manager.setPendingLocalSync(false);
      return;
    }
    // Collecting the pending hash builds the same full payload as an upload.
    // Let rapid edits settle before doing that work, even with auto-sync off.
    let cancelled = false;
    const timer = setTimeout(() => {
      void refreshPendingLocalSync(() => !cancelled);
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    refreshPendingLocalSync,
    getDataHash,
    sync.hasAnyConnectedProvider,
    sync.isUnlocked,
    sync.isSyncing,
    convergentSyncPaused,
    config.settingsVersion,
    enabled,
    bookmarksVersion,
    hostBrowserBookmarksVersion,
    pluginSidecarsVersion,
    syncableSettingsStorageVersion,
  ]);
  
  // Reset the account-specific baseline even on a direct account switch.
  useEffect(() => {
    retryUpload.current = { failures: 0, after: 0 };
    dismissedRecovery.current = false;
    if (!orbitToken) return;
    remoteCheckDoneRef.current = hasCheckedRemoteRef.current = isInitializedRef.current = false;
    lastSyncedDataRef.current = '';
    skipNextSyncHashRef.current = null;
  }, [orbitToken]);

  useEffect(() => {
    if (!orbitActive || !orbitToken) return;
    let closed = false;
    const queue = createOrbitReconciler(async () => {
      const state = manager.getState();
      if (state.syncState === 'BLOCKED' || state.syncState === 'CONFLICT' || readInterruptedVaultApply()) return 'ok';
      if (isSyncRunningRef.current || checkRemoteInFlightRef.current || state.syncState === 'SYNCING') return 'busy';
      const done = await checkRemoteVersionRef.current({ force: true, notifyOnFailure: false });
      if (closed || !isPersistedAutoSyncEnabled(manager.getState().autoSyncEnabled)) return 'ok';
      if (!done) return remoteCheckDoneRef.current && !dismissedRecovery.current ? 'retry' : 'ok';
      if (manager.getState().pendingLocalSync) setOrbitTick(n => n + 1);
      return 'ok';
    });
    wakeOrbit.current = queue.wake;
    const stop = watchOrbit(orbitToken, event => {
      if (event === 'vault' || event === 'all' || event === 'ready') queue.wake();
    });
    const resume = () => { if (!document.hidden) queue.wake(); };
    const online = () => {
      retryUpload.current.after = 0;
      queue.wake();
    };
    window.addEventListener('online', online);
    document.addEventListener('visibilitychange', resume);
    return () => {
      closed = true;
      wakeOrbit.current = undefined;
      queue.close();
      stop?.();
      window.removeEventListener('online', online);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [orbitToken, orbitActive]);

  // Check remote version on startup/unlock, then retry with backoff
  // while the inspect keeps failing. Without the timer-based retry,
  // a failure that doesn't coincide with a dep change would wedge the
  // auto-sync gate closed until the user restarts or manually triggers
  // sync from Settings — the 30s/60s/90s cadence below lets a short
  // outage (network blip, provider rate-limit) self-heal.
  useEffect(() => {
    if (!enabled) return;
    if (convergentSyncPaused) return;
    if (
      !sync.hasAnyConnectedProvider ||
      !sync.isUnlocked ||
      hasCheckedRemoteRef.current ||
      (!!orbitToken && !orbitActive) ||
      config.startupReady === false
    ) {
      return;
    }

    let cancelled = false;
    let attempt = 0;
    let timerId: NodeJS.Timeout | null = null;

    const tick = () => {
      if (cancelled) return;
      void (async () => {
        const notifyOnFailure = attempt === 0;
        await checkRemoteVersionRef.current(
          notifyOnFailure ? undefined : { notifyOnFailure: false },
        );
        if (cancelled || hasCheckedRemoteRef.current) return;
        // Cap retries at ~5 minutes total (30s + 60s + 120s + 240s). A
        // persistent failure beyond that is almost certainly a
        // misconfiguration that needs user action rather than more
        // auto-retries.
        //
        // When retries exhaust we deliberately leave the auto-sync gate
        // CLOSED. Opening it here would allow a partially-lost local
        // vault to silently clobber an unchanged remote: anchor still
        // matches, `checkProviderConflict` sees no remote change,
        // `hasMeaningfulSyncData` doesn't flag non-empty-but-partial
        // local, and the empty-vault prompt never fires.
        //
        // Escape hatch: a successful manual sync from Settings opens
        // the gate via `syncNow`'s success path. That path runs the
        // same per-provider inspect we use here, so a successful
        // manual sync is equivalent to a successful startup inspect
        // from the gate's point of view — the user's explicit click
        // authorizes both the push and the subsequent auto-sync
        // resumption. Until then, auto-sync stays paused and the
        // "sync paused" toast is the user's signal to act.
        if (attempt >= 4) return;
        const delayMs = Math.min(240_000, 30_000 * 2 ** attempt);
        attempt += 1;
        timerId = setTimeout(tick, delayMs);
      })();
    };

    tick();

    return () => {
      cancelled = true;
      if (timerId) clearTimeout(timerId);
    };
  }, [convergentSyncPaused, enabled, sync.hasAnyConnectedProvider, sync.isUnlocked, config.startupReady, orbitActive, orbitToken]);

  const runRuntimeRemoteCheck = useCallback(async (options?: { force?: boolean }) => {
    if (!enabled) return;
    const currentConvergentConfig = getConvergentSyncLocalConfig();
    if (currentConvergentConfig.initialized && !currentConvergentConfig.enabled) return;
    const now = Date.now();
    const minIntervalMs = getRuntimeRemoteCheckIntervalMs(sync.autoSyncInterval);
    if (!shouldRunRuntimeRemoteCheck({
      hasAnyConnectedProvider: sync.hasAnyConnectedProvider,
      autoSyncEnabled: sync.autoSyncEnabled,
      isUnlocked: sync.isUnlocked,
      startupRemoteCheckDone: remoteCheckDoneRef.current,
      isSyncing: sync.isSyncing,
      isSyncRunning: isSyncRunningRef.current,
      remoteCheckInFlight: checkRemoteInFlightRef.current,
      force: options?.force === true,
      now,
      lastRemoteCheckAt: lastRuntimeRemoteCheckAtRef.current,
      minIntervalMs,
    })) {
      return;
    }

    lastRuntimeRemoteCheckAtRef.current = now;
    await checkRemoteVersion({ force: true, notifyOnFailure: false });
  }, [
    checkRemoteVersion,
    enabled,
    sync.autoSyncEnabled,
    sync.autoSyncInterval,
    sync.hasAnyConnectedProvider,
    sync.isSyncing,
    sync.isUnlocked,
  ]);

  // Keep checking the cloud while the app is open. This closes the gap where
  // another device uploads changes after our startup inspection but before
  // this device edits anything locally.
  useEffect(() => {
    if (!enabled) return;
    if (convergentSyncPaused) return;
    if (!sync.hasAnyConnectedProvider || !sync.autoSyncEnabled || !sync.isUnlocked) {
      return;
    }

    if (orbitToken && !orbitActive) return;
    const intervalMs = orbitActive ? 30000 : getRuntimeRemoteCheckIntervalMs(sync.autoSyncInterval);
    const timerId = window.setInterval(() => {
      if (orbitActive) wakeOrbit.current?.();
      else void runRuntimeRemoteCheck();
    }, intervalMs);

    return () => window.clearInterval(timerId);
  }, [
    convergentSyncPaused,
    enabled,
    orbitActive, orbitToken,
    runRuntimeRemoteCheck,
    sync.autoSyncEnabled,
    sync.autoSyncInterval,
    sync.hasAnyConnectedProvider,
    sync.isUnlocked,
  ]);

  // Also re-check when the user returns to the app or the network comes back.
  useEffect(() => {
    if (!enabled) return;
    if (orbitToken || typeof window === 'undefined' || typeof document === 'undefined') return;

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void runRuntimeRemoteCheck({ force: true });
      }
    };
    const handleOnline = () => {
      void runRuntimeRemoteCheck({ force: true });
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('online', handleOnline);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', handleOnline);
    };
  }, [enabled, orbitToken, runRuntimeRemoteCheck]);
  
  // Reset check flags when provider disconnects
  useEffect(() => {
    if (!enabled) return;
    if (!sync.hasAnyConnectedProvider) {
      hasCheckedRemoteRef.current = false;
      remoteCheckDoneRef.current = false;
      lastRuntimeRemoteCheckAtRef.current = null;
    }
  }, [enabled, sync.hasAnyConnectedProvider]);

  // On unmount, release any pending empty-vault confirmation. Without
  // this, an unmount mid-dialog (window close, workspace switch) leaves
  // the resolver promise dangling forever and the `checkRemoteVersion`
  // finally block never sets remoteCheckDoneRef — in practice React
  // tears down the hook first, but leaking the resolve callback and
  // referenced remotePayload keeps them pinned by the awaiter until
  // the next reload. Resolving with 'keep-empty' is the safe default:
  // it mirrors the "don't touch remote" choice and leaves the version
  // stamp untouched so the next mount re-prompts.
  useEffect(() => {
    return () => {
      const resolve = emptyVaultResolveRef.current;
      if (resolve) {
        emptyVaultResolveRef.current = null;
        resolve('keep-empty');
      }
    };
  }, []);
  
  const resolveEmptyVaultConflict = useCallback((action: 'restore' | 'keep-empty') => {
    // Guard: resolve only once (prevents double-click from entering an
    // inconsistent state). The ref is nulled immediately so subsequent
    // calls are no-ops.
    const resolve = emptyVaultResolveRef.current;
    if (!resolve) return;
    emptyVaultResolveRef.current = null;
    resolve(action);
  }, []);

  return {
    syncNow,
    buildPayload,
    isSyncing: sync.isSyncing,
    isConnected: sync.hasAnyConnectedProvider,
    autoSyncEnabled: sync.autoSyncEnabled,
    emptyVaultConflict,
    resolveEmptyVaultConflict,
  };
};

export default useAutoSync;
