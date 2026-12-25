const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const {
  createOrbitBackupProtection,
  createWorkspaceProtectionCoordinator,
} = require("./orbitBackupProtection.cjs");
const { createOrbitBackupTransport } = require("./orbitBackupTransport.cjs");
const {
  getProtectionDeviceId, createWorkspacePaths,
  writeWorkspaceHandoff,
  consumeWorkspaceHandoff,
  listPendingWorkspaceProtections,
  removePendingWorkspaceProtection,
} = require("../main/workspaceHandoff.cjs");

const TICKET_A = "A".repeat(43);
const TICKET_B = "B".repeat(43);

function createTempWorkspace(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "orbitssh-protection-test-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const paths = createWorkspacePaths(path.join(home, "OrbitSSH Desktop"));
  fs.mkdirSync(paths.primary, { recursive: true });
  return paths;
}

function createFakeTimers() {
  let nextId = 1;
  const scheduled = new Map();
  return {
    setTimeoutFn(fn, delay) {
      const id = nextId++;
      const handle = { id, delay, fn, unref() {} };
      scheduled.set(id, handle);
      return handle;
    },
    clearTimeoutFn(handle) {
      if (handle) scheduled.delete(handle.id);
    },
    count() {
      return scheduled.size;
    },
    delays() {
      return [...scheduled.values()].map((item) => item.delay);
    },
    runAll() {
      const items = [...scheduled.values()];
      scheduled.clear();
      for (const item of items) item.fn();
    },
    runMatching(predicate) {
      const items = [...scheduled.values()].filter(predicate);
      for (const item of items) {
        scheduled.delete(item.id);
        item.fn();
      }
    },
  };
}

function createDiskStore(paths) {
  return {
    list: () => listPendingWorkspaceProtections(paths),
    remove: (id) => removePendingWorkspaceProtection(paths, id),
  };
}

test("offline duress trigger survives force-quit and restart, then compensates on reconnect", async (t) => {
  const paths = createTempWorkspace(t);
  const { arg } = writeWorkspaceHandoff(paths, { cloudTicket: TICKET_A });
  consumeWorkspaceHandoff(paths, [arg]);

  let online = false;
  let attempts = 0;
  const service = createOrbitBackupProtection(async (_url, opts) => {
    attempts += 1;
    assert.equal(opts.headers.Authorization, `Bearer ${TICKET_A}`);
    if (!online) throw new Error("ERR_INTERNET_DISCONNECTED");
    return new Response(null, { status: 204 });
  });

  // Process 1: triggered while offline, then force-quit before network returns.
  const timers1 = createFakeTimers();
  const coord1 = createWorkspaceProtectionCoordinator({
    service,
    store: createDiskStore(paths),
    isOnline: () => online,
    retryDelaysMs: [2000, 5000],
    onlinePollMs: 5000,
    ...timers1,
  });
  assert.equal(await coord1.flush(), false);
  assert.equal(attempts, 1);
  assert.equal(listPendingWorkspaceProtections(paths).length, 1);
  assert.equal(timers1.count(), 2); // retry timer + offline poll timer
  coord1.dispose();
  assert.equal(timers1.count(), 0);

  // Process 2: restarted while still offline, then network comes back.
  const timers2 = createFakeTimers();
  const coord2 = createWorkspaceProtectionCoordinator({
    service,
    store: createDiskStore(paths),
    isOnline: () => online,
    retryDelaysMs: [2000, 5000],
    onlinePollMs: 1000,
    ...timers2,
  });
  t.after(() => coord2.dispose());

  assert.equal(await coord2.flush(), false);
  assert.equal(attempts, 2);
  assert.equal(listPendingWorkspaceProtections(paths).length, 1);

  // Reconnect triggers immediate compensation via the online poll.
  online = true;
  timers2.runMatching((item) => item.delay === 1000);
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(attempts, 3);
  assert.deepEqual(listPendingWorkspaceProtections(paths), []);
  assert.equal(timers2.count(), 0);
  assert.equal(coord2.hasPending(), false);
});

