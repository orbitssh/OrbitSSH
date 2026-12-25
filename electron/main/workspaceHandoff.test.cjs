const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const {
  LOCK_FILE, createWorkspacePaths, writeWorkspaceHandoff,
  consumeWorkspaceHandoff, removeRetiredWorkspaces, withoutHandoffArgs,
  enqueuePendingWorkspaceProtection, listPendingWorkspaceProtections, removePendingWorkspaceProtection,
} = require("./workspaceHandoff.cjs");

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "orbitssh-workspace-test-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const paths = createWorkspacePaths(path.join(home, "OrbitSSH Desktop"));
  fs.mkdirSync(paths.primary);
  fs.writeFileSync(path.join(paths.primary, "example-vault"), "only in the primary profile");
  return paths;
}

test("a one-use workspace handoff goes to a distinct workspace and preserves primary data by default", (t) => {
  const paths = fixture(t);
  const { arg } = writeWorkspaceHandoff(paths);
  assert.notEqual(paths.primary, paths.cover);
  assert.deepEqual(withoutHandoffArgs(["entry", arg, "--some-flag"]), ["entry", "--some-flag"]);
  assert.ok(consumeWorkspaceHandoff(paths, [arg]));
  assert.equal(consumeWorkspaceHandoff(paths, [arg]), null);
  assert.equal(fs.existsSync(path.join(paths.primary, "example-vault")), true);
});

test("optional removal replaces the primary workspace and retains the supplied lock", (t) => {
  const paths = fixture(t);
  const replacement = { enabled: true, passwordVerifier: { version: 1 }, slots: [{}, {}] };
  const { arg } = writeWorkspaceHandoff(paths, { replacement });
  const activation = consumeWorkspaceHandoff(paths, [arg]);
  assert.equal(fs.existsSync(path.join(paths.primary, "example-vault")), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(paths.primary, LOCK_FILE), "utf-8")), replacement);
  assert.equal(fs.existsSync(activation.retired), true);
  removeRetiredWorkspaces(paths);
  assert.equal(fs.existsSync(activation.retired), false);
  assert.equal(fs.existsSync(path.join(paths.primary, LOCK_FILE)), true);
});

test("expired and invented handoffs cannot remove the primary profile", (t) => {
  const paths = fixture(t);
  const { arg } = writeWorkspaceHandoff(paths, { replacement: { enabled: true, passwordVerifier: {} } }, 10);
  assert.equal(consumeWorkspaceHandoff(paths, [arg], 6 * 60 * 1000), null);
  assert.equal(consumeWorkspaceHandoff(paths, ["--workspace-handoff=../../elsewhere"]), null);
  assert.equal(fs.existsSync(path.join(paths.primary, "example-vault")), true);
});

test("consuming a handoff with a cloud ticket durably persists it until explicitly removed", (t) => {
  const paths = fixture(t);
  const ticket = "a".repeat(43);
  const { arg } = writeWorkspaceHandoff(paths, { cloudTicket: ticket });
  const activation = consumeWorkspaceHandoff(paths, [arg]);
  assert.equal(activation.cloudTicket, ticket);
  assert.ok(activation.protectionId);

  const pending = listPendingWorkspaceProtections(paths);
  assert.deepEqual(pending, [{ id: activation.protectionId, ticket }]);
  const filePath = path.join(paths.handoffs, `${activation.protectionId}.protection`);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(filePath).mode & 0o077, 0);
  }

  removePendingWorkspaceProtection(paths, activation.protectionId);
  assert.deepEqual(listPendingWorkspaceProtections(paths), []);
});

