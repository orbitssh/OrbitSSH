import React, { useCallback, useMemo } from "react";
import type { PortForwardingRule } from "../../../domain/models";
import type { SyncPayload, WebDAVConfig } from "../../../domain/sync";
import {
  buildCloudSyncPayload,
  prepareSyncPayloadApply,
  getEffectivePortForwardingRulesForSync,
  prepareLocalVaultPayloadApply,
} from "../../../application/syncPayload";
import { applyProtectedSyncPayload } from "../../../application/localVaultBackups";
import type { SyncableVaultData } from "../../../application/syncPayload";
import { useI18n } from "../../../application/i18n/I18nProvider";
import { getEffectiveKnownHosts } from "../../../infrastructure/syncHelpers";
import { CloudSyncSettings } from "../../CloudSyncSettings";
import { OrbitEmergencyPersonalPanel } from "../../OrbitEmergencyPersonalPanel";
import { useCloudSync } from "../../../application/state/useCloudSync";
import { useActiveGlobalDefaultProxyProfileId } from "../../../application/state/useGlobalDefaultProxyProfileId";
import { applyGroupDefaults, resolveGroupDefaults } from "../../../domain/groupConfig";
import { materializeHostProxyProfile } from "../../../domain/proxyProfiles";
import { isOrbitCloudConnection } from "../../../domain/orbitCloudBackup";
import type { EmergencyHostCandidate } from "../../../domain/orbitEmergencyHostSnapshot";
import { SettingsTabContent } from "../settings-ui";

export default function SettingsSyncTab(props: {
  vault: SyncableVaultData;
  portForwardingRules: PortForwardingRule[];
  importDataFromString: (data: string) => void | Promise<void>;
  importPortForwardingRules: (rules: PortForwardingRule[]) => void;
  clearVaultData: () => void;
  onSettingsApplied?: () => void;
}) {
  const {
    vault,
    portForwardingRules,
    importDataFromString,
    importPortForwardingRules,
    clearVaultData,
    onSettingsApplied,
  } = props;
  const { t } = useI18n();
  const { providers } = useCloudSync();
  const config = providers.webdav.config as WebDAVConfig | undefined;
  const orbitToken = isOrbitCloudConnection(config) ? config?.token : undefined;
  const globalProxyProfileId = useActiveGlobalDefaultProxyProfileId();
  const emergencyCandidates = useMemo<readonly EmergencyHostCandidate[]>(() => {
    const proxies = vault.proxyProfiles ?? [];
    const options = { validProxyProfileIds: new Set(proxies.map(p => p.id)), globalProxyProfileId };
    return vault.hosts.map(host => {
      const defaults = host.group ? resolveGroupDefaults(host.group, vault.groupConfigs ?? [], options) : {};
      const effective = materializeHostProxyProfile(applyGroupDefaults(host, defaults, options), proxies);
      const identity = effective.identityId ? vault.identities.find(i => i.id === effective.identityId) : undefined;
      const route = effective.hostChaining || effective.hostChain?.hostIds?.length ? "jump"
        : effective.proxy || effective.proxyProfileId || effective.proxyConfig ? "proxy"
        : effective.identityId && !identity ? "unknown" : "direct";
      return { source: "personal", route, host: {
        id: effective.id, label: effective.label, hostname: effective.hostname, port: effective.port,
        username: identity?.username || effective.username, protocol: effective.protocol,
        ephemeral: effective.ephemeral, ephemeralSshKey: Boolean(effective.ephemeralSshKey) || undefined,
        pluginConnection: Boolean(effective.pluginConnection) || undefined, moshEnabled: effective.moshEnabled,
        etEnabled: effective.etEnabled,
      }};
    });
  }, [vault.hosts, vault.proxyProfiles, vault.groupConfigs, vault.identities, globalProxyProfileId]);


  const getEffectivePortForwardingRules = useCallback((): PortForwardingRule[] => {
    return getEffectivePortForwardingRulesForSync(portForwardingRules) ?? [];
  }, [portForwardingRules]);

  const onBuildPayload = useCallback((): Promise<SyncPayload> => {
    return buildCloudSyncPayload(vault, getEffectivePortForwardingRules());
  }, [vault, getEffectivePortForwardingRules]);

  const onBuildLocalPayload = useCallback(async (): Promise<SyncPayload> => {
    const effectiveKnownHosts = getEffectiveKnownHosts(vault.knownHosts);
    const { buildLocalVaultPayloadAsync } = await import('../../../application/syncPayload');
    return buildLocalVaultPayloadAsync(
      { ...vault, knownHosts: effectiveKnownHosts ?? [] },
      getEffectivePortForwardingRules(),
    );
  }, [vault, getEffectivePortForwardingRules]);

  const onPrepareMigrationPayload = useCallback(
    (payload: SyncPayload) =>
      prepareSyncPayloadApply(payload, {
        importVaultData: importDataFromString,
        importPortForwardingRules,
        onSettingsApplied,
      }, { currentHosts: vault.hosts }),
    [importDataFromString, importPortForwardingRules, onSettingsApplied, vault.hosts],
  );

  const onApplyPayload = useCallback(
    (payload: SyncPayload) =>
      applyProtectedSyncPayload({
        buildPreApplyPayload: onBuildLocalPayload,
        prepareApply: () => onPrepareMigrationPayload(payload),
        translateProtectiveBackupFailure: (message) =>
          t("cloudSync.localBackups.protectiveBackupFailed", { message }),
      }),
    [onPrepareMigrationPayload, onBuildLocalPayload, t],
  );

  const onApplyConvergentPayload = useCallback(
    (
      payload: SyncPayload,
      commitReplica: () => Promise<void>,
    ) => applyProtectedSyncPayload({
      buildPreApplyPayload: onBuildLocalPayload,
      prepareApply: async () => {
        const applyPreparedPayload = await onPrepareMigrationPayload(payload);
        return async () => {
          await applyPreparedPayload();
          await commitReplica();
        };
      },
      translateProtectiveBackupFailure: (message) =>
        t("cloudSync.localBackups.protectiveBackupFailed", { message }),
    }),
    [onPrepareMigrationPayload, onBuildLocalPayload, t],
  );

  const onApplyLocalPayload = useCallback(
    (payload: SyncPayload) =>
      applyProtectedSyncPayload({
        buildPreApplyPayload: onBuildLocalPayload,
        prepareApply: () =>
          prepareLocalVaultPayloadApply(payload, {
            importVaultData: importDataFromString,
            importPortForwardingRules,
            onSettingsApplied,
          }),
        translateProtectiveBackupFailure: (message) =>
          t("cloudSync.localBackups.protectiveBackupFailed", { message }),
      }),
    [importDataFromString, importPortForwardingRules, onBuildLocalPayload, onSettingsApplied, t],
  );

  const clearAllLocalData = useCallback(() => {
    clearVaultData();
    importPortForwardingRules([]);
  }, [clearVaultData, importPortForwardingRules]);

  return (
    <SettingsTabContent value="sync">
      <CloudSyncSettings
        onBuildPayload={onBuildPayload}
        onBuildLocalPayload={onBuildLocalPayload}
        onPrepareMigrationPayload={onPrepareMigrationPayload}
        onApplyPayload={onApplyPayload}
        onApplyConvergentPayload={onApplyConvergentPayload}
        onApplyLocalPayload={onApplyLocalPayload}
        onClearLocalData={clearAllLocalData}
      />
      <OrbitEmergencyPersonalPanel token={orbitToken} candidates={emergencyCandidates} />
    </SettingsTabContent>
  );
}
