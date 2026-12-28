import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { createOrbitReconciler } from './orbitLiveSync';

test('live notifications preserve one trailing inspection and stop on logout', async () => {
  let runs = 0;
  let finish!: () => void;
  const hold = new Promise<void>(r => { finish = r; });
  const queue = createOrbitReconciler(async () => {
    runs++;
    if (runs === 1) await hold;
    return 'ok';
  });
  queue.wake();
  await wait(200);
  assert.equal(runs, 1);
  queue.wake(); queue.wake();
  finish();
  await wait(400);
  assert.equal(runs, 2);
  queue.wake(); queue.close();
  await wait(200);
  assert.equal(runs, 2);
});

test('busy restore and failed inspection recover without another notification', async () => {
  let runs = 0;
  const queue = createOrbitReconciler(async () => {
    if (++runs === 1) return 'busy';
    if (runs === 2) throw new Error('offline');
    return 'ok';
  });
  try {
    queue.wake();
    await wait(2300);
    assert.equal(runs, 3);
  } finally { queue.close(); }
});
