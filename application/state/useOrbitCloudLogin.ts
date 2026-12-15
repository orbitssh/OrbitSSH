import { useState, type FormEvent } from 'react';
import { useI18n } from '../i18n/I18nProvider';
import { netcattyBridge } from '../../infrastructure/services/netcattyBridge';
import type { WebDAVConfig } from '../../domain/sync';
import type { OrbitCloudChallenge } from '../../types/global/netcatty-bridge-sync';

const errorKeys: Record<string, string> = {
  ORBIT_PROVIDER_IN_USE: 'cloudSync.orbit.providerInUse',
  BAD_CREDENTIALS: 'cloudSync.orbit.invalidCredentials',
  ACCOUNT_SUSPENDED: 'cloudSync.orbit.suspended',
  CHALLENGE_EXPIRED: 'cloudSync.orbit.challengeExpired',
  CHALLENGE_USED: 'cloudSync.orbit.challengeExpired',
  RATE_LIMITED: 'cloudSync.orbit.rateLimited',
  ORBIT_NETWORK_ERROR: 'cloudSync.orbit.networkError',
  ORBIT_MFA_UNAVAILABLE: 'cloudSync.orbit.mfaUnavailable',
  ORBIT_STORAGE_UNAVAILABLE: 'cloudSync.orbit.storageUnavailable',
};

export function useOrbitCloudLogin({ initialEmail, onClose, onConnect }: OrbitCloudLoginOptions) {
  const { t, resolvedLocale } = useI18n();
  const [email, setEmail] = useState(initialEmail ?? '');
  const [password, setPassword] = useState('');
  const [challenge, setChallenge] = useState<OrbitCloudChallenge>();
  const [method, setMethod] = useState<'totp' | 'yubiotp'>('totp');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    const bridge = netcattyBridge.get();
    let unconnectedToken: string | undefined;
    try {
      if (!bridge?.orbitCloudLogin || !bridge.orbitCloudVerify) throw new Error('ORBIT_LOGIN_FAILED');
      const locale = resolvedLocale ?? undefined;
      const result = challenge
        ? await bridge.orbitCloudVerify({ challenge: challenge.challenge, method, code, locale })
        : await bridge.orbitCloudLogin({ email, password, locale });
      setPassword('');
      setCode('');
      if (result.type === 'challenge') {
        setChallenge(result);
        setMethod(result.methods[0] ?? 'totp');
        return;
      }
      unconnectedToken = result.token;
      await onConnect({ endpoint: result.endpoint, authType: 'token', username: result.email || email, token: result.token });
      unconnectedToken = undefined;
      onClose();
    } catch (err) {
      if (unconnectedToken) void bridge?.orbitCloudLogout?.(unconnectedToken).catch(() => {});
      const message = err instanceof Error ? err.message : '';
      const found = Object.keys(errorKeys).find((key) => message.endsWith(key));
      if (unconnectedToken || found === 'CHALLENGE_EXPIRED' || found === 'CHALLENGE_USED') {
        setChallenge(undefined);
        setCode('');
      }
      const fallback = challenge && !unconnectedToken ? 'cloudSync.orbit.badCode' : 'cloudSync.orbit.loginFailed';
      setError(t(found ? errorKeys[found] : fallback));
    } finally {
      setBusy(false);
    }
  }


  return {
    email, setEmail, password, setPassword, challenge, method, setMethod,
    code, setCode, busy, error, submit,
  };
}

export interface OrbitCloudLoginOptions {
  initialEmail?: string;
  onClose: () => void;
  onConnect: (config: WebDAVConfig) => Promise<void>;
}
