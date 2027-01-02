import { useCallback, useEffect, useRef, useState } from 'react';
import { isOrbitCloudConnection } from '../../domain/orbitCloudBackup';
import { isProviderReadyForSync, type WebDAVConfig } from '../../domain/sync';
import type { OrbitAIError, OrbitAnswer, OrbitQuota } from '../../domain/orbitAI';
import { requestOrbitAI } from '../../infrastructure/services/orbitAI';
import { useVaultCloudConnection } from './useOrbitCloudAccount';

export function useOrbitAIAccount() {
  const connection = useVaultCloudConnection();
  const config = connection?.config as WebDAVConfig | undefined;
  const token = connection && isProviderReadyForSync(connection) && isOrbitCloudConnection(config)
    ? config?.token : undefined;
  // Remount the private draft on account changes without using the token as a React key.
  const [identity, setIdentity] = useState({ token, revision: 0 });
  if (identity.token !== token) setIdentity({ token, revision: identity.revision + 1 });
  const loadQuota = useCallback(() => token ? requestOrbitAI({ kind: "quota", token }) : undefined, [token]);
  return { loadQuota, revision: identity.revision, connection: token ? connection : undefined };
}

export function useOrbitAI(loadQuota: ReturnType<typeof useOrbitAIAccount>['loadQuota']) {
  const [quota, setQuota] = useState<OrbitQuota>();
  const [answer, setAnswer] = useState<OrbitAnswer>();
  const [error, setError] = useState<OrbitAIError>();
  const [sending, setSending] = useState(false);
  const [loading, setLoading] = useState(false);
  const pending = useRef<{ session: string; id: string } | null>(null);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    if (pending.current) return;
    const query = loadQuota();
    if (!query) return;
    const seq = ++generation.current;
    setLoading(true);
    const result = await query;
    if (seq !== generation.current) return;
    setLoading(false);
    if ('session' in result) {
      setQuota(result);
      setError(undefined);
    } else {
      setQuota(undefined);
      setError('error' in result ? result.error : 'failed');
    }
  }, [loadQuota]);

  useEffect(() => {
    const invalidate = () => { generation.current++; };
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      invalidate();
      if (pending.current) void requestOrbitAI({ kind: 'cancel', ...pending.current });
      pending.current = null;
    };
  }, [refresh]);

  async function send(text: string, explain: boolean, locale: string) {
    if (!quota?.available || !quota.remaining || loading || pending.current || !text.trim() || text.length > 32000) return;
    const request = { session: quota.session, id: crypto.randomUUID() };
    pending.current = request;
    setSending(true);
    setError(undefined);
    setAnswer(undefined);
    const result = await requestOrbitAI({ kind: 'chat', ...request, text, explain, locale });
    if (pending.current !== request) return;
    pending.current = null;
    setSending(false);
    if ('content' in result) {
      setQuota({ ...quota, remaining: result.remaining });
      setAnswer(result);
    } else {
      const reason = 'error' in result ? result.error : 'failed';
      if (reason === 'empty') setQuota({ ...quota, remaining: 0 });
      else if (reason !== 'invalid' && reason !== 'busy') setQuota(undefined);
      setError(reason);
    }
  }

  function cancel() {
    if (pending.current) void requestOrbitAI({ kind: 'cancel', ...pending.current });
  }
  return { quota, answer, error, sending, loading, refresh, send, cancel };
}

// Opt-in per visible conversation scope. An account change invalidates the selection.
export function useOrbitComposer(scope: string, eligible: boolean) {
  const { connection, revision, loadQuota } = useOrbitAIAccount();
  const [selected, setSelected] = useState<{scope:string;revision:number}>();
  const active = !!connection && eligible && selected?.scope === scope && selected.revision === revision;
  const [state, setState] = useState<{revision:number; quota?:OrbitQuota; error?:OrbitAIError}>();
  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const seq = ++latest.current;
    const result = await loadQuota();
    if (seq !== latest.current || !result) return;
    setState('session' in result ? {revision, quota:result}
      : {revision, error:'error' in result ? result.error : 'failed'});
  }, [loadQuota, revision]);
  // Invalidate all in-flight loads, including manual refreshes after mount.
  const invalidateQuota = useCallback(() => { latest.current++; }, []);
  useEffect(() => {
    if (!active) { setState(undefined); return; }
    void refresh();
    return invalidateQuota;
  }, [active, refresh, invalidateQuota]);
  const quota = active && state?.revision === revision ? state.quota : undefined;
  const error = active && state?.revision === revision ? state.error : undefined;
  return {
    connected: !!connection, active, quota, error, refresh,
    toggle: () => setSelected(active ? undefined : {scope,revision}),
  };
}
