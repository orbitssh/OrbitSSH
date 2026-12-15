import { netcattyBridge } from '../../infrastructure/services/netcattyBridge';
import type { OrbitTeamCommand, OrbitTeamResponse } from '../../domain/orbitTeams';

export function runOrbitTeam<T extends OrbitTeamCommand>(token: string, command: T): Promise<OrbitTeamResponse<T>> {
  const bridge = netcattyBridge.get();
  if (!bridge?.orbitTeam) return Promise.reject(new Error('TEAM_REQUEST_FAILED'));
  return bridge.orbitTeam(token, command);
}

export function onOrbitTeamLock(callback: () => void) {
  return netcattyBridge.get()?.onAppLockRuntimeStateChanged?.(state => {
    if (state.locked) callback();
  });
}
