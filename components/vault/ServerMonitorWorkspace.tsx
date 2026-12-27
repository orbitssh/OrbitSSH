import React from 'react';
import { serverMonitorSshHost } from '../../domain/serverMonitorConnection';
import { resolveEffectiveTerminalHost } from '../../domain/terminalHostResolution';
import { getAppVaultRuntime } from '../../application/state/appRuntimeBridge';
import { useIsVaultActive } from '../../application/state/activeTabStore';
import { useServerMonitor } from '../../application/state/useServerMonitor';
import type { Host } from '../../domain/models';
import { ServerMonitorPage } from './ServerMonitorPage';

export default function ServerMonitorWorkspace({ selected, hosts, onConnect }: {
  selected: boolean; hosts: Host[]; onConnect: (host: Host) => void;
}) {
  const vaultActive = useIsVaultActive();
  const visible = selected && vaultActive;
  const monitor = useServerMonitor({visible, workspaceId:'local-personal-vault', blocked:false});
  return visible ? <ServerMonitorPage hosts={hosts} monitor={monitor} onConnect={host => {
    const vault = getAppVaultRuntime();
    const current = vault?.hosts.find(candidate => candidate.id === host.id);
    if (!vault || !current || !monitor.eligibleIds.includes(current.id)) return;
    onConnect(serverMonitorSshHost(resolveEffectiveTerminalHost({host:current, groupConfigs:vault.groupConfigs, proxyProfiles:vault.proxyProfiles})));
  }} /> : null;
}
