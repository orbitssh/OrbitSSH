#!/usr/bin/env node
import { spawnSync } from 'node:child_process';

const cjsTests = [
  'electron/bridges/autoUpdateBridge.test.cjs',
  'scripts/verify-mac-updates.test.cjs',
  'scripts/orbitssh-brand.test.cjs',
  'scripts/generate-release-note.test.cjs',
  'electron/bridges/googleAuthBridge.test.cjs',
  'electron/main/workspaceHandoff.test.cjs',
  'electron/bridges/orbitBackupProtection.test.cjs',
  'electron/bridges/orbitBackupTransport.test.cjs',
  'electron/bridges/orbitCloudAuth.test.cjs',
  'electron/bridges/orbitTeams.test.cjs',
  'electron/bridges/appLockRuntimeBridge.test.cjs',
  'electron/bridges/appLockSettingsStore.test.cjs',
  'electron/main/registerBridges.appLock.test.cjs',
  'electron/bridges/ai/shellReadiness.osc133.test.cjs',
];

const tsTests = [
  'domain/orbitCloudBackup.test.ts',
  'infrastructure/services/updateService.test.ts',
  'infrastructure/services/adapters/webdavEncryptedObjectPath.test.ts',
  'infrastructure/services/adapters/encryptedObjectStorageBridge.test.ts',
  'application/state/useAppLockRuntime.test.ts',
  'application/state/useAppLockState.test.ts',
];

function runStep(label, args) {
  console.log(`\n=== ${label} ===`);
  const result = spawnSync(process.execPath, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

runStep('OrbitSSH brand, main-process, and security tests', ['--test', ...cjsTests]);
runStep('OrbitSSH domain, adapter, and app-lock tests', ['--test', '--import', 'tsx', ...tsTests]);
console.log('\nOrbitSSH verification suite passed.');
