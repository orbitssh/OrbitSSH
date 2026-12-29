import type { GroupConfig, Host, Identity, KnownHost, ProxyProfile, SSHKey } from "./models";
import { applyGroupDefaults, resolveGroupDefaults } from "./groupConfig";
import { hasUsableProxyConfig, materializeHostProxyProfile } from "./proxyProfiles";
import { buildSshConnectionCredentials } from "./sshConnectionCredentials";

export const buildKeychainExportConnection = ({
  host, hosts, keys, identities, groupConfigs, proxyProfiles, knownHosts,
}: {
  host: Host;
  hosts: Host[];
  keys: SSHKey[];
  identities: Identity[];
  groupConfigs: GroupConfig[];
  proxyProfiles: ProxyProfile[];
  knownHosts: KnownHost[];
}) => {
  // Use exactly the same saved route and credential resolution as the SSH
  // connection paths. Missing group/profile/chain links must not turn into a
  // direct connection on a host which expects a bastion or proxy.
  const effective = (candidate: Host) => materializeHostProxyProfile(
    applyGroupDefaults(candidate, candidate.group ? resolveGroupDefaults(candidate.group, groupConfigs) : {}),
    proxyProfiles,
  );
  const currentTarget = hosts.find((candidate) => candidate.id === host.id);
  if (!currentTarget) throw new Error("The selected host no longer exists. Select an existing host before exporting a key.");
  const target = effective(currentTarget);
  const effectiveHosts = hosts.map(effective);
  const routeHosts = [
    target,
    ...(target.hostChain?.hostIds || []).map((id) => effectiveHosts.find((candidate) => candidate.id === id)),
  ];
  for (const routeHost of routeHosts) {
    if (routeHost?.proxyConfig && !hasUsableProxyConfig(routeHost.proxyConfig)) {
      throw new Error(`Invalid saved proxy for host "${routeHost.label || routeHost.hostname}". Open host settings and repair its proxy before exporting a key.`);
    }
  }
  const credentials = buildSshConnectionCredentials({
    host: target, hosts: effectiveHosts, keys, identities, knownHosts,
  });
  return { ...credentials, username: credentials.username || "root", verifyHostKeys: true };
};

export function getExportablePublicKey(publicKey?: string | null): string | null {
  if (typeof publicKey !== "string") return null;
  const trimmed = publicKey.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function hasExportablePublicKey(publicKey?: string | null): boolean {
  return getExportablePublicKey(publicKey) !== null;
}

export function isKeychainExportDisabled(params: {
  exportHost: unknown;
  exportLocation: string;
  exportFilename: string;
  publicKey?: string | null;
  isExporting: boolean;
}): boolean {
  return (
    !params.exportHost ||
    !params.exportLocation ||
    !params.exportFilename ||
    !hasExportablePublicKey(params.publicKey) ||
    params.isExporting
  );
}