test("unknown tickets and unexpected HTTP responses keep the barrier until an execution receipt", async (t) => {
  const paths = createTempWorkspace(t);
  const { arg } = writeWorkspaceHandoff(paths, { cloudTicket: TICKET_B });
  consumeWorkspaceHandoff(paths, [arg]);

  const statuses = [503, 404, 429, 401, 200, 204];
  let index = 0;
  const service = createOrbitBackupProtection(async () => {
    const status = statuses[index++] ?? 401;
    return new Response(null, { status });
  });

  const timers = createFakeTimers();
  const coordinator = createWorkspaceProtectionCoordinator({
    service,
    store: createDiskStore(paths),
    retryDelaysMs: [100, 200, 300],
    ...timers,
  });
  t.after(() => coordinator.dispose());

  // 503 -> kept
  assert.equal(await coordinator.flush(), false);
  assert.equal(listPendingWorkspaceProtections(paths).length, 1);
  assert.deepEqual(timers.delays(), [100]);

  // 404 -> kept (transient proxy/route error must not drop the ticket)
  assert.equal(await coordinator.flush(), false);
  assert.equal(listPendingWorkspaceProtections(paths).length, 1);
  assert.deepEqual(timers.delays(), [200]);

  // 429 -> kept
  assert.equal(await coordinator.flush(), false);
  assert.equal(listPendingWorkspaceProtections(paths).length, 1);
  assert.deepEqual(timers.delays(), [300]);

  for (const status of [401, 200]) {
    assert.equal(await coordinator.flush(), false, String(status));
    assert.equal(listPendingWorkspaceProtections(paths).length, 1);
  }
  // Only a 204 can acknowledge an earlier execution.
  assert.equal(await coordinator.flush(), true);
  assert.deepEqual(listPendingWorkspaceProtections(paths), []);
  assert.equal(timers.count(), 0);
});

test("nudge during an in-flight failed flush coalesces and immediately retries on restored network", async (t) => {
  const paths = createTempWorkspace(t);
  const { arg } = writeWorkspaceHandoff(paths, { cloudTicket: TICKET_A });
  consumeWorkspaceHandoff(paths, [arg]);

  let rejectFirst;
  let calls = 0;
  const service = createOrbitBackupProtection(() => {
    calls += 1;
    if (calls === 1) {
      return new Promise((_resolve, reject) => {
        rejectFirst = reject;
      });
    }
    return Promise.resolve(new Response(null, { status: 204 }));
  });

  const timers = createFakeTimers();
  const coordinator = createWorkspaceProtectionCoordinator({
    service,
    store: createDiskStore(paths),
    ...timers,
  });
  t.after(() => coordinator.dispose());

  const firstFlush = coordinator.flush();
  await Promise.resolve(); // the worker owns inFlight before beginning I/O
  const nudged = coordinator.nudge();
  rejectFirst(new Error("timeout"));

  assert.equal(await firstFlush, true);
  assert.equal(await nudged, true);
  assert.equal(calls, 2);
  assert.deepEqual(listPendingWorkspaceProtections(paths), []);
});