test("cloud ticket persists immediately on handoff write across mid-switch interruption and >5min expiry, while cancel rolls it back", (t) => {
  const paths = fixture(t);
  const ticketA = "b".repeat(43);
  const ticketB = "c".repeat(43);
  const ticketC = "d".repeat(43);

  // 1. Mid-switch interruption: writeWorkspaceHandoff succeeded, process crashed
  //    before consumeWorkspaceHandoff ran, then app launches normally.
  const interrupted = writeWorkspaceHandoff(paths, { cloudTicket: ticketA });
  assert.ok(interrupted.protectionId);
  assert.deepEqual(listPendingWorkspaceProtections(paths), [{ id: interrupted.protectionId, ticket: ticketA }]);
  removePendingWorkspaceProtection(paths, interrupted.protectionId);

  // 2. Relaunch delayed > 5 minutes: expired handoff must NOT replace primary
  //    workspace, but the already-triggered cloud protection ticket must survive.
  const delayed = writeWorkspaceHandoff(
    paths,
    { replacement: { enabled: true, passwordVerifier: { version: 1 } }, cloudTicket: ticketB },
    10,
  );
  assert.equal(consumeWorkspaceHandoff(paths, [delayed.arg], 6 * 60 * 1000), null);
  assert.equal(fs.existsSync(path.join(paths.primary, "example-vault")), true);
  assert.deepEqual(listPendingWorkspaceProtections(paths), [{ id: delayed.protectionId, ticket: ticketB }]);
  removePendingWorkspaceProtection(paths, delayed.protectionId);

  // 3. Cancelled handoff (e.g. app.relaunch threw): rolls back both handoff and ticket.
  const cancelled = writeWorkspaceHandoff(paths, { cloudTicket: ticketC });
  assert.equal(listPendingWorkspaceProtections(paths).length, 1);
  cancelled.cancel();
  assert.deepEqual(listPendingWorkspaceProtections(paths), []);

  // 4. A corrupt record is not proof of an executed ticket. Preserve it and
  // block sync until it can be safely recovered.
  const validId = enqueuePendingWorkspaceProtection(paths, ticketA);
  assert.ok(validId);
  const corruptFile = path.join(paths.handoffs, `${"0".repeat(48)}.protection`);
  fs.writeFileSync(corruptFile, "{bad json", { mode: 0o600 });

  assert.throws(() => listPendingWorkspaceProtections(paths), { code: "ORBIT_BACKUP_PROTECTION_QUEUE_UNAVAILABLE" });
  assert.equal(fs.readFileSync(corruptFile, "utf8"), "{bad json");
  assert.equal(fs.existsSync(path.join(paths.handoffs, `${validId}.protection`)), true);
  fs.writeFileSync(corruptFile, JSON.stringify({ ticket: ticketB }), { mode: 0o600 });
  assert.deepEqual(listPendingWorkspaceProtections(paths), [
    { id: "0".repeat(48), ticket: ticketB },
    { id: validId, ticket: ticketA },
  ]);
});

test("writeWorkspaceHandoff persists .protection before the handoff record and recovers orphaned handoffs", (t) => {
  const paths = fixture(t);
  const ticket = "e".repeat(43);

  // 1. Verify write-ahead order: .protection MUST be written before the handoff record.
  const written = [];
  const origOpenSync = fs.openSync;
  fs.openSync = function wrappedOpenSync(filePath, flags, mode) {
    if (typeof filePath === "string" && filePath.startsWith(paths.handoffs) && (flags & fs.constants.O_CREAT)) {
      written.push(path.basename(filePath));
    }
    return origOpenSync.call(this, filePath, flags, mode);
  };
  let handoff;
  try {
    handoff = writeWorkspaceHandoff(paths, { cloudTicket: ticket });
  } finally {
    fs.openSync = origOpenSync;
  }
  assert.equal(written.length, 2);
  assert.equal(written[0], `${handoff.protectionId}.protection`);
  assert.equal(written[1], handoff.protectionId);
  handoff.cancel();
  assert.deepEqual(listPendingWorkspaceProtections(paths), []);

  // 2. Simulate an extreme power-loss crash that left ONLY an orphaned handoff record
  //    (no sibling .protection file). listPendingWorkspaceProtections must promote it,
  //    and removing it after server confirmation must clean up both files.
  const orphanId = "f".repeat(48);
  const orphanPath = path.join(paths.handoffs, orphanId);
  fs.writeFileSync(orphanPath, JSON.stringify({ created: Date.now(), cloudTicket: ticket }), { mode: 0o600 });

  assert.deepEqual(listPendingWorkspaceProtections(paths), [{ id: orphanId, ticket }]);
  assert.equal(fs.existsSync(path.join(paths.handoffs, `${orphanId}.protection`)), true);

  removePendingWorkspaceProtection(paths, orphanId);
  assert.equal(fs.existsSync(orphanPath), false);
  assert.deepEqual(listPendingWorkspaceProtections(paths), []);
});

