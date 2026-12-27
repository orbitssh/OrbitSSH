import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import type { SyncPayload } from '../domain/sync.ts';

const localStorageValues = new Map<string, string>();

Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => localStorageValues.get(key) ?? null,
    setItem: (key: string, value: string) => localStorageValues.set(key, value),
    removeItem: (key: string) => localStorageValues.delete(key),
    clear: () => localStorageValues.clear(),
  },
});

const {
  applyProtectedSyncPayload,
  readInterruptedVaultApply,
} = await import('./localVaultBackups.ts');

function emptyPayload(): SyncPayload {
  return {
    hosts: [],
    keys: [],
    snippets: [],
    customGroups: [],
    syncedAt: 1,
  };
}

test.beforeEach(() => {
  localStorageValues.clear();
});

test('protected apply preparation failure does not leave a partial-apply sentinel', async () => {
  let snapshotBuilt = false;

  await assert.rejects(
    () => applyProtectedSyncPayload({
      buildPreApplyPayload: () => {
        snapshotBuilt = true;
        return emptyPayload();
      },
      prepareApply: async () => {
        throw new Error('replica unavailable');
      },
      translateProtectiveBackupFailure: (message) => message,
    }),
    /replica unavailable/,
  );

  assert.equal(snapshotBuilt, false);
  assert.equal(readInterruptedVaultApply(), null);
});

test('prepared apply callback runs after the snapshot with sentinel protection', async () => {
  const calls: string[] = [];
  let observedSentinel = false;

  await applyProtectedSyncPayload({
    buildPreApplyPayload: () => {
      calls.push('snapshot');
      return emptyPayload();
    },
    prepareApply: async () => {
      calls.push('prepare');
      return async () => {
        calls.push('apply');
        observedSentinel = readInterruptedVaultApply() !== null;
      };
    },
    translateProtectiveBackupFailure: (message) => message,
  });

  assert.deepEqual(calls, ['prepare', 'snapshot', 'apply']);
  assert.equal(observedSentinel, true);
  assert.equal(readInterruptedVaultApply(), null);
});

test('protected sync does not apply anything if storage cannot persist its interruption marker', async (t) => {
  const storage = globalThis.localStorage;
  const originalSetItem = storage.setItem;
  t.after(() => { storage.setItem = originalSetItem; });
  const { STORAGE_KEY_VAULT_APPLY_IN_PROGRESS } = await import('../infrastructure/config/storageKeys.ts');
  storage.setItem = (key, value) => {
    if (key === STORAGE_KEY_VAULT_APPLY_IN_PROGRESS) throw new DOMException('No storage space', 'QuotaExceededError');
    originalSetItem(key, value);
  };
  let applied = false;

  await assert.rejects(() => applyProtectedSyncPayload({
    buildPreApplyPayload: emptyPayload,
    applyPayload: () => { applied = true; },
    translateProtectiveBackupFailure: (message) => message,
  }), /interruption marker/);

  assert.equal(applied, false);
  assert.equal(readInterruptedVaultApply(), null);
});

test('protected sync rejects a missing backup even when the backup bridge resolves', async (t) => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    netcatty: { createVaultBackup: async () => ({ backup: null }) },
  } });
  let applied = false;

  await assert.rejects(() => applyProtectedSyncPayload({
    buildPreApplyPayload: () => ({ ...emptyPayload(), settings: { theme: 'light' } }),
    applyPayload: () => { applied = true; },
    translateProtectiveBackupFailure: (message) => message,
  }), /no recoverable backup/);

  assert.equal(applied, false);
  assert.equal(readInterruptedVaultApply(), null);
});