test("pre-sync barrier blocks offline uploads and prevents stale devices from re-uploading purged data", async (t) => {
  const paths = createTempWorkspace(t);

  // Mock OrbitSSH Cloud server enforcing desktop_backup.rs + desktop_backup_protection.rs contract.
  let online = true;
  let sessionVersion = 1;
  let armedTicket = TICKET_A;
  let serverBackup = { revision: "11111111-1111-4111-8111-111111111111", body: "{\"secret\":\"real-hosts\"}" };

  const mockFetch = async (url, opts = {}) => {
    if (!online) throw new Error("ERR_INTERNET_DISCONNECTED");
    const parsed = new URL(url);
    const auth = opts.headers?.Authorization || "";
    if (parsed.pathname === "/api/sync/desktop/v1/protection/activate" && opts.method === "POST") {
      if (armedTicket && auth === `Bearer ${armedTicket}`) {
        armedTicket = null;
        serverBackup = null;
        sessionVersion += 1;
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify({ code: "BACKUP_TICKET_INVALID" }), { status: 401 });
    }
    if (parsed.pathname === "/api/sync/desktop/v1/vault") {
      const tokenEpoch = Number(auth.replace("Bearer token-epoch-", ""));
      if (tokenEpoch !== sessionVersion) {
        return new Response(JSON.stringify({ code: "SESSION_EXPIRED" }), { status: 401 });
      }
      if (opts.method === "PUT") {
        const nextRev = "22222222-2222-4222-8222-222222222222";
        serverBackup = { revision: nextRev, body: String(opts.body) };
        return new Response(null, { status: 204, headers: { ETag: `"${nextRev}"` } });
      }
      if (opts.method === "HEAD" || opts.method === "GET") {
        if (!serverBackup) {
          return new Response(null, { status: 404, headers: { "x-orbit-backup-account": "acct-1" } });
        }
        return new Response(opts.method === "HEAD" ? null : serverBackup.body, {
          status: 200,
          headers: {
            ETag: `"${serverBackup.revision}"`,
            "x-orbit-backup-account": "acct-1",
          },
        });
      }
    }
    return new Response(null, { status: 404 });
  };

  const protectionService = createOrbitBackupProtection(mockFetch);
  const transport = createOrbitBackupTransport(mockFetch);
  const timers = createFakeTimers();
  const coordinator = createWorkspaceProtectionCoordinator({
    service: protectionService,
    store: createDiskStore(paths),
    isOnline: () => online,
    ...timers,
  });
  t.after(() => coordinator.dispose());

  // 1. Device A triggers duress purge while offline.
  online = false;
  const { arg } = writeWorkspaceHandoff(paths, { cloudTicket: TICKET_A });
  consumeWorkspaceHandoff(paths, [arg]);
  assert.equal(await coordinator.flush(), false);

  // 2. Device A (with removeLocal:false) attempts to upload while still offline:
  //    pre-sync barrier must block it before transport runs.
  const deviceAConfig = {
    endpoint: "https://orbitssh.com/api/sync/desktop/v1/vault",
    authType: "token",
    token: "token-epoch-1",
  };
  await assert.rejects(
    async () => {
      await coordinator.ensureCleared();
      await transport.upload(deviceAConfig, { secret: "re-uploaded-from-A" }, `"${serverBackup.revision}"`);
    },
    /ORBIT_BACKUP_PROTECTION_PENDING/,
  );

  // 3. Network reconnects: Device A attempts to upload, barrier executes purge FIRST,
  //    which increments session_version -> Device A's upload is then rejected with 401.
  online = true;
  await assert.rejects(
    async () => {
      await coordinator.ensureCleared();
      await transport.upload(deviceAConfig, { secret: "re-uploaded-from-A" }, undefined);
    },
    /HTTP 401/,
  );
  assert.equal(serverBackup, null);
  assert.equal(sessionVersion, 2);
  assert.deepEqual(listPendingWorkspaceProtections(paths), []);

  // 4. Device B (another device with a pre-duress session token) attempts to re-upload
  //    its local copy of the deleted data -> rejected with 401, cloud stays empty.
  const deviceBConfig = {
    endpoint: "https://orbitssh.com/api/sync/desktop/v1/vault",
    authType: "token",
    token: "token-epoch-1",
  };
  await assert.rejects(
    () => transport.upload(deviceBConfig, { secret: "re-uploaded-from-B" }, undefined),
    /HTTP 401/,
  );
  assert.equal(serverBackup, null);
});

