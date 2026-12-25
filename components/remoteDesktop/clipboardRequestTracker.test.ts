import assert from 'node:assert/strict';
import test from 'node:test';
import { ClipboardRequestTracker } from './clipboardRequestTracker';

test('a timed out request is removed and ignores late replies', async () => {
  const requests = new ClipboardRequestTracker<string>(10);
  const timedOut = await new Promise<string>((resolve) => requests.set(1, 'file', resolve));
  assert.equal(timedOut, 'file');
  assert.equal(requests.take(1), undefined);
  assert.deepEqual(requests.drain(), []);
});

test('response, send failure, and session disposal cancel pending timers', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const requests = new ClipboardRequestTracker<string>(30_000);
  const timedOut: string[] = [];
  const onTimeout = (value: string) => { timedOut.push(value); };
  requests.set(1, 'reply', onTimeout);
  requests.set(2, 'failed send', onTimeout);
  requests.set(3, 'disconnect', onTimeout);
  assert.equal(requests.take(1), 'reply');
  requests.delete(2);
  assert.deepEqual(requests.drain(), ['disconnect']);
  t.mock.timers.tick(30_001);
  assert.deepEqual(timedOut, []);
});

test('each new range request gets a full timeout, without extending the prior request', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const requests = new ClipboardRequestTracker<string>(30_000);
  const timedOut: string[] = [];
  const onTimeout = (value: string) => { timedOut.push(value); };
  requests.set(1, 'first range', onTimeout);
  t.mock.timers.tick(29_000);
  assert.equal(requests.take(1), 'first range');
  requests.set(2, 'second range', onTimeout);
  t.mock.timers.tick(1000);
  assert.deepEqual(timedOut, []);
  t.mock.timers.tick(29_001);
  assert.deepEqual(timedOut, ['second range']);
});
