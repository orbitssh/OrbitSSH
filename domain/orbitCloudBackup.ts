import type { WebDAVConfig } from './sync';

const ORBIT_CLOUD_ORIGIN = 'https://orbitssh.com';
const ORBIT_CLOUD_ENDPOINT = `${ORBIT_CLOUD_ORIGIN}/api/sync/desktop/v1/vault`;
export const ORBIT_CLOUD_ACCOUNT_URL = `${ORBIT_CLOUD_ORIGIN}/account.html`;

// Passed only for a newly issued, interactive login. Never serialize this
// guard, or use it when restoring previously encrypted provider state.
export interface OrbitLoginGuard {
  assertActive(): void;
  commit(): void;
  readonly signal: AbortSignal;
}

export interface OrbitBackupVersion {
  version: number;
  revision: string;
  updatedAt: number | null;
  updatedBy: string | null;
  size: number;
  current: boolean;
}

export interface OrbitCloudAccount {
  plan: 'free' | 'pro' | 'team';
  planExpiresAt: number | null;
}

export function isOrbitCloudConnection(config: WebDAVConfig | undefined): boolean {
  return config?.endpoint === ORBIT_CLOUD_ENDPOINT && config.authType === 'token';
}

export function canUploadOrbitBackup(account: OrbitCloudAccount, now = Date.now()): boolean {
  return (account.plan === 'pro' || account.plan === 'team')
    && (account.planExpiresAt === null || account.planExpiresAt > now);
}

export type OrbitHint = 'ready' | 'retrying' | 'expired' | 'vault' | 'teams' | 'all';
