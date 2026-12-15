import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canUploadOrbitBackup } from './orbitCloudBackup';

test('cloud backup uploads are available only with an active paid plan', () => {
  const now = 12345;
  assert.equal(canUploadOrbitBackup({ plan: 'free', planExpiresAt: null }, now), false);
  assert.equal(canUploadOrbitBackup({ plan: 'pro', planExpiresAt: now - 1 }, now), false);
  assert.equal(canUploadOrbitBackup({ plan: 'pro', planExpiresAt: now }, now), false);
  assert.equal(canUploadOrbitBackup({ plan: 'pro', planExpiresAt: now + 1 }, now), true);
  assert.equal(canUploadOrbitBackup({ plan: 'team', planExpiresAt: null }, now), true);
});