for (const localRestore of [false, true]) {
  for (const encryptionFails of [false, true]) {
    test(`protected header preparation (${localRestore ? 'restore' : 'sync'}, ${encryptionFails ? 'failure' : 'success'})`, async () => {
      const { prepareSyncPayloadApply, prepareLocalVaultPayloadApply } = await import('./syncPayload.ts');
      const { STORAGE_KEY_THEME, STORAGE_KEY_AI_PROVIDERS } = await import('../infrastructure/config/storageKeys.ts');
      const sealed = `enc:v1:${Buffer.concat([Buffer.from('v10'), Buffer.alloc(32, 4)]).toString('base64')}`;
      const calls: string[] = [];
      Object.defineProperty(globalThis, 'window', { configurable: true, value: {
        netcatty: { credentialsEncrypt: async () => {
          calls.push('encrypt');
          assert.equal(readInterruptedVaultApply(), null);
          if (encryptionFails) throw new Error('keychain locked');
          return sealed;
        } },
        dispatchEvent: () => true,
      } });
      localStorageValues.set(STORAGE_KEY_THEME, 'light');
      const payload: SyncPayload = { ...emptyPayload(), settings: {
        theme: 'dark', ai: { providers: [{ id: 'custom', customHeaders: { 'X-Tenant': 'secret' } }] },
      } };
      const original = JSON.stringify(payload);
      const importers = { importVaultData: () => {
        calls.push('import');
        assert.notEqual(readInterruptedVaultApply(), null);
      } };
      const applying = applyProtectedSyncPayload({
        buildPreApplyPayload: () => { calls.push('snapshot'); return emptyPayload(); },
        prepareApply: () => localRestore
          ? prepareLocalVaultPayloadApply(payload, importers, { prepareConvergentRestore: async () => {
            calls.push('prepareReplica');
            return async () => { calls.push('commitReplica'); };
          } })
          : prepareSyncPayloadApply(payload, importers),
        translateProtectiveBackupFailure: (message) => message,
      });
      if (encryptionFails) {
        await assert.rejects(applying);
        assert.deepEqual(calls, ['encrypt']);
        assert.equal(localStorageValues.get(STORAGE_KEY_THEME), 'light');
        assert.equal(localStorageValues.has(STORAGE_KEY_AI_PROVIDERS), false);
      } else {
        await applying;
        assert.deepEqual(calls, localRestore
          ? ['encrypt', 'prepareReplica', 'snapshot', 'import', 'commitReplica']
          : ['encrypt', 'snapshot', 'import']);
        assert.equal(localStorageValues.get(STORAGE_KEY_THEME), 'dark');
        assert.equal(JSON.parse(localStorageValues.get(STORAGE_KEY_AI_PROVIDERS)!)[0].customHeaders['X-Tenant'], sealed);
      }
      assert.equal(readInterruptedVaultApply(), null);
      assert.equal(JSON.stringify(payload), original);
    });
  }
}

function installBackupLocks(t: TestContext) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const held = new Map<string, { readers: number; writer: Promise<void> | null }>();
  const locks = {
    async request(name: string, options: { mode: string; ifAvailable?: boolean }, callback: (lock: object | null) => Promise<unknown>) {
      let state = held.get(name);
      if (!state) { state = { readers: 0, writer: null }; held.set(name, state); }
      if (options.mode === 'shared') {
        if (state.writer) await state.writer;
        state.readers += 1;
        try { return await callback({}); } finally { state.readers -= 1; }
      }
      assert.equal(options.ifAvailable, true, 'exclusive operations must refuse rather than queue behind a restore');
      if (state.readers || state.writer) return callback(null);
      let release!: () => void;
      state.writer = new Promise<void>((resolve) => { release = resolve; });
      try { return await callback({}); } finally { state.writer = null; release(); }
    },
    async query() {
      return { held: [...held.entries()].filter(([, state]) => state.readers || state.writer).map(([name]) => ({ name })), pending: [] };
    },
  };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'navigator', previous);
    else Reflect.deleteProperty(globalThis, 'navigator');
  });
}

function installClearBridge(t: TestContext, clearVaultBackups: () => Promise<unknown>) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { netcatty: { clearVaultBackups } } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  });
}

test('cleanup refuses while another restore is applying, including nested restore helpers', async (t) => {
  installBackupLocks(t);
  const { clearLocalVaultBackups, withRestoreBarrier, LocalVaultBackupBusyError } = await import('./localVaultBackups.ts');
  let clears = 0;
  installClearBridge(t, async () => { clears += 1; });
  let finish!: () => void;
  let entered!: () => void;
  const active = new Promise<void>((resolve) => { entered = resolve; });
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  const restoring = withRestoreBarrier((scope) => withRestoreBarrier(async () => {
    entered();
    await gate;
  }, undefined, scope));
  await active;
  try {
    await assert.rejects(clearLocalVaultBackups(), LocalVaultBackupBusyError);
    assert.equal(clears, 0);
  } finally {
    finish();
    await restoring;
  }
  await clearLocalVaultBackups();
  assert.equal(clears, 1);
});

