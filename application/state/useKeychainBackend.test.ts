import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { KnownHost } from "../../domain/models";
import { netcattyBridge } from "../../infrastructure/services/netcattyBridge";
import { useKeychainBackend } from "./useKeychainBackend";

type HookApi = ReturnType<typeof useKeychainBackend>;
type Request = Parameters<Parameters<NonNullable<NetcattyBridge["onHostKeyVerification"]>>[0]>[0];
type ExecResult = Awaited<ReturnType<NetcattyBridge["execCommand"]>>;

test("keychain host-key confirmation is scoped to the active export and saves only acknowledged prompts", async (t) => {
  const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previousEnv = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  let handler: ((request: Request) => void) | undefined;
  let complete: ((result: ExecResult) => void) | undefined;
  let sessionId = "";
  const saved: KnownHost[] = [];
  const responses: Array<{ id: string; accept: boolean; save: boolean }> = [];
  t.mock.method(netcattyBridge, "get", () => ({
    onHostKeyVerification: (callback: typeof handler) => {
      handler = callback;
      return () => { handler = undefined; };
    },
    execCommand: (options: { sessionId: string }) => {
      sessionId = options.sessionId;
      return new Promise<ExecResult>((resolve) => { complete = resolve; });
    },
    respondHostKeyVerification: async (id: string, accept: boolean, save: boolean) => {
      responses.push({ id, accept, save });
      return { success: id !== "expired" };
    },
  }));
  const apiRef: { current?: HookApi } = {};
  const Probe = () => {
    apiRef.current = useKeychainBackend((host) => saved.push(host));
    return null;
  };
  let renderer: ReactTestRenderer | undefined;
  t.after(async () => {
    await act(async () => { renderer?.unmount(); });
    env.IS_REACT_ACT_ENVIRONMENT = previousEnv;
  });
  const request = (requestId: string, requestSession = sessionId): Request => ({
    requestId, sessionId: requestSession, hostname: "target.test", port: 22,
    status: "unknown", keyType: "ssh-ed25519", fingerprint: "fixture",
  });
  await act(async () => { renderer = create(React.createElement(Probe)); });
  const api = () => apiRef.current!;
  let pending: Promise<ExecResult> | undefined;
  await act(async () => { pending = api().execCommand({ hostname: "target.test", username: "alice", command: "true" }); });
  assert.match(sessionId, /^export-key:/);
  await act(async () => { handler?.(request("foreign", "other")); });
  assert.equal(api().hostKeyInfo, null);
  assert.deepEqual(responses, []);
  await act(async () => { handler?.(request("expired")); });
  assert.equal(api().hostKeyInfo?.hostname, "target.test");
  await act(async () => { api().respondHostKey(true, true); });
  assert.deepEqual(saved, []);
  await act(async () => { handler?.(request("ours")); });
  await act(async () => { api().respondHostKey(true, true); });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].hostname, "target.test");
  await act(async () => { handler?.(request("unmount-pending")); });
  await act(async () => {
    renderer?.unmount();
    renderer = undefined;
  });
  assert.deepEqual(responses, [
    { id: "expired", accept: true, save: true },
    { id: "ours", accept: true, save: true },
    { id: "unmount-pending", accept: false, save: false },
  ]);
  complete?.({ code: 1, stdout: "", stderr: "fixture" });
  await pending;
});