test("missing queue is empty but directory, ticket and orphan IO failures retain originals", (t) => {
  const paths = fixture(t);
  assert.deepEqual(listPendingWorkspaceProtections(paths), []);
  const ticket = "r".repeat(43);
  const id = enqueuePendingWorkspaceProtection(paths, ticket);
  const file = path.join(paths.handoffs, `${id}.protection`);
  const denied = () => Object.assign(new Error("fixture denied"), { code: "EACCES" });
  const origList = fs.readdirSync;
  fs.readdirSync = function(p, ...args) {
    if (p === paths.handoffs) throw denied();
    return origList.call(this, p, ...args);
  };
  try {
    assert.throws(() => listPendingWorkspaceProtections(paths), { code: "ORBIT_BACKUP_PROTECTION_QUEUE_UNAVAILABLE" });
  } finally { fs.readdirSync = origList; }
  const origOpen = fs.openSync;
  fs.openSync = function(p, ...args) {
    if (p === file) throw denied();
    return origOpen.call(this, p, ...args);
  };
  try {
    assert.throws(() => listPendingWorkspaceProtections(paths), { code: "ORBIT_BACKUP_PROTECTION_QUEUE_UNAVAILABLE" });
  } finally { fs.openSync = origOpen; }
  assert.deepEqual(listPendingWorkspaceProtections(paths), [{ id, ticket }]);
  const orphan = path.join(paths.handoffs, "f".repeat(48));
  fs.writeFileSync(orphan, "{broken", { mode: 0o600 });
  assert.throws(() => listPendingWorkspaceProtections(paths), { code: "ORBIT_BACKUP_PROTECTION_QUEUE_UNAVAILABLE" });
  assert.equal(fs.readFileSync(orphan, "utf8"), "{broken");
});

test("handoff retains its intact ticket if a duplicate protection record is damaged", (t) => {
  const paths = fixture(t);
  const ticket = "g".repeat(43);
  const { arg, protectionId } = writeWorkspaceHandoff(paths, { cloudTicket: ticket });
  const record = path.join(paths.handoffs, protectionId);
  const pending = path.join(paths.handoffs, `${protectionId}.protection`);
  fs.writeFileSync(pending, "{broken");
  assert.throws(() => consumeWorkspaceHandoff(paths, [arg]), { code: "ORBIT_BACKUP_PROTECTION_QUEUE_UNAVAILABLE" });
  assert.equal(JSON.parse(fs.readFileSync(record, "utf8")).cloudTicket, ticket);
  assert.equal(fs.readFileSync(pending, "utf8"), "{broken");
  fs.writeFileSync(pending, JSON.stringify({ ticket }));
  assert.equal(consumeWorkspaceHandoff(paths, [arg]).cloudTicket, ticket);
  assert.deepEqual(listPendingWorkspaceProtections(paths), [{ id: protectionId, ticket }]);
});

test("expired legacy handoff queues its valid cloud ticket before discarding the launch", (t) => {
  const paths = fixture(t);
  const id = "b".repeat(48), ticket = "l".repeat(43);
  fs.mkdirSync(paths.handoffs, { mode: 0o700 });
  fs.writeFileSync(path.join(paths.handoffs, id), JSON.stringify({ created: 10, cloudTicket: ticket }), { mode: 0o600 });
  assert.equal(consumeWorkspaceHandoff(paths, [`--workspace-handoff=${id}`], 6 * 60 * 1000), null);
  assert.deepEqual(listPendingWorkspaceProtections(paths), [{ id, ticket }]);
  assert.equal(fs.existsSync(path.join(paths.primary, "example-vault")), true);
});
