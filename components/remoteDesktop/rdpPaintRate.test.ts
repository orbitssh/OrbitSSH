import assert from 'node:assert/strict';
import test from 'node:test';
import { sampleRdpPaintRate } from './rdpPaintRate';

test('RDP paint rate accounts for delayed timers and idle desktops', () => {
  const sample = sampleRdpPaintRate();
  assert.equal(sample(800, 10), null);
  assert.equal(sample(801, 10), null);
  assert.equal(sample(845, 1510), 30);
  assert.equal(sample(845, 2510), 0);
});

test('RDP paint counter handles u32 wrap and ignores other sessions', () => {
  const sample = sampleRdpPaintRate();
  assert.equal(sample(0xfffffff0, 25), null);
  assert.equal(sample(14, 1025), 30);
  assert.equal(sampleRdpPaintRate()(200, 2025), null);
});
