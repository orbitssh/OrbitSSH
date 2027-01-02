import assert from 'node:assert/strict';
import test from 'node:test';
import { updateResult } from './updateService';

test('uses the main process result and pins the release link', () => {
  const result = updateResult('0.0.25-beta.1', { available: true, version: '0.0.26-beta.1', required: true, releaseNotes: 'Test' });
  assert.equal(result.latestRelease?.htmlUrl, 'https://github.com/orbitssh/OrbitSSH/releases/tag/v0.0.26-beta.1');
  assert.equal(result.latestRelease?.required, true);
  assert.equal(result.latestRelease?.body, 'Test');
});
test('never reports a failed or busy check as up to date', () => {
  assert.ok(updateResult('1.0.0').error);
  assert.ok(updateResult('1.0.0', { available: false, checking: true }).error);
  assert.ok(updateResult('1.0.0', { available: false, error: 'offline' }).error);
  assert.equal(updateResult('1.0.0', { available: false }).error, undefined);
});
