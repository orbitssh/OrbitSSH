import { useEffect, useMemo, useRef, useState } from 'react';

import { buildAITerminalSessionInfo } from '../../domain/buildAITerminalSessionInfo';
import { detectLocalOs } from '../../lib/localShell';
import type { Host, PortForwardingRule, TerminalSession } from '../../types';
import { STORAGE_KEY_AI_EXTERNAL_MCP_ENABLED } from '../../infrastructure/config/storageKeys';
import { netcattyBridge } from '../../infrastructure/services/netcattyBridge';
import { AI_STATE_CHANGED_EVENT } from './aiStateEvents';
import { readExternalMcpStoredEnabled } from './useExternalMcpToggleState';

const EXTERNAL_MCP_CHAT_SESSION_ID = '__external_mcp__';

type UseExternalMcpSessionSyncOptions = {
  sessions: TerminalSession[];
  sessionHostsMap?: Map<string, Host>;
  hosts: Host[];
  portForwardingRules: PortForwardingRule[];
};

export function createLatestPayloadSync<T>(
  send: (payload: T) => Promise<unknown>,
  retryDelaysMs: readonly number[] = [100, 500, 1_500],
) {
  type Desired = { serialized: string; payload: T };
  let desired: Desired | null = null;
  let acknowledged: string | null = null;
  let inFlight: Promise<void> | null = null;
  let wakeRetry: (() => void) | null = null;
  let cancelled = false;

  const waitForRetry = (delay: number): Promise<void> => new Promise((resolve) => {
    const wake = () => {
      clearTimeout(timer);
      if (wakeRetry === wake) wakeRetry = null;
      resolve();
    };
    const timer = setTimeout(wake, delay);
    wakeRetry = wake;
  });

  const pump = async () => {
    let lastFailedTarget: Desired | null = null;
    let retryIndex = 0;
    try {
      while (!cancelled && desired && desired.serialized !== acknowledged) {
        const target = desired;
        if (lastFailedTarget !== target) {
          lastFailedTarget = target;
          retryIndex = 0;
        }
        let ok = false;
        try {
          const result = await send(target.payload);
          ok = !(result && typeof result === 'object' && 'ok' in result && (result as { ok?: boolean }).ok === false);
        } catch {
          // Unknown outcome; the current desired payload remains dirty.
        }
        if (cancelled) break;
        if (ok) {
          acknowledged = target.serialized;
          continue;
        }
        // An IPC failure may have happened after applying the payload. Even a
        // revert to the last acknowledged value must be sent again.
        acknowledged = null;
        if (desired !== target) continue;
        if (retryIndex >= retryDelaysMs.length) break;
        await waitForRetry(retryDelaysMs[retryIndex++]);
      }
    } finally {
      // Release ownership in the same synchronous step as the final dirty
      // check. An intervening push must never attach to a completed pump.
      inFlight = null;
    }
  };

  const ensurePump = (): Promise<void> => {
    if (cancelled) return Promise.resolve();
    if (inFlight) return inFlight;
    let settle!: () => void;
    const pending = new Promise<void>((resolve) => { settle = resolve; });
    // Establish ownership before invoking send; even a synchronous reentrant
    // push must join this pump instead of starting another in parallel.
    inFlight = pending;
    void pump().then(settle, settle);
    return pending;
  };

  return {
    push(payload: T, serialized = JSON.stringify(payload)): Promise<void> {
      if (cancelled) return Promise.resolve();
      if (!desired || desired.serialized !== serialized) {
        desired = { payload, serialized };
        wakeRetry?.();
      }
      return ensurePump();
    },
    // Bounded automatic retries avoid an endless retry loop on a permanently
    // unavailable bridge. An online event (or subsequent push) retries dirty state.
    retryPending: ensurePump,
    cancel(): void {
      cancelled = true;
      desired = null;
      wakeRetry?.();
    },
  };
}

