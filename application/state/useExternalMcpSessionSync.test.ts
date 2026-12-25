import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { createLatestPayloadSync } from './useExternalMcpSessionSync.ts';

const hookSource = readFileSync(new URL('./useExternalMcpSessionSync.ts', import.meta.url), 'utf8');
const appSource = readFileSync(new URL('../app/AppSideEffects.tsx', import.meta.url), 'utf8');
const preloadSource = readFileSync(new URL('../../electron/preload/api.cjs', import.meta.url), 'utf8');
const handlerSource = readFileSync(
  new URL('../../electron/bridges/aiBridge/agentProcessHandlers.cjs', import.meta.url),
  'utf8',
);

test('app live session sync stays mounted and is independent of External MCP enablement', () => {
  assert.match(appSource, /useExternalMcpSessionSync\(\{/);
  assert.match(hookSource, /bridge\.aiMcpUpdateLiveSessions\?\.\(nextPayload\)/);
  assert.match(hookSource, /liveSyncRef\.current\.push\(payload, serialized\)/);
  assert.match(hookSource, /bridge\.aiMcpUpdateSessions\?\.\(/);
  assert.match(hookSource, /payload\.filter\(\(session\) => session\.externalMcpOwned\)/);
  assert.match(hookSource, /externalSyncRef\.current\.push\(externalPayload, serialized\)/);
  assert.doesNotMatch(
    hookSource,
    /if \(!enabled\)[\s\S]{0,300}aiMcpUpdateLiveSessions/,
  );
});

test('live session sync has a complete renderer to main-process IPC path', () => {
  assert.match(preloadSource, /netcatty:ai:mcp:update-live-sessions/);
  assert.match(handlerSource, /netcatty:ai:mcp:update-live-sessions/);
  assert.match(handlerSource, /mcpServerBridge\.updateLiveSessionMetadata/);
});

test('latest payload sync converges to A-B-A while B is in flight', async () => {
  let releaseB: (() => void) | undefined;
  const sent: string[] = [];
  const sync = createLatestPayloadSync(async (payload: string) => {
    sent.push(payload);
    if (payload === 'B') {
      await new Promise<void>((resolve) => {
        releaseB = resolve;
      });
    }
    return { ok: true };
  });

  await sync.push('A');
  const sendingB = sync.push('B');
  void sync.push('A');
  releaseB?.();
  await sendingB;

  assert.deepEqual(sent, ['A', 'B', 'A']);
});

test('cancelling a payload sync drops a queued update', async () => {
  let releaseA: (() => void) | undefined;
  const sent: string[] = [];
  const sync = createLatestPayloadSync(async (payload: string) => {
    sent.push(payload);
    if (payload === 'A') {
      await new Promise<void>((resolve) => {
        releaseA = resolve;
      });
    }
    return { ok: true };
  });

  const sendingA = sync.push('A');
  void sync.push('B');
  sync.cancel();
  releaseA?.();
  await sendingA;

  assert.deepEqual(sent, ['A']);
});

test('same-tick noop then new payload does not join an already completed pump', async () => {
  const sent: string[] = [];
  const sync = createLatestPayloadSync(async (payload: string) => {
    sent.push(payload);
    return { ok: true };
  });
  await sync.push('A');
  const noop = sync.push('A');
  const changed = sync.push('B');
  await Promise.all([noop, changed]);
  assert.deepEqual(sent, ['A', 'B']);
});

test('synchronous reentrant push is serialized rather than starting a second pump', async () => {
  const sent: string[] = [];
  let running = 0;
  let releaseA: (() => void) | undefined;
  const sync = createLatestPayloadSync(async (payload: string) => {
    sent.push(payload);
    running += 1;
    assert.equal(running, 1);
    if (payload === 'A') {
      void sync.push('B');
      await new Promise<void>((resolve) => { releaseA = resolve; });
    }
    running -= 1;
    return { ok: true };
  });
  const pending = sync.push('A');
  releaseA?.();
  await pending;
  assert.deepEqual(sent, ['A', 'B']);
  assert.equal(running, 0);
});

test('negative acknowledgement and rejection automatically retry the latest payload', async () => {
  let calls = 0;
  const sent: string[] = [];
  const sync = createLatestPayloadSync(async (payload: string) => {
    sent.push(payload);
    calls += 1;
    if (calls === 1) return { ok: false };
    if (calls === 2) throw new Error('temporary IPC error');
    return { ok: true };
  }, [0, 0]);
  await sync.push('A');
  await sync.push('A'); // acknowledged; duplicate suppressed
  assert.deepEqual(sent, ['A', 'A', 'A']);
});

test('after bounded retries are exhausted, an online retry sends the dirty payload', async () => {
  let online = false;
  const sent: string[] = [];
  const sync = createLatestPayloadSync(async (payload: string) => {
    sent.push(payload);
    return { ok: online };
  }, [0]);
  await sync.push('A');
  assert.deepEqual(sent, ['A', 'A']);
  online = true;
  await sync.retryPending();
  await sync.retryPending();
  assert.deepEqual(sent, ['A', 'A', 'A']);
});

test('unknown delivery outcome also replays a revert to the last acknowledgement', async () => {
  let rejectB: ((error: Error) => void) | undefined;
  const sent: string[] = [];
  const sync = createLatestPayloadSync(async (payload: string) => {
    sent.push(payload);
    if (payload === 'B') await new Promise<void>((_resolve, reject) => { rejectB = reject; });
    return { ok: true };
  }, []);
  await sync.push('A');
  const pending = sync.push('B');
  void sync.push('A');
  rejectB?.(new Error('reply lost'));
  await pending;
  assert.deepEqual(sent, ['A', 'B', 'A']);
});

test('new payload supersedes the backoff target immediately', async () => {
  const sent: string[] = [];
  const sync = createLatestPayloadSync(async (payload: string) => {
    sent.push(payload);
    return { ok: payload === 'B' };
  }, [60_000]);
  const pendingA = sync.push('A');
  await Promise.resolve(); // first negative acknowledgement enters backoff
  await sync.push('B');
  await pendingA;
  assert.deepEqual(sent, ['A', 'B']);
});

test('cancel wakes an outstanding retry timer without resending', async () => {
  const sent: string[] = [];
  const sync = createLatestPayloadSync(async (payload: string) => {
    sent.push(payload);
    return { ok: false };
  }, [60_000]);
  const pending = sync.push('A');
  await Promise.resolve();
  sync.cancel();
  await pending;
  await sync.retryPending();
  assert.deepEqual(sent, ['A']);
});