test('restore waits for an in-progress cleanup before reading or applying data', async (t) => {
  installBackupLocks(t);
  const { clearLocalVaultBackups, withRestoreBarrier } = await import('./localVaultBackups.ts');
  let finish!: () => void;
  let entered!: () => void;
  const active = new Promise<void>((resolve) => { entered = resolve; });
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  installClearBridge(t, async () => { entered(); await gate; });
  const clearing = clearLocalVaultBackups();
  await active;
  let applied = false;
  const restoring = withRestoreBarrier(async () => { applied = true; });
  await Promise.resolve();
  assert.equal(applied, false);
  finish();
  await Promise.all([clearing, restoring]);
  assert.equal(applied, true);
});

test('cleanup retains recovery backups after an interrupted protected apply', async (t) => {
  installBackupLocks(t);
  const { clearLocalVaultBackups, LocalVaultBackupBusyError } = await import('./localVaultBackups.ts');
  const { STORAGE_KEY_VAULT_APPLY_IN_PROGRESS } = await import('../infrastructure/config/storageKeys.ts');
  let clears = 0;
  installClearBridge(t, async () => { clears += 1; });
  localStorageValues.set(STORAGE_KEY_VAULT_APPLY_IN_PROGRESS, JSON.stringify({ startedAt: Date.now(), protectiveBackupId: 'recovery' }));
  await assert.rejects(clearLocalVaultBackups(), LocalVaultBackupBusyError);
  assert.equal(clears, 0);
});

test('concurrent protected restores reject before touching the other operation marker', async (t) => {
  installBackupLocks(t);
  const { VaultRestoreBusyError, isVaultRestoreInProgress } = await import('./localVaultBackups.ts');
  const { STORAGE_KEY_VAULT_RESTORE_IN_PROGRESS_UNTIL } = await import('../infrastructure/config/storageKeys.ts');
  let entered!: () => void;
  let finish!: () => void;
  const running = new Promise<void>((resolve) => { entered = resolve; });
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  const first = applyProtectedSyncPayload({
    buildPreApplyPayload: emptyPayload,
    translateProtectiveBackupFailure: (message) => message,
    applyPayload: async () => { entered(); await gate; },
  });
  await running;
  try {
    const marker = readInterruptedVaultApply();
    const deadline = localStorageValues.get(STORAGE_KEY_VAULT_RESTORE_IN_PROGRESS_UNTIL);
    assert.ok(marker);
    assert.ok(Number(deadline) > Date.now());
    let secondApplied = false;
    const second = {
      buildPreApplyPayload: emptyPayload,
      translateProtectiveBackupFailure: (message: string) => message,
      applyPayload: () => { secondApplied = true; },
    };
    await assert.rejects(() => applyProtectedSyncPayload(second), VaultRestoreBusyError);
    assert.equal(secondApplied, false);
    assert.deepEqual(readInterruptedVaultApply(), marker);
    assert.equal(localStorageValues.get(STORAGE_KEY_VAULT_RESTORE_IN_PROGRESS_UNTIL), deadline);
    assert.equal(await isVaultRestoreInProgress(), true);
  } finally {
    finish();
    await first;
  }
  assert.equal(readInterruptedVaultApply(), null);
  assert.equal(await isVaultRestoreInProgress(), false);
  await applyProtectedSyncPayload({
    buildPreApplyPayload: emptyPayload,
    translateProtectiveBackupFailure: (message) => message,
    applyPayload: () => {},
  });
});

test('an explicitly nested protected apply retains its outer restore barrier', async (t) => {
  installBackupLocks(t);
  const { withRestoreBarrier, VaultRestoreBusyError, isVaultRestoreInProgress } = await import('./localVaultBackups.ts');
  const { STORAGE_KEY_VAULT_RESTORE_IN_PROGRESS_UNTIL } = await import('../infrastructure/config/storageKeys.ts');
  let staleScope: Parameters<Parameters<typeof withRestoreBarrier>[0]>[0] | undefined;
  await withRestoreBarrier(async (scope) => {
    staleScope = scope;
    await applyProtectedSyncPayload({
      restoreScope: scope,
      buildPreApplyPayload: emptyPayload,
      translateProtectiveBackupFailure: (message) => message,
      applyPayload: async () => {
        assert.ok(readInterruptedVaultApply());
        // Even the same owner cannot start a second destructive apply while
        // the first owns the interruption marker.
        await assert.rejects(() => applyProtectedSyncPayload({
          restoreScope: scope,
          buildPreApplyPayload: emptyPayload,
          translateProtectiveBackupFailure: (message) => message,
          applyPayload: () => assert.fail('must not overwrite the marker'),
        }), VaultRestoreBusyError);
      },
    });
    assert.equal(readInterruptedVaultApply(), null);
    assert.ok(Number(localStorageValues.get(STORAGE_KEY_VAULT_RESTORE_IN_PROGRESS_UNTIL)) > Date.now());
    assert.equal(await isVaultRestoreInProgress(), true);
  });
  assert.equal(await isVaultRestoreInProgress(), false);
  assert.ok(staleScope);
  await assert.rejects(() => withRestoreBarrier(async () => {}, undefined, staleScope), VaultRestoreBusyError);
});

