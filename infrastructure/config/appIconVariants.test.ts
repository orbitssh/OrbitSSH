import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveAppIconVariant } from '../../domain/appIconVariant';
import { APP_ICON_VARIANT_ASSET_PATH } from './appIconVariants';

test('app thumbnail uses the same icon as the app', () => {
  assert.equal(APP_ICON_VARIANT_ASSET_PATH.original, '/icon.png');
});

test('legacy icon preferences resolve to the OrbitSSH icon', () => {
  assert.equal(resolveAppIconVariant('bright'), 'original');
  assert.equal(resolveAppIconVariant('rainbow'), 'original');
});
