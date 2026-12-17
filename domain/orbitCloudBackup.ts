import type { WebDAVConfig } from './sync';

declare const __ORBIT_STAGE_ORIGIN__: string | null;
export const ORBIT_EMERGENCY_STAGING_ORIGIN =
  typeof __ORBIT_STAGE_ORIGIN__ === 'undefined' ? null : __ORBIT_STAGE_ORIGIN__;
const ORBIT_CLOUD_ORIGIN = ORBIT_EMERGENCY_STAGING_ORIGIN ?? 'https://orbitssh.com';
const ORBIT_CLOUD_ENDPOINT = `${ORBIT_CLOUD_ORIGIN}/api/sync/desktop/v1/vault`;
export const ORBIT_CLOUD_ACCOUNT_URL = `${ORBIT_CLOUD_ORIGIN}/account.html`;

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