test("cloudSyncBridge gates OrbitSSH Cloud backup operations behind beforeOrbitBackup", async (t) => {
  const cloudSyncBridge = require("./cloudSyncBridge.cjs");
  const handlers = new Map();
  const fakeIpcMain = {
    handle(channel, handler) {
      handlers.set(channel, handler);
    },
  };
  let barrierCalls = 0;
  cloudSyncBridge.registerHandlers(fakeIpcMain, null, {
    beforeOrbitBackup: async () => {
      barrierCalls += 1;
      throw new Error("ORBIT_BACKUP_PROTECTION_PENDING");
    },
  });
  t.after(() => {
    cloudSyncBridge.registerHandlers(fakeIpcMain, null, {});
  });

  const orbitConfig = {
    endpoint: "https://orbitssh.com/api/sync/desktop/v1/vault",
    authType: "token",
    token: "token-epoch-1",
  };

  for (const [channel, payload] of [
    ["netcatty:cloudSync:webdav:initialize", { config: orbitConfig }],
    ["netcatty:cloudSync:webdav:upload", { config: orbitConfig, syncedFile: { a: 1 } }],
    ["netcatty:cloudSync:webdav:download", { config: orbitConfig }],
    ["netcatty:cloudSync:webdav:delete", { config: orbitConfig }],
  ]) {
    const handler = handlers.get(channel);
    assert.ok(handler, `missing handler for ${channel}`);
    await assert.rejects(() => handler({}, payload), /ORBIT_BACKUP_PROTECTION_PENDING/);
  }
  assert.equal(barrierCalls, 4);
});

test("interrupted switch and >5min expired handoff still enter the compensation queue on next normal startup", async (t) => {
  const paths = createTempWorkspace(t);

  // Scenario A: switch interrupted before consumeWorkspaceHandoff ever ran
  writeWorkspaceHandoff(paths, { cloudTicket: TICKET_A });
  // Scenario B: switch delayed > 5 minutes so consumeWorkspaceHandoff returns null
  const delayed = writeWorkspaceHandoff(paths, { cloudTicket: TICKET_B }, 10);
  assert.equal(consumeWorkspaceHandoff(paths, [delayed.arg], 6 * 60 * 1000), null);

  const activated = [];
  const service = createOrbitBackupProtection(async (_url, opts) => {
    activated.push(opts.headers.Authorization.replace("Bearer ", ""));
    return new Response(null, { status: 204 });
  });

  const timers = createFakeTimers();
  const coordinator = createWorkspaceProtectionCoordinator({
    service,
    store: createDiskStore(paths),
    ...timers,
  });
  t.after(() => coordinator.dispose());

  assert.equal(await coordinator.flush(), true);
  assert.deepEqual(activated.sort(), [TICKET_A, TICKET_B].sort());
  assert.deepEqual(listPendingWorkspaceProtections(paths), []);
});

test("device stays stable across sessions and disarms only after a v2 acknowledgement", async (t) => {
  const { primary } = createTempWorkspace(t);
  const id = (create) => getProtectionDeviceId(primary, create);
  const sent = [];
  const service = createOrbitBackupProtection(async (url, options) => {
    assert.equal(new URL(url).pathname, "/api/sync/desktop/v2/protection");
    const body = JSON.parse(options.body);
    sent.push(body);
    return Response.json({ ticket: body.action === "none" ? "" : TICKET_A });
  }, undefined, id);
  const none = { action: "none", token: "test" };
  await service.prepare(none);
  assert.equal(sent.length, 0);
  await service.prepare({ action: "hide", token: "test", hideHours: 24 });
  assert.match(id(false), /^[a-f0-9]{48}$/);
  await service.prepare({ action: "purge", token: "another" });
  await service.prepare(none);
  assert.deepEqual(sent.map(x => x.deviceId), [id(), id(), id()]);
  assert.deepEqual(sent.map(x => x.action), ["hide", "purge", "none"]);
  assert.notEqual(getProtectionDeviceId(createTempWorkspace(t).primary), id());
  const old = createOrbitBackupProtection(async () => new Response(null, { status: 404 }), undefined, id);
  await assert.rejects(old.prepare(none), /PROTECTION_UNAVAILABLE/);
  assert.equal(await old.activate("bad"), false);
  fs.writeFileSync(path.join(primary, ".orbit-device-id"), "broken");
  assert.throws(() => id(), /Invalid installation/);
});

