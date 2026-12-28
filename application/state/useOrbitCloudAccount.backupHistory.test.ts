import assert from "node:assert/strict";
import test from "node:test";
import { netcattyBridge } from "../../infrastructure/services/netcattyBridge";
import { listOrbitBackupHistory, readOrbitBackupVersion } from "./useOrbitCloudAccount";
import type { OrbitBackupVersion } from "../../domain/orbitCloudBackup";
import type { SyncedFile } from "../../domain/sync";

test("backup history and snapshot adapters preserve the exact token, revision and response", async (t) => {
  const rows: OrbitBackupVersion[] = [
    { version: 7, revision: "archive-revision", updatedAt: 123, updatedBy: "fixture", size: 100, current: false },
  ];
  const snapshot: SyncedFile = {
    meta: {
      version: 7, updatedAt: 123, deviceId: "fixture", appVersion: "0.0.0",
      iv: "fixture-iv", salt: "fixture-salt", algorithm: "AES-256-GCM", kdf: "PBKDF2",
    },
    payload: "opaque-fixture",
  };
  const calls: unknown[][] = [];
  t.mock.method(netcattyBridge, "get", () => ({
    orbitBackupHistory: async (token: string) => { calls.push([token]); return rows; },
    orbitBackupVersion: async (token: string, revision: string) => { calls.push([token, revision]); return snapshot; },
  }));

  assert.equal(await listOrbitBackupHistory("fixture-token"), rows);
  assert.equal(await readOrbitBackupVersion("fixture-token", "archive-revision"), snapshot);
  assert.deepEqual(calls, [["fixture-token"], ["fixture-token", "archive-revision"]]);
});

test("backup adapters retain missing bridge and IPC rejection behavior", async (t) => {
  let bridge: unknown;
  t.mock.method(netcattyBridge, "get", () => bridge);
  assert.equal(listOrbitBackupHistory("fixture-token"), undefined);
  assert.equal(readOrbitBackupVersion("fixture-token", "archive-revision"), undefined);

  bridge = {};
  assert.equal(listOrbitBackupHistory("fixture-token"), undefined);
  assert.equal(readOrbitBackupVersion("fixture-token", "archive-revision"), undefined);

  const error = new Error("SESSION_EXPIRED");
  bridge = {
    orbitBackupHistory: async () => { throw error; },
    orbitBackupVersion: async () => { throw error; },
  };
  await assert.rejects(listOrbitBackupHistory("fixture-token")!, (actual: unknown) => actual === error);
  await assert.rejects(readOrbitBackupVersion("fixture-token", "archive-revision")!, (actual: unknown) => actual === error);
});
