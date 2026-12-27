import type { Host } from './models';
import { buildHostForProtocolOverride } from './remoteDesktop';

/** Sampling and Open SSH must target the same entry, not the default RDP/VNC service. */
export function serverMonitorSshHost(effective: Host): Host {
  const explicitPort = effective.protocols?.find(p => p.protocol === 'ssh' && p.enabled)?.port;
  const primarySsh = !effective.protocol || effective.protocol === 'ssh' || effective.protocol === 'mosh' || effective.protocol === 'et';
  return buildHostForProtocolOverride(effective, 'ssh', explicitPort || (primarySsh && effective.port) || 22).host;
}