test("an empty startup flush does not swallow a later ticket and lost replies retry", async (t) => {
  const paths = createTempWorkspace(t);
  let calls = 0;
  const service = createOrbitBackupProtection(async () => {
    if (++calls === 1) throw new Error("response dropped");
    return new Response(null, { status: 204 });
  });
  const coordinator = createWorkspaceProtectionCoordinator({ service, store: createDiskStore(paths), ...createFakeTimers() });
  t.after(() => coordinator.dispose());
  assert.equal(await coordinator.flush(), true);
  const { arg } = writeWorkspaceHandoff(paths, { cloudTicket: TICKET_A });
  consumeWorkspaceHandoff(paths, [arg]);
  assert.equal(await coordinator.flush(), false);
  assert.equal(await coordinator.flush(), true);
  assert.equal(calls, 2);
});

test("a simultaneous empty flush and new ticket cannot pass the pre-sync barrier", async (t) => {
  const entries = new Map();
  let calls = 0;
  const coordinator = createWorkspaceProtectionCoordinator({
    service: { async activate(ticket) { assert.equal(ticket, TICKET_A); calls++; return true; } },
    store: {
      list: () => [...entries.values()],
      remove: (id) => entries.delete(id),
    },
    ...createFakeTimers(),
  });
  t.after(() => coordinator.dispose());
  const starting = coordinator.flush();
  entries.set("first", { id: "first", ticket: TICKET_A });
  await coordinator.ensureCleared();
  assert.equal(await starting, true);
  assert.equal(calls, 1);
  assert.equal(entries.size, 0);

  // The previous successful empty flush must not cause nudge to skip
  // work that appeared after the queue was last observed.
  entries.set("second", { id: "second", ticket: TICKET_A });
  assert.equal(await coordinator.nudge(), true);
  assert.equal(calls, 2);
  assert.equal(entries.size, 0);
});

test("the sync barrier rechecks a ticket that appeared as an empty worker completed", async (t) => {
  let entries = [];
  let calls = 0;
  let firstRead = true;
  const coordinator = createWorkspaceProtectionCoordinator({
    service: { async activate() { calls++; return true; } },
    store: {
      list: () => {
        if (firstRead) {
          firstRead = false;
          queueMicrotask(() => { entries = [{ id: "late", ticket: TICKET_A }]; });
        }
        return entries.slice();
      },
      remove: (id) => { entries = entries.filter((entry) => entry.id !== id); },
    },
    ...createFakeTimers(),
  });
  t.after(() => coordinator.dispose());
  await coordinator.ensureCleared();
  assert.equal(calls, 1);
  assert.deepEqual(entries, []);
});

test("unreadable protection queue holds the barrier and retries without activating or deleting any ticket", async (t) => {
  let unreadable = true;
  let activations = 0;
  let entries = [{ id: "fixture", ticket: TICKET_A }];
  const timers = createFakeTimers();
  const coordinator = createWorkspaceProtectionCoordinator({
    store: {
      list() {
        if (unreadable) throw new Error("ORBIT_BACKUP_PROTECTION_QUEUE_UNAVAILABLE");
        return entries;
      },
      remove(id) { entries = entries.filter(entry => entry.id !== id); },
    },
    service: { async activate(ticket) { assert.equal(ticket, TICKET_A); activations++; return true; } },
    ...timers,
  });
  t.after(() => coordinator.dispose());
  assert.equal(await coordinator.flush(), false);
  assert.equal(coordinator.hasPending(), true);
  assert.ok(timers.count() > 0);
  await assert.rejects(coordinator.ensureCleared(), /Cannot read or verify the local backup protection queue/);
  assert.equal(activations, 0);
  assert.equal(entries.length, 1);
  unreadable = false;
  assert.equal(await coordinator.nudge(), true);
  assert.equal(activations, 1);
  assert.deepEqual(entries, []);
  await coordinator.ensureCleared();
});
