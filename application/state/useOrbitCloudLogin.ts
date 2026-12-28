import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useI18n } from '../i18n/I18nProvider';
import { netcattyBridge } from '../../infrastructure/services/netcattyBridge';
import type { WebDAVConfig } from '../../domain/sync';
import type { OrbitCloudChallenge, OrbitCloudHumanChallenge } from '../../types/global/netcatty-bridge-sync';

const errorKeys: Record<string, string> = {
  ORBIT_PROVIDER_IN_USE: 'cloudSync.orbit.providerInUse',
  BAD_CREDENTIALS: 'cloudSync.orbit.invalidCredentials',
  ACCOUNT_SUSPENDED: 'cloudSync.orbit.suspended',
  CHALLENGE_EXPIRED: 'cloudSync.orbit.challengeExpired',
  CHALLENGE_USED: 'cloudSync.orbit.challengeExpired',
  RATE_LIMITED: 'cloudSync.orbit.rateLimited',
  ORBIT_NETWORK_ERROR: 'cloudSync.orbit.networkError',
  ORBIT_CAPTCHA_EXPIRED: 'cloudSync.orbit.challengeExpired',
  ORBIT_CAPTCHA_PENDING: 'cloudSync.orbit.humanPending',
  ORBIT_CAPTCHA_UNAVAILABLE: 'cloudSync.orbit.humanUnavailable',
  ORBIT_CAPTCHA_BROWSER_FAILED: 'cloudSync.orbit.humanBrowserFailed',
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

  const [human, setHuman] = useState<OrbitCloudHumanChallenge>();
  const activeHuman = useRef<string | undefined>(undefined);
  const activeMfa = useRef<string | undefined>(undefined);
  const mounted = useRef(true);
  const working = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const id = activeHuman.current ?? activeMfa.current;
      activeHuman.current = undefined;
      activeMfa.current = undefined;
      if (id) void netcattyBridge.get()?.orbitCloudCaptcha?.('cancel', id).catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (!human) return;
    const timer = setTimeout(() => {
      if (activeHuman.current !== human.challengeId) return;
      activeHuman.current = undefined;
      setHuman(undefined);
      setPassword('');
      setError(t('cloudSync.orbit.challengeExpired'));
      void netcattyBridge.get()?.orbitCloudCaptcha?.('cancel', human.challengeId).catch(() => {});
    }, Math.max(0, human.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [human, t]);

  async function openVerification() {
    if (!human || working.current) return;
    const id = human.challengeId;
    working.current = true;
    setBusy(true);
    setError('');
    try {
      const bridge = netcattyBridge.get();
      if (!bridge?.orbitCloudCaptcha) throw new Error('unavailable');
      await bridge.orbitCloudCaptcha('open', id);
    } catch {
      if (mounted.current && id === activeHuman.current) setError(t('cloudSync.orbit.humanBrowserFailed'));
    } finally {
      working.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError('');
    const bridge = netcattyBridge.get();
    let unconnectedToken: string | undefined;
    let proofDispatched = false;
    try {
      if (!bridge?.orbitCloudLogin || !bridge.orbitCloudVerify) throw new Error('ORBIT_LOGIN_FAILED');
      const locale = resolvedLocale ?? undefined;
      if (human) {
        if (!bridge.orbitCloudCaptcha) throw new Error('ORBIT_CAPTCHA_UNAVAILABLE');
        // Check only when the user returns and clicks Sign in. No background
        // password retries and no automatic session creation by the browser.
        const status = await bridge.orbitCloudCaptcha('poll', human.challengeId);
        if (!mounted.current || activeHuman.current !== human.challengeId) return;
        if (status !== 'ready') throw new Error('ORBIT_CAPTCHA_PENDING');
        proofDispatched = true;
        setHuman(undefined); // the next request consumes this one-shot proof
      }
      const result = challenge
        ? await bridge.orbitCloudVerify({ challenge: challenge.challenge, method, code, locale })
        : await bridge.orbitCloudLogin({ email, password, locale, ...(human ? { captchaId: human.challengeId } : {}) });
      if (!mounted.current) {
        if (result.type === 'connected') void bridge.orbitCloudLogout?.(result.token).catch(() => {});
        if (result.type === 'human') void bridge.orbitCloudCaptcha?.('cancel', result.challengeId).catch(() => {});
        if (result.type === 'challenge') void bridge.orbitCloudCaptcha?.('cancel', result.challenge).catch(() => {});
        return;
      }
      activeHuman.current = undefined;
      if (result.type === 'human') {
        activeHuman.current = result.challengeId;
        setHuman(result);
        return;
      }
      setPassword('');
      setCode('');
      if (result.type === 'challenge') {
        activeMfa.current = result.challenge;
        setChallenge(result);
        setMethod(result.methods[0] ?? 'totp');
        return;
      }
      activeMfa.current = undefined;
      unconnectedToken = result.token;
      await onConnect({ endpoint: result.endpoint, authType: 'token', username: result.email || email, token: result.token });
      unconnectedToken = undefined;
      onClose();
    } catch (err) {
      if (unconnectedToken) void bridge?.orbitCloudLogout?.(unconnectedToken).catch(() => {});
      if (!mounted.current) return;
      const message = err instanceof Error ? err.message : '';
      const found = Object.keys(errorKeys).find((key) => message.endsWith(key));
      if (unconnectedToken || found === 'CHALLENGE_EXPIRED' || found === 'CHALLENGE_USED') {
        activeMfa.current = undefined;
        setChallenge(undefined);
        setCode('');
      }
      if (found === 'ORBIT_CAPTCHA_EXPIRED') {
        activeHuman.current = undefined;
        setHuman(undefined);
        setPassword('');
      }
      if (proofDispatched) activeHuman.current = undefined; // never replay a dispatch after an uncertain response
      const fallback = challenge && !unconnectedToken ? 'cloudSync.orbit.badCode' : 'cloudSync.orbit.loginFailed';
      setError(t(found ? errorKeys[found] : fallback));
    } finally {
      working.current = false;
      if (mounted.current) setBusy(false);
    }
  }


  return {
    email, setEmail, password, setPassword, challenge, method, setMethod,
    code, setCode, busy, error, submit, human, openVerification,
  };
}

export interface OrbitCloudLoginOptions {
  initialEmail?: string;
  onClose: () => void;
  onConnect: (config: WebDAVConfig) => Promise<void>;
}