test('another window checks the held operation lock even if its heartbeat deadline expired', async (t) => {
  installBackupLocks(t);
  const { isVaultRestoreInProgress } = await import('./localVaultBackups.ts');
  const { STORAGE_KEY_VAULT_RESTORE_IN_PROGRESS_UNTIL } = await import('../infrastructure/config/storageKeys.ts');
  const expired = String(Date.now() - 1_000);
  localStorageValues.set(STORAGE_KEY_VAULT_RESTORE_IN_PROGRESS_UNTIL, expired);
  await navigator.locks.request('netcatty:vault-restore-operation', { mode: 'exclusive', ifAvailable: true }, async () => {
    assert.equal(await isVaultRestoreInProgress(), true);
  });
  assert.equal(await isVaultRestoreInProgress(), false);
  assert.equal(localStorageValues.get(STORAGE_KEY_VAULT_RESTORE_IN_PROGRESS_UNTIL), expired, 'a reader never clears another owner deadline');
});

test('restore rejects if storage cannot establish the initial barrier', async (t) => {
  const { STORAGE_KEY_VAULT_RESTORE_IN_PROGRESS_UNTIL } = await import('../infrastructure/config/storageKeys.ts');
  const { withRestoreBarrier } = await import('./localVaultBackups.ts');
  const storage = globalThis.localStorage;
  const original = storage.setItem;
  t.after(() => { storage.setItem = original; });
  storage.setItem = (key, value) => {
    if (key === STORAGE_KEY_VAULT_RESTORE_IN_PROGRESS_UNTIL) throw new DOMException('No storage space', 'QuotaExceededError');
    original(key, value);
  };
  await assert.rejects(() => withRestoreBarrier(async () => assert.fail('must not begin restore')), /restore barrier/);
  assert.equal(readInterruptedVaultApply(), null);
});

test('an accidentally detached nested helper cannot outlive the outer barrier', async (t) => {
  installBackupLocks(t);
  const { withRestoreBarrier, isVaultRestoreInProgress } = await import('./localVaultBackups.ts');
  let nested!: Promise<void>;
  let entered!: () => void;
  let finish!: () => void;
  const running = new Promise<void>((resolve) => { entered = resolve; });
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  let outerFinished = false;
  const outer = withRestoreBarrier(async (scope) => {
    nested = withRestoreBarrier(async () => { entered(); await gate; }, undefined, scope);
  }).then(() => { outerFinished = true; });
  await running;
  try {
    assert.equal(outerFinished, false);
    assert.equal(await isVaultRestoreInProgress(), true);
  } finally {
    finish();
    await nested;
    await outer;
  }
  assert.equal(await isVaultRestoreInProgress(), false);
});

test('version-change backup protects billing-only workspace using a local-only sibling, not sync payload', async (t) => {
  const { ensureVersionChangeBackup } = await import('./localVaultBackups');
  const { STORAGE_KEY_SERVER_BILLING, STORAGE_KEY_LOCAL_VAULT_BACKUP_LAST_APP_VERSION } = await import('../infrastructure/config/storageKeys');
  const sealed = 'enc:v1:' + Buffer.from('v10' + 'a'.repeat(32)).toString('base64');
  localStorageValues.set(STORAGE_KEY_SERVER_BILLING, sealed);
  localStorageValues.set(STORAGE_KEY_LOCAL_VAULT_BACKUP_LAST_APP_VERSION, '1.0.0');
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  let calls = 0;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    netcatty: { createVaultBackup: async (request: {payload: SyncPayload; billingCiphertext?: string}) => {
      calls++;
      assert.deepEqual(request.payload, emptyPayload());
      assert.equal(request.billingCiphertext, sealed);
      return {backup:{id:'billing-only-backup'}};
    } },
  } });
  assert.equal((await ensureVersionChangeBackup(emptyPayload(), '1.0.1')).created, true);
  assert.equal(calls,1);
  assert.equal(localStorageValues.get(STORAGE_KEY_LOCAL_VAULT_BACKUP_LAST_APP_VERSION), '1.0.1');
});
