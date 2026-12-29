"use strict";

const assert = require("node:assert/strict");
const EventEmitter = require("node:events");
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const sha256 = value => createHash("sha256").update(value).digest("hex");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const fileWatcherBridge = require("./fileWatcherBridge.cjs");

function createHarness(t) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "netcatty-filewatch-test-"));
  const localPath = path.join(tempDir, "edit.txt");
  fs.writeFileSync(localPath, "initial");

  const listenersByPath = new Map();
  const originalWatchFile = fs.watchFile;
  const originalUnwatchFile = fs.unwatchFile;
  fs.watchFile = (filePath, _options, listener) => {
    const listeners = listenersByPath.get(filePath) ?? new Set();
    listeners.add(listener);
    listenersByPath.set(filePath, listeners);
  };
  fs.unwatchFile = (filePath, listener) => {
    const listeners = listenersByPath.get(filePath);
    if (!listeners) return;
    if (typeof listener === "function") listeners.delete(listener);
    else listeners.clear();
    if (listeners.size === 0) listenersByPath.delete(filePath);
  };

  const sender = new EventEmitter();
  sender.id = Math.floor(Math.random() * 1_000_000) + 1;
  const handlers = new Map();
  fileWatcherBridge.init({
    sftpClients: new Map([[`sftp-${sender.id}`, {}]]),
    electronModule: {},
    transferBridge: require("./transferBridge.cjs"),
  });
  fileWatcherBridge.registerHandlers({
    handle(channel, handler) {
      handlers.set(channel, handler);
    },
  });

  sender.isDestroyed = () => false;
  sender.send = () => {};
  const event = { sender };

  t.after(() => {
    fileWatcherBridge.stopWatchersForSession(`sftp-${sender.id}`, false);
    fs.watchFile = originalWatchFile;
    fs.unwatchFile = originalUnwatchFile;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  return {
    event,
    handlers,
    listenersByPath,
    localPath,
    sender,
    sftpId: `sftp-${sender.id}`,
  };
}

test("opening the same external edit twice reuses one polling watcher", async (t) => {
  const harness = createHarness(t);
  const payload = {
    localPath: harness.localPath,
    remotePath: "/remote/edit.txt",
    sftpId: harness.sftpId,
    encoding: "utf-8",
  };

  const first = await harness.handlers.get("netcatty:filewatch:start")(harness.event, payload);
  const second = await harness.handlers.get("netcatty:filewatch:start")(harness.event, payload);
  const listed = await harness.handlers.get("netcatty:filewatch:list")(harness.event, {});

  assert.equal(second.watchId, first.watchId);
  assert.equal(harness.listenersByPath.get(harness.localPath)?.size, 1);
  assert.equal(listed.length, 1);
});

test("concurrent identical starts still install only one polling watcher", async (t) => {
  const harness = createHarness(t);
  const payload = {
    localPath: harness.localPath,
    remotePath: "/remote/concurrent.txt",
    sftpId: harness.sftpId,
    encoding: "utf-8",
  };

  const [first, second] = await Promise.all([
    harness.handlers.get("netcatty:filewatch:start")(harness.event, payload),
    harness.handlers.get("netcatty:filewatch:start")(harness.event, payload),
  ]);

  assert.equal(second.watchId, first.watchId);
  assert.equal(harness.listenersByPath.get(harness.localPath)?.size, 1);
});

test("stopping one watch removes only its listener from a shared local path", async (t) => {
  const harness = createHarness(t);
  const first = await harness.handlers.get("netcatty:filewatch:start")(harness.event, {
    localPath: harness.localPath,
    remotePath: "/remote/first.txt",
    sftpId: harness.sftpId,
    encoding: "utf-8",
  });
  const second = await harness.handlers.get("netcatty:filewatch:start")(harness.event, {
    localPath: harness.localPath,
    remotePath: "/remote/second.txt",
    sftpId: harness.sftpId,
    encoding: "utf-8",
  });

  assert.notEqual(first.watchId, second.watchId);
  assert.equal(harness.listenersByPath.get(harness.localPath)?.size, 2);

  await harness.handlers.get("netcatty:filewatch:stop")(harness.event, { watchId: first.watchId });
  const listed = await harness.handlers.get("netcatty:filewatch:list")(harness.event, {});

  assert.equal(harness.listenersByPath.get(harness.localPath)?.size, 1);
  assert.deepEqual(listed.map((watch) => watch.watchId), [second.watchId]);
});

test("destroying the owner window releases its external file watches", async (t) => {
  const harness = createHarness(t);
  await harness.handlers.get("netcatty:filewatch:start")(harness.event, {
    localPath: harness.localPath,
    remotePath: "/remote/edit.txt",
    sftpId: harness.sftpId,
    encoding: "utf-8",
  });

  harness.sender.emit("destroyed");
  await new Promise((resolve) => setImmediate(resolve));

  const listed = await harness.handlers.get("netcatty:filewatch:list")(harness.event, {});
  assert.equal(listed.length, 0);
  assert.equal(harness.listenersByPath.has(harness.localPath), false);
});

test("closing an SFTP session releases every watcher for that session", async (t) => {
  const harness = createHarness(t);
  const stoppedEvents = [];
  harness.sender.send = (channel, payload) => {
    if (channel === "netcatty:filewatch:stopped") stoppedEvents.push(payload);
  };
  await harness.handlers.get("netcatty:filewatch:start")(harness.event, {
    localPath: harness.localPath,
    remotePath: "/remote/first.txt",
    sftpId: harness.sftpId,
    encoding: "utf-8",
  });
  await harness.handlers.get("netcatty:filewatch:start")(harness.event, {
    localPath: harness.localPath,
    remotePath: "/remote/second.txt",
    sftpId: harness.sftpId,
    encoding: "utf-8",
  });

  fileWatcherBridge.stopWatchersForSession(harness.sftpId, false);

  const listed = await harness.handlers.get("netcatty:filewatch:list")(harness.event, {});
  assert.equal(listed.length, 0);
  assert.equal(harness.listenersByPath.has(harness.localPath), false);
  assert.equal(stoppedEvents.length, 2);
  assert.deepEqual(new Set(stoppedEvents.map((event) => event.sftpId)), new Set([harness.sftpId]));
});

test("worker proxy releases renderer-owned watchers when its window is destroyed", async () => {
  const handlers = new Map();
  const requests = [];
  const terminalWorkerManager = {
    request(channel, payload, options) {
      requests.push({ channel, payload, options });
      return Promise.resolve(channel === "netcatty:filewatch:start" ? { watchId: "worker-watch" } : null);
    },
  };
  fileWatcherBridge.registerHandlers({
    handle(channel, handler) {
      handlers.set(channel, handler);
    },
  }, { terminalWorkerManager });
  const sender = new EventEmitter();
  sender.id = 72;
  const event = { sender };

  await handlers.get("netcatty:filewatch:start")(event, {
    localPath: "/tmp/edit.txt",
    remotePath: "/remote/edit.txt",
    sftpId: "sftp-worker",
  });
  sender.emit("destroyed");
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(requests.at(-1), {
    channel: "netcatty:filewatch:releaseOwner",
    payload: { webContentsId: 72, cleanupTempFiles: true },
    options: { webContentsId: 72 },
  });
});

test("session close cancels a watch whose initial stat is still pending", async (t) => {
  const harness = createHarness(t);
  const originalStat = fs.promises.stat;
  let finishStat;
  fs.promises.stat = () => new Promise((resolve) => {
    finishStat = () => resolve({ mtimeMs: 1, size: 7 });
  });
  t.after(() => { fs.promises.stat = originalStat; });

  const starting = harness.handlers.get("netcatty:filewatch:start")(harness.event, {
    localPath: harness.localPath,
    remotePath: "/remote/pending.txt",
    sftpId: harness.sftpId,
    encoding: "utf-8",
  });
  await new Promise((resolve) => setImmediate(resolve));
  fileWatcherBridge.stopWatchersForSession(harness.sftpId, true);
  finishStat();

  await assert.rejects(starting, /cancelled|closed/i);
  const listed = await harness.handlers.get("netcatty:filewatch:list")(harness.event, {});
  assert.equal(listed.length, 0);
  assert.equal(harness.listenersByPath.has(harness.localPath), false);
});

for (const warning of [undefined, "Upload completed; remove backup /remote/.netcatty-backup-edit.txt manually."]) {
test(`external edit sync streams without buffering and ${warning ? "preserves a cleanup warning" : "reports clean success"}`, async (t) => {
  const harness = createHarness(t);
  const transferBridge = require("./transferBridge.cjs");
  const originalStartInternalTransfer = transferBridge.startInternalTransfer;
  const originalReadFile = fs.promises.readFile;
  let directPutCalls = 0;
  let wholeFileReadCalls = 0;
  const internalTransfers = [];
  const sent = [];

  transferBridge.startInternalTransfer = async (_event, payload) => {
    internalTransfers.push(payload);
    return { transferId: payload.transferId, ...(warning ? { warning } : {}) };
  };
  fs.promises.readFile = async (...args) => {
    wholeFileReadCalls += 1;
    return originalReadFile(...args);
  };
  harness.sender.send = (channel, payload) => {
    sent.push({ channel, payload });
  };
  fileWatcherBridge.init({
    sftpClients: new Map([[
      harness.sftpId,
      {
        put: async () => { directPutCalls += 1; },
      },
    ]]),
    electronModule: {},
    transferBridge,
  });
  t.after(() => {
    transferBridge.startInternalTransfer = originalStartInternalTransfer;
    fs.promises.readFile = originalReadFile;
  });

  await harness.handlers.get("netcatty:filewatch:start")(harness.event, {
    localPath: harness.localPath,
    remotePath: "/remote/edit.txt",
    sftpId: harness.sftpId,
    encoding: "utf-8",
  });
  const listener = [...harness.listenersByPath.get(harness.localPath)][0];
  const previousStat = fs.statSync(harness.localPath);
  fs.writeFileSync(harness.localPath, "modified external edit");
  const currentStat = fs.statSync(harness.localPath);
  listener(
    currentStat,
    previousStat,
  );

  const deadline = Date.now() + 2_000;
  while (!sent.some((event) => event.channel === "netcatty:filewatch:synced")) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for external edit sync");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  assert.equal(internalTransfers.length, 1);
  assert.equal(internalTransfers[0].sourcePath, harness.localPath);
  assert.equal(internalTransfers[0].targetPath, "/remote/edit.txt");
  assert.equal(internalTransfers[0].sourceType, "local");
  assert.equal(internalTransfers[0].targetType, "sftp");
  assert.equal(internalTransfers[0].targetSftpId, harness.sftpId);
  assert.equal(internalTransfers[0].expectedRemoteDigest, sha256("initial"));
  assert.equal(internalTransfers[0].expectedUploadDigest, sha256("modified external edit"));
  assert.equal(wholeFileReadCalls, 0);
  assert.equal(directPutCalls, 0);
  assert.equal(sent.find((event) => event.channel === "netcatty:filewatch:synced")?.payload.warning, warning);
  assert.equal(sent.some((event) => event.channel === "netcatty:filewatch:error"), false);
});
}


for (const scenario of ["duplicate", "new save", "same stat new save"]) {
  test(`external edit coalesces in-flight duplicate polling but keeps newer saves (${scenario})`, async t => {
    const newSave = scenario !== "duplicate";
    const secondSave = scenario === "same stat new save" ? "later save" : "second genuine save";
    const h = createHarness(t);
    const calls = [];
    const sent = [];
    let finishFirst;
    let notifyFirst;
    const firstStarted = new Promise(resolve => { notifyFirst = resolve; });
    h.sender.send = (channel, payload) => sent.push({ channel, payload });
    fileWatcherBridge.init({
      sftpClients: new Map([[h.sftpId, {}]]),
      electronModule: {},
      transferBridge: {
        async startInternalTransfer(_event, payload) {
          calls.push(payload);
          if (calls.length === 1) {
            await new Promise(resolve => { finishFirst = resolve; notifyFirst(); });
          }
          return { transferId: payload.transferId, warning: "retained cleanup warning" };
        },
      },
    });
    await h.handlers.get("netcatty:filewatch:start")(h.event, {
      localPath: h.localPath, remotePath: "/remote/edit.txt", sftpId: h.sftpId,
    });
    const listener = [...h.listenersByPath.get(h.localPath)][0];
    const previous = fs.statSync(h.localPath);
    fs.writeFileSync(h.localPath, "first save");
    const first = fs.statSync(h.localPath);
    listener(first, previous);
    await firstStarted;
    if (scenario === "same stat new save") {
      fs.writeFileSync(h.localPath, secondSave);
      assert.equal(fs.statSync(h.localPath).size, first.size);
      // Simulate stat's entire version tuple staying unchanged, even with
      // different bytes, on a coarse filesystem or a restored timestamp.
      const originalStat = fs.promises.stat;
      fs.promises.stat = (candidate, ...args) => candidate === h.localPath
        ? Promise.resolve(first) : originalStat(candidate, ...args);
      t.after(() => { fs.promises.stat = originalStat; });
      listener(first, previous);
    } else if (newSave) {
      fs.writeFileSync(h.localPath, secondSave);
      listener(fs.statSync(h.localPath), first);
    } else {
      // Replay exactly the same observed change while the first transfer is
      // waiting. The watch's initial baseline recheck may run concurrently.
      listener(first, previous);
    }
    // Its debounce expires before release, so the save-observation loop has a
    // queued request while the first successful upload is acknowledged.
    await new Promise(resolve => setTimeout(resolve, 650));
    finishFirst();
    const deadline = Date.now() + 3000;
    const expectedCalls = newSave ? 2 : 1;
    while (calls.length < expectedCalls || !sent.some(event => event.channel === "netcatty:filewatch:synced")) {
      if (Date.now() >= deadline) throw new Error("timed out waiting for acknowledgement");
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    // Allow the queued observation/digest to settle, and replay a stale
    // notification after acknowledgement to exercise the no-op guard.
    if (!newSave) listener(first, previous);
    await new Promise(resolve => setTimeout(resolve, 650));
    assert.equal(calls.length, expectedCalls);
    assert.equal(calls[0].expectedRemoteDigest, sha256("initial"));
    assert.equal(calls[0].expectedUploadDigest, sha256("first save"));
    if (newSave) {
      assert.equal(calls[1].expectedRemoteDigest, sha256("first save"));
      assert.equal(calls[1].expectedUploadDigest, sha256(secondSave));
    }
    assert.equal(sent.filter(event => event.channel === "netcatty:filewatch:synced").length, 1);
    assert.equal(sent.find(event => event.channel === "netcatty:filewatch:synced")?.payload.warning, "retained cleanup warning");
  });
}

test("closing the SFTP session cancels an active external edit stream", async (t) => {
  const harness = createHarness(t);
  const transferBridge = require("./transferBridge.cjs");
  const originalStartInternalTransfer = transferBridge.startInternalTransfer;
  const originalCancelTransfer = transferBridge.cancelTransfer;
  let activeTransferId;
  let finishTransfer;
  const cancelledTransferIds = [];

  transferBridge.startInternalTransfer = async (_event, payload) => {
    activeTransferId = payload.transferId;
    return new Promise((resolve) => {
      finishTransfer = resolve;
    });
  };
  transferBridge.cancelTransfer = async (_event, payload) => {
    cancelledTransferIds.push(payload.transferId);
    finishTransfer?.({ transferId: payload.transferId, cancelled: true, error: "Transfer cancelled" });
    return { success: true };
  };
  fileWatcherBridge.init({
    sftpClients: new Map([[harness.sftpId, {}]]),
    electronModule: {},
    transferBridge,
  });
  t.after(() => {
    transferBridge.startInternalTransfer = originalStartInternalTransfer;
    transferBridge.cancelTransfer = originalCancelTransfer;
  });

  await harness.handlers.get("netcatty:filewatch:start")(harness.event, {
    localPath: harness.localPath,
    remotePath: "/remote/edit.txt",
    sftpId: harness.sftpId,
    encoding: "utf-8",
  });
  const listener = [...harness.listenersByPath.get(harness.localPath)][0];
  const previousStat = fs.statSync(harness.localPath);
  fs.writeFileSync(harness.localPath, "modified before close");
  listener(fs.statSync(harness.localPath), previousStat);

  const startDeadline = Date.now() + 2_000;
  while (!activeTransferId) {
    if (Date.now() >= startDeadline) throw new Error("Timed out waiting for external edit stream");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  fileWatcherBridge.stopWatchersForSession(harness.sftpId, false);
  const cancelDeadline = Date.now() + 1_000;
  while (cancelledTransferIds.length === 0) {
    if (Date.now() >= cancelDeadline) throw new Error("Timed out waiting for stream cancellation");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.deepEqual(cancelledTransferIds, [activeTransferId]);
});

test("session cleanup retries a temporarily locked external edit file", async (t) => {
  const harness = createHarness(t);
  const originalUnlink = fs.promises.unlink;
  let unlinkAttempts = 0;
  fs.promises.unlink = async (filePath) => {
    if (filePath !== harness.localPath) return originalUnlink(filePath);
    unlinkAttempts += 1;
    if (unlinkAttempts === 1) {
      const error = new Error("file is still in use");
      error.code = "EBUSY";
      throw error;
    }
    return originalUnlink(filePath);
  };
  t.after(() => { fs.promises.unlink = originalUnlink; });

  await harness.handlers.get("netcatty:filewatch:registerTempFile")(harness.event, {
    sftpId: harness.sftpId,
    localPath: harness.localPath,
  });
  await harness.handlers.get("netcatty:filewatch:start")(harness.event, {
    localPath: harness.localPath,
    remotePath: "/remote/edit.txt",
    sftpId: harness.sftpId,
    encoding: "utf-8",
  });

  fileWatcherBridge.stopWatchersForSession(harness.sftpId, true);

  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    try {
      await fs.promises.stat(harness.localPath);
    } catch (error) {
      if (error?.code === "ENOENT") break;
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(unlinkAttempts >= 2, "a transient Windows file lock must be retried");
  await assert.rejects(fs.promises.stat(harness.localPath), { code: "ENOENT" });
});

test("failed external app launch can unregister and immediately delete its temp file", async (t) => {
  const harness = createHarness(t);
  await harness.handlers.get("netcatty:filewatch:registerTempFile")(harness.event, {
    sftpId: harness.sftpId,
    localPath: harness.localPath,
  });
  const result = await harness.handlers.get("netcatty:filewatch:unregisterTempFile")(harness.event, {
    sftpId: harness.sftpId,
    localPath: harness.localPath,
  });
  assert.equal(result.success, true);
  assert.equal(result.retained, false);
  await assert.rejects(fs.promises.stat(harness.localPath), { code: "ENOENT" });
});

test("cleanup stops all active watchers and clears tracked temp files", async (t) => {
  const harness = createHarness(t);
  assert.equal(typeof fileWatcherBridge.cleanup, "function");

  await harness.handlers.get("netcatty:filewatch:registerTempFile")(harness.event, {
    sftpId: harness.sftpId,
    localPath: harness.localPath,
  });
  await harness.handlers.get("netcatty:filewatch:start")(harness.event, {
    localPath: harness.localPath,
    remotePath: "/remote/cleanup.txt",
    sftpId: harness.sftpId,
    encoding: "utf-8",
  });

  assert.equal(harness.listenersByPath.get(harness.localPath)?.size, 1);

  fileWatcherBridge.cleanup();

  const listed = await harness.handlers.get("netcatty:filewatch:list")(harness.event, {});
  assert.equal(listed.length, 0);
  assert.equal(harness.listenersByPath.has(harness.localPath), false);

  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    try {
      await fs.promises.stat(harness.localPath);
    } catch (error) {
      if (error?.code === "ENOENT") break;
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await assert.rejects(fs.promises.stat(harness.localPath), { code: "ENOENT" });
});

test("failed external edit remains dirty, retries the same version, and is retained on close", async (t) => {
  const harness = createHarness(t);
  const sent = [];
  let attempts = 0;
  harness.sender.send = (channel, payload) => sent.push({ channel, payload });
  fileWatcherBridge.init({
    sftpClients: new Map([[harness.sftpId, {}]]),
    electronModule: { app: { getPath: () => path.dirname(harness.localPath) } },
    transferBridge: {
      async startInternalTransfer(_event, payload) {
        assert.equal(payload.requireSafeStaging, true);
        attempts++;
        return { error: "network disconnected" };
      },
    },
  });
  await harness.handlers.get("netcatty:filewatch:registerTempFile")(harness.event, {
    localPath: harness.localPath, sftpId: harness.sftpId,
  });
  await harness.handlers.get("netcatty:filewatch:start")(harness.event, {
    localPath: harness.localPath, remotePath: "/remote/edit.txt",
    sftpId: harness.sftpId, encoding: "utf-8",
  });
  const listener = [...harness.listenersByPath.get(harness.localPath)][0];
  const previous = fs.statSync(harness.localPath);
  fs.writeFileSync(harness.localPath, "only unsynced edit");
  listener(fs.statSync(harness.localPath), previous);
  const deadline = Date.now() + 4_000;
  while (attempts < 2 || sent.filter(event => event.channel === "netcatty:filewatch:error").length < 2) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for retry of unchanged dirty version");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const recoveryPath = sent.find(event => event.channel === "netcatty:filewatch:error").payload.recoveryPath;
  assert.notEqual(recoveryPath, harness.localPath);
  assert.equal(fs.readFileSync(recoveryPath, "utf-8"), "only unsynced edit");
  fileWatcherBridge.stopWatchersForSession(harness.sftpId, true);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(fs.readFileSync(harness.localPath, "utf-8"), "only unsynced edit");
  assert.equal(fs.readFileSync(recoveryPath, "utf-8"), "only unsynced edit");
  assert.equal(sent.some(event => event.channel === "netcatty:filewatch:synced"), false);
});

for (const detachedFirst of [false, true]) {
  test(`owner close retains a save not yet polled (detached first: ${detachedFirst})`, async t => {
    const h = createHarness(t);
    fileWatcherBridge.init({
      sftpClients: new Map([[h.sftpId, {}]]),
      electronModule: { app: { getPath: () => path.dirname(h.localPath) } },
    });
    const { watchId } = await h.handlers.get("netcatty:filewatch:start")(h.event, {
      localPath: h.localPath, sftpId: h.sftpId, remotePath: "/remote/edit.txt",
    });
    if (detachedFirst) {
      await h.handlers.get("netcatty:filewatch:stop")(h.event, { watchId, cleanupTempFile: false });
    }
    fs.writeFileSync(h.localPath, "last unobserved save");
    h.sender.emit("destroyed");
    const recoveryDir = path.join(path.dirname(h.localPath), "external-editor-recovery");
    const deadline = Date.now() + 2000;
    while (!fs.existsSync(recoveryDir) || !fs.readdirSync(recoveryDir).some(
      name => fs.readFileSync(path.join(recoveryDir, name), "utf8") === "last unobserved save"
    )) {
      if (Date.now() >= deadline) throw new Error("missing recovery copy of final unpolled save");
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(fs.readFileSync(h.localPath, "utf8"), "last unobserved save");
    assert.equal(h.listenersByPath.has(h.localPath), false);
  });
}

test("SCP-only sessions reject enabling external watch", async t => {
  const h = createHarness(t);
  fileWatcherBridge.init({ sftpClients: new Map([[h.sftpId, { __netcattyFileProtocol: "scp" }]]) });
  await assert.rejects(h.handlers.get("netcatty:filewatch:start")(h.event, {
    localPath: h.localPath, sftpId: h.sftpId, remotePath: "/remote/edit.txt",
  }), /auto-sync requires SFTP/);
  assert.equal(h.listenersByPath.has(h.localPath), false);
});

test("external edit conflict latches; subsequent saves retain local data without uploads", async t => {
  const h = createHarness(t);
  const sent = [];
  const calls = [];
  h.sender.send = (channel, payload) => sent.push({ channel, payload });
  fileWatcherBridge.init({
    sftpClients: new Map([[h.sftpId, {}]]),
    electronModule: { app: { getPath: () => path.dirname(h.localPath) } },
    transferBridge: {
      async startInternalTransfer(_event, payload) {
        calls.push(payload);
        if (calls.length === 1) return { transferId: payload.transferId };
        return { error: "Remote destination changed; reopen the file", externalEditConflict: true };
      },
    },
  });
  await h.handlers.get("netcatty:filewatch:start")(h.event, {
    localPath: h.localPath, remotePath: "/remote/edit.txt", sftpId: h.sftpId,
  });
  const listener = [...h.listenersByPath.get(h.localPath)][0];
  const save = text => {
    const previous = fs.statSync(h.localPath);
    fs.writeFileSync(h.localPath, text);
    listener(fs.statSync(h.localPath), previous);
  };
  const wait = async predicate => {
    const deadline = Date.now() + 2500;
    while (!predicate()) {
      if (Date.now() >= deadline) throw new Error("timed out waiting for watch result");
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
  save("first save");
  await wait(() => sent.some(event => event.channel === "netcatty:filewatch:synced"));
  save("second save");
  await wait(() => sent.some(event => event.channel === "netcatty:filewatch:error"));
  assert.equal(calls[0].expectedRemoteDigest, sha256("initial"));
  assert.equal(calls[1].expectedRemoteDigest, sha256("first save"));
  save("third save");
  await new Promise(resolve => setTimeout(resolve, 1600));
  assert.equal(calls.length, 2);
  assert.equal(fs.readFileSync(h.localPath, "utf8"), "third save");
  const recovery = path.join(path.dirname(h.localPath), "external-editor-recovery");
  assert.ok(fs.readdirSync(recovery).some(name =>
    fs.readFileSync(path.join(recovery, name), "utf8") === "third save"));
});

test("unregister cannot delete an unregistered temp path or another owner's registration", async t => {
  const h = createHarness(t);
  const unregister = h.handlers.get("netcatty:filewatch:unregisterTempFile");
  const payload = { sftpId: h.sftpId, localPath: h.localPath };
  assert.equal((await unregister(h.event, payload)).success, false);
  await h.handlers.get("netcatty:filewatch:registerTempFile")(h.event, payload);
  assert.equal((await unregister({ sender: { id: h.sender.id + 1 } }, payload)).success, false);
  assert.equal(fs.readFileSync(h.localPath, "utf8"), "initial");
  assert.equal((await unregister(h.event, payload)).success, true);
});

for (const release of ["releaseOwner", "cleanup"]) {
  test(`terminal worker ${release} awaits a durable recovery copy without Electron app`, async t => {
    const h = createHarness(t);
    const userDataDir = path.join(path.dirname(h.localPath), "profile");
    const notifications = [];
    fileWatcherBridge.init({
      sftpClients: new Map([[h.sftpId, {}]]),
      electronModule: { webContents: {} },
      userDataDir,
      notifySystem: (_title, body) => notifications.push(body),
    });
    fileWatcherBridge.registerHandlers({
      handle(channel, handler) { h.handlers.set(channel, handler); },
    }, { workerRuntime: true });
    await h.handlers.get("netcatty:filewatch:start")(h.event, {
      localPath: h.localPath, remotePath: "/remote/edit.txt", sftpId: h.sftpId,
    });
    fs.writeFileSync(h.localPath, "worker final unsynced save");
    // In production the worker receives a releaseOwner request from the main
    // process, or the application quit coordinator invokes cleanup.
    await h.handlers.get(`netcatty:filewatch:${release}`)(null, {
      webContentsId: h.sender.id, cleanupTempFiles: true,
    });
    const directory = path.join(userDataDir, "external-editor-recovery");
    const copy = path.join(directory, fs.readdirSync(directory)[0]);
    assert.equal(fs.readFileSync(copy, "utf8"), "worker final unsynced save");
    assert.ok(notifications.some(body => body.includes(copy)));
    fs.unlinkSync(h.localPath);
    assert.equal(fs.readFileSync(copy, "utf8"), "worker final unsynced save");
  });
}

test("cleanup detects a same-size unobserved external save even when local stat is unchanged", async t => {
  const h = createHarness(t);
  const userDataDir = path.join(path.dirname(h.localPath), "profile");
  fileWatcherBridge.init({ sftpClients: new Map([[h.sftpId, {}]]), userDataDir });
  await h.handlers.get("netcatty:filewatch:start")(h.event, {
    localPath: h.localPath, remotePath: "/remote/edit.txt", sftpId: h.sftpId,
  });
  const initial = fs.statSync(h.localPath);
  fs.writeFileSync(h.localPath, "changed"); // same size as "initial"
  const originalStat = fs.promises.stat;
  fs.promises.stat = candidate =>
    candidate === h.localPath ? Promise.resolve(initial) : originalStat(candidate);
  t.after(() => { fs.promises.stat = originalStat; });
  await fileWatcherBridge.cleanup();
  assert.equal(fs.readFileSync(h.localPath, "utf8"), "changed");
  const directory = path.join(userDataDir, "external-editor-recovery");
  assert.equal(fs.readFileSync(path.join(directory, fs.readdirSync(directory)[0]), "utf8"), "changed");
});
