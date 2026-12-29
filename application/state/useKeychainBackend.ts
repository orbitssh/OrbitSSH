import { useCallback, useEffect, useRef, useState } from "react";
import type { KnownHost } from "../../domain/models";
import { toHostKeyInfo } from "../../domain/hostKey";
import { createKnownHostFromHostKeyInfo } from "../../domain/knownHosts";
import { netcattyBridge } from "../../infrastructure/services/netcattyBridge";

type HostKeyRequest = Parameters<Parameters<NonNullable<NetcattyBridge["onHostKeyVerification"]>>[0]>[0];

export const useKeychainBackend = (onAddKnownHost?: (host: KnownHost) => void) => {
  const activeExport = useRef<string | null>(null);
  const latestExport = useRef<string | null>(null);
  const pendingRef = useRef<HostKeyRequest | null>(null);
  const [hostKeyRequest, setHostKeyRequest] = useState<HostKeyRequest | null>(null);
  const onAddRef = useRef(onAddKnownHost);
  useEffect(() => { onAddRef.current = onAddKnownHost; }, [onAddKnownHost]);

  const rejectPending = useCallback(() => {
    const request = pendingRef.current;
    pendingRef.current = null;
    if (request) {
      void netcattyBridge.get()?.respondHostKeyVerification?.(request.requestId, false, false).catch(() => {});
    }
  }, []);

  useEffect(() => {
    const bridge = netcattyBridge.get();
    const dispose = bridge?.onHostKeyVerification?.((request) => {
      if (!activeExport.current || request.sessionId !== activeExport.current) return;
      if (pendingRef.current) {
        void bridge.respondHostKeyVerification?.(request.requestId, false, false).catch(() => {});
        return;
      }
      pendingRef.current = request;
      setHostKeyRequest(request);
    });
    return () => {
      activeExport.current = null;
      latestExport.current = null;
      rejectPending();
      dispose?.();
    };
  }, [rejectPending]);

  const respondHostKey = useCallback((accept: boolean, save = false) => {
    const request = pendingRef.current;
    const sessionId = activeExport.current;
    if (!request || !sessionId || request.sessionId !== sessionId) return;
    pendingRef.current = null;
    setHostKeyRequest(null);
    // Wait for the exact sender-bound response to be accepted before writing a
    // key into the vault. A cancelled, expired or superseded prompt cannot save.
    const saveKey = accept && save && !!onAddRef.current;
    if (saveKey && activeExport.current === sessionId) {
      // Store the displayed key on explicit Save and Continue. The request
      // cannot be reassigned to a different export while this hook owns it.
      const bridge = netcattyBridge.get();
      void bridge?.respondHostKeyVerification?.(request.requestId, accept, true)
        .then((result) => {
          if (result?.success && latestExport.current === sessionId) {
            onAddRef.current?.(createKnownHostFromHostKeyInfo(toHostKeyInfo(request)));
          }
        }).catch(() => {});
    } else {
      void netcattyBridge.get()?.respondHostKeyVerification?.(request.requestId, accept, false).catch(() => {});
    }
  }, []);

  const generateKeyPair = useCallback(async (options: { type: "RSA" | "ECDSA" | "ED25519"; bits?: number; comment?: string }) => {
    const bridge = netcattyBridge.get();
    return bridge?.generateKeyPair?.(options);
  }, []);

  const execCommand = useCallback(async (options: Parameters<NetcattyBridge["execCommand"]>[0]) => {
    const bridge = netcattyBridge.get();
    if (!bridge?.execCommand) throw new Error("execCommand unavailable");
    if (activeExport.current) throw new Error("Another key export is in progress");
    const sessionId = `export-key:${crypto.randomUUID()}`;
    activeExport.current = sessionId;
    latestExport.current = sessionId;
    try {
      return await bridge.execCommand({ ...options, sessionId });
    } finally {
      if (activeExport.current === sessionId) {
        activeExport.current = null;
        rejectPending();
        setHostKeyRequest(null);
      }
    }
  }, [rejectPending]);

  return {
    generateKeyPair,
    execCommand,
    hostKeyInfo: hostKeyRequest ? toHostKeyInfo(hostKeyRequest) : null,
    respondHostKey,
  };
};
