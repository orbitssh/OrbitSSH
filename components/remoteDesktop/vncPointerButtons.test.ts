import assert from 'node:assert/strict';
import test from 'node:test';
import { pressVncOwnedButton, releaseVncOwnedButton, reconcileVncOwnedButtons } from './vncPointerButtons';

test('a drag originating in local UI cannot press a remote VNC button', () => {
  assert.equal(reconcileVncOwnedButtons(0, 1), 0);
  assert.equal(reconcileVncOwnedButtons(0, 7), 0);
  assert.equal(reconcileVncOwnedButtons(pressVncOwnedButton(0, 0), 7), 1);
});

test('multiple held VNC buttons are released independently, including outside the canvas', () => {
  const both = pressVncOwnedButton(pressVncOwnedButton(0, 0), 2);
  assert.equal(both, 5);
  assert.equal(releaseVncOwnedButton(both, 0), 4);
  assert.equal(releaseVncOwnedButton(both, 2), 1);
  assert.equal(releaseVncOwnedButton(both, 1), 5);
  assert.equal(reconcileVncOwnedButtons(both, 2), 4);
  assert.equal(reconcileVncOwnedButtons(both, 0), 0);
});