function isMainAppWindow(): boolean {
  if (typeof window === 'undefined') return false;
  const hash = window.location.hash || '';
  // Peer session windows and settings-only windows must not own the
  // app-wide External MCP scope — they only see a partial session set.
  if (hash.startsWith('#/session-window')) return false;
  if (hash.startsWith('#/settings')) return false;
  return true;
}

export function useExternalMcpSessionSync({
  sessions,
  sessionHostsMap,
  hosts,
  portForwardingRules,
}: UseExternalMcpSessionSyncOptions) {
  const [enabledTick, setEnabledTick] = useState(0);
  const enabled = useMemo(() => {
    void enabledTick;
    return readExternalMcpStoredEnabled();
  }, [enabledTick]);

  useEffect(() => {
    const bump = () => setEnabledTick((value) => value + 1);
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY_AI_EXTERNAL_MCP_ENABLED) return;
      bump();
    };
    const handleLocalStateChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ key?: string }>).detail;
      if (detail?.key && detail.key !== STORAGE_KEY_AI_EXTERNAL_MCP_ENABLED) return;
      bump();
    };
    window.addEventListener('storage', handleStorage);
    window.addEventListener(AI_STATE_CHANGED_EVENT, handleLocalStateChanged as EventListener);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener(AI_STATE_CHANGED_EVENT, handleLocalStateChanged as EventListener);
    };
  }, []);

  const payload = useMemo(() => {
    const localOs = detectLocalOs(navigator.userAgent || navigator.platform);
    const hostById = new Map(hosts.map((host) => [host.id, host]));
    return sessions.map((session) => {
      const host = sessionHostsMap?.get(session.id)
        || (session.hostId ? hostById.get(session.hostId) : undefined);
      return buildAITerminalSessionInfo(session, host, localOs, {
        allHosts: hosts,
        portForwardingRules,
      });
    });
  }, [sessions, sessionHostsMap, hosts, portForwardingRules]);

  const liveSyncRef = useRef<ReturnType<typeof createLatestPayloadSync<typeof payload>> | null>(null);
  const externalSyncRef = useRef<ReturnType<typeof createLatestPayloadSync<typeof payload>> | null>(null);

  useEffect(() => {
    const retryOnOnline = () => {
      void liveSyncRef.current?.retryPending();
      if (readExternalMcpStoredEnabled()) void externalSyncRef.current?.retryPending();
    };
    window.addEventListener('online', retryOnOnline);
    return () => {
      window.removeEventListener('online', retryOnOnline);
      liveSyncRef.current?.cancel();
      liveSyncRef.current = null;
      externalSyncRef.current?.cancel();
      externalSyncRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!isMainAppWindow()) return;
    const bridge = netcattyBridge.get();
    if (!bridge?.aiMcpUpdateLiveSessions) return;
    const serialized = JSON.stringify(payload);
    liveSyncRef.current ??= createLatestPayloadSync((nextPayload) => (
      Promise.resolve(bridge.aiMcpUpdateLiveSessions?.(nextPayload))
    ));
    void liveSyncRef.current.push(payload, serialized);
  }, [payload]);

  useEffect(() => {
    if (!isMainAppWindow()) return;
    if (!enabled) {
      // Recreate the synchronizer after re-enabling because disabling can
      // clear the main-process scope even when the renderer payload is equal.
      externalSyncRef.current?.cancel();
      externalSyncRef.current = null;
      return;
    }
    const bridge = netcattyBridge.get();
    if (!bridge?.aiMcpUpdateSessions) return;

    const externalPayload = payload.filter((session) => session.externalMcpOwned);
    const serialized = JSON.stringify(externalPayload);
    const timeoutId = window.setTimeout(() => {
      externalSyncRef.current ??= createLatestPayloadSync((nextPayload) => (
        Promise.resolve(bridge.aiMcpUpdateSessions?.(
          nextPayload,
          EXTERNAL_MCP_CHAT_SESSION_ID,
        ))
      ));
      void externalSyncRef.current.push(externalPayload, serialized);
    }, 250);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [enabled, payload]);
}
