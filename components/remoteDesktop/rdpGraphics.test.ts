import assert from 'node:assert/strict';
import test from 'node:test';
import { beginRdpGraphics, retryRdpGraphics } from '../../domain/rdpGraphics';
import { STORAGE_KEY_RDP_GRAPHICS_MODE_PREFIX } from '../../infrastructure/config/storageKeys';
import { loadRdpGraphicsPreference, saveRdpGraphicsPreference } from '../../infrastructure/remoteDesktop/rdpGraphicsPreference';
import { planRdpAvc } from './rdpAvc';

test('standard never probes WebCodecs or offers an AVC decoder extension', async () => {
  const probe = async (): Promise<HardwareAcceleration | null> => { throw Error('unexpected probe'); };
  const first = beginRdpGraphics('clarity');
  assert.deepEqual(await planRdpAvc(first.mode, 3024, 1964, probe), { status: 'clarity' });
  assert.equal(retryRdpGraphics(first), null);
});

test('accelerated honors probe and falls back only 444 → 420 → standard without overwriting preference', async () => {
  const calls: number[][] = [];
  const probe = async (w: number, h: number): Promise<HardwareAcceleration> => { calls.push([w, h]); return 'prefer-hardware'; };
  const first = beginRdpGraphics('accelerated');
  assert.deepEqual(await planRdpAvc(first.mode, 3024, 1964, probe), { acceleration: 'prefer-hardware', extension: 'avc444_decoder' });
  const retry = retryRdpGraphics(first)!;
  assert.deepEqual(await planRdpAvc(retry.mode, 3024, 1964, probe), { acceleration: 'prefer-hardware', extension: 'avc420_decoder' });
  const last = retryRdpGraphics(retry)!;
  assert.deepEqual(await planRdpAvc(last.mode, 3024, 1964, probe), { status: 'fallback' });
  assert.equal(retryRdpGraphics(last), null);
  assert.equal(beginRdpGraphics(last.preference).mode, 'auto');
  assert.deepEqual(calls, [[3024, 1964], [3024, 1964]]);
  assert.deepEqual(await planRdpAvc(first.mode, 3024, 1964, async () => null), { status: 'noDecoder' });
});

test('host graphics preference is isolated, defaults to clarity for absent/invalid storage and survives reopening', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const entries = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); },
  } });
  try {
    assert.equal(loadRdpGraphicsPreference('a'), 'clarity');
    saveRdpGraphicsPreference('a', 'accelerated');
    assert.equal(loadRdpGraphicsPreference('a'), 'accelerated');
    assert.equal(loadRdpGraphicsPreference('b'), 'clarity');
    entries.set(STORAGE_KEY_RDP_GRAPHICS_MODE_PREFIX + 'b', '420');
    assert.equal(loadRdpGraphicsPreference('b'), 'clarity');
    saveRdpGraphicsPreference('a', 'clarity');
    assert.equal(loadRdpGraphicsPreference('a'), 'clarity');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('denied'); } });
    assert.equal(loadRdpGraphicsPreference('a'), 'clarity');
    assert.doesNotThrow(() => saveRdpGraphicsPreference('a', 'accelerated'));
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});
